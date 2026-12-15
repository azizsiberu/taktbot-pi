import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { ModelRuntime } from '@earendil-works/pi-coding-agent';
import type { Bot, TaktSseEvent } from '@takt/shared';
import { createDatabase } from '../db/index.js';
import {
  EncryptedPiCredentialStore,
  PiRunner,
  piSessionFilePath,
  preparePiSessionFile,
} from '../runner/pi-runner.js';

interface FakeProviderRequest {
  provider: string;
  authorization?: string;
  body: Record<string, unknown>;
}

interface FakeServer {
  url: string;
  requests: FakeProviderRequest[];
  close(): Promise<void>;
}

function contentText(content: unknown): string {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content
    .map((part) => {
      if (part && typeof part === 'object' && typeof (part as { text?: unknown }).text === 'string') {
        return (part as { text: string }).text;
      }
      return '';
    })
    .join('');
}

async function startFakeProviderServer(): Promise<FakeServer> {
  const requests: FakeProviderRequest[] = [];
  const sockets = new Set<import('node:net').Socket>();
  const server = http.createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1');
    const provider = url.searchParams.get('provider') ?? (req.headers['x-test-provider'] as string | undefined) ?? 'unknown';
    const chunks: Buffer[] = [];
    req.on('data', (chunk) => chunks.push(Buffer.from(chunk)));
    req.on('end', () => {
      let body: Record<string, unknown> = {};
      try {
        body = JSON.parse(Buffer.concat(chunks).toString('utf8')) as Record<string, unknown>;
      } catch {
        body = {};
      }
      requests.push({
        provider,
        ...(typeof req.headers.authorization === 'string' ? { authorization: req.headers.authorization } : {}),
        body,
      });
      const messages = Array.isArray(body.messages) ? body.messages as Array<Record<string, unknown>> : [];
      const allUser = messages.filter((message) => message.role === 'user').map((message) => contentText(message.content)).join('\n');
      const toolMessages = messages.filter((message) => message.role === 'tool');
      const model = typeof body.model === 'string' ? body.model : 'unknown';
      const sendEvent = (payload: unknown) => {
        if (!res.writableEnded) res.write(`data: ${JSON.stringify(payload)}\n\n`);
      };
      const baseChunk = (delta: Record<string, unknown>, finishReason: string | null = null, extra: Record<string, unknown> = {}) => ({
        id: 'chatcmpl-test',
        object: 'chat.completion.chunk',
        created: Math.floor(Date.now() / 1000),
        model,
        choices: [{ index: 0, delta, finish_reason: finishReason }],
        ...extra,
      });

      if (body.stream !== true) {
        res.setHeader('content-type', 'application/json');
        res.end(JSON.stringify({
          id: 'chatcmpl-test',
          object: 'chat.completion',
          created: Math.floor(Date.now() / 1000),
          model,
          choices: [{ index: 0, message: { role: 'assistant', content: `NONSTREAM ${model}` }, finish_reason: 'stop' }],
          usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
        }));
        return;
      }

      res.writeHead(200, {
        'content-type': 'text/event-stream',
        'cache-control': 'no-cache',
        connection: 'keep-alive',
      });

      if (allUser.includes('CANCEL_SLOW')) {
        sendEvent(baseChunk({ role: 'assistant', content: 'partial ' }));
        const timer = setInterval(() => {
          if (!res.writableEnded && !req.destroyed) {
            // Keep the stream open so cancellation must abort it.
          }
        }, 250);
        req.on('close', () => clearInterval(timer));
        res.on('close', () => clearInterval(timer));
        return;
      }

      if (allUser.includes('READ_FILE') && toolMessages.length === 0) {
        sendEvent(baseChunk({
          role: 'assistant',
          content: null,
          tool_calls: [{ index: 0, id: 'call_read_1', type: 'function', function: { name: 'read', arguments: '' } }],
        }));
        sendEvent(baseChunk({
          tool_calls: [{ index: 0, function: { arguments: JSON.stringify({ path: 'note.txt' }) } }],
        }));
        sendEvent(baseChunk({}, 'tool_calls', { usage: { prompt_tokens: 12, completion_tokens: 3, total_tokens: 15 } }));
        res.write('data: [DONE]\n\n');
        res.end();
        return;
      }

      const toolOutput = toolMessages.map((message) => contentText(message.content)).join('\n');
      const text = allUser.includes('READ_FILE')
        ? `Tool saw: ${toolOutput.trim()}`
        : `Hello from ${model}`;
      sendEvent(baseChunk({ role: 'assistant', content: text.slice(0, Math.max(1, Math.floor(text.length / 2))) }));
      sendEvent(baseChunk({ content: text.slice(Math.max(1, Math.floor(text.length / 2))) }));
      sendEvent(baseChunk({}, 'stop', { usage: { prompt_tokens: 21, completion_tokens: 7, total_tokens: 28 } }));
      res.write('data: [DONE]\n\n');
      res.end();
    });
  });
  server.on('connection', (socket) => {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  assert.ok(address && typeof address === 'object');
  return {
    url: `http://127.0.0.1:${address.port}/v1`,
    requests,
    close: async () => {
      for (const socket of sockets) socket.destroy();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

function makeBot(options: {
  id: string;
  handle: string;
  cwd: string;
  providerId: string;
  modelId: string;
  permissionMode?: Bot['permissionMode'];
}): Bot {
  const now = new Date().toISOString();
  return {
    id: options.id,
    handle: options.handle,
    name: options.id,
    tagline: '',
    color: '#0099FF',
    cwd: options.cwd,
    agentName: null,
    model: `${options.providerId}/${options.modelId}`,
    providerId: options.providerId,
    modelId: options.modelId,
    permissionMode: options.permissionMode ?? 'workspace',
    systemRules: '',
    isActive: true,
    createdAt: now,
    updatedAt: now,
  };
}

function makeRunner(options: {
  db: ReturnType<typeof createDatabase>['db'];
  baseDir: string;
  serverUrl: string;
}): PiRunner {
  const sessionSecret = 'test-session-secret';
  return new PiRunner({
    agentDir: path.join(options.baseDir, 'agent'),
    sessionDir: path.join(options.baseDir, 'sessions'),
    db: options.db,
    sessionSecret,
    apiUrl: 'http://127.0.0.1:1',
    internalToken: 'internal-test-token',
    runtimeFactory: async () => {
      const runtime = await ModelRuntime.create({
        credentials: new EncryptedPiCredentialStore(options.db, sessionSecret),
        modelsPath: null,
        allowModelNetwork: false,
      });
      for (const [id, apiKey] of [['fakea', 'test-key-a'], ['fakeb', 'test-key-b']] as const) {
        runtime.registerProvider(id, {
          name: id,
          apiKey,
          baseUrl: options.serverUrl,
          api: 'openai-completions',
          models: [
            {
              id: id === 'fakea' ? 'model-a' : 'model-b',
              name: id,
              api: 'openai-completions',
              baseUrl: options.serverUrl,
              reasoning: false,
              input: ['text'],
              cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
              contextWindow: 64000,
              maxTokens: 4096,
            },
          ],
        });
      }
      return runtime;
    },
  });
}

async function seedCredentials(db: ReturnType<typeof createDatabase>['db'], baseDir: string): Promise<void> {
  const store = new EncryptedPiCredentialStore(db, 'test-session-secret');
  await store.modify('fakea', async () => ({ type: 'api_key', key: 'test-key-a' }));
  await store.modify('fakeb', async () => ({ type: 'api_key', key: 'test-key-b' }));
  fs.mkdirSync(baseDir, { recursive: true });
}

function cleanupDir(dir: string): void {
  try {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  } catch {
    // Windows may hold transient handles briefly.
  }
}

test('PiRunner streams SSE, executes confined built-in tools, records traces and token usage', async () => {
  const server = await startFakeProviderServer();
  const baseDir = fs.mkdtempSync(path.join(os.tmpdir(), 'takt-pi-run-'));
  const { db, sqlite } = createDatabase(path.join(baseDir, 'takt.db'));
  try {
    await seedCredentials(db, baseDir);
    const workspace = path.join(baseDir, 'bots', 'one');
    fs.mkdirSync(workspace, { recursive: true });
    fs.writeFileSync(path.join(workspace, 'note.txt'), 'confined-file-content\n', 'utf8');
    const runner = makeRunner({ db, baseDir, serverUrl: server.url });
    const bot = makeBot({ id: 'bot_one', handle: '@one', cwd: workspace, providerId: 'fakea', modelId: 'model-a' });
    const events: TaktSseEvent[] = [];
    const result = await runner.run({
      runId: 'run_tool_1',
      roomId: 'room_1',
      messageId: 'msg_1',
      bot,
      prompt: 'READ_FILE',
      conversationId: null,
      printTimeout: '30',
      onEvent: (event) => events.push(event),
    });
    assert.equal(result.status, 'done', result.errorMessage ?? '');
    assert.match(result.contentMd, /Tool saw: confined-file-content/);
    assert.ok(result.traces.some((trace) => trace.toolName === 'read' && trace.state === 'done'));
    assert.equal(result.usage?.inputTokens, 21);
    assert.equal(result.usage?.outputTokens, 7);
    assert.ok(events.some((event) => event.type === 'message.delta'));
    assert.ok(events.some((event) => event.type === 'tool.start' && event.trace.toolName === 'read'));
    assert.ok(events.some((event) => event.type === 'run.done' && event.status === 'done'));
    assert.equal(runner.listActiveRuns().length, 0);
    const sessionContents = fs.readFileSync(
      piSessionFilePath(path.join(baseDir, 'sessions'), 'room_1', 'bot_one'),
      'utf8'
    );
    assert.equal(sessionContents.includes('test-key-a'), false);
    assert.equal(JSON.stringify(events).includes('test-key-a'), false);
  } finally {
    sqlite.close();
    await server.close();
    cleanupDir(baseDir);
  }
});

test('PiRunner uses a custom endpoint and sends its encrypted API key', async () => {
  const server = await startFakeProviderServer();
  const baseDir = fs.mkdtempSync(path.join(os.tmpdir(), 'takt-pi-custom-run-'));
  const { db, sqlite } = createDatabase(path.join(baseDir, 'takt.db'));
  try {
    await seedCredentials(db, baseDir);
    const workspace = path.join(baseDir, 'bots', 'custom');
    fs.mkdirSync(workspace, { recursive: true });
    const runner = makeRunner({ db, baseDir, serverUrl: server.url });
    const apiKey = 'sk-custom-run-secret-1234567890';
    const endpoint = await runner.saveCustomEndpoint({
      name: 'Custom Lab',
      baseUrl: server.url,
      apiType: 'openai-completions',
      apiKey,
      models: ['custom-model'],
    });
    assert.equal(endpoint.custom, true);
    const bot = makeBot({ id: 'bot_custom', handle: '@custom', cwd: workspace, providerId: endpoint.id, modelId: 'custom-model' });
    const events: TaktSseEvent[] = [];
    const result = await runner.run({
      runId: 'run_custom_1',
      roomId: 'room_custom',
      messageId: 'msg_custom',
      bot,
      prompt: 'hello custom endpoint',
      conversationId: null,
      printTimeout: '30',
      onEvent: (event) => events.push(event),
    });
    assert.equal(result.status, 'done', result.errorMessage ?? '');
    assert.match(result.contentMd, /Hello from custom-model/);
    const request = server.requests.at(-1);
    assert.equal(request?.body.model, 'custom-model');
    assert.equal(request?.authorization, `Bearer ${apiKey}`);
    assert.equal(JSON.stringify(events).includes(apiKey), false);
  } finally {
    sqlite.close();
    await server.close();
    cleanupDir(baseDir);
  }
});

test('PiRunner resumes sessions across runner restarts and supports mid-thread model changes', async () => {
  const server = await startFakeProviderServer();
  const baseDir = fs.mkdtempSync(path.join(os.tmpdir(), 'takt-pi-resume-'));
  const { db, sqlite } = createDatabase(path.join(baseDir, 'takt.db'));
  try {
    await seedCredentials(db, baseDir);
    const workspace = path.join(baseDir, 'bots', 'one');
    fs.mkdirSync(workspace, { recursive: true });
    const firstBot = makeBot({ id: 'bot_one', handle: '@one', cwd: workspace, providerId: 'fakea', modelId: 'model-a' });
    const firstRunner = makeRunner({ db, baseDir, serverUrl: server.url });
    const first = await firstRunner.run({
      runId: 'run_resume_1',
      roomId: 'room_resume',
      messageId: 'msg_1',
      bot: firstBot,
      prompt: 'first-turn',
      conversationId: null,
      printTimeout: '30',
      onEvent: () => {},
    });
    assert.equal(first.status, 'done', first.errorMessage ?? '');
    await firstRunner.shutdown();

    const secondBot = makeBot({ id: 'bot_one', handle: '@one', cwd: workspace, providerId: 'fakeb', modelId: 'model-b' });
    const secondRunner = makeRunner({ db, baseDir, serverUrl: server.url });
    const second = await secondRunner.run({
      runId: 'run_resume_2',
      roomId: 'room_resume',
      messageId: 'msg_2',
      bot: secondBot,
      prompt: 'second-turn',
      conversationId: null,
      printTimeout: '30',
      onEvent: () => {},
    });
    assert.equal(second.status, 'done', second.errorMessage ?? '');
    assert.match(second.contentMd, /Hello from model-b/);
    const sessionFile = piSessionFilePath(path.join(baseDir, 'sessions'), 'room_resume', 'bot_one');
    const lines = fs.readFileSync(sessionFile, 'utf8').trim().split(/\r?\n/).map((line) => JSON.parse(line) as Record<string, unknown>);
    assert.ok(lines.some((entry) => entry.type === 'model_change' && entry.provider === 'fakeb' && entry.modelId === 'model-b'));
    const lastRequest = server.requests.at(-1);
    assert.ok(lastRequest);
    const messages = lastRequest.body.messages as Array<{ role?: string; content?: unknown }>;
    const allText = messages.map((message) => contentText(message.content)).join('\n');
    assert.match(allText, /first-turn/);
    assert.match(allText, /Hello from model-a/);
  } finally {
    sqlite.close();
    await server.close();
    cleanupDir(baseDir);
  }
});

test('PiRunner cancels an in-flight stream cleanly and closes MCP bridges', async () => {
  const server = await startFakeProviderServer();
  const baseDir = fs.mkdtempSync(path.join(os.tmpdir(), 'takt-pi-cancel-'));
  const { db, sqlite } = createDatabase(path.join(baseDir, 'takt.db'));
  try {
    await seedCredentials(db, baseDir);
    const workspace = path.join(baseDir, 'bots', 'one');
    fs.mkdirSync(workspace, { recursive: true });
    const runner = makeRunner({ db, baseDir, serverUrl: server.url });
    const bot = makeBot({ id: 'bot_one', handle: '@one', cwd: workspace, providerId: 'fakea', modelId: 'model-a' });
    const events: TaktSseEvent[] = [];
    const runPromise = runner.run({
      runId: 'run_cancel_1',
      roomId: 'room_cancel',
      messageId: 'msg_1',
      bot,
      prompt: 'CANCEL_SLOW',
      conversationId: null,
      printTimeout: '30',
      onEvent: (event) => {
        events.push(event);
        if (event.type === 'message.delta' && runner.listActiveRuns().length > 0) {
          runner.cancel('run_cancel_1');
        }
      },
    });
    const result = await Promise.race([
      runPromise,
      new Promise<never>((_, reject) => setTimeout(() => reject(new Error('cancel timed out')), 10_000)),
    ]);
    assert.equal(result.status, 'canceled');
    assert.equal(runner.listActiveRuns().length, 0);
    assert.ok(events.some((event) => event.type === 'run.done' && event.status === 'canceled'));
  } finally {
    sqlite.close();
    await server.close();
    cleanupDir(baseDir);
  }
});

test('corrupt Pi session files are quarantined before resuming', async () => {
  const server = await startFakeProviderServer();
  const baseDir = fs.mkdtempSync(path.join(os.tmpdir(), 'takt-pi-corrupt-'));
  const { db, sqlite } = createDatabase(path.join(baseDir, 'takt.db'));
  try {
    await seedCredentials(db, baseDir);
    const workspace = path.join(baseDir, 'bots', 'one');
    fs.mkdirSync(workspace, { recursive: true });
    const sessionDir = path.join(baseDir, 'sessions');
    fs.mkdirSync(sessionDir, { recursive: true });
    const sessionFile = piSessionFilePath(sessionDir, 'room_corrupt', 'bot_one');
    fs.writeFileSync(sessionFile, 'not valid json at all\n', 'utf8');
    const preflight = preparePiSessionFile(sessionFile);
    assert.equal(preflight.status, 'quarantined');
    assert.ok(preflight.backupPath && fs.existsSync(preflight.backupPath));
    fs.writeFileSync(sessionFile, '{"type":"session","id":"bad","version":3}\n{broken line\n', 'utf8');
    const repaired = preparePiSessionFile(sessionFile);
    assert.equal(repaired.status, 'repaired');
    assert.ok(repaired.backupPath && fs.existsSync(repaired.backupPath));
    assert.doesNotThrow(() => JSON.parse(fs.readFileSync(sessionFile, 'utf8').trim()));

    const runner = makeRunner({ db, baseDir, serverUrl: server.url });
    const bot = makeBot({ id: 'bot_one', handle: '@one', cwd: workspace, providerId: 'fakea', modelId: 'model-a' });
    const result = await runner.run({
      runId: 'run_corrupt_1',
      roomId: 'room_corrupt',
      messageId: 'msg_1',
      bot,
      prompt: 'hello after repair',
      conversationId: null,
      printTimeout: '30',
      onEvent: () => {},
    });
    assert.equal(result.status, 'done', result.errorMessage ?? '');
  } finally {
    sqlite.close();
    await server.close();
    cleanupDir(baseDir);
  }
});

test('two bots on different providers run in the same room with independent models', async () => {
  const server = await startFakeProviderServer();
  const baseDir = fs.mkdtempSync(path.join(os.tmpdir(), 'takt-pi-two-providers-'));
  const { db, sqlite } = createDatabase(path.join(baseDir, 'takt.db'));
  try {
    await seedCredentials(db, baseDir);
    const wsA = path.join(baseDir, 'bots', 'a');
    const wsB = path.join(baseDir, 'bots', 'b');
    fs.mkdirSync(wsA, { recursive: true });
    fs.mkdirSync(wsB, { recursive: true });
    const runner = makeRunner({ db, baseDir, serverUrl: server.url });
    const botA = makeBot({ id: 'bot_a', handle: '@a', cwd: wsA, providerId: 'fakea', modelId: 'model-a' });
    const botB = makeBot({ id: 'bot_b', handle: '@b', cwd: wsB, providerId: 'fakeb', modelId: 'model-b' });
    const eventsA: TaktSseEvent[] = [];
    const eventsB: TaktSseEvent[] = [];
    const [resA, resB] = await Promise.all([
      runner.run({ runId: 'run_a', roomId: 'room_shared', messageId: 'm_a', bot: botA, prompt: 'hello A', conversationId: null, printTimeout: '30', onEvent: (event) => eventsA.push(event) }),
      runner.run({ runId: 'run_b', roomId: 'room_shared', messageId: 'm_b', bot: botB, prompt: 'hello B', conversationId: null, printTimeout: '30', onEvent: (event) => eventsB.push(event) }),
    ]);
    assert.equal(resA.status, 'done', resA.errorMessage ?? '');
    assert.equal(resB.status, 'done', resB.errorMessage ?? '');
    assert.match(resA.contentMd, /Hello from model-a/);
    assert.match(resB.contentMd, /Hello from model-b/);
    assert.ok(eventsA.some((event) => event.type === 'run.done' && event.usage?.totalTokens === 28));
    assert.ok(eventsB.some((event) => event.type === 'run.done' && event.usage?.totalTokens === 28));
    const models = new Set(server.requests.map((request) => request.body.model));
    assert.deepEqual([...models].sort(), ['model-a', 'model-b']);
  } finally {
    sqlite.close();
    await server.close();
    cleanupDir(baseDir);
  }
});
