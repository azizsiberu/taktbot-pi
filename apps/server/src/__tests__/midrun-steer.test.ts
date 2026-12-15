import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { it } from 'node:test';
import { eq } from 'drizzle-orm';
import { createTaktApp } from '../app.js';
import type { ServerConfig } from '../config.js';
import { createDatabase } from '../db/index.js';
import { messages } from '../db/schema.js';
import { seedDefaultData } from '../db/seed.js';
import type { RunExecutionParams, RunExecutionResult } from '../runner/runner.js';
import { MockAgentRunner } from '../runner/mock-runner.js';
import { continuationPrompt, steerPromptAddition, steerVisibleNote } from '../services/live-steer.js';

const doneResult = (contentMd: string, conversationId: string | null = 'conv-1'): RunExecutionResult => ({
  conversationId,
  contentMd,
  thoughts: null,
  traces: [],
  segments: [],
  usage: null,
  durationSeconds: 0.2,
  status: 'done',
  errorMessage: null,
});

function harness() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'takt-steer-'));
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
    sessionSecret: 'test-secret',
    internalToken: 'test-internal',
    webDistDir: path.join(dir, 'no-dist'),
  };
  const created = createTaktApp({ config, db, runnerOverride: new MockAgentRunner() });
  return {
    ...created,
    db,
    sqlite,
    cleanup: () => {
      sqlite.close();
      fs.rmSync(dir, { recursive: true, force: true });
    },
  };
}

async function until(check: () => boolean) {
  for (let i = 0; i < 300; i++) {
    if (check()) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error('Timed out waiting for steer state');
}

it('folds a follow-up into a run that has not started instead of queueing a second bubble', async () => {
  const { dispatcher, db, queue, runner, cleanup } = harness();
  const calls: RunExecutionParams[] = [];
  runner.run = async (params) => {
    calls.push(params);
    return doneResult('Finished the first request.');
  };
  try {
    const first = dispatcher.dispatch('room_hq', 'Draft the outline');
    const second = dispatcher.dispatch('room_hq', 'Use a shorter outline');
    assert.equal(first.runs.length, 1);
    assert.equal(second.runs.length, 0, 'follow-up must not schedule another queued run');
    await until(() => !queue.isBusy('room_hq:bot_chief'));
    assert.equal(calls.length, 1);
    assert.ok(calls[0].prompt.includes('Draft the outline'));
    assert.ok(calls[0].prompt.includes('Use a shorter outline'));
    assert.ok(calls[0].prompt.includes(steerPromptAddition('Use a shorter outline').trim().slice(0, 40)));
    const bots = db
      .select()
      .from(messages)
      .where(eq(messages.roomId, 'room_hq'))
      .all()
      .filter((row) => row.senderType === 'bot' && row.id !== 'msg_hq_welcome');
    assert.equal(bots.length, 1);
    assert.equal(bots[0].status, 'done');
    assert.ok(!bots[0].contentMd.includes('Applying your follow-up:'));
    assert.ok(bots[0].contentMd.includes('Finished the first request.'));
    assert.ok(
      bots[0].createdAt > second.userMessage.createdAt,
      'steered bot bubble must render chronologically below the follow-up message'
    );
    assert.notEqual(bots[0].status, 'queued');
  } finally {
    await until(() => !queue.isBusy('room_hq:bot_chief'));
    cleanup();
  }
});

it('interrupts a running turn and continues the same bubble with the follow-up', async () => {
  const { dispatcher, db, queue, runner, cleanup } = harness();
  const calls: RunExecutionParams[] = [];
  let finish: ((result: RunExecutionResult) => void) | null = null;
  runner.run = (params) => {
    calls.push(params);
    return new Promise<RunExecutionResult>((resolve) => {
      finish = resolve;
    });
  };
  runner.cancel = () => {
    finish?.({
      ...doneResult('Partial work.', 'conv-live'),
      status: 'canceled',
      contentMd: 'Partial work.',
    });
    finish = null;
    return true;
  };
  try {
    dispatcher.dispatch('room_hq', 'Render the video');
    await until(() => calls.length === 1);
    const follow = dispatcher.dispatch('room_hq', 'Split the clips before joining them');
    assert.equal(follow.runs.length, 0);
    const midBots = db
      .select()
      .from(messages)
      .where(eq(messages.roomId, 'room_hq'))
      .all()
      .filter((row) => row.senderType === 'bot' && row.id !== 'msg_hq_welcome');
    assert.equal(midBots.length, 1, 'the follow-up must steer the live bubble');
    assert.ok(
      midBots[0].createdAt > follow.userMessage.createdAt,
      'steered live bubble must move below the user follow-up message'
    );
    assert.ok(!midBots[0].contentMd.includes('Applying your follow-up:'));
    await until(() => calls.length === 2);
    assert.equal(calls[1].conversationId, 'conv-live');
    assert.ok(calls[1].prompt.includes('Split the clips before joining them'));
    assert.ok(calls[1].prompt.includes('[Mid-run steering]'));
    finish?.(doneResult('Joined the clips.', 'conv-live'));
    await until(() => !queue.isBusy('room_hq:bot_chief'));
    const bots = db
      .select()
      .from(messages)
      .where(eq(messages.roomId, 'room_hq'))
      .all()
      .filter((row) => row.senderType === 'bot' && row.id !== 'msg_hq_welcome');
    assert.equal(bots.length, 1);
    assert.equal(bots[0].status, 'done');
    assert.ok(bots[0].contentMd.includes('Partial work.'));
    assert.ok(bots[0].contentMd.includes('Joined the clips.'));
  } finally {
    finish?.(doneResult('abandoned'));
    await new Promise((resolve) => setTimeout(resolve, 20));
    finish?.(doneResult('abandoned'));
    await until(() => !queue.isBusy('room_hq:bot_chief'));
    cleanup();
  }
});

it('builds steering copy without leaving a queued placeholder', () => {
  assert.match(steerVisibleNote('Split then join'), /^Applying your follow-up: Split then join/);
  assert.match(continuationPrompt(['Keep the intro']), /1\. Keep the intro/);
  assert.match(steerPromptAddition('Keep the intro'), /Mid-run steering from the user/);
});
