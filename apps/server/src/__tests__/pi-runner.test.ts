import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { SessionManager } from '@earendil-works/pi-coding-agent';
import type { Bot, TaktSseEvent } from '@takt/shared';
import { createDatabase } from '../db/index.js';
import { appMeta } from '../db/schema.js';
import { EncryptedPiCredentialStore, PiRunner, buildPiModelId, mapPiToolEvent, mapPiUsage, parsePiModelSelection, piSessionFilePath } from '../runner/pi-runner.js';

function makeBot(cwd: string, model: string | null): Bot {
  const now = new Date().toISOString();
  return {
    id: 'bot_one',
    handle: '@one',
    name: 'One',
    tagline: '',
    color: '#0099FF',
    cwd,
    agentName: null,
    model,
    permissionMode: 'workspace',
    systemRules: '',
    isActive: true,
    createdAt: now,
    updatedAt: now,
  };
}

test('Pi model identities preserve provider and model IDs', () => {
  assert.deepEqual(parsePiModelSelection('openai-codex/gpt-5-codex'), {
    providerId: 'openai-codex',
    modelId: 'gpt-5-codex',
  });
  assert.equal(buildPiModelId({ providerId: 'anthropic', modelId: 'claude-sonnet' }), 'anthropic/claude-sonnet');
  assert.equal(parsePiModelSelection(null), null);
  assert.equal(parsePiModelSelection('gpt-5-codex'), null);
  assert.equal(parsePiModelSelection('/missing-provider'), null);
});

test('Pi tool events normalize start, partial updates, completion, and failures', () => {
  assert.deepEqual(mapPiToolEvent({ type: 'tool_execution_start', toolCallId: 'call-1', toolName: 'takt_memory', args: { query: 'status' } }), {
    name: 'takt_memory',
    state: 'running',
    parameters: { query: 'status' },
    output: undefined,
    error: undefined,
    durationSeconds: undefined,
  });
  assert.deepEqual(mapPiToolEvent({
    type: 'message_update',
    assistantMessageEvent: { type: 'tool_execution_update', toolCallId: 'call-1', toolName: 'takt_memory', partialResult: { content: [{ type: 'text', text: 'Partial result' }] } },
  }), {
    name: 'takt_memory',
    state: 'running',
    parameters: undefined,
    output: 'Partial result',
    error: undefined,
    durationSeconds: undefined,
  });
  assert.deepEqual(mapPiToolEvent({ type: 'tool_execution_end', toolCallId: 'call-1', toolName: 'takt_memory', result: { content: [{ type: 'text', text: 'Complete' }] }, durationMs: 1250 }), {
    name: 'takt_memory',
    state: 'done',
    parameters: undefined,
    output: 'Complete',
    error: undefined,
    durationSeconds: 1.25,
  });
  assert.deepEqual(mapPiToolEvent({ type: 'tool_execution_end', toolName: 'takt_vault', isError: true, result: { content: [{ type: 'text', text: 'Denied' }] } }), {
    name: 'takt_vault',
    state: 'error',
    parameters: undefined,
    output: 'Denied',
    error: { message: 'Denied' },
    durationSeconds: undefined,
  });
  assert.equal(mapPiToolEvent({ type: 'text_delta', delta: 'not a tool event' }), null);
});

test('Pi token telemetry preserves reported totals and reasoning breakdown', () => {
  assert.deepEqual(mapPiUsage({ usage: { input: 100, output: 40, cacheRead: 25, cacheWrite: 8, reasoning: 12, totalTokens: 148 } }), {
    inputTokens: 100,
    outputTokens: 40,
    thinkingTokens: 12,
    cacheReadTokens: 25,
    totalTokens: 148,
  });
  assert.equal(mapPiUsage({ usage: { input: 3, output: 2, cacheRead: 1, cacheWrite: 1 } })?.totalTokens, 7);
});

test('encrypted credential writes serialize across providers without losing entries', async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'takt-pi-credentials-'));
  const { db, sqlite } = createDatabase(path.join(dataDir, 'takt.db'));
  try {
    const store = new EncryptedPiCredentialStore(db, 'test-session-secret');
    await Promise.all([
      store.modify('provider-one', async () => ({ type: 'api_key', key: 'secret-one' })),
      store.modify('provider-two', async () => ({ type: 'api_key', key: 'secret-two' })),
    ]);

    assert.equal((await store.read('provider-one'))?.type, 'api_key');
    assert.equal((await store.read('provider-two'))?.type, 'api_key');
    const row = db.select().from(appMeta).get();
    assert.ok(row);
    assert.equal(row.value.includes('secret-one'), false);
    assert.equal(row.value.includes('secret-two'), false);
  } finally {
    sqlite.close();
    fs.rmSync(dataDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

test('Pi room/bot session files persist and reopen the same Pi session', () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'takt-pi-session-'));
  const sessionDir = path.join(dataDir, 'sessions');
  const cwd = path.join(dataDir, 'bot');
  fs.mkdirSync(cwd, { recursive: true });
  const file = piSessionFilePath(sessionDir, 'room_one', 'bot_one');
  try {
    const first = SessionManager.open(file, sessionDir, cwd);
    const sessionId = first.getSessionId();
    first.appendMessage({
      role: 'user',
      content: [{ type: 'text', text: 'Persist this turn' }],
      timestamp: Date.now(),
    } as never);

    const resumed = SessionManager.open(file, sessionDir, cwd);
    assert.equal(resumed.getSessionId(), sessionId);
    assert.equal(resumed.getEntries().length, 1);
    assert.equal(fs.existsSync(file), true);
    assert.notEqual(
      piSessionFilePath(sessionDir, 'room_one', 'bot_one'),
      piSessionFilePath(sessionDir, 'room_two', 'bot_one')
    );
    assert.notEqual(
      piSessionFilePath(sessionDir, 'room_one', 'bot_one'),
      piSessionFilePath(sessionDir, 'room_one', 'bot_one', 'run_fresh')
    );
  } finally {
    fs.rmSync(dataDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

test('Pi runner fails clearly when a bot has no provider/model configured', async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'takt-pi-runner-'));
  try {
    const { db, sqlite } = createDatabase(path.join(dataDir, 'takt.db'));
    const runner = new PiRunner({ agentDir: path.join(dataDir, 'pi'), sessionDir: path.join(dataDir, 'sessions'), db, sessionSecret: 'test-session-secret' });
    const events: TaktSseEvent[] = [];
    const result = await runner.run({
      runId: 'run_missing_model',
      roomId: 'room_one',
      messageId: 'message_one',
      bot: makeBot(dataDir, null),
      prompt: 'Hello',
      conversationId: null,
      printTimeout: '60s',
      onEvent: (event) => events.push(event),
    });

    assert.equal(result.status, 'error');
    assert.match(result.errorMessage ?? '', /connected provider and model/i);
    assert.equal(events.at(-1)?.type, 'run.error');
    sqlite.close();
    await new Promise((resolve) => setTimeout(resolve, 100));
  } finally {
    try {
      fs.rmSync(dataDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    } catch {
      // Windows can briefly hold SQLite WAL handles during teardown.
    }
  }
});

test('Pi runner fails clearly when selected model identity is invalid', async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'takt-pi-invalid-model-'));
  try {
    const { db, sqlite } = createDatabase(path.join(dataDir, 'takt.db'));
    const runner = new PiRunner({ agentDir: path.join(dataDir, 'pi'), sessionDir: path.join(dataDir, 'sessions'), db, sessionSecret: 'test-session-secret' });
    const events: TaktSseEvent[] = [];
    const result = await runner.run({
      runId: 'run_invalid_model',
      roomId: 'room_one',
      messageId: 'message_one',
      bot: makeBot(dataDir, 'not-a-model-identity'),
      prompt: 'Hello',
      conversationId: null,
      printTimeout: '60s',
      onEvent: (event) => events.push(event),
    });

    assert.equal(result.status, 'error');
    assert.match(result.errorMessage ?? '', /connected provider and model/i);
    assert.equal(events.at(-1)?.type, 'run.error');
    sqlite.close();
    await new Promise((resolve) => setTimeout(resolve, 100));
  } finally {
    try {
      fs.rmSync(dataDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    } catch {
      // Windows can briefly hold SQLite WAL handles during teardown.
    }
  }
});
