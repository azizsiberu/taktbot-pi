import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import type { Bot, TaktSseEvent } from '@takt/shared';
import { createDatabase } from '../db/index.js';
import { appMeta } from '../db/schema.js';
import { EncryptedPiCredentialStore, PiRunner, redactPiSecrets } from '../runner/pi-runner.js';

function makeBot(cwd: string): Bot {
  const now = new Date().toISOString();
  return {
    id: 'bot_one',
    handle: '@one',
    name: 'One',
    tagline: '',
    color: '#0099FF',
    cwd,
    agentName: null,
    model: 'openai/gpt-test',
    providerId: 'openai',
    modelId: 'gpt-test',
    permissionMode: 'workspace',
    systemRules: '',
    isActive: true,
    createdAt: now,
    updatedAt: now,
  };
}

test('EncryptedPiCredentialStore encrypts API keys and OAuth tokens at rest with zero plaintext leakage', async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'takt-pi-security-store-'));
  const { db, sqlite } = createDatabase(path.join(dataDir, 'takt.db'));
  try {
    const sessionSecret = 'test-security-session-secret';
    const store = new EncryptedPiCredentialStore(db, sessionSecret);
    const apiKey = 'sk-live-supersecret-api-key-0123456789';
    const oauthAccess = 'oauth-access-token-supersecret-987654321';
    const oauthRefresh = 'oauth-refresh-token-supersecret-123456789';
    await Promise.all([
      store.modify('openai', async () => ({ type: 'api_key', key: apiKey })),
      store.modify('anthropic', async () => ({
        type: 'oauth',
        access: oauthAccess,
        refresh: oauthRefresh,
        expires: Date.now() + 60_000,
      } as never)),
    ]);

    const persisted = db.select().from(appMeta).all().map((row) => row.value).join('\n');
    for (const secret of [apiKey, oauthAccess, oauthRefresh, sessionSecret]) {
      assert.equal(persisted.includes(secret), false, 'encrypted metadata must not contain secrets');
    }
    assert.deepEqual(await store.read('openai'), { type: 'api_key', key: apiKey });
    const oauth = await store.read('anthropic') as { type: string; access: string; refresh: string };
    assert.equal(oauth.type, 'oauth');
    assert.equal(oauth.access, oauthAccess);
    assert.equal(oauth.refresh, oauthRefresh);

    const wrongSecretStore = new EncryptedPiCredentialStore(db, 'wrong-session-secret');
    await assert.rejects(
      () => wrongSecretStore.read('openai'),
      (error: Error) => {
        assert.match(error.message, /could not be decrypted/i);
        assert.equal(error.message.includes(apiKey), false);
        assert.equal(error.message.includes(sessionSecret), false);
        return true;
      }
    );
  } finally {
    sqlite.close();
    fs.rmSync(dataDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

test('secret redaction strips common credentials from errors and streamed payloads', async () => {
  assert.equal(
    redactPiSecrets('401 from provider using sk-live-supersecret-api-key-0123456789 and Bearer abcdefghijklmnop'),
    '401 from provider using [REDACTED] and Bearer [REDACTED]'
  );
  assert.match(redactPiSecrets('https://example.test/?api_key=secret-value&x=1'), /api_key=\[REDACTED\]/);
  assert.equal(redactPiSecrets('AIzaSyA1234567890abcdefghijklmnopqrstu').includes('AIza'), false);

  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'takt-pi-security-run-'));
  const { db, sqlite } = createDatabase(path.join(dataDir, 'takt.db'));
  try {
    const secret = 'sk-live-supersecret-api-key-0123456789';
    const runner = new PiRunner({
      agentDir: path.join(dataDir, 'pi'),
      sessionDir: path.join(dataDir, 'sessions'),
      db,
      sessionSecret: 'test-secret',
      runtimeFactory: async () => {
        throw new Error(`Provider bootstrap failed with ${secret}`);
      },
    });
    const events: TaktSseEvent[] = [];
    const logs: string[] = [];
    const originalError = console.error;
    const originalLog = console.log;
    console.error = (...args: unknown[]) => logs.push(args.map(String).join(' '));
    console.log = (...args: unknown[]) => logs.push(args.map(String).join(' '));
    try {
      const result = await runner.run({
        runId: 'run_secret_error',
        roomId: 'room_secret',
        messageId: 'msg_secret',
        bot: makeBot(dataDir),
        prompt: 'hello',
        conversationId: null,
        printTimeout: '30',
        onEvent: (event) => events.push(event),
      });
      assert.equal(result.status, 'error');
      assert.equal(result.errorMessage?.includes(secret), false);
      assert.match(result.errorMessage ?? '', /\[REDACTED\]/);
      const serializedEvents = JSON.stringify(events);
      assert.equal(serializedEvents.includes(secret), false);
      assert.equal(logs.join('\n').includes(secret), false);
    } finally {
      console.error = originalError;
      console.log = originalLog;
    }
  } finally {
    sqlite.close();
    fs.rmSync(dataDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});
