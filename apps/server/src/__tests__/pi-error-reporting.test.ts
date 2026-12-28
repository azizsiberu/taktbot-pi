import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { ModelRuntime } from '@earendil-works/pi-coding-agent';
import type { BackgroundJob, Bot, TaktSseEvent } from '@takt/shared';
import { createDatabase } from '../db/index.js';
import { bots, messages, rooms } from '../db/schema.js';
import {
  EncryptedPiCredentialStore,
  formatPiProviderError,
  parsePiTimeoutMs,
  PiRunner,
} from '../runner/pi-runner.js';
import type { AgentRunner, RunExecutionParams, RunExecutionResult } from '../runner/runner.js';
import { SessionQueue } from '../runner/queue.js';
import { StreamHub } from '../runner/stream-hub.js';
import { MessageDispatcher } from '../services/dispatcher.js';
import { JobManager } from '../services/jobs.js';

interface FakeErrorServer {
  url: string;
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

async function startFakeErrorServer(): Promise<FakeErrorServer> {
  const sockets = new Set<import('node:net').Socket>();
  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (chunk) => chunks.push(Buffer.from(chunk)));
    req.on('end', () => {
      let body: Record<string, unknown> = {};
      try {
        body = JSON.parse(Buffer.concat(chunks).toString('utf8')) as Record<string, unknown>;
      } catch {
        body = {};
      }
      const msgs = Array.isArray(body.messages) ? (body.messages as Array<Record<string, unknown>>) : [];
      const lastUser = [...msgs]
        .reverse()
        .find((m) => m.role === 'user');
      const prompt = lastUser ? contentText(lastUser.content) : '';
      const model = typeof body.model === 'string' ? body.model : 'model-a';

      if (prompt.includes('TRIGGER_QUOTA')) {
        res.writeHead(429, { 'content-type': 'application/json' });
        res.end(
          JSON.stringify({
            error: {
              message: 'You exceeded your current quota, please check your plan and billing details.',
              type: 'insufficient_quota',
              code: 'insufficient_quota',
            },
          })
        );
        return;
      }

      if (prompt.includes('TRIGGER_EMPTY')) {
        res.writeHead(200, {
          'content-type': 'text/event-stream',
          'cache-control': 'no-cache',
          connection: 'keep-alive',
        });
        res.write(
          `data: ${JSON.stringify({
            id: 'chatcmpl-empty',
            object: 'chat.completion.chunk',
            created: Math.floor(Date.now() / 1000),
            model,
            choices: [{ index: 0, delta: { role: 'assistant', content: '' }, finish_reason: 'stop' }],
          })}\n\n`
        );
        res.write('data: [DONE]\n\n');
        res.end();
        return;
      }

      if (prompt.includes('TRIGGER_LENGTH')) {
        res.writeHead(200, {
          'content-type': 'text/event-stream',
          'cache-control': 'no-cache',
          connection: 'keep-alive',
        });
        res.write(
          `data: ${JSON.stringify({
            id: 'chatcmpl-length',
            object: 'chat.completion.chunk',
            created: Math.floor(Date.now() / 1000),
            model,
            choices: [{ index: 0, delta: { role: 'assistant', content: 'Partial answer before cap.' }, finish_reason: null }],
          })}\n\n`
        );
        res.write(
          `data: ${JSON.stringify({
            id: 'chatcmpl-length',
            object: 'chat.completion.chunk',
            created: Math.floor(Date.now() / 1000),
            model,
            choices: [{ index: 0, delta: {}, finish_reason: 'length' }],
          })}\n\n`
        );
        res.write('data: [DONE]\n\n');
        res.end();
        return;
      }

      if (prompt.includes('TRIGGER_STALL')) {
        res.writeHead(200, {
          'content-type': 'text/event-stream',
          'cache-control': 'no-cache',
          connection: 'keep-alive',
        });
        // Keep connection open indefinitely without sending a terminal chunk.
        const timer = setInterval(() => {
          if (req.destroyed || res.writableEnded) clearInterval(timer);
        }, 250);
        req.on('close', () => clearInterval(timer));
        res.on('close', () => clearInterval(timer));
        return;
      }

      res.writeHead(200, {
        'content-type': 'text/event-stream',
        'cache-control': 'no-cache',
        connection: 'keep-alive',
      });
      res.write(
        `data: ${JSON.stringify({
          id: 'chatcmpl-ok',
          object: 'chat.completion.chunk',
          created: Math.floor(Date.now() / 1000),
          model,
          choices: [{ index: 0, delta: { role: 'assistant', content: 'Recovered reply OK' }, finish_reason: null }],
        })}\n\n`
      );
      res.write(
        `data: ${JSON.stringify({
          id: 'chatcmpl-ok',
          object: 'chat.completion.chunk',
          created: Math.floor(Date.now() / 1000),
          model,
          choices: [{ index: 0, delta: {}, finish_reason: 'stop' }],
          usage: { prompt_tokens: 10, completion_tokens: 4, total_tokens: 14 },
        })}\n\n`
      );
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
    url: `http://127.0.0.1:${address.port}`,
    close: () =>
      new Promise<void>((resolve, reject) => {
        for (const socket of sockets) socket.destroy();
        server.close((err) => (err ? reject(err) : resolve()));
      }),
  };
}

function makeBot(cwd: string): Bot {
  const now = new Date().toISOString();
  return {
    id: 'bot_err_test',
    name: 'Test Bot',
    handle: '@testbot',
    role: 'Tester',
    color: '#4285F4',
    cwd,
    model: 'fakea/model-a',
    providerId: 'fakea',
    modelId: 'model-a',
    permissionMode: 'workspace',
    systemRules: '',
    isActive: true,
    createdAt: now,
    updatedAt: now,
  };
}

function makeRunner(db: ReturnType<typeof createDatabase>['db'], baseDir: string, serverUrl: string): PiRunner {
  const sessionSecret = 'test-session-secret';
  return new PiRunner({
    agentDir: path.join(baseDir, 'agent'),
    sessionDir: path.join(baseDir, 'sessions'),
    db,
    sessionSecret,
    apiUrl: 'http://127.0.0.1:1',
    internalToken: 'internal-token',
    runtimeFactory: async () => {
      const runtime = await ModelRuntime.create({
        credentials: new EncryptedPiCredentialStore(db, sessionSecret),
        modelsPath: null,
        allowModelNetwork: false,
      });
      runtime.registerProvider('fakea', {
        name: 'Fake A',
        apiKey: 'test-key-a',
        baseUrl: serverUrl,
        api: 'openai-completions',
        models: [
          {
            id: 'model-a',
            name: 'Model A',
            api: 'openai-completions',
            baseUrl: serverUrl,
            reasoning: false,
            input: ['text'],
            cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
            contextWindow: 64000,
            maxTokens: 4096,
          },
        ],
      });
      return runtime;
    },
  });
}

function cleanupDir(dir: string): void {
  try {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  } catch {
    // ignore cleanup races
  }
}

test('formatPiProviderError classifies quota, rate limit, auth, context, and redacts secrets', () => {
  const selection = { providerId: 'openai-codex', modelId: 'gpt-5.3-codex' };

  const quota = formatPiProviderError(
    '429 {"error":{"message":"You exceeded your current quota for key sk-secret1234567890abcd","type":"insufficient_quota"}}',
    selection
  );
  assert.match(quota, /^Token\/quota limit reached for openai-codex\/gpt-5\.3-codex/i);
  assert.match(quota, /Details: 429 You exceeded your current quota/);
  assert.equal(quota.includes('sk-secret1234567890abcd'), false);
  assert.match(quota, /\[REDACTED\]/);

  const rateLimit = formatPiProviderError('429 Too Many Requests: rate limit reached', selection);
  assert.match(rateLimit, /^Rate limit or token quota reached for openai-codex\/gpt-5\.3-codex/i);

  const billing = formatPiProviderError('402 Payment Required: insufficient credits remaining', selection);
  assert.match(billing, /^Token\/quota limit reached for openai-codex\/gpt-5\.3-codex/i);

  const auth = formatPiProviderError('401 Unauthorized: Bearer eyJhbGciOiJIUzI1NiJ9.tokenpayload expired', selection);
  assert.match(auth, /^Authentication failed or token expired for openai-codex\/gpt-5\.3-codex/i);
  assert.equal(auth.includes('eyJhbGciOiJIUzI1NiJ9'), false);

  const ctx = formatPiProviderError('context_length_exceeded: maximum context length is 128000 tokens', selection);
  assert.match(ctx, /^Context window limit exceeded for openai-codex\/gpt-5\.3-codex/i);

  // Idempotent if called again on already-formatted message
  assert.equal(formatPiProviderError(quota, selection), quota);
});

test('parsePiTimeoutMs parses supported units and disables on 0s', () => {
  assert.equal(parsePiTimeoutMs('900s'), 900_000);
  assert.equal(parsePiTimeoutMs('2m'), 120_000);
  assert.equal(parsePiTimeoutMs('500ms'), 500);
  assert.equal(parsePiTimeoutMs('1h'), 3_600_000);
  assert.equal(parsePiTimeoutMs('30'), 30_000);
  assert.equal(parsePiTimeoutMs('0s'), null);
  assert.equal(parsePiTimeoutMs(''), null);
});

test('PiRunner surfaces silent quota exhaustion errors and does not bleed errors into the next turn', async () => {
  const server = await startFakeErrorServer();
  const baseDir = fs.mkdtempSync(path.join(os.tmpdir(), 'takt-pi-err-'));
  const { db, sqlite } = createDatabase(path.join(baseDir, 'takt.db'));
  try {
    const store = new EncryptedPiCredentialStore(db, 'test-session-secret');
    await store.modify('fakea', async () => ({ type: 'api_key', key: 'test-key-a' }));
    const workspace = path.join(baseDir, 'bots', 'err');
    fs.mkdirSync(workspace, { recursive: true });
    const runner = makeRunner(db, baseDir, server.url);
    const bot = makeBot(workspace);

    // 1. Quota exhausted: Pi SDK resolves session.prompt() without throwing, recording stopReason='error'.
    const quotaEvents: TaktSseEvent[] = [];
    const quotaRes = await runner.run({
      runId: 'run_quota_1',
      roomId: 'room_err_1',
      messageId: 'msg_quota_1',
      bot,
      prompt: 'TRIGGER_QUOTA',
      conversationId: null,
      printTimeout: '30s',
      onEvent: (event) => quotaEvents.push(event),
    });

    assert.equal(quotaRes.status, 'error');
    assert.match(quotaRes.errorMessage ?? '', /Token\/quota limit reached for fakea\/model-a/i);
    assert.equal(quotaEvents.some((e) => e.type === 'run.init'), true);
    assert.equal(quotaEvents.at(-1)?.type, 'run.error');

    // 2. Subsequent successful turn on the SAME session must succeed without stale error bleed.
    const okEvents: TaktSseEvent[] = [];
    const okRes = await runner.run({
      runId: 'run_ok_2',
      roomId: 'room_err_1',
      messageId: 'msg_ok_2',
      bot,
      prompt: 'NORMAL_OK',
      conversationId: quotaRes.conversationId,
      printTimeout: '30s',
      onEvent: (event) => okEvents.push(event),
    });

    assert.equal(okRes.status, 'done', okRes.errorMessage ?? '');
    assert.equal(okRes.errorMessage, null);
    assert.match(okRes.contentMd, /Recovered reply OK/);
    assert.equal(okEvents.at(-1)?.type, 'run.done');

    // 3. Silent empty stream must report an explicit error instead of blank done.
    const emptyEvents: TaktSseEvent[] = [];
    const emptyRes = await runner.run({
      runId: 'run_empty_3',
      roomId: 'room_err_2',
      messageId: 'msg_empty_3',
      bot,
      prompt: 'TRIGGER_EMPTY',
      conversationId: null,
      printTimeout: '30s',
      onEvent: (event) => emptyEvents.push(event),
    });

    assert.equal(emptyRes.status, 'error');
    assert.match(emptyRes.errorMessage ?? '', /No response received from fakea\/model-a/i);
    assert.equal(emptyEvents.at(-1)?.type, 'run.error');

    // 4. Truncated output (finish_reason: length) keeps content and appends a visible notice.
    const lenRes = await runner.run({
      runId: 'run_len_4',
      roomId: 'room_err_3',
      messageId: 'msg_len_4',
      bot,
      prompt: 'TRIGGER_LENGTH',
      conversationId: null,
      printTimeout: '30s',
      onEvent: () => {},
    });

    assert.equal(lenRes.status, 'done');
    assert.match(lenRes.contentMd, /Partial answer before cap\./);
    assert.match(lenRes.contentMd, /output token limit/i);

    // 5. Stalled stream honors printTimeout and settles with a clear timeout error.
    const stallEvents: TaktSseEvent[] = [];
    const stallRes = await runner.run({
      runId: 'run_stall_5',
      roomId: 'room_err_4',
      messageId: 'msg_stall_5',
      bot,
      prompt: 'TRIGGER_STALL',
      conversationId: null,
      printTimeout: '350ms',
      onEvent: (event) => stallEvents.push(event),
    });

    assert.equal(stallRes.status, 'error');
    assert.match(stallRes.errorMessage ?? '', /Run timed out after 350ms/i);
    assert.equal(stallEvents.at(-1)?.type, 'run.error');
  } finally {
    sqlite.close();
    await server.close();
    cleanupDir(baseDir);
  }
});

test('MessageDispatcher coalesces back-to-back background job reports into a single queued bubble', async () => {
  const baseDir = fs.mkdtempSync(path.join(os.tmpdir(), 'takt-coalesce-'));
  const { db, sqlite } = createDatabase(path.join(baseDir, 'takt.db'));
  try {
    const now = new Date().toISOString();
    const botDir = path.join(baseDir, 'bots', 'remotion');
    fs.mkdirSync(botDir, { recursive: true });

    db.insert(bots)
      .values({
        id: 'bot_remotion',
        name: 'Remotion Director',
        handle: '@remotion',
        role: 'Video Director',
        color: '#8B7EC8',
        cwd: botDir,
        model: 'fakea/model-a',
        providerId: 'fakea',
        modelId: 'model-a',
        permissionMode: 'workspace',
        systemRules: '',
        isActive: true,
        createdAt: now,
        updatedAt: now,
      })
      .run();

    db.insert(rooms)
      .values({
        id: 'room_remotion_dm',
        title: 'Remotion Director',
        type: 'direct',
        defaultBotId: 'bot_remotion',
        participantBotIdsJson: JSON.stringify(['bot_remotion']),
        autoRelay: false,
        maxRelayHops: 2,
        createdAt: now,
        updatedAt: now,
      })
      .run();

    let releaseFirstRun!: () => void;
    const firstRunGate = new Promise<void>((resolve) => {
      releaseFirstRun = resolve;
    });
    let firstRunStarted!: () => void;
    const firstRunStartedPromise = new Promise<void>((resolve) => {
      firstRunStarted = resolve;
    });
    const receivedPrompts: string[] = [];

    const stubRunner: AgentRunner = {
      listActiveRuns: () => [],
      cancel: () => false,
      run: async (params: RunExecutionParams): Promise<RunExecutionResult> => {
        receivedPrompts.push(params.prompt);
        if (receivedPrompts.length === 1) {
          firstRunStarted();
          await firstRunGate;
        }
        params.onEvent({
          type: 'run.done',
          runId: params.runId,
          roomId: params.roomId,
          botId: params.bot.id,
          messageId: params.messageId,
          conversationId: 'conv_1',
          contentMd: `Reply #${receivedPrompts.length}`,
          usage: null,
          durationSeconds: 0.1,
          status: 'done',
          timestamp: new Date().toISOString(),
        });
        return {
          conversationId: 'conv_1',
          contentMd: `Reply #${receivedPrompts.length}`,
          thoughts: null,
          traces: [],
          segments: [{ id: 'text_0', kind: 'text', stepIndex: 0, contentMd: `Reply #${receivedPrompts.length}` }],
          usage: null,
          durationSeconds: 0.1,
          status: 'done',
          errorMessage: null,
        };
      },
    };

    const streamHub = new StreamHub();
    const queue = new SessionQueue();
    const jobManager = new JobManager({ db, streamHub });
    const dispatcher = new MessageDispatcher({
      db,
      runner: stubRunner,
      queue,
      streamHub,
      printTimeout: '30s',
      sessionSecret: 'test-session-secret',
      jobManager,
    });

    // 1. Start an active turn on @remotion.
    dispatcher.dispatch('room_remotion_dm', 'Render all 5 scenes');
    await firstRunStartedPromise;

    // 2. While the first turn is still running, 5 background jobs finish back-to-back.
    for (let i = 1; i <= 5; i++) {
      const fakeJob: BackgroundJob = {
        id: `job_${i}`,
        roomId: 'room_remotion_dm',
        botId: 'bot_remotion',
        label: `Render Scene ${i}`,
        command: `npm run render -- --scene=${i}`,
        cwd: botDir,
        pid: null,
        status: 'completed',
        exitCode: 0,
        followUpNotes: [],
        startedAt: now,
        finishedAt: now,
        reportMessageId: null,
      };
      dispatcher.triggerJobReport(fakeJob, `Scene ${i} done`);
    }

    // Only 1 active + 1 queued bot bubble should exist (NOT 1 active + 5 queued bubbles!).
    const botMessagesBefore = db
      .select()
      .from(messages)
      .all()
      .filter((m) => m.senderType === 'bot');
    assert.equal(botMessagesBefore.length, 2, `Expected 2 bot bubbles (1 running + 1 coalesced queued), got ${botMessagesBefore.length}`);

    // Release the first turn and let the single coalesced report run complete.
    releaseFirstRun();
    await new Promise((resolve) => setTimeout(resolve, 150));

    assert.equal(receivedPrompts.length, 2);
    for (let i = 1; i <= 5; i++) {
      assert.match(receivedPrompts[1], new RegExp(`Render Scene ${i}`));
    }
  } finally {
    sqlite.close();
    cleanupDir(baseDir);
  }
});
