import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { it } from 'node:test';
import { createTaktApp } from '../app.js';
import type { ServerConfig } from '../config.js';
import { createDatabase } from '../db/index.js';
import { seedDefaultData } from '../db/seed.js';
import type { RunExecutionParams, RunExecutionResult } from '../runner/runner.js';
import { MockAgentRunner } from '../runner/mock-runner.js';

const done = (contentMd: string): RunExecutionResult => ({
  conversationId: null,
  contentMd,
  thoughts: null,
  traces: [],
  segments: [],
  usage: null,
  durationSeconds: 0.1,
  status: 'done',
  errorMessage: null,
});

it('reuses one specialist thread per project', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'takt-threads-'));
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
  const { app, runner, dispatcher, queue } = createTaktApp({ config, db, runnerOverride: new MockAgentRunner() });
  const calls: RunExecutionParams[] = [];
  let releaseSource!: () => void;
  const sourceGate = new Promise<void>((resolve) => {
    releaseSource = resolve;
  });
  runner.run = async (params) => {
    calls.push(params);
    if (calls.length === 1) {
      await sourceGate;
      return done('Task assigned.');
    }
    return done('Done.');
  };

  const send = (url: string, payload: unknown) =>
    app.request(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer test-internal' },
      body: JSON.stringify(payload),
    });

  try {
    const botRes = await app.request('/api/bots', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ handle: '@specialist', name: 'Specialist', permissionMode: 'workspace' }),
    });
    assert.equal(botRes.status, 201);
    const { bot } = (await botRes.json()) as { bot: { id: string } };
    dispatcher.dispatch('room_hq', 'Please assign this task');
    for (let i = 0; i < 300 && calls.length < 1; i++) {
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    const source = calls[0];
    const taskUrl = '/api/rooms/room_hq/tasks';
    const base = {
      runId: source.runId,
      token: source.extraEnv!.TAKT_TASK_TOKEN,
      targetBotId: bot.id,
    };
    const firstRes = await send(taskUrl, {
      ...base,
      prompt: 'Create a video with the agreed brief.',
      requestKey: 'video-1',
      project: 'Launch video',
    });
    assert.equal(firstRes.status, 201, await firstRes.clone().text());
    const first = ((await firstRes.json()) as { task: { targetRoomId: string } }).task;

    const secondRes = await send(taskUrl, {
      ...base,
      prompt: 'Add captions to the same video.',
      requestKey: 'video-2',
      project: 'launch   video',
    });
    assert.equal(secondRes.status, 201, await secondRes.clone().text());
    const second = ((await secondRes.json()) as { task: { targetRoomId: string } }).task;
    assert.equal(second.targetRoomId, first.targetRoomId);

    const otherRes = await send(taskUrl, {
      ...base,
      prompt: 'Write a separate blog post.',
      requestKey: 'blog-1',
      project: 'Blog',
    });
    const other = ((await otherRes.json()) as { task: { targetRoomId: string } }).task;
    assert.notEqual(other.targetRoomId, first.targetRoomId);

    const freshRes = await send(taskUrl, {
      ...base,
      prompt: 'Start a new launch thread.',
      requestKey: 'video-3',
      project: 'Launch video',
      newThread: true,
    });
    const fresh = ((await freshRes.json()) as { task: { targetRoomId: string } }).task;
    assert.notEqual(fresh.targetRoomId, first.targetRoomId);

    const pinnedRes = await send(taskUrl, {
      ...base,
      prompt: 'Keep going on the first thread.',
      requestKey: 'video-4',
      threadId: first.targetRoomId,
    });
    const pinned = ((await pinnedRes.json()) as { task: { targetRoomId: string } }).task;
    assert.equal(pinned.targetRoomId, first.targetRoomId);

    const missing = await send(taskUrl, {
      ...base,
      prompt: 'Missing thread.',
      requestKey: 'video-5',
      threadId: 'room_does_not_exist',
    });
    assert.equal(missing.status, 400);

    const rooms = ((await (await app.request('/api/rooms')).json()) as {
      rooms: Array<{ id: string; projectKey?: string | null }>;
    }).rooms;
    assert.equal(rooms.find((room) => room.id === first.targetRoomId)?.projectKey, 'launch video');
    assert.equal(rooms.find((room) => room.id === other.targetRoomId)?.projectKey, 'blog');

    for (let i = 0; i < 300 && calls.filter((call) => call.roomId === first.targetRoomId).length < 3; i++) {
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    const targetCalls = calls.filter((call) => call.roomId === first.targetRoomId);
    assert.equal(targetCalls.length, 3);
    assert.match(targetCalls[0].prompt, /new project thread/);
    assert.match(targetCalls.at(-1)!.prompt, /existing project thread/);
  } finally {
    releaseSource();
    let stable = 0;
    let lastCount = -1;
    for (let i = 0; i < 400; i++) {
      const busy = calls.some((call) => queue.isBusy(`${call.roomId}:${call.bot.id}`));
      if (!busy && calls.length === lastCount) stable += 1;
      else stable = 0;
      lastCount = calls.length;
      if (stable >= 5) break;
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    sqlite.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
