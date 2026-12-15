import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { it } from 'node:test';
import { eq } from 'drizzle-orm';
import { createTaktApp } from '../app.js';
import type { ServerConfig } from '../config.js';
import { createDatabase } from '../db/index.js';
import { messages, tasks } from '../db/schema.js';
import { seedDefaultData } from '../db/seed.js';
import type { RunExecutionParams, RunExecutionResult } from '../runner/runner.js';
import { MockAgentRunner } from '../runner/mock-runner.js';

const result = (status: RunExecutionResult['status'] = 'done'): RunExecutionResult => ({
  conversationId: null, contentMd: status === 'done' ? 'Finished the requested deliverable.' : '',
  thoughts: null, traces: [], segments: [], usage: null, durationSeconds: 1, status,
  errorMessage: status === 'error' ? 'Execution failed.' : null,
});

async function until(check: () => boolean) {
  for (let i = 0; i < 300; i++) {
    if (check()) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error('Timed out waiting for task state');
}

for (const outcome of ['done', 'error', 'canceled', 'throw', 'self'] as const) {
  it(`hands off work privately and reports ${outcome} exactly once`, async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'takt-task-'));
    const dbPath = path.join(dir, 'data', 'takt.db');
    const { db, sqlite } = createDatabase(dbPath);
    seedDefaultData(db, path.join(dir, 'bots'));
    const config: ServerConfig = {
      port: 0, host: '127.0.0.1', nodeEnv: 'test', dataDir: path.join(dir, 'data'), dbPath,
      botsDir: path.join(dir, 'bots'), printTimeout: '60s',
      authPassword: '', authToken: '', disableAuth: true, sessionSecret: 'test-secret',
      internalToken: 'test-internal', webDistDir: path.join(dir, 'no-dist'),
    };
    const { app, runner, dispatcher, queue } = createTaktApp({ config, db, runnerOverride: new MockAgentRunner() });
    const calls: RunExecutionParams[] = [];
    const sourceRoomId = outcome === 'done' || outcome === 'self' ? 'room_hq' : 'room_dm_chief';
    let finishSource!: () => void;
    let finishTarget!: () => void;
    const sourceGate = new Promise<void>((resolve) => { finishSource = resolve; });
    const targetGate = new Promise<void>((resolve) => { finishTarget = resolve; });
    runner.run = async (params) => {
      calls.push(params);
      if (calls.length === 1) { await sourceGate; return { ...result(), contentMd: 'Task assigned to @specialist' }; }
      if (params.roomId !== sourceRoomId) {
        await targetGate;
        if (outcome === 'throw') throw new Error('Runner crashed.');
        return result(outcome === 'self' ? 'done' : outcome);
      }
      return { ...result(), contentMd: 'Report received from @specialist' };
    };
    try {
      const botRes = await app.request('/api/bots', { method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ handle: '@specialist', name: 'Specialist', permissionMode: 'workspace' }) });
      assert.equal(botRes.status, 201);
      const { bot } = await botRes.json() as { bot: { id: string; cwd: string } };
      const targetBotId = outcome === 'self' ? 'bot_chief' : bot.id;
      const roomRows = await (await app.request('/api/rooms')).json() as { rooms: Array<{ id: string; type: string; defaultBotId: string; parentRoomId: string | null }> };
      const targetRoot = roomRows.rooms.find((r) => r.type === 'direct' && r.defaultBotId === targetBotId && !r.parentRoomId)!;
      db.insert(messages).values({ id: 'private_history', roomId: targetRoot.id, senderType: 'user',
        contentMd: 'PRIVATE_UNRELATED_HISTORY', createdAt: new Date().toISOString() }).run();
      dispatcher.dispatch(sourceRoomId, 'Please assign this task');
      await until(() => calls.length === 1);
      const source = calls[0];
      const body = { runId: source.runId, token: source.extraEnv!.TAKT_TASK_TOKEN,
        targetBotId, prompt: 'Create a video with the agreed brief.', requestKey: 'video-1' };
      const send = (url: string, payload: unknown) => app.request(url, { method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer test-internal' }, body: JSON.stringify(payload) });
      const taskUrl = `/api/rooms/${sourceRoomId}/tasks`;
      const invalid = await send(taskUrl, { ...body, token: 'forged' });
      assert.equal(invalid.status, 403);
      const foreignRoomId = targetRoot.id !== sourceRoomId ? targetRoot.id : 'room_dm_chief';
      assert.equal((await send(`/api/rooms/${foreignRoomId}/tasks`, body)).status, 403);
      const res = await send(taskUrl, body);
      assert.equal(res.status, 201, await res.clone().text());
      const { task } = await res.json() as { task: typeof tasks.$inferSelect };
      const retry = await send(taskUrl, body);
      assert.equal((await retry.json() as { task: { id: string } }).task.id, task.id);
      assert.equal((await send(taskUrl, { ...body, prompt: 'different' })).status, 400);
      assert.equal(db.select().from(tasks).all().length, 1);
      await until(() => calls.length === 2);
      assert.equal(calls[1].roomId, task.targetRoomId);
      assert.equal(calls[1].bot.id, targetBotId);
      assert.equal(calls[1].conversationId, null);
      assert.ok(!calls[1].prompt.includes('PRIVATE_UNRELATED_HISTORY'));
      assert.ok(calls[1].prompt.includes(body.prompt));
      const targetCredential = { runId: calls[1].runId, token: calls[1].extraEnv!.TAKT_TASK_TOKEN };
      assert.equal((await send(`/api/rooms/${task.targetRoomId}/tasks/${task.id}/status`, targetCredential)).status, 200);
      assert.equal((await send(`${taskUrl}/${task.id}/status`, targetCredential)).status, 403);
      const targetMessages = db.select().from(messages).where(eq(messages.roomId, task.targetRoomId)).all();
      assert.ok(targetMessages.every((m) => m.senderType !== 'bot' || m.botId === targetBotId));
      assert.equal(targetMessages[0].delegationKind, 'task');
      assert.equal((await send(`/api/rooms/${targetRoot.id}/messages`, { content: 'inject' })).status, 403);
      const statusRes = await send(`${taskUrl}/${task.id}/status`, body);
      assert.equal((await statusRes.json() as { task: { status: string } }).task.status, 'in_progress');
      // A valid credential still cannot start an unbounded delegation chain.
      db.update(messages).set({ relayHop: 3 }).where(eq(messages.id, source.messageId)).run();
      assert.equal((await send(taskUrl, { ...body, requestKey: 'too-deep' })).status, 429);
      finishSource();
      finishTarget();
      await until(() => !!db.select().from(tasks).where(eq(tasks.id, task.id)).get()?.reportMessageId);
      await until(() => !queue.isBusy(`${sourceRoomId}:bot_chief`) && !queue.isBusy(`${task.targetRoomId}:${targetBotId}`));
      const saved = db.select().from(tasks).where(eq(tasks.id, task.id)).get()!;
      assert.equal(saved.status, outcome === 'done' || outcome === 'self' ? 'completed' : outcome === 'canceled' ? 'canceled' : 'failed');
      const report = db.select().from(messages).where(eq(messages.id, saved.reportMessageId!)).get()!;
      assert.equal(report.roomId, sourceRoomId);
      assert.equal(report.delegationKind, 'report');
      assert.equal(report.botId, null);
      const sentReceipt = db.select().from(messages).where(eq(messages.id, saved.sourceReceiptId!)).get()!;
      assert.equal(JSON.parse(sentReceipt.delegationTaskJson!).taskStatus, saved.status);
      assert.equal(calls.at(-1)!.bot.id, 'bot_chief');
      assert.equal(calls.length, 3, 'explicit handoffs and reports must not auto-relay again');
      dispatcher.reconcileStaleMessages();
      assert.equal(db.select().from(messages).all().filter((m) => m.delegationKind === 'report').length, 1);
      assert.equal((await send(taskUrl, body)).status, 403, 'run credentials expire');
      const mcp = JSON.parse(fs.readFileSync(path.join(bot.cwd, '.agents', 'mcp_config.json'), 'utf8'));
      assert.equal(mcp.mcpServers['takt-tasks'].env.TAKT_TASK_ONLY, '1');
      if (outcome === 'done') {
        // Simulate a crash after the result was saved but before the report was sent.
        const recoveredMessageId = 'recovered-result';
        db.insert(messages).values({ id: recoveredMessageId, roomId: task.targetRoomId, senderType: 'bot',
          botId: targetBotId, contentMd: 'Result saved before restart', status: 'done', createdAt: new Date().toISOString() }).run();
        db.insert(tasks).values({ ...task, id: 'recovered-task', requestKey: 'recovered', messageId: recoveredMessageId,
          status: 'in_progress', reportMessageId: null }).run();
        dispatcher.reconcileStaleMessages();
        dispatcher.reconcileStaleMessages();
        assert.equal(db.select().from(tasks).where(eq(tasks.id, 'recovered-task')).get()!.status, 'completed');
        assert.equal(db.select().from(messages).all().filter((m) => m.delegationKind === 'report').length, 2);
        await until(() => !queue.isBusy(`${sourceRoomId}:bot_chief`));
      }
    } finally {
      finishSource(); finishTarget();
      await until(() => calls.every((call) => !queue.isBusy(`${call.roomId}:${call.bot.id}`)));
      sqlite.close();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
}
