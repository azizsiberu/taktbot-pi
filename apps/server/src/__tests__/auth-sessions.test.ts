import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import type { ServerConfig } from '../config.js';
import { createDatabase } from '../db/index.js';
import { createTaktApp } from '../app.js';
import { MockAgentRunner } from '../runner/mock-runner.js';

function cookieFromResponse(res: Response): string {
  const raw = res.headers.get('set-cookie') ?? '';
  const first = raw.split(';')[0];
  return first;
}

test('auth sessions, preferences, and password verification', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'takt-auth-'));
  const dbPath = path.join(tmpDir, 'takt.db');
  const { db, sqlite } = createDatabase(dbPath);
  const config: ServerConfig = {
    port: 0,
    host: '127.0.0.1',
    nodeEnv: 'test',
    dataDir: path.join(tmpDir, 'data'),
    dbPath,
    botsDir: path.join(tmpDir, 'bots'),
    printTimeout: '60s',
    authPassword: '',
    authToken: '',
    disableAuth: false,
    sessionSecret: 'test-session-secret-1234567890',
    internalToken: 'test-internal',
    webDistDir: path.join(tmpDir, 'no-dist'),
  };
  const ctx = createTaktApp({ config, db, runnerOverride: new MockAgentRunner() });

  try {
    const setup = await ctx.app.request('/api/auth/setup', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'user-agent': 'TestBrowser/1.0' },
      body: JSON.stringify({ name: 'Owner', username: 'owner', password: 'secret123' }),
    });
    assert.equal(setup.status, 201);
    const cookieA = cookieFromResponse(setup);
    assert.ok(cookieA.startsWith('takt_session='));

    // Preferences default and update
    const prefs1 = await ctx.app.request('/api/preferences', { headers: { cookie: cookieA } });
    assert.equal(prefs1.status, 200);
    const prefsPayload1 = (await prefs1.json()) as { preferences: Record<string, boolean> };
    assert.equal(prefsPayload1.preferences.notifyReplies, true);

    const patch = await ctx.app.request('/api/preferences', {
      method: 'PATCH',
      headers: { 'content-type': 'application/json', cookie: cookieA },
      body: JSON.stringify({ notifyMentions: false }),
    });
    assert.equal(patch.status, 200);
    const patched = (await patch.json()) as { preferences: Record<string, boolean> };
    assert.equal(patched.preferences.notifyMentions, false);
    assert.equal(patched.preferences.notifyReplies, true);

    // Second login creates a second tracked session
    const login2 = await ctx.app.request('/api/auth/login', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'user-agent': 'OtherDevice/2.0' },
      body: JSON.stringify({ username: 'owner', password: 'secret123' }),
    });
    assert.equal(login2.status, 200);
    const cookieB = cookieFromResponse(login2);

    const sessionsRes = await ctx.app.request('/api/auth/sessions', {
      headers: { cookie: cookieA },
    });
    assert.equal(sessionsRes.status, 200);
    const sessionsPayload = (await sessionsRes.json()) as {
      sessions: Array<{ id: string; current: boolean; userAgent: string }>;
    };
    assert.equal(sessionsPayload.sessions.length, 2);
    assert.equal(sessionsPayload.sessions.filter((s) => s.current).length, 1);
    const other = sessionsPayload.sessions.find((s) => !s.current);
    assert.ok(other);

    // Revoke the other session; its cookie stops working
    const revoke = await ctx.app.request(`/api/auth/sessions/${encodeURIComponent(other.id)}`, {
      method: 'DELETE',
      headers: { cookie: cookieA },
    });
    assert.equal(revoke.status, 200);
    const revokedList = (await revoke.json()) as { sessions: unknown[] };
    assert.equal(revokedList.sessions.length, 1);

    const denied = await ctx.app.request('/api/preferences', { headers: { cookie: cookieB } });
    assert.equal(denied.status, 401);

    // Password verification
    const wrong = await ctx.app.request('/api/auth/verify-password', {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie: cookieA },
      body: JSON.stringify({ password: 'wrong-password' }),
    });
    assert.equal(((await wrong.json()) as { ok: boolean }).ok, false);

    const right = await ctx.app.request('/api/auth/verify-password', {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie: cookieA },
      body: JSON.stringify({ password: 'secret123' }),
    });
    assert.equal(((await right.json()) as { ok: boolean }).ok, true);
  } finally {
    await ctx.shutdown();
    sqlite.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
