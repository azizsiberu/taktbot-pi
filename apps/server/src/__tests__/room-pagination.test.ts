import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { it } from 'node:test';
import { createTaktApp } from '../app.js';
import type { ServerConfig } from '../config.js';
import { createDatabase } from '../db/index.js';
import { messages } from '../db/schema.js';
import { seedDefaultData } from '../db/seed.js';
import { MockAgentRunner } from '../runner/mock-runner.js';

it('paginates room messages with default limit=50, before cursor, and hasMore', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'takt-page-'));
  const dbPath = path.join(dir, 'data', 'takt.db');
  const { db, sqlite } = createDatabase(dbPath);
  seedDefaultData(db, path.join(dir, 'bots'));
  const config: ServerConfig = {
    port: 0,
    host: '127.0.0.1',
    nodeEnv: 'test',
    dataDir: path.join(dir, 'data'),
    dbPath,
    botsDir: path.join(dir, 'bots'),
    printTimeout: '60s',
    authPassword: '',
    authToken: '',
    disableAuth: true,
    sessionSecret: 'test-page-secret',
    internalToken: 'test-internal',
    webDistDir: path.join(dir, 'no-dist'),
  };
  const { app } = createTaktApp({ config, db, runnerOverride: new MockAgentRunner() });

  try {
    // Insert 75 messages strictly newer than the seeded welcome message (76 total)
    const baseMs = Date.now() + 60_000;
    for (let i = 1; i <= 75; i++) {
      db.insert(messages)
        .values({
          id: `msg_seq_${String(i).padStart(3, '0')}`,
          roomId: 'room_hq',
          senderType: i % 2 === 0 ? 'bot' : 'user',
          botId: i % 2 === 0 ? 'bot_chief' : null,
          contentMd: `Message #${i}`,
          status: 'done',
          createdAt: new Date(baseMs + i * 1000).toISOString(),
        })
        .run();
    }

    // Default page returns latest 50 messages in ascending order with hasMore = true
    const page1Res = await app.request('/api/rooms/room_hq/messages?limit=50');
    assert.equal(page1Res.status, 200);
    const page1 = (await page1Res.json()) as {
      messages: Array<{ id: string }>;
      hasMore: boolean;
      nextCursor: string | null;
    };
    assert.equal(page1.messages.length, 50);
    assert.equal(page1.messages[0].id, 'msg_seq_026');
    assert.equal(page1.messages[49].id, 'msg_seq_075');
    assert.equal(page1.hasMore, true);
    assert.equal(page1.nextCursor, 'msg_seq_026');

    // Load older page before msg_seq_026 -> returns remaining 26 messages (welcome + 001..025)
    const page2Res = await app.request(
      `/api/rooms/room_hq/messages?limit=50&before=${encodeURIComponent(page1.nextCursor!)}`
    );
    assert.equal(page2Res.status, 200);
    const page2 = (await page2Res.json()) as {
      messages: Array<{ id: string }>;
      hasMore: boolean;
      nextCursor: string | null;
    };
    assert.equal(page2.messages.length, 26);
    assert.equal(page2.messages[page2.messages.length - 1].id, 'msg_seq_025');
    assert.equal(page2.hasMore, false);
    assert.equal(page2.nextCursor, null);

    // Zero overlap between page2 and page1
    const p1Ids = new Set(page1.messages.map((m) => m.id));
    assert.ok(page2.messages.every((m) => !p1Ids.has(m.id)));
  } finally {
    sqlite.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
