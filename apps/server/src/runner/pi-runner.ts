import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import type { ActiveRunInfo, MessageSegment, TaktSseEvent, TokenUsage, ToolTraceItem } from '@takt/shared';
import { createAgentSession, ModelRuntime, SessionManager } from '@earendil-works/pi-coding-agent';
import type { Credential, CredentialStore } from '@earendil-works/pi-ai';
import type { TaktDb } from '../db/index.js';
import { appMeta } from '../db/schema.js';
import { eq } from 'drizzle-orm';
import type { AgentRunner, RunExecutionParams, RunExecutionResult } from './runner.js';
import { connectPiInternalTools } from './pi-internal-tools.js';
import { connectPiComposioTools, type PiComposioToolBridge } from './pi-composio-tools.js';
import { preparePiAttachments } from './pi-attachments.js';
import { PiModelDiscoveryCache } from './pi-model-cache.js';

interface PiRunnerOptions {
  agentDir: string;
  sessionDir: string;
  db: TaktDb;
  sessionSecret: string;
  apiUrl?: string;
  internalToken?: string;
}

interface StoredPiCredentials {
  ciphertext: string;
  iv: string;
  tag: string;
}

const PI_CREDENTIALS_META_KEY = 'pi_provider_credentials_v1';

function derivePiCredentialKey(sessionSecret: string): Buffer {
  return crypto.createHash('sha256').update(`takt:pi-provider-credentials:${sessionSecret}`).digest();
}

function encryptPiCredentials(credentials: Record<string, Credential>, sessionSecret: string): StoredPiCredentials {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', derivePiCredentialKey(sessionSecret), iv);
  const ciphertext = Buffer.concat([cipher.update(JSON.stringify(credentials), 'utf8'), cipher.final()]);
  return { ciphertext: ciphertext.toString('base64'), iv: iv.toString('base64'), tag: cipher.getAuthTag().toString('base64') };
}

function decryptPiCredentials(stored: StoredPiCredentials, sessionSecret: string): Record<string, Credential> {
  const decipher = crypto.createDecipheriv('aes-256-gcm', derivePiCredentialKey(sessionSecret), Buffer.from(stored.iv, 'base64'));
  decipher.setAuthTag(Buffer.from(stored.tag, 'base64'));
  const plain = Buffer.concat([decipher.update(Buffer.from(stored.ciphertext, 'base64')), decipher.final()]).toString('utf8');
  const parsed: unknown = JSON.parse(plain);
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('Stored Pi credentials are invalid.');
  return parsed as Record<string, Credential>;
}

export class EncryptedPiCredentialStore implements CredentialStore {
  private readonly db: TaktDb;
  private readonly sessionSecret: string;
  private writes: Promise<void> = Promise.resolve();

  constructor(db: TaktDb, sessionSecret: string) {
    this.db = db;
    this.sessionSecret = sessionSecret;
  }

  private readAll(): Record<string, Credential> {
    const row = this.db.select().from(appMeta).where(eq(appMeta.key, PI_CREDENTIALS_META_KEY)).get();
    if (!row) return {};
    try {
      return decryptPiCredentials(JSON.parse(row.value) as StoredPiCredentials, this.sessionSecret);
    } catch {
      throw new Error('Stored Pi provider credentials could not be decrypted. Check the Takt session secret.');
    }
  }

  private writeAll(credentials: Record<string, Credential>): void {
    const value = JSON.stringify(encryptPiCredentials(credentials, this.sessionSecret));
    this.db.insert(appMeta).values({ key: PI_CREDENTIALS_META_KEY, value }).onConflictDoUpdate({
      target: appMeta.key,
      set: { value },
    }).run();
  }

  private async serialize<T>(operation: () => Promise<T>): Promise<T> {
    const previous = this.writes;
    let release!: () => void;
    this.writes = new Promise<void>((resolve) => { release = resolve; });
    await previous;
    try {
      return await operation();
    } finally {
      release();
    }
  }

  async read(providerId: string, options?: { signal?: AbortSignal }): Promise<Credential | undefined> {
    options?.signal?.throwIfAborted();
    await delay(0, undefined, { signal: options?.signal });
    return this.readAll()[providerId];
  }

  async list(options?: { signal?: AbortSignal }): Promise<readonly { providerId: string; type: Credential['type'] }[]> {
    await delay(0, undefined, { signal: options?.signal });
    return Object.entries(this.readAll()).map(([providerId, credential]) => ({ providerId, type: credential.type }));
  }

  modify(providerId: string, fn: (current: Credential | undefined) => Promise<Credential | undefined>, options?: { signal?: AbortSignal }): Promise<Credential | undefined> {
    return this.serialize(async () => {
      await delay(0, undefined, { signal: options?.signal });
      const credentials = this.readAll();
      const next = await fn(credentials[providerId]);
      options?.signal?.throwIfAborted();
      if (next) credentials[providerId] = next;
      this.writeAll(credentials);
      return next ?? credentials[providerId];
    });
  }

  delete(providerId: string, options?: { signal?: AbortSignal }): Promise<void> {
    return this.serialize(async () => {
      await delay(0, undefined, { signal: options?.signal });
      const credentials = this.readAll();
      delete credentials[providerId];
      this.writeAll(credentials);
    });
  }
}

interface ActivePiRun {
  info: ActiveRunInfo;
  abort: () => Promise<void>;
  settled: Promise<void>;
  canceled: boolean;
}

interface PiModelSelection {
  providerId: string;
  modelId: string;
}

export function parsePiModelSelection(value: string | null | undefined): PiModelSelection | null {
  const input = (value ?? '').trim();
  if (!input) return null;
  const separator = input.indexOf('/');
  if (separator <= 0 || separator === input.length - 1) return null;
  return { providerId: input.slice(0, separator), modelId: input.slice(separator + 1) };
}

export function buildPiModelId(selection: PiModelSelection): string {
  return `${selection.providerId}/${selection.modelId}`;
}

export function piSessionFilePath(sessionDir: string, roomId: string, botId: string, freshRunId?: string): string {
  const key = Buffer.from(`${roomId}:${botId}${freshRunId ? `:${freshRunId}` : ''}`).toString('base64url');
  return path.join(sessionDir, `${key}.jsonl`);
}

export function mapPiUsage(message: unknown): TokenUsage | null {
  if (!message || typeof message !== 'object') return null;
  const usage = (message as { usage?: Record<string, unknown> }).usage;
  if (!usage) return null;
  const number = (key: string) => {
    const value = usage[key];
    return typeof value === 'number' && Number.isFinite(value) ? value : 0;
  };
  const inputTokens = number('input');
  const outputTokens = number('output');
  const cacheReadTokens = number('cacheRead');
  const totalTokens = number('totalTokens') || inputTokens + outputTokens + cacheReadTokens + number('cacheWrite');
  return {
    inputTokens,
    outputTokens,
    thinkingTokens: number('reasoning'),
    cacheReadTokens,
    totalTokens,
  };
}

function eventText(event: unknown): string {
  if (!event || typeof event !== 'object') return '';
  const delta = (event as { delta?: unknown }).delta;
  if (typeof delta === 'string') return delta;
  const content = (event as { content?: unknown }).content;
  return typeof content === 'string' ? content : '';
}

function toolResultText(result: unknown): string | undefined {
  if (typeof result === 'string') return result.slice(0, 4_000);
  if (!result || typeof result !== 'object') return undefined;
  const value = result as Record<string, unknown>;
  if (Array.isArray(value.content)) {
    const text = value.content
      .filter((block): block is { type: 'text'; text: string } => Boolean(block) && typeof block === 'object' && (block as { type?: unknown }).type === 'text' && typeof (block as { text?: unknown }).text === 'string')
      .map((block) => block.text)
      .join('\n');
    if (text) return text.slice(0, 4_000);
  }
  if (typeof value.error === 'string') return value.error.slice(0, 4_000);
  return undefined;
}

export function mapPiToolEvent(event: unknown): { name: string; state: 'running' | 'done' | 'error'; parameters?: Record<string, unknown>; output?: string; error?: { message: string }; durationSeconds?: number } | null {
  if (!event || typeof event !== 'object') return null;
  const outer = event as Record<string, unknown>;
  const nested = outer.type === 'message_update' && outer.assistantMessageEvent && typeof outer.assistantMessageEvent === 'object'
    ? outer.assistantMessageEvent as Record<string, unknown>
    : outer;
  const value = nested;
  if (value.type !== 'tool_execution_start' && value.type !== 'tool_execution_end' && value.type !== 'tool_execution_update') return null;
  const name = typeof value.toolName === 'string' ? value.toolName : typeof value.name === 'string' ? value.name : 'tool';
  const isError = value.type === 'tool_execution_end' && value.isError === true;
  const state = value.type === 'tool_execution_end' ? isError ? 'error' : 'done' : 'running';
  const args = value.args;
  const result = value.type === 'tool_execution_update' ? value.partialResult : value.result;
  const durationMs = value.durationMs;
  const errorText = isError ? toolResultText(result) ?? (typeof value.error === 'string' ? value.error : 'Tool execution failed') : undefined;
  return {
    name,
    state,
    parameters: args && typeof args === 'object' ? args as Record<string, unknown> : undefined,
    output: result === undefined ? undefined : toolResultText(result),
    error: isError ? { message: errorText!.slice(0, 4_000) } : undefined,
    durationSeconds: typeof durationMs === 'number' && Number.isFinite(durationMs) ? durationMs / 1000 : undefined,
  };
}

function assistantText(content: unknown): string {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content
    .filter((item): item is { type: 'text'; text: string } => Boolean(item) && typeof item === 'object' && (item as { type?: unknown }).type === 'text' && typeof (item as { text?: unknown }).text === 'string')
    .map((item) => item.text)
    .join('');
}

export class PiRunner implements AgentRunner {
  private readonly agentDir: string;
  private readonly sessionDir: string;
  private readonly db: TaktDb;
  private readonly sessionSecret: string;
  private readonly apiUrl: string;
  private readonly internalToken: string;
  private readonly activeRuns = new Map<string, ActivePiRun>();
  private readonly modelCache = new PiModelDiscoveryCache();

  async listProviders(): Promise<Array<{ id: string; name: string; authMethods: Array<{ type: 'api_key' | 'oauth'; label: string; subscription: boolean }>; connected: boolean }>> {
    const runtime = await this.createRuntime();
    try {
      return runtime.getProviders().map((provider) => ({
        id: provider.id,
        name: provider.name,
        authMethods: [
          ...(provider.auth.apiKey?.login ? [{ type: 'api_key' as const, label: provider.auth.apiKey.name, subscription: false }] : []),
          ...(provider.auth.oauth ? [{ type: 'oauth' as const, label: provider.auth.oauth.name, subscription: Boolean(provider.auth.oauth.isSubscription) }] : []),
        ],
        connected: runtime.getProviderAuthStatus(provider.id).configured,
      }));
    } finally {
      await runtime.settleCredentialWrites();
    }
  }

  async listModels(providerId?: string, options?: { force?: boolean }): Promise<Array<{ providerId: string; id: string; name: string; contextWindow: number; reasoning: boolean; input: string[] }>> {
    const runtime = await this.createRuntime();
    const credentialStore = new EncryptedPiCredentialStore(this.db, this.sessionSecret);
    try {
      const providers = runtime.getProviders().filter((provider) =>
        (!providerId || provider.id === providerId) && runtime.getProviderAuthStatus(provider.id).configured
      );
      const result: Array<{ providerId: string; id: string; name: string; contextWindow: number; reasoning: boolean; input: string[] }> = [];
      for (const provider of providers) {
        const credential = await credentialStore.read(provider.id);
        if (!credential) continue;
        const providerModels = await this.modelCache.get(provider.id, credential, async () => {
          const available = await runtime.getAvailable(provider.id);
          return available.map((model) => ({
            providerId: model.provider,
            id: model.id,
            name: model.name,
            contextWindow: model.contextWindow,
            reasoning: Boolean(model.reasoning),
            input: [...model.input],
          }));
        }, { force: options?.force });
        result.push(...providerModels);
      }
      return result;
    } finally {
      await runtime.settleCredentialWrites();
    }
  }

  private invalidateProviderModelCache(providerId: string): void {
    this.modelCache.invalidateProvider(providerId);
  }

  async login(providerId: string, authType: 'api_key' | 'oauth', interaction: Parameters<ModelRuntime['login']>[2]): Promise<{ providerId: string; credentialType: 'api_key' | 'oauth' }> {
    const runtime = await this.createRuntime();
    try {
      const provider = runtime.getProvider(providerId);
      if (!provider) throw new Error('Unknown provider.');
      const supported = authType === 'api_key' ? Boolean(provider.auth.apiKey?.login) : Boolean(provider.auth.oauth);
      if (!supported) throw new Error('This sign-in method is not available for this provider.');
      const credential = await runtime.login(providerId, authType, interaction, {
        agentName: 'Takt',
      });
      return { providerId, credentialType: credential.type };
    } finally {
      await runtime.settleCredentialWrites();
      this.invalidateProviderModelCache(providerId);
    }
  }

  async logout(providerId: string): Promise<void> {
    const runtime = await this.createRuntime();
    try {
      await runtime.logout(providerId);
    } finally {
      await runtime.settleCredentialWrites();
      this.invalidateProviderModelCache(providerId);
    }
  }

  private createRuntime(): Promise<ModelRuntime> {
    return ModelRuntime.create({
      credentials: new EncryptedPiCredentialStore(this.db, this.sessionSecret),
      authPath: path.join(this.agentDir, 'auth.json'),
      allowModelNetwork: false,
    });
  }

  constructor(options: PiRunnerOptions) {
    this.agentDir = path.resolve(options.agentDir);
    this.sessionDir = path.resolve(options.sessionDir);
    this.db = options.db;
    this.sessionSecret = options.sessionSecret;
    this.apiUrl = options.apiUrl ?? 'http://127.0.0.1:3001';
    this.internalToken = options.internalToken ?? '';
    fs.mkdirSync(this.agentDir, { recursive: true, mode: 0o700 });
    fs.mkdirSync(this.sessionDir, { recursive: true, mode: 0o700 });
  }

  getRuntimeStatus(): { available: boolean; version: string | null } {
    return { available: true, version: null };
  }

  listActiveRuns(): ActiveRunInfo[] {
    return Array.from(this.activeRuns.values(), (run) => run.info);
  }

  cancel(runId: string): boolean {
    const run = this.activeRuns.get(runId);
    if (!run) return false;
    run.canceled = true;
    void run.abort().catch(() => {});
    return true;
  }

  async shutdown(): Promise<void> {
    const active = Array.from(this.activeRuns.values());
    for (const run of active) {
      run.canceled = true;
      void run.abort().catch(() => {});
    }
    await Promise.all(active.map((run) => run.settled));
  }

  async run(params: RunExecutionParams): Promise<RunExecutionResult> {
    const selection = params.bot.providerId && params.bot.modelId
      ? { providerId: params.bot.providerId, modelId: params.bot.modelId }
      : null;
    if (!selection) {
      return this.failure(params, 'Select a connected provider and model for this bot.');
    }

    let runtime: ModelRuntime;
    try {
      runtime = await ModelRuntime.create({
        credentials: new EncryptedPiCredentialStore(this.db, this.sessionSecret),
        authPath: path.join(this.agentDir, 'auth.json'),
        allowModelNetwork: false,
      });
    } catch (error) {
      return this.failure(params, error instanceof Error ? error.message : 'Pi model runtime could not be initialized.');
    }
    const model = runtime.getModel(selection.providerId, selection.modelId);
    if (!model) {
      return this.failure(params, `The selected model "${selection.providerId}/${selection.modelId}" is not available.`);
    }
    if (!runtime.getProviderAuthStatus(selection.providerId).configured) {
      return this.failure(params, `Connect ${selection.providerId} in Takt before using this bot model.`);
    }
    const auth = await runtime.getAuth(selection.providerId);
    if (!auth) {
      return this.failure(params, `Connect ${selection.providerId} in Takt before using this bot model.`);
    }

    const sessionFile = piSessionFilePath(
      this.sessionDir,
      params.roomId,
      params.bot.id,
      params.sessionMode === 'fresh' ? params.runId : undefined
    );
    const manager = SessionManager.open(sessionFile, this.sessionDir, params.bot.cwd);

    let toolBridge;
    let composioToolBridge: PiComposioToolBridge | null = null;
    try {
      toolBridge = await connectPiInternalTools({
        botId: params.bot.id,
        roomId: params.roomId,
        runId: params.runId,
        cwd: params.bot.cwd,
        apiUrl: this.apiUrl,
        internalToken: this.internalToken,
        extraEnv: params.extraEnv,
      });
    } catch (error) {
      return this.failure(params, error instanceof Error ? `Takt tools could not be initialized: ${error.message}` : 'Takt tools could not be initialized.');
    }

    try {
      composioToolBridge = await connectPiComposioTools({
        db: this.db,
        sessionSecret: this.sessionSecret,
        botId: params.bot.id,
      });
    } catch {
      // External integrations are optional; internal Takt tools remain available during outages.
    }

    let session;
    try {
      ({ session } = await createAgentSession({
        cwd: params.bot.cwd,
        agentDir: this.agentDir,
        modelRuntime: runtime,
        model,
        sessionManager: manager,
        customTools: [...toolBridge.tools, ...(composioToolBridge?.tools ?? [])],
        noTools: 'builtin',
      }));
    } catch (error) {
      await Promise.allSettled([toolBridge.close(), composioToolBridge?.close() ?? Promise.resolve()]);
      return this.failure(params, error instanceof Error ? error.message : 'Pi could not start a session.');
    }


    const runInfo: ActiveRunInfo = {
      runId: params.runId,
      roomId: params.roomId,
      botId: params.bot.id,
      messageId: params.messageId,
      pid: null,
      status: 'running',
      startedAt: new Date().toISOString(),
    };
    let resolveSettled!: () => void;
    const settled = new Promise<void>((resolve) => { resolveSettled = resolve; });
    const active: ActivePiRun = { info: runInfo, abort: () => session.abort(), settled, canceled: false };
    this.activeRuns.set(params.runId, active);

    let contentMd = '';
    let thoughts: string | null = null;
    let traces: ToolTraceItem[] = [];
    const segments: MessageSegment[] = [];
    let usage: TokenUsage | null = null;
    let eventIndex = 0;
    const startedAt = Date.now();

    const emit = (event: TaktSseEvent) => params.onEvent(event);
    const unsubscribe = session.subscribe((event) => {
      const raw = event as unknown as Record<string, unknown>;
      if (raw.type === 'message_update') {
        const assistantEvent = raw.assistantMessageEvent && typeof raw.assistantMessageEvent === 'object'
          ? raw.assistantMessageEvent as Record<string, unknown>
          : raw;
        const delta = assistantEvent.type === 'text_delta' ? eventText(assistantEvent) : '';
        if (delta) {
          contentMd += delta;
          const last = segments[segments.length - 1];
          if (last?.kind === 'text' && last.stepIndex === eventIndex) {
            last.contentMd += delta;
          } else {
            segments.push({ id: `text_${eventIndex}`, kind: 'text', stepIndex: eventIndex, contentMd: delta });
          }
          emit({ type: 'message.delta', runId: params.runId, roomId: params.roomId, messageId: params.messageId, stepIndex: eventIndex, delta, timestamp: new Date().toISOString() });
        }
      }
      const tool = mapPiToolEvent(raw);
      if (tool) {
        const toolCallId = typeof (raw as { toolCallId?: unknown }).toolCallId === 'string'
          ? (raw as { toolCallId: string }).toolCallId
          : typeof (raw as { id?: unknown }).id === 'string'
            ? (raw as { id: string }).id
            : `${eventIndex + 1}`;
        const traceId = `${params.runId}:${toolCallId}`;
        const existingIndex = traces.findIndex((item) => item.id === traceId);
        if (existingIndex < 0) eventIndex += 1;
        const trace: ToolTraceItem = {
          id: traceId,
          stepIndex: eventIndex,
          toolName: tool.name,
          state: tool.state,
          parameters: tool.parameters ?? {},
          output: tool.output,
          error: tool.error,
          durationSeconds: tool.durationSeconds,
          startedAt: new Date().toISOString(),
        };
        if (existingIndex >= 0) traces[existingIndex] = { ...traces[existingIndex], ...trace, startedAt: traces[existingIndex].startedAt, finishedAt: tool.state === 'running' ? undefined : new Date().toISOString() };
        else traces.push(trace);
        if (!segments.some((segment) => segment.id === `tool_${trace.id}`)) {
          segments.push({ id: `tool_${trace.id}`, kind: 'tool', traceId: trace.id });
        }
        emit({ type: tool.state === 'running' ? 'tool.start' : 'tool.end', runId: params.runId, roomId: params.roomId, messageId: params.messageId, trace, timestamp: new Date().toISOString() });
      }
      if (raw.type === 'message_update') {
        const assistantEvent = raw.assistantMessageEvent && typeof raw.assistantMessageEvent === 'object'
          ? raw.assistantMessageEvent as Record<string, unknown>
          : raw;
        if (assistantEvent.type === 'thinking_delta') {
          const delta = eventText(assistantEvent);
          thoughts = `${thoughts ?? ''}${delta}`;
          if (delta) emit({ type: 'thought.delta', runId: params.runId, roomId: params.roomId, messageId: params.messageId, delta, timestamp: new Date().toISOString() });
        }
      }
      if (raw.type === 'message_end') {
        usage = mapPiUsage(raw.message) ?? usage;
      }
    });

    try {
      const preparedAttachments = preparePiAttachments(params.bot.cwd, params.attachments);
      const prompt = preparedAttachments.promptContext
        ? `${params.prompt}\n\n[Pi attachment context]\n${preparedAttachments.promptContext}`
        : params.prompt;
      await session.prompt(prompt, {
        source: 'rpc',
        ...(preparedAttachments.images.length ? { images: preparedAttachments.images } : {}),
      });
      if (!contentMd) {
        const assistant = [...session.messages].reverse().find((message) => (message as { role?: string }).role === 'assistant') as { content?: unknown; usage?: unknown } | undefined;
        if (assistant) contentMd = assistantText(assistant.content);
        usage = mapPiUsage(assistant) ?? usage;
      }
      const elapsedSeconds = (Date.now() - startedAt) / 1000;
      const status = active.canceled ? 'canceled' : 'done';
      emit({ type: 'run.done', runId: params.runId, roomId: params.roomId, botId: params.bot.id, messageId: params.messageId, conversationId: session.sessionId, contentMd, usage, durationSeconds: elapsedSeconds, status, timestamp: new Date().toISOString() });
      return { conversationId: session.sessionId, contentMd, thoughts, traces, segments, usage, durationSeconds: elapsedSeconds, status, errorMessage: null };
    } catch (error) {
      const elapsedSeconds = (Date.now() - startedAt) / 1000;
      const status = active.canceled ? 'canceled' : 'error';
      const errorMessage = error instanceof Error ? error.message : String(error);
      if (status === 'canceled') {
        emit({ type: 'run.done', runId: params.runId, roomId: params.roomId, botId: params.bot.id, messageId: params.messageId, conversationId: session.sessionId, contentMd, usage, durationSeconds: elapsedSeconds, status, timestamp: new Date().toISOString() });
      } else {
        emit({ type: 'run.error', runId: params.runId, roomId: params.roomId, botId: params.bot.id, messageId: params.messageId, error: errorMessage, timestamp: new Date().toISOString() });
      }
      return { conversationId: session.sessionId, contentMd, thoughts, traces, segments, usage, durationSeconds: elapsedSeconds, status, errorMessage };
    } finally {
      try {
        unsubscribe();
        session.dispose();
        await Promise.allSettled([toolBridge.close(), composioToolBridge?.close() ?? Promise.resolve()]);
        if (params.sessionMode === 'fresh') {
          try {
            fs.rmSync(sessionFile, { force: true });
          } catch {
            // A fresh session is never reused; Takt messages remain the durable record.
          }
        }
        await runtime.settleCredentialWrites();
      } finally {
        this.activeRuns.delete(params.runId);
        resolveSettled();
      }
    }
  }

  private failure(params: RunExecutionParams, errorMessage: string): RunExecutionResult {
    params.onEvent({ type: 'run.error', runId: params.runId, roomId: params.roomId, botId: params.bot.id, messageId: params.messageId, error: errorMessage, timestamp: new Date().toISOString() });
    return { conversationId: null, contentMd: '', thoughts: null, traces: [], segments: [], usage: null, durationSeconds: null, status: 'error', errorMessage };
  }
}
