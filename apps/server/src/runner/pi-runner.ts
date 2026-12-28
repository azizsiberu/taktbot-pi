import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import type {
  ActiveRunInfo,
  MessageSegment,
  PiCustomDiscoverResponse,
  PiModelOption,
  PiProviderOption,
  TaktSseEvent,
  TokenUsage,
  ToolTraceItem,
} from '@takt/shared';
import {
  createAgentSession,
  DefaultResourceLoader,
  ModelRuntime,
  SessionManager,
  SettingsManager,
} from '@earendil-works/pi-coding-agent';
import type { Credential, CredentialStore } from '@earendil-works/pi-ai';
import type { TaktDb } from '../db/index.js';
import { appMeta } from '../db/schema.js';
import { eq } from 'drizzle-orm';
import type { AgentRunner, ProviderQuotaResult, RunExecutionParams, RunExecutionResult } from './runner.js';
import { connectPiInternalTools } from './pi-internal-tools.js';
import { connectPiComposioTools, type PiComposioToolBridge } from './pi-composio-tools.js';
import { connectPiCustomMcpTools, type PiCustomMcpBridge } from './pi-mcp-tools.js';
import { preparePiAttachments } from './pi-attachments.js';
import { PiModelDiscoveryCache } from './pi-model-cache.js';
import { createPiBuiltinTools, createPiPermissionExtension } from './pi-builtin-tools.js';
import {
  deleteStoredCustomPiEndpoint,
  discoverCustomPiModels,
  getStoredCustomPiEndpoint,
  listStoredCustomPiEndpoints,
  registerCustomPiProviders,
  toPublicCustomModel,
  upsertCustomPiEndpoint,
} from '../services/pi-custom-providers.js';
import {
  fetchProviderQuotas,
  SUPPORTED_OAUTH_QUOTA_PROVIDERS,
  type StoredOAuthQuotaCredential,
} from '../services/pi-provider-quotas.js';

interface PiRunnerOptions {
  agentDir: string;
  sessionDir: string;
  db: TaktDb;
  sessionSecret: string;
  apiUrl?: string;
  internalToken?: string;
  /** Test seam for deterministic provider/session integration tests. */
  runtimeFactory?: () => Promise<ModelRuntime>;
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

export interface PiSessionRecoveryResult {
  status: 'ok' | 'missing' | 'repaired' | 'quarantined';
  backupPath?: string;
}

function backupPiSessionFile(sessionFile: string): string {
  const backupPath = `${sessionFile}.corrupt-${Date.now()}-${crypto.randomBytes(3).toString('hex')}`;
  fs.renameSync(sessionFile, backupPath);
  return backupPath;
}

/**
 * Validates a Pi session file before opening it. Corrupt headers are quarantined
 * and corrupt lines are removed from a backed-up copy so a damaged session never
 * crashes a bot run or leaks corrupted entries into the resumed transcript.
 */
export function preparePiSessionFile(sessionFile: string): PiSessionRecoveryResult {
  if (!fs.existsSync(sessionFile)) return { status: 'missing' };
  let content: string;
  try {
    content = fs.readFileSync(sessionFile, 'utf8');
  } catch {
    const backupPath = backupPiSessionFile(sessionFile);
    return { status: 'quarantined', backupPath };
  }
  const lines = content.split(/\r?\n/).filter((line) => line.trim().length > 0);
  if (lines.length === 0) {
    fs.rmSync(sessionFile, { force: true });
    return { status: 'missing' };
  }
  let malformed = false;
  const parsed: Array<Record<string, unknown>> = [];
  for (const line of lines) {
    try {
      const value: unknown = JSON.parse(line);
      if (!value || typeof value !== 'object' || Array.isArray(value) || typeof (value as { type?: unknown }).type !== 'string') {
        malformed = true;
        continue;
      }
      parsed.push(value as Record<string, unknown>);
    } catch {
      malformed = true;
    }
  }
  const header = parsed[0];
  const hasValidHeader = Boolean(header && header.type === 'session' && typeof header.id === 'string');
  if (!hasValidHeader) {
    let backupPath = `${sessionFile}.corrupt-${Date.now()}-${crypto.randomBytes(3).toString('hex')}`;
    try {
      backupPath = backupPiSessionFile(sessionFile);
    } catch {
      fs.rmSync(sessionFile, { force: true });
    }
    return { status: 'quarantined', backupPath };
  }
  if (!malformed && parsed.length === lines.length) {
    return { status: 'ok' };
  }
  const backupPath = `${sessionFile}.corrupt-${Date.now()}-${crypto.randomBytes(3).toString('hex')}`;
  fs.copyFileSync(sessionFile, backupPath);
  fs.writeFileSync(sessionFile, `${parsed.map((entry) => JSON.stringify(entry)).join('\n')}\n`, 'utf8');
  return { status: 'repaired', backupPath };
}

export function getRecordedPiSessionModel(
  manager: Pick<SessionManager, 'getBranch'>
): PiModelSelection | null {
  let recorded: PiModelSelection | null = null;
  for (const entry of manager.getBranch()) {
    const value = entry as unknown as Record<string, unknown>;
    if (value.type === 'model_change' && typeof value.provider === 'string' && typeof value.modelId === 'string') {
      recorded = { providerId: value.provider, modelId: value.modelId };
    } else if (value.type === 'message') {
      const message = value.message as Record<string, unknown> | undefined;
      if (message?.role === 'assistant' && typeof message.provider === 'string' && typeof message.model === 'string') {
        recorded = { providerId: message.provider, modelId: message.model };
      }
    }
  }
  return recorded;
}

/**
 * Records a model change on an existing Pi session branch so model switches
 * mid-thread stay explicit and safe to resume.
 */
export function recordPiModelChangeIfNeeded(
  manager: Pick<SessionManager, 'getBranch' | 'appendModelChange'>,
  selection: PiModelSelection
): boolean {
  const branch = manager.getBranch();
  if (branch.length === 0) return false;
  const recorded = getRecordedPiSessionModel(manager);
  if (recorded && recorded.providerId === selection.providerId && recorded.modelId === selection.modelId) {
    return false;
  }
  manager.appendModelChange(selection.providerId, selection.modelId);
  return true;
}

export function redactPiSecrets(input: string): string {
  return input
    .replace(/\b(?:sk|pk|rk)-[A-Za-z0-9_-]{12,}\b/g, '[REDACTED]')
    .replace(/\bAIza[0-9A-Za-z_-]{20,}\b/g, '[REDACTED]')
    .replace(/\b(?:ghp|gho|ghu|ghs|github_pat)_[A-Za-z0-9_]{20,}\b/g, '[REDACTED]')
    .replace(/\bBearer\s+[A-Za-z0-9._~+/=-]{12,}\b/gi, 'Bearer [REDACTED]')
    .replace(/\b(xox[baprs]-[A-Za-z0-9-]{10,})\b/g, '[REDACTED]')
    .replace(/([?&](?:api_key|key|token|access_token)=)[^&\s]+/gi, '$1[REDACTED]');
}

const QUOTA_OR_BILLING_ERROR_PATTERN =
  /insufficient_quota|quota\s*exceeded|quota_exceeded|exceeded your current quota|usage[\s_-]*limit|monthly usage limit|allowance reached|GoUsageLimitError|FreeUsageLimitError|out of budget|available balance|insufficient[\s_-]*balance|credit balance|insufficient[\s_-]*credits?|credits? exhausted|no credits|out of credits|payment required|(?<![a-z0-9])402(?![a-z0-9])|billing|subscription_sharing_usage_limit_exceeded|usage cap|quota limit|plan limit|hit your [^\n.!?]{0,30}limit|reached (?:your |today's |monthly )[^\n.!?]{0,30}(?:limit|allowance|quota)/i;

const RATE_LIMIT_ERROR_PATTERN =
  /(?<![a-z0-9])429(?![a-z0-9])|rate[\s._-]*limit|too many requests|resource[\s._-]*exhausted|throttl(?:ed|ing)|requests per minute|tokens per minute|retry[\s-]*after|rate increased too quickly/i;

const AUTH_ERROR_PATTERN =
  /(?<![a-z0-9])(?:401|403)(?![a-z0-9])|unauthorized|invalid[\s_-]*api[\s_-]*key|api key not valid|authentication[\s_-]*(?:error|failed)|token expired|expired token|invalid_grant|refresh_token|not authenticated|permission[\s_-]*denied|invalid credentials|account deactivated/i;

const CONTEXT_LIMIT_ERROR_PATTERN =
  /context_length_exceeded|maximum context length|context window|prompt is too long|input is too long|too many tokens|exceeds the model'?s maximum|token count exceeds|request too large/i;

const OVERLOADED_ERROR_PATTERN =
  /(?<![a-z0-9])(?:502|503|504|529)(?![a-z0-9])|overloaded|at capacity|high demand|temporarily unavailable|service unavailable/i;

const FORMATTED_PI_ERROR_PREFIX =
  /^(?:Token\/quota limit reached|Rate limit or token quota reached|Authentication failed or token expired|Context window limit exceeded|Provider .+ is temporarily overloaded|Output token limit reached|No response received from|Provider error \()/;

function extractProviderErrorDetail(rawError: string): string {
  const safe = redactPiSecrets(rawError).replace(/\s+/g, ' ').trim();
  if (!safe) return '';

  // Many providers return "<status> {\"error\":{\"message\":\"...\"}}" or raw JSON payloads.
  const jsonStart = safe.indexOf('{');
  if (jsonStart >= 0) {
    const prefix = safe.slice(0, jsonStart).trim();
    const candidate = safe.slice(jsonStart);
    try {
      const parsed = JSON.parse(candidate) as Record<string, unknown>;
      const nestedError =
        parsed.error && typeof parsed.error === 'object'
          ? (parsed.error as Record<string, unknown>)
          : null;
      const extracted =
        (typeof nestedError?.message === 'string' && nestedError.message.trim()) ||
        (typeof parsed.message === 'string' && parsed.message.trim()) ||
        (typeof parsed.detail === 'string' && parsed.detail.trim()) ||
        (typeof parsed.error === 'string' && parsed.error.trim()) ||
        '';
      if (extracted) {
        const cleanExtracted = redactPiSecrets(extracted).replace(/\s+/g, ' ').trim();
        const combined = prefix ? `${prefix} ${cleanExtracted}` : cleanExtracted;
        return combined.length > 420 ? `${combined.slice(0, 417)}...` : combined;
      }
    } catch {
      // Fall through to trimmed raw string if JSON is incomplete or mixed with prose.
    }
  }

  return safe.length > 420 ? `${safe.slice(0, 417)}...` : safe;
}

/**
 * Formats raw provider errors into clear, actionable messages for chat while
 * redacting any sensitive tokens or credentials.
 */
export function formatPiProviderError(rawError: string, selection: PiModelSelection): string {
  const modelLabel = buildPiModelId(selection);
  const safeRaw = redactPiSecrets(rawError).trim();
  if (!safeRaw) {
    return `Provider error (${modelLabel}): The model stopped unexpectedly without returning an error detail.`;
  }
  if (FORMATTED_PI_ERROR_PREFIX.test(safeRaw)) {
    return safeRaw;
  }

  const detail = extractProviderErrorDetail(safeRaw);
  const combinedForMatch = `${safeRaw} ${detail}`;

  if (QUOTA_OR_BILLING_ERROR_PATTERN.test(combinedForMatch)) {
    return `Token/quota limit reached for ${modelLabel}. Check Usage & Quotas or switch this bot to another connected provider/model.\nDetails: ${detail}`;
  }
  if (RATE_LIMIT_ERROR_PATTERN.test(combinedForMatch)) {
    return `Rate limit or token quota reached for ${modelLabel}. Wait for the limit window to reset, check Usage & Quotas, or switch to another connected provider/model.\nDetails: ${detail}`;
  }
  if (AUTH_ERROR_PATTERN.test(combinedForMatch)) {
    return `Authentication failed or token expired for ${modelLabel}. Reconnect this provider in Provider Connections.\nDetails: ${detail}`;
  }
  if (CONTEXT_LIMIT_ERROR_PATTERN.test(combinedForMatch)) {
    return `Context window limit exceeded for ${modelLabel}. Start a new thread or clear chat history to continue.\nDetails: ${detail}`;
  }
  if (OVERLOADED_ERROR_PATTERN.test(combinedForMatch)) {
    return `Provider ${modelLabel} is temporarily overloaded or unavailable. Retry in a moment or switch to another model.\nDetails: ${detail}`;
  }
  return `Provider error (${modelLabel}): ${detail}`;
}

export function parsePiTimeoutMs(value: string | undefined): number | null {
  const raw = (value ?? '').trim().toLowerCase();
  if (!raw || raw === '0' || raw === '0s' || raw === '0ms') return null;
  const match = /^(\d+(?:\.\d+)?)(ms|s|m|h)?$/.exec(raw);
  if (!match) return null;
  const amount = Number(match[1]);
  if (!Number.isFinite(amount) || amount <= 0) return null;
  const unit = match[2] ?? 's';
  if (unit === 'ms') return Math.round(amount);
  if (unit === 's') return Math.round(amount * 1000);
  if (unit === 'm') return Math.round(amount * 60_000);
  if (unit === 'h') return Math.round(amount * 3_600_000);
  return null;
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
  private quotaCache: { fetchedAt: number; result: ProviderQuotaResult } | null = null;
  private readonly runtimeFactory?: () => Promise<ModelRuntime>;

  async listProviders(): Promise<PiProviderOption[]> {
    const runtime = await this.createRuntime();
    try {
      const customEndpoints = new Map(
        listStoredCustomPiEndpoints(this.db, this.sessionSecret).map((endpoint) => [endpoint.id, endpoint])
      );
      return runtime.getProviders().map((provider) => {
        const custom = customEndpoints.get(provider.id);
        return {
          id: provider.id,
          name: provider.name,
          authMethods: [
            ...(provider.auth.apiKey?.login ? [{ type: 'api_key' as const, label: provider.auth.apiKey.name, subscription: false }] : []),
            ...(provider.auth.oauth ? [{ type: 'oauth' as const, label: provider.auth.oauth.name, subscription: Boolean(provider.auth.oauth.isSubscription) }] : []),
          ],
          connected: runtime.getProviderAuthStatus(provider.id).configured,
          ...(custom ? {
            custom: true,
            baseUrl: custom.baseUrl,
            apiType: custom.apiType,
            models: custom.models.map((model) => model.id),
            modelOptions: custom.models.map((model) => toPublicCustomModel(model)),
          } : {}),
        };
      });
    } finally {
      await runtime.settleCredentialWrites();
    }
  }

  async listModels(providerId?: string, options?: { force?: boolean }): Promise<PiModelOption[]> {
    const runtime = await this.createRuntime();
    const credentialStore = new EncryptedPiCredentialStore(this.db, this.sessionSecret);
    try {
      const customEndpoints = new Map(
        listStoredCustomPiEndpoints(this.db, this.sessionSecret).map((endpoint) => [endpoint.id, endpoint])
      );
      const providers = runtime.getProviders().filter((provider) =>
        (!providerId || provider.id === providerId) && runtime.getProviderAuthStatus(provider.id).configured
      );
      const result: PiModelOption[] = [];
      for (const provider of providers) {
        const credential = await credentialStore.read(provider.id);
        if (!credential) continue;
        const custom = customEndpoints.get(provider.id);
        const customModelsById = custom
          ? new Map(custom.models.map((model) => [model.id, model]))
          : undefined;
        const providerModels = await this.modelCache.get(provider.id, credential, async () => {
          const available = await runtime.getAvailable(provider.id);
          return available.map((model) => {
            const storedCustom = customModelsById?.get(model.id);
            return {
              providerId: model.provider,
              providerName: provider.name,
              id: model.id,
              name: model.name,
              contextWindow: storedCustom?.contextWindow ?? model.contextWindow,
              reasoning: storedCustom ? Boolean(storedCustom.reasoning) : Boolean(model.reasoning),
              input: storedCustom ? [...storedCustom.input] : [...model.input],
            };
          });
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

  async discoverCustomEndpoint(input: unknown): Promise<PiCustomDiscoverResponse> {
    const credentials = new EncryptedPiCredentialStore(this.db, this.sessionSecret);
    return discoverCustomPiModels({ input, credentials });
  }

  async saveCustomEndpoint(input: unknown, providerId?: string): Promise<PiProviderOption> {
    const credentials = new EncryptedPiCredentialStore(this.db, this.sessionSecret);
    const saved = await upsertCustomPiEndpoint({
      db: this.db,
      sessionSecret: this.sessionSecret,
      credentials,
      input,
      providerId,
    });
    this.invalidateProviderModelCache(saved.id);
    return {
      id: saved.id,
      name: saved.name,
      authMethods: [{ type: 'api_key', label: `${saved.name} API key`, subscription: false }],
      connected: true,
      custom: true,
      baseUrl: saved.baseUrl,
      apiType: saved.apiType,
      models: saved.models.map((model) => model.id),
      modelOptions: saved.models.map((model) => toPublicCustomModel(model)),
    };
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
      this.quotaCache = null;
    }
  }

  async logout(providerId: string): Promise<void> {
    const custom = getStoredCustomPiEndpoint(this.db, this.sessionSecret, providerId);
    const runtime = await this.createRuntime();
    const credentialStore = new EncryptedPiCredentialStore(this.db, this.sessionSecret);
    try {
      if (runtime.getProvider(providerId)) {
        await runtime.logout(providerId);
      } else if (!custom) {
        throw new Error('Unknown provider.');
      }
    } catch (error) {
      if (!custom) throw error;
    } finally {
      if (custom) {
        await credentialStore.delete(providerId);
        deleteStoredCustomPiEndpoint(this.db, this.sessionSecret, providerId);
      }
      await runtime.settleCredentialWrites();
      this.invalidateProviderModelCache(providerId);
      this.quotaCache = null;
    }
  }

  private async createRuntime(): Promise<ModelRuntime> {
    const runtime = this.runtimeFactory
      ? await this.runtimeFactory()
      : await ModelRuntime.create({
        credentials: new EncryptedPiCredentialStore(this.db, this.sessionSecret),
        authPath: path.join(this.agentDir, 'auth.json'),
        modelsPath: null,
        allowModelNetwork: false,
      });
    const customEndpoints = listStoredCustomPiEndpoints(this.db, this.sessionSecret);
    if (customEndpoints.length > 0) registerCustomPiProviders(runtime, customEndpoints);
    return runtime;
  }

  constructor(options: PiRunnerOptions) {
    this.agentDir = path.resolve(options.agentDir);
    this.sessionDir = path.resolve(options.sessionDir);
    this.db = options.db;
    this.sessionSecret = options.sessionSecret;
    this.apiUrl = options.apiUrl ?? 'http://127.0.0.1:3001';
    this.internalToken = options.internalToken ?? '';
    this.runtimeFactory = options.runtimeFactory;
    fs.mkdirSync(this.agentDir, { recursive: true, mode: 0o700 });
    fs.mkdirSync(this.sessionDir, { recursive: true, mode: 0o700 });
  }

  async getRuntimeStatus(): Promise<{ available: boolean; version: string | null; providers: Array<{ id: string; name: string; connected: boolean }> }> {
    try {
      const runtime = await this.createRuntime();
      try {
        const providers = runtime.getProviders().map((provider) => ({
          id: provider.id,
          name: provider.name,
          connected: runtime.getProviderAuthStatus(provider.id).configured,
        }));
        return { available: true, version: null, providers };
      } finally {
        await runtime.settleCredentialWrites();
      }
    } catch {
      return { available: false, version: null, providers: [] };
    }
  }

  async getProviderQuotas(options?: { force?: boolean }): Promise<ProviderQuotaResult> {
    const QUOTA_CACHE_TTL_MS = 60_000;
    if (!options?.force && this.quotaCache && Date.now() - this.quotaCache.fetchedAt < QUOTA_CACHE_TTL_MS) {
      return this.quotaCache.result;
    }

    const credentialStore = new EncryptedPiCredentialStore(this.db, this.sessionSecret);
    const storedList = await credentialStore.list();
    const candidateIds = storedList
      .filter((entry) => entry.type === 'oauth' && SUPPORTED_OAUTH_QUOTA_PROVIDERS.has(entry.providerId))
      .map((entry) => entry.providerId);

    if (candidateIds.length === 0) {
      const empty: ProviderQuotaResult = { accountUsageAvailable: false, quotas: [], remainingCredits: null };
      this.quotaCache = { fetchedAt: Date.now(), result: empty };
      return empty;
    }

    const runtime = await this.createRuntime();
    const resolvedCreds: StoredOAuthQuotaCredential[] = [];
    try {
      for (const providerId of candidateIds) {
        // Trigger automatic OAuth token refresh if expired before reading stored token details.
        await runtime.getAuth(providerId).catch(() => undefined);
        const cred = await credentialStore.read(providerId);
        if (!cred || cred.type !== 'oauth') continue;
        const extra = cred as unknown as { accountId?: unknown; enterpriseUrl?: unknown };
        resolvedCreds.push({
          providerId,
          access: cred.access,
          refresh: cred.refresh,
          accountId: typeof extra.accountId === 'string' ? extra.accountId : undefined,
          enterpriseUrl: typeof extra.enterpriseUrl === 'string' ? extra.enterpriseUrl : undefined,
        });
      }
    } finally {
      await runtime.settleCredentialWrites();
    }

    const result = await fetchProviderQuotas(resolvedCreds);
    this.quotaCache = { fetchedAt: Date.now(), result };
    return result;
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
    const startedAt = Date.now();
    const controller = new AbortController();
    let abortSession: (() => Promise<void>) | null = null;
    let resolveSettled!: () => void;
    const settled = new Promise<void>((resolve) => { resolveSettled = resolve; });
    const runInfo: ActiveRunInfo = {
      runId: params.runId,
      roomId: params.roomId,
      botId: params.bot.id,
      messageId: params.messageId,
      pid: null,
      status: 'running',
      startedAt: new Date().toISOString(),
    };
    const active: ActivePiRun = {
      info: runInfo,
      abort: async () => {
        controller.abort();
        if (abortSession) await abortSession().catch(() => {});
      },
      settled,
      canceled: false,
    };
    this.activeRuns.set(params.runId, active);

    let runtime: ModelRuntime | null = null;
    let toolBridge: Awaited<ReturnType<typeof connectPiInternalTools>> | null = null;
    let composioToolBridge: PiComposioToolBridge | null = null;
    let customMcpBridge: PiCustomMcpBridge | null = null;
    let session: Awaited<ReturnType<typeof createAgentSession>>['session'] | null = null;
    let unsubscribe: (() => void) | null = null;
    const sessionFile = piSessionFilePath(
      this.sessionDir,
      params.roomId,
      params.bot.id,
      params.sessionMode === 'fresh' ? params.runId : undefined
    );

    try {
      const selection = params.bot.providerId && params.bot.modelId
        ? { providerId: params.bot.providerId, modelId: params.bot.modelId }
        : null;
      if (!selection) {
        return this.failure(params, 'Select a connected provider and model for this bot.');
      }

      try {
        runtime = await this.createRuntime();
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
      let auth: Awaited<ReturnType<ModelRuntime['getAuth']>>;
      try {
        auth = await runtime.getAuth(selection.providerId);
      } catch (error) {
        return this.failure(
          params,
          formatPiProviderError(
            error instanceof Error ? error.message : String(error),
            selection
          )
        );
      }
      if (!auth) {
        return this.failure(params, `Connect ${selection.providerId} in Takt before using this bot model.`);
      }

      const workspaceCwd = path.resolve(params.bot.cwd);
      fs.mkdirSync(workspaceCwd, { recursive: true });
      if (params.sessionMode === 'fresh') {
        fs.rmSync(sessionFile, { force: true });
      }
      const recovery = preparePiSessionFile(sessionFile);
      if (recovery.status === 'repaired' || recovery.status === 'quarantined') {
        console.warn(`[takt][pi] Recovered a corrupt Pi session file for room ${params.roomId} (${recovery.status}).`);
      }
      const manager = SessionManager.open(sessionFile, this.sessionDir, workspaceCwd);

      try {
        toolBridge = await connectPiInternalTools({
          botId: params.bot.id,
          roomId: params.roomId,
          runId: params.runId,
          cwd: workspaceCwd,
          apiUrl: this.apiUrl,
          internalToken: this.internalToken,
          extraEnv: params.extraEnv,
          signal: controller.signal,
        });
      } catch (error) {
        if (controller.signal.aborted || active.canceled) {
          return this.canceledResult(params, startedAt, null);
        }
        return this.failure(params, error instanceof Error ? `Takt tools could not be initialized: ${error.message}` : 'Takt tools could not be initialized.');
      }

      try {
        composioToolBridge = await connectPiComposioTools({
          db: this.db,
          sessionSecret: this.sessionSecret,
          botId: params.bot.id,
          signal: controller.signal,
        });
      } catch {
        // External integrations are optional; internal Takt tools remain available during outages.
      }

      try {
        customMcpBridge = await connectPiCustomMcpTools({
          db: this.db,
          sessionSecret: this.sessionSecret,
          botId: params.bot.id,
          cwd: workspaceCwd,
          extraEnv: params.extraEnv,
          signal: controller.signal,
        });
      } catch {
        // External MCP servers are optional; internal Takt tools remain available during outages.
      }

      if (controller.signal.aborted || active.canceled) {
        return this.canceledResult(params, startedAt, null);
      }

      const builtinTools = createPiBuiltinTools({
        cwd: workspaceCwd,
        permissionMode: params.bot.permissionMode,
        extraEnv: params.extraEnv,
      });
      const customTools = [
        ...builtinTools,
        ...toolBridge.tools,
        ...(composioToolBridge?.tools ?? []),
        ...(customMcpBridge?.tools ?? []),
      ];
      const activeToolNames = [...new Set(customTools.map((tool) => tool.name))];
      const settingsManager = SettingsManager.create(workspaceCwd, this.agentDir);
      const resourceLoader = new DefaultResourceLoader({
        cwd: workspaceCwd,
        agentDir: this.agentDir,
        settingsManager,
        noExtensions: true,
        extensionFactories: [
          {
            name: 'takt-workspace-policy',
            hidden: true,
            factory: createPiPermissionExtension({
              cwd: workspaceCwd,
              permissionMode: params.bot.permissionMode,
            }),
          },
        ],
      });
      await resourceLoader.reload();

      try {
        ({ session } = await createAgentSession({
          cwd: workspaceCwd,
          agentDir: this.agentDir,
          modelRuntime: runtime,
          model,
          settingsManager,
          resourceLoader,
          sessionManager: manager,
          customTools,
          tools: activeToolNames,
        }));
      } catch (error) {
        return this.failure(params, error instanceof Error ? error.message : 'Pi could not start a session.');
      }
      recordPiModelChangeIfNeeded(manager, selection);
      abortSession = () => session ? session.abort() : Promise.resolve();

      let contentMd = '';
      let thoughts: string | null = null;
      const traces: ToolTraceItem[] = [];
      const segments: MessageSegment[] = [];
      let usage: TokenUsage | null = null;
      let eventIndex = 0;
      let providerError: string | null = null;
      let lastStopReason: string | null = null;
      let timedOut = false;

      const emit = (event: TaktSseEvent) => params.onEvent(event);
      emit({
        type: 'run.init',
        runId: params.runId,
        roomId: params.roomId,
        botId: params.bot.id,
        messageId: params.messageId,
        conversationId: session.sessionId,
        pid: null,
        timestamp: new Date().toISOString(),
      });
      const appendThoughtLine = (line: string) => {
        const delta = thoughts ? `\n${line}` : line;
        thoughts = `${thoughts ?? ''}${delta}`;
        emit({ type: 'thought.delta', runId: params.runId, roomId: params.roomId, messageId: params.messageId, delta, timestamp: new Date().toISOString() });
      };

      unsubscribe = session.subscribe((event) => {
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
          if (assistantEvent.type === 'thinking_delta') {
            const thoughtDelta = eventText(assistantEvent);
            thoughts = `${thoughts ?? ''}${thoughtDelta}`;
            if (thoughtDelta) emit({ type: 'thought.delta', runId: params.runId, roomId: params.roomId, messageId: params.messageId, delta: thoughtDelta, timestamp: new Date().toISOString() });
          }
          if (assistantEvent.type === 'error' && assistantEvent.reason !== 'aborted') {
            const nested = assistantEvent.error && typeof assistantEvent.error === 'object'
              ? assistantEvent.error as Record<string, unknown>
              : null;
            const extracted =
              (typeof nested?.errorMessage === 'string' && nested.errorMessage.trim()) ||
              (typeof assistantEvent.errorMessage === 'string' && assistantEvent.errorMessage.trim()) ||
              (typeof assistantEvent.error === 'string' && assistantEvent.error.trim()) ||
              '';
            providerError = extracted || providerError || 'The model provider returned an error.';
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
            error: tool.error ? { ...tool.error, message: redactPiSecrets(tool.error.message) } : undefined,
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
        if (raw.type === 'message_end') {
          usage = mapPiUsage(raw.message) ?? usage;
          const msg = raw.message && typeof raw.message === 'object'
            ? raw.message as { role?: unknown; stopReason?: unknown; errorMessage?: unknown }
            : null;
          if (msg?.role === 'assistant') {
            if (typeof msg.stopReason === 'string') lastStopReason = msg.stopReason;
            if (msg.stopReason === 'error') {
              providerError =
                (typeof msg.errorMessage === 'string' && msg.errorMessage.trim()) ||
                providerError ||
                'The model provider stopped with an error.';
            } else if (msg.stopReason !== 'aborted') {
              providerError = null;
            }
          }
        }
        if (raw.type === 'auto_retry_start') {
          const rawErr = typeof raw.errorMessage === 'string' ? raw.errorMessage.trim() : '';
          if (rawErr) providerError = rawErr;
          const attempt = typeof raw.attempt === 'number' ? raw.attempt : 1;
          const maxAttempts = typeof raw.maxAttempts === 'number' ? raw.maxAttempts : 3;
          const delaySec = typeof raw.delayMs === 'number' && Number.isFinite(raw.delayMs)
            ? Math.max(1, Math.round(raw.delayMs / 1000))
            : null;
          const detail = rawErr ? extractProviderErrorDetail(rawErr) : '';
          appendThoughtLine(
            `Provider rate limit or temporary error — retrying (attempt ${attempt}/${maxAttempts}${delaySec ? ` in ${delaySec}s` : ''})${detail ? `: ${detail}` : ''}`
          );
        }
        if (raw.type === 'auto_retry_end') {
          if (raw.success === true) {
            providerError = null;
          } else if (raw.success === false) {
            const finalErr = typeof raw.finalError === 'string' ? raw.finalError.trim() : '';
            if (finalErr && finalErr !== 'Retry cancelled') {
              providerError = finalErr;
            }
          }
        }
        if (raw.type === 'compaction_end') {
          if (raw.aborted !== true && raw.willRetry !== true && typeof raw.errorMessage === 'string' && raw.errorMessage.trim()) {
            providerError = providerError ?? raw.errorMessage.trim();
          }
        }
      });

      const timeoutMs = parsePiTimeoutMs(params.printTimeout);
      let timeoutTimer: NodeJS.Timeout | null = null;
      let abortGraceTimer: NodeJS.Timeout | null = null;
      let abortListener: (() => void) | undefined;
      try {
        if (controller.signal.aborted || active.canceled) {
          return this.canceledResult(params, startedAt, session.sessionId);
        }
        const preparedAttachments = preparePiAttachments(workspaceCwd, params.attachments);
        const prompt = preparedAttachments.promptContext
          ? `${params.prompt}\n\n[Pi attachment context]\n${preparedAttachments.promptContext}`
          : params.prompt;
        const initialMessageCount = session.messages.length;
        const promptPromise = session.prompt(prompt, {
          source: 'rpc',
          ...(preparedAttachments.images.length ? { images: preparedAttachments.images } : {}),
        });
        // Prevent unhandled rejection if the abort-grace race wins before promptPromise settles.
        promptPromise.catch(() => {});

        const abortGracePromise = new Promise<void>((resolve) => {
          const startGrace = () => {
            if (abortGraceTimer) return;
            abortGraceTimer = setTimeout(() => resolve(), 4_000);
            abortGraceTimer.unref?.();
          };
          if (controller.signal.aborted) {
            startGrace();
          } else {
            abortListener = startGrace;
            controller.signal.addEventListener('abort', startGrace, { once: true });
          }
        });

        if (timeoutMs !== null) {
          timeoutTimer = setTimeout(() => {
            timedOut = true;
            controller.abort();
            if (abortSession) void abortSession().catch(() => {});
          }, timeoutMs);
          timeoutTimer.unref?.();
        }

        await Promise.race([promptPromise, abortGracePromise]);
        const turnMessages = session.messages.length >= initialMessageCount
          ? session.messages.slice(initialMessageCount)
          : session.messages;
        const turnAssistant = [...turnMessages]
          .reverse()
          .find((message) => (message as { role?: string }).role === 'assistant') as
          | { content?: unknown; usage?: unknown; stopReason?: unknown; errorMessage?: unknown }
          | undefined;
        if (!contentMd && turnAssistant) {
          contentMd = assistantText(turnAssistant.content);
        }
        usage = mapPiUsage(turnAssistant) ?? usage;

        if (turnAssistant?.stopReason === 'error') {
          providerError =
            (typeof turnAssistant.errorMessage === 'string' && turnAssistant.errorMessage.trim()) ||
            providerError ||
            'The model provider stopped with an error.';
        } else if (
          turnAssistant &&
          typeof turnAssistant.stopReason === 'string' &&
          turnAssistant.stopReason !== 'error' &&
          turnAssistant.stopReason !== 'aborted' &&
          (contentMd.trim().length > 0 || traces.length > 0)
        ) {
          providerError = null;
        }

        const elapsedSeconds = (Date.now() - startedAt) / 1000;
        if (timedOut) {
          const timeoutLabel = params.printTimeout?.trim() || `${Math.round((timeoutMs ?? 0) / 1000)}s`;
          const errorMessage = `Run timed out after ${timeoutLabel} on ${buildPiModelId(selection)}. Check if the provider or a tool stalled, then retry or resume.`;
          emit({ type: 'run.error', runId: params.runId, roomId: params.roomId, botId: params.bot.id, messageId: params.messageId, error: errorMessage, timestamp: new Date().toISOString() });
          return { conversationId: session.sessionId, contentMd, thoughts, traces, segments, usage, durationSeconds: elapsedSeconds, status: 'error', errorMessage };
        }
        const canceled = active.canceled || controller.signal.aborted;
        if (canceled) {
          emit({ type: 'run.done', runId: params.runId, roomId: params.roomId, botId: params.bot.id, messageId: params.messageId, conversationId: session.sessionId, contentMd, usage, durationSeconds: elapsedSeconds, status: 'canceled', timestamp: new Date().toISOString() });
          return { conversationId: session.sessionId, contentMd, thoughts, traces, segments, usage, durationSeconds: elapsedSeconds, status: 'canceled', errorMessage: null };
        }

        if (providerError) {
          const errorMessage = formatPiProviderError(providerError, selection);
          emit({ type: 'run.error', runId: params.runId, roomId: params.roomId, botId: params.bot.id, messageId: params.messageId, error: errorMessage, timestamp: new Date().toISOString() });
          return { conversationId: session.sessionId, contentMd, thoughts, traces, segments, usage, durationSeconds: elapsedSeconds, status: 'error', errorMessage };
        }

        const stopReason = typeof turnAssistant?.stopReason === 'string' ? turnAssistant.stopReason : lastStopReason;
        if (!contentMd.trim() && traces.length === 0) {
          const modelLabel = buildPiModelId(selection);
          const errorMessage = stopReason === 'length'
            ? `Output token limit reached for ${modelLabel} before generating a visible reply. Try a shorter prompt or switch to another model.`
            : `No response received from ${modelLabel}. Your provider token or quota may be exhausted, or the response stream ended unexpectedly. Check Usage & Quotas or switch to another connected provider/model.`;
          emit({ type: 'run.error', runId: params.runId, roomId: params.roomId, botId: params.bot.id, messageId: params.messageId, error: errorMessage, timestamp: new Date().toISOString() });
          return { conversationId: session.sessionId, contentMd, thoughts, traces, segments, usage, durationSeconds: elapsedSeconds, status: 'error', errorMessage };
        }

        if (stopReason === 'length' && contentMd.trim().length > 0) {
          const truncationNote = `\n\n> *Response stopped early because \`${buildPiModelId(selection)}\` hit its output token limit. Send "continue" to finish.*`;
          contentMd += truncationNote;
          const lastSegment = segments[segments.length - 1];
          if (lastSegment?.kind === 'text') {
            lastSegment.contentMd += truncationNote;
          } else {
            segments.push({ id: `text_${eventIndex}`, kind: 'text', stepIndex: eventIndex, contentMd: truncationNote });
          }
          emit({ type: 'message.delta', runId: params.runId, roomId: params.roomId, messageId: params.messageId, stepIndex: eventIndex, delta: truncationNote, timestamp: new Date().toISOString() });
        }

        emit({ type: 'run.done', runId: params.runId, roomId: params.roomId, botId: params.bot.id, messageId: params.messageId, conversationId: session.sessionId, contentMd, usage, durationSeconds: elapsedSeconds, status: 'done', timestamp: new Date().toISOString() });
        return { conversationId: session.sessionId, contentMd, thoughts, traces, segments, usage, durationSeconds: elapsedSeconds, status: 'done', errorMessage: null };
      } catch (error) {
        const elapsedSeconds = (Date.now() - startedAt) / 1000;
        const status = !timedOut && (active.canceled || controller.signal.aborted) ? 'canceled' : 'error';
        const rawError = error instanceof Error ? error.message : String(error);
        const errorMessage = timedOut
          ? `Run timed out after ${params.printTimeout?.trim() || `${Math.round((timeoutMs ?? 0) / 1000)}s`} on ${buildPiModelId(selection)}. Check if the provider or a tool stalled, then retry or resume.`
          : status === 'canceled'
            ? redactPiSecrets(rawError)
            : formatPiProviderError(rawError, selection);
        if (status === 'canceled') {
          emit({ type: 'run.done', runId: params.runId, roomId: params.roomId, botId: params.bot.id, messageId: params.messageId, conversationId: session.sessionId, contentMd, usage, durationSeconds: elapsedSeconds, status, timestamp: new Date().toISOString() });
        } else {
          emit({ type: 'run.error', runId: params.runId, roomId: params.roomId, botId: params.bot.id, messageId: params.messageId, error: errorMessage, timestamp: new Date().toISOString() });
        }
        return { conversationId: session.sessionId, contentMd, thoughts, traces, segments, usage, durationSeconds: elapsedSeconds, status, errorMessage };
      } finally {
        if (timeoutTimer) clearTimeout(timeoutTimer);
        if (abortGraceTimer) clearTimeout(abortGraceTimer);
        if (abortListener) controller.signal.removeEventListener('abort', abortListener);
      }
    } finally {
      try {
        try {
          unsubscribe?.();
          session?.dispose();
        } catch {
          // Session cleanup is best-effort; MCP bridges are still closed below.
        }
        abortSession = null;
        await Promise.allSettled([
          toolBridge?.close() ?? Promise.resolve(),
          composioToolBridge?.close() ?? Promise.resolve(),
          customMcpBridge?.close() ?? Promise.resolve(),
        ]);
        if (params.sessionMode === 'fresh') {
          try {
            fs.rmSync(sessionFile, { force: true });
          } catch {
            // A fresh session is never reused; Takt messages remain the durable record.
          }
        }
        await runtime?.settleCredentialWrites();
      } finally {
        this.activeRuns.delete(params.runId);
        resolveSettled();
      }
    }
  }

  private canceledResult(params: RunExecutionParams, startedAt: number, conversationId: string | null): RunExecutionResult {
    const elapsedSeconds = (Date.now() - startedAt) / 1000;
    params.onEvent({ type: 'run.done', runId: params.runId, roomId: params.roomId, botId: params.bot.id, messageId: params.messageId, conversationId, contentMd: '', usage: null, durationSeconds: elapsedSeconds, status: 'canceled', timestamp: new Date().toISOString() });
    return { conversationId, contentMd: '', thoughts: null, traces: [], segments: [], usage: null, durationSeconds: elapsedSeconds, status: 'canceled', errorMessage: null };
  }

  private failure(params: RunExecutionParams, errorMessage: string): RunExecutionResult {
    const safeMessage = redactPiSecrets(errorMessage);
    params.onEvent({ type: 'run.error', runId: params.runId, roomId: params.roomId, botId: params.bot.id, messageId: params.messageId, error: safeMessage, timestamp: new Date().toISOString() });
    return { conversationId: null, contentMd: '', thoughts: null, traces: [], segments: [], usage: null, durationSeconds: null, status: 'error', errorMessage: safeMessage };
  }
}
