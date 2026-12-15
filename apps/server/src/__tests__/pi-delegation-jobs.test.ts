import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { serve } from '@hono/node-server';
import { eq } from 'drizzle-orm';
import type { ServerConfig } from '../config.js';
import { createTaktApp } from '../app.js';
import { createDatabase } from '../db/index.js';
import { seedDefaultData } from '../db/seed.js';
import { backgroundJobs, tasks } from '../db/schema.js';
import { MockAgentRunner } from '../runner/mock-runner.js';
import { connectPiInternalTools } from '../runner/pi-internal-tools.js';

test('Pi internal MCP bridge runs takt_delegate_task and takt_start_job end-to-end', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'takt-pi-delegation-jobs-'));
  const dataDir = path.join(tmpDir, 'data');
  const botsDir = path.join(tmpDir, 'bots');
  fs.mkdirSync(dataDir, { recursive: true });
  const { db, sqlite } = createDatabase(path.join(dataDir, 'takt.db'));
  const internalToken = 'parity-internal-token';
  seedDefaultData(db, botsDir, { port: 3001, internalToken });
  const config: ServerConfig = {
    port: 3001,
    host: '127.0.0.1',
    nodeEnv: 'test',
    dataDir,
    dbPath: path.join(dataDir, 'takt.db'),
    botsDir,
    agentRuntime: 'pi',
    printTimeout: '120',
    authPassword: '',
    authToken: '',
    disableAuth: true,
    sessionSecret: 'parity-session-secret',
    internalToken,
    webDistDir: path.join(tmpDir, 'web-dist'),
  };
  const ctx = createTaktApp({
    config,
    db,
    runnerOverride: new MockAgentRunner(),
  });
  let server: ReturnType<typeof serve> | null = null;
  let bridge: Awaited<ReturnType<typeof connectPiInternalTools>> | null = null;
  try {
    const port = await new Promise<number>((resolve) => {
      server = serve(
        { fetch: ctx.app.fetch, hostname: '127.0.0.1', port: 0 },
        (info) => resolve(info.port)
      );
    });

    const createBotRes = await fetch(`http://127.0.0.1:${port}/api/bots`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        handle: '@worker',
        name: 'Worker',
        tagline: 'Handles delegated tasks',
        permissionMode: 'workspace',
      }),
    });
    assert.equal(createBotRes.status, 201);
    const { bot: worker } = await createBotRes.json() as { bot: { id: string } };

    const sourceMessageId = 'msg_source_parity';
    const now = new Date().toISOString();
    sqlite
      .prepare(
        `INSERT INTO messages (id, room_id, sender_type, bot_id, content_md, status, created_at)
         VALUES (?, 'room_hq', 'user', NULL, 'run parity checks', 'done', ?)`
      )
      .run(sourceMessageId, now);
    const runId = 'run_source_parity';
    const credential = ctx.dispatcher.registerExternalRun(runId, 'room_hq', 'bot_chief', sourceMessageId);

    bridge = await connectPiInternalTools({
      botId: 'bot_chief',
      roomId: 'room_hq',
      runId,
      cwd: path.join(botsDir, 'chief'),
      apiUrl: `http://127.0.0.1:${port}`,
      internalToken,
      extraEnv: { TAKT_TASK_TOKEN: credential.token },
    });
    const toolNames = bridge.tools.map((tool) => tool.name);
    assert.ok(toolNames.includes('takt_delegate_task'));
    assert.ok(toolNames.includes('takt_start_job'));

    const delegateTool = bridge.tools.find((tool) => tool.name === 'takt_delegate_task');
    assert.ok(delegateTool);
    const delegateResult = await delegateTool.execute(
      'delegate_call',
      { bot: '@worker', prompt: 'Prepare a short parity report.', requestKey: 'parity-task-1', project: 'parity' },
      undefined,
      undefined,
      undefined
    );
    const delegateText = delegateResult.content[0]?.type === 'text' ? delegateResult.content[0].text : '';
    assert.notEqual(delegateResult.details.isError, true);
    assert.match(delegateText, /task/i);

    let completedTask: typeof tasks.$inferSelect | undefined;
    const taskDeadline = Date.now() + 8_000;
    while (Date.now() < taskDeadline) {
      completedTask = db.select().from(tasks).where(eq(tasks.targetBotId, worker.id)).get();
      if (completedTask?.status === 'completed') break;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    assert.equal(completedTask?.status, 'completed');
    assert.equal(completedTask?.prompt, 'Prepare a short parity report.');

    const jobTool = bridge.tools.find((tool) => tool.name === 'takt_start_job');
    assert.ok(jobTool);
    const jobResult = await jobTool.execute(
      'job_call',
      { label: 'Parity job', command: 'node -e "console.log(\'takt-job-ok\')"' },
      undefined,
      undefined,
      undefined
    );
    const jobText = jobResult.content[0]?.type === 'text' ? jobResult.content[0].text : '';
    assert.notEqual(jobResult.details.isError, true);
    const jobIdMatch = /"id"\s*:\s*"([^"]+)"/.exec(jobText);
    assert.ok(jobIdMatch, `expected job id in ${jobText}`);
    const jobId = jobIdMatch[1];

    let completedJob: typeof backgroundJobs.$inferSelect | undefined;
    const jobDeadline = Date.now() + 10_000;
    while (Date.now() < jobDeadline) {
      completedJob = db.select().from(backgroundJobs).where(eq(backgroundJobs.id, jobId)).get();
      if (completedJob && (completedJob.status === 'completed' || completedJob.status === 'failed')) break;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    assert.equal(completedJob?.status, 'completed');
    const jobLogsRes = await fetch(`http://127.0.0.1:${port}/api/jobs/${jobId}/logs`);
    assert.equal(jobLogsRes.status, 200);
    const jobLogs = await jobLogsRes.json() as { logs: string | string[] };
    const logText = Array.isArray(jobLogs.logs) ? jobLogs.logs.join('\\n') : String(jobLogs.logs);
    assert.match(logText, /takt-job-ok/);

    credential.release();
  } finally {
    if (bridge) await bridge.close().catch(() => {});
    await ctx.shutdown().catch(() => {});
    if (server) {
      (server as { closeAllConnections?: () => void }).closeAllConnections?.();
      await new Promise<void>((resolve) => server!.close(() => resolve()));
    }
    sqlite.close();
    fs.rmSync(tmpDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});



