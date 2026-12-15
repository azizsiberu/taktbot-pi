import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createDatabase } from '../db/index.js';
import { seedDefaultData } from '../db/seed.js';
import { MockAgentRunner } from '../runner/mock-runner.js';
import { SessionQueue } from '../runner/queue.js';
import { StreamHub } from '../runner/stream-hub.js';
import { MessageDispatcher } from '../services/dispatcher.js';

test('dispatcher runs and persists a response through the generic runner contract', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'takt-runner-contract-'));
  const { db, sqlite } = createDatabase(path.join(tmpDir, 'takt.db'));
  const botsDir = path.join(tmpDir, 'bots');
  seedDefaultData(db, botsDir);
  const runner = new MockAgentRunner();
  const streamHub = new StreamHub();
  const events: string[] = [];
  const unsubscribe = streamHub.subscribeGlobal((event) => events.push(event.type));
  const dispatcher = new MessageDispatcher({
    db,
    runner,
    queue: new SessionQueue(),
    streamHub,
    printTimeout: '60s',
    sessionSecret: '',
  });

  try {
    const roomId = 'room_hq';
    const response = dispatcher.dispatch(roomId, 'Reply using the generic runner.');
    assert.equal(response.runs.length, 1);

    const run = response.runs[0]!;
    for (let attempt = 0; attempt < 100; attempt += 1) {
      const row = sqlite.prepare('select status from messages where id = ?').get(run.messageId) as { status: string } | undefined;
      if (row?.status === 'done' || row?.status === 'error') break;
      await new Promise((resolve) => setTimeout(resolve, 10));
    }

    const message = sqlite.prepare('select content_md, status from messages where id = ?').get(run.messageId) as { content_md: string; status: string } | undefined;
    assert.equal(message?.status, 'done');
    assert.equal(message?.content_md, 'Mock runner completed the request.');
    assert.equal(runner.calls.length, 1);
    assert.ok(runner.calls[0]?.prompt.includes('Reply using the generic runner.'));
    assert.equal(runner.calls[0]?.bot.id, 'bot_chief');
    assert.deepEqual(events.includes('run.done'), true);
    assert.deepEqual(runner.listActiveRuns(), []);
  } finally {
    unsubscribe();
    sqlite.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
