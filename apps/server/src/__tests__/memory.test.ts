import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { it } from 'node:test';
import { eq } from 'drizzle-orm';
import { MEMORY_PROMPT_BUDGET_CHARS } from '@takt/shared';
import { createTaktApp } from '../app.js';
import type { ServerConfig } from '../config.js';
import { createDatabase, mapMessageRow } from '../db/index.js';
import { messages } from '../db/schema.js';
import { seedDefaultData } from '../db/seed.js';
import type { RunExecutionParams, RunExecutionResult } from '../runner/runner.js';
import { MockAgentRunner } from '../runner/mock-runner.js';
import { createSecret } from '../services/secrets.js';
import { buildMemoryPromptContext } from '../services/memories.js';

const doneResult = (text = 'Done.'): RunExecutionResult => ({
  conversationId: null,
  contentMd: text,
  thoughts: null,
  traces: [],
  segments: [],
  usage: null,
  durationSeconds: 0.5,
  status: 'done',
  errorMessage: null,
});

async function until(check: () => boolean) {
  for (let i = 0; i < 300; i++) {
    if (check()) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error('Timed out waiting for condition');
}

function setupTestServer() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'takt-memory-'));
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
    sessionSecret: 'test-memory-secret',
    internalToken: 'test-internal-token',
    webDistDir: path.join(dir, 'no-dist'),
  };
  const ctx = createTaktApp({ config, db, runnerOverride: new MockAgentRunner() });
  return {
    ...ctx,
    db,
    sqlite,
    config,
    cleanup: () => {
      sqlite.close();
      fs.rmSync(dir, { recursive: true, force: true });
    },
  };
}

it('enforces 3-tier scoping, group child-thread inheritance, and personal DM isolation', async () => {
  const { app, cleanup } = setupTestServer();
  try {
    const createBot = async (handle: string, name: string) => {
      const res = await app.request('/api/bots', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ handle, name, permissionMode: 'workspace' }),
      });
      assert.equal(res.status, 201);
      return ((await res.json()) as { bot: { id: string; cwd: string } }).bot;
    };

    const coder = await createBot('@coder', 'Coder');
    const writer = await createBot('@writer', 'Writer');

    // Verify takt-memory MCP is wired automatically to created bots
    const coderMcp = JSON.parse(
      fs.readFileSync(path.join(coder.cwd, '.agents', 'mcp_config.json'), 'utf8')
    );
    assert.ok(coderMcp.mcpServers['takt-memory'], 'takt-memory MCP should be wired to bots');

    // Create a group room + child thread under it
    const groupRes = await app.request('/api/rooms', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        title: 'billing-squad',
        type: 'group',
        participantBotIds: [coder.id, writer.id],
        defaultBotId: coder.id,
      }),
    });
    const groupRoom = ((await groupRes.json()) as { room: { id: string } }).room;

    const groupThreadRes = await app.request('/api/rooms', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        title: 'Webhook retry thread',
        type: 'group',
        parentRoomId: groupRoom.id,
        participantBotIds: [coder.id, writer.id],
        defaultBotId: coder.id,
      }),
    });
    const groupChildThread = ((await groupThreadRes.json()) as { room: { id: string } }).room;

    // Locate coder's personal DM root and create a child thread under it
    const roomsList = ((await (await app.request('/api/rooms')).json()) as {
      rooms: Array<{ id: string; type: string; defaultBotId: string | null; parentRoomId: string | null }>;
    }).rooms;
    const coderDmRoot = roomsList.find(
      (r) => r.type === 'direct' && r.defaultBotId === coder.id && !r.parentRoomId
    )!;
    const coderDmThreadRes = await app.request('/api/rooms', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        title: 'Coder Sub-thread',
        type: 'direct',
        parentRoomId: coderDmRoot.id,
        defaultBotId: coder.id,
      }),
    });
    const coderDmThread = ((await coderDmThreadRes.json()) as { room: { id: string } }).room;

    const botHeaders = (botId: string, roomId: string) => ({
      'Content-Type': 'application/json',
      Authorization: 'Bearer test-internal-token',
      'x-takt-bot-id': botId,
      'x-takt-room-id': roomId,
    });

    // 1. Coder in personal DM root saves without scope -> defaults to 'bot'
    const saveBotDefault = await app.request('/api/memories', {
      method: 'POST',
      headers: botHeaders(coder.id, coderDmRoot.id),
      body: JSON.stringify({
        title: 'Coder TypeScript Habit',
        contentMd: 'Prefer strict tsconfig and node:test.',
        pinned: true,
      }),
    });
    assert.equal(saveBotDefault.status, 201);
    assert.equal(((await saveBotDefault.json()) as { entry: { scope: string } }).entry.scope, 'bot');

    // 2. Coder saves a room-scoped note inside personal DM root -> must NOT leak to coderDmThread
    const saveDmRoomNote = await app.request('/api/memories', {
      method: 'POST',
      headers: botHeaders(coder.id, coderDmRoot.id),
      body: JSON.stringify({
        title: 'Private Root Scratchpad',
        contentMd: 'Only for root personal chat.',
        scope: 'room',
      }),
    });
    assert.equal(saveDmRoomNote.status, 201);

    const coderThreadVisible = (await (
      await app.request('/api/memories', { headers: botHeaders(coder.id, coderDmThread.id) })
    ).json()) as { entries: Array<{ title: string }> };
    assert.ok(
      coderThreadVisible.entries.some((e) => e.title === 'Coder TypeScript Habit'),
      'Bot-scoped memory carries across specialist threads'
    );
    assert.ok(
      !coderThreadVisible.entries.some((e) => e.title === 'Private Root Scratchpad'),
      'Personal DM room memory stays isolated per thread'
    );

    // 3. Writer cannot see Coder's bot memory or write to Coder's bot scope
    const writerVisible = (await (
      await app.request('/api/memories', { headers: botHeaders(writer.id, groupRoom.id) })
    ).json()) as { entries: Array<{ title: string }> };
    assert.ok(!writerVisible.entries.some((e) => e.title === 'Coder TypeScript Habit'));

    const crossBotWrite = await app.request('/api/memories', {
      method: 'POST',
      headers: botHeaders(writer.id, groupRoom.id),
      body: JSON.stringify({
        title: 'Spoof',
        contentMd: 'Should fail',
        scope: 'bot',
        botId: coder.id,
      }),
    });
    assert.equal(crossBotWrite.status, 403);

    // 4. Group room memory saved in child thread attaches to group root and is visible in both
    const saveGroupDefault = await app.request('/api/memories', {
      method: 'POST',
      headers: botHeaders(writer.id, groupChildThread.id),
      body: JSON.stringify({
        title: 'Billing API Spec',
        contentMd: 'Idempotency keys use `Idempotency-Key` header.',
        tags: ['Billing', 'API_Spec'],
      }),
    });
    assert.equal(saveGroupDefault.status, 201);
    const savedGroupEntry = ((await saveGroupDefault.json()) as {
      entry: { scope: string; roomId: string };
    }).entry;
    assert.equal(savedGroupEntry.scope, 'room');
    assert.equal(savedGroupEntry.roomId, groupRoom.id);

    const coderInGroup = (await (
      await app.request('/api/memories', { headers: botHeaders(coder.id, groupRoom.id) })
    ).json()) as { entries: Array<{ title: string }> };
    assert.ok(coderInGroup.entries.some((e) => e.title === 'Billing API Spec'));

    const chiefInHq = (await (
      await app.request('/api/memories', { headers: botHeaders('bot_chief', 'room_hq') })
    ).json()) as { entries: Array<{ title: string }> };
    assert.ok(
      !chiefInHq.entries.some((e) => e.title === 'Billing API Spec'),
      'Group room memory must not leak into unrelated rooms'
    );

    // 5. Explicit global save is visible to everyone
    const globalRes = await app.request('/api/memories', {
      method: 'POST',
      headers: botHeaders(coder.id, groupRoom.id),
      body: JSON.stringify({
        title: 'Company Tech Stack',
        slug: 'tech-stack',
        contentMd: 'Monorepo with Hono, Drizzle SQLite WAL, and React 19.',
        scope: 'global',
        pinned: true,
      }),
    });
    assert.equal(globalRes.status, 201);

    const chiefAfterGlobal = (await (
      await app.request('/api/memories', { headers: botHeaders('bot_chief', 'room_hq') })
    ).json()) as { entries: Array<{ slug: string }> };
    assert.ok(chiefAfterGlobal.entries.some((e) => e.slug === 'tech-stack'));
  } finally {
    cleanup();
  }
});

it('supports FTS5 search with punctuation safety, in-place slug upserts, export, and secret-leak blocking', async () => {
  const { app, db, config, cleanup } = setupTestServer();
  try {
    // Store an encrypted secret in Takt Secret Vault
    createSecret(
      db,
      config.sessionSecret!,
      {
        name: 'CUSTOM_INTERNAL_KEY',
        value: 'super-secret-vault-value-998877',
        scope: 'all',
      },
      config.dataDir
    );

    // Reject Vault secret leak
    const leakVaultRes = await app.request('/api/memories', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        title: 'Deploy Note',
        contentMd: 'Use token super-secret-vault-value-998877 for prod.',
        scope: 'global',
      }),
    });
    assert.equal(leakVaultRes.status, 400);

    // Reject raw API key pattern
    const leakPatternRes = await app.request('/api/memories', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        title: 'OpenAI Key',
        contentMd: `Key is sk-proj-${'A1b2C3d4E5f6G7h8I9j0K1l2M3n4'}`,
        scope: 'global',
      }),
    });
    assert.equal(leakPatternRes.status, 400);

    // Create + upsert by slug
    const first = await app.request('/api/memories', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        slug: ' tailwind-guide ',
        title: 'Tailwind v4 Guide',
        contentMd: 'Use CSS-first `@import "tailwindcss";` without legacy tailwind.config.js.',
        scope: 'global',
        tags: ['frontend', 'css'],
      }),
    });
    assert.equal(first.status, 201);

    const updated = await app.request('/api/memories', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        slug: 'tailwind-guide',
        title: 'Tailwind v4 Migration Guide',
        contentMd: 'Use `@theme` inline directives and Vite plugin `@tailwindcss/vite`.',
        scope: 'global',
        tags: ['frontend', 'tailwind'],
      }),
    });
    assert.equal(updated.status, 200);
    const updatedBody = (await updated.json()) as { action: string; entry: { id: string; title: string } };
    assert.equal(updatedBody.action, 'updated');

    // FTS5 search with special characters / punctuation should not throw SQLite FTS syntax error
    const searchRes = await app.request(
      `/api/memories?q=${encodeURIComponent('"@tailwindcss/vite" (migration): [v4]*')}`
    );
    assert.equal(searchRes.status, 200);
    const searchData = (await searchRes.json()) as {
      results: Array<{ entry: { slug: string }; snippet: string }>;
    };
    assert.equal(searchData.results.length, 1);
    assert.equal(searchData.results[0].entry.slug, 'tailwind-guide');

    // Markdown export includes frontmatter
    const exportRes = await app.request(
      `/api/memories/export?id=${encodeURIComponent(updatedBody.entry.id)}`
    );
    assert.equal(exportRes.status, 200);
    const exportedMd = await exportRes.text();
    assert.ok(exportedMd.includes('slug: tailwind-guide'));
    assert.ok(exportedMd.includes('@tailwindcss/vite'));

    // Deleting removes from FTS5 index too
    const delRes = await app.request(`/api/memories/${encodeURIComponent(updatedBody.entry.id)}`, {
      method: 'DELETE',
    });
    assert.equal(delRes.status, 200);

    const searchAfterDel = await app.request('/api/memories?q=tailwindcss');
    const afterDelData = (await searchAfterDel.json()) as { results: unknown[] };
    assert.equal(afterDelData.results.length, 0);
  } finally {
    cleanup();
  }
});

it('caps pinned prompt injection to budget, summarizes long pinned docs, records live mutation chips, and passes knowledgeRefs in delegations', async () => {
  const { app, db, runner, dispatcher, queue, cleanup } = setupTestServer();
  let finishSource!: () => void;
  let finishTarget!: () => void;
  const sourceGate = new Promise<void>((r) => {
    finishSource = r;
  });
  const targetGate = new Promise<void>((r) => {
    finishTarget = r;
  });
  const calls: RunExecutionParams[] = [];

  runner.run = async (params) => {
    calls.push(params);
    if (calls.length === 1) {
      await sourceGate;
      return doneResult('Saved context and delegated to @coder.');
    }
    if (params.roomId !== 'room_hq') {
      await targetGate;
      return doneResult('Implemented per attached architecture spec.');
    }
    return doneResult('All done.');
  };

  try {
    const botRes = await app.request('/api/bots', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ handle: '@coder', name: 'Coder', permissionMode: 'workspace' }),
    });
    const coder = ((await botRes.json()) as { bot: { id: string } }).bot;

    // Seed 10 large pinned global entries + 1 unpinned entry to verify 3,000-char cap + summary pointer
    for (let i = 1; i <= 10; i++) {
      const longDoc = `# Architecture Spec ${i}\n\n` + `Detailed specification paragraph ${i}. `.repeat(45);
      const res = await app.request('/api/memories', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          slug: `arch-spec-${i}`,
          title: `Architecture Spec ${i}`,
          summary: `Core summary for spec ${i}`,
          contentMd: longDoc,
          scope: 'global',
          pinned: true,
        }),
      });
      assert.equal(res.status, 201);
    }

    // Create a #hq room-only doc and a private @coder bot-only doc
    await app.request('/api/memories', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        slug: 'hq-roadmap',
        title: 'HQ Q4 Roadmap',
        contentMd: 'Launch Shared Memory & Knowledge Base with zero regressions.',
        scope: 'room',
        roomId: 'room_hq',
        pinned: false,
      }),
    });

    await app.request('/api/memories', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        slug: 'coder-secret-diary',
        title: 'Coder Private Note',
        contentMd: 'Private to @coder.',
        scope: 'bot',
        botId: coder.id,
      }),
    });

    const ctx = buildMemoryPromptContext(db, { roomId: 'room_hq', botId: 'bot_chief' });
    assert.ok(ctx.preview.usedChars <= MEMORY_PROMPT_BUDGET_CHARS);
    assert.ok(ctx.promptBlock.includes('takt_memory_read(slug: "arch-spec-'));
    assert.ok(ctx.promptBlock.includes('`hq-roadmap`'));

    // Start a run in #hq as @chief (do not @mention @coder in user prompt so defaultBotId @chief handles it)
    dispatcher.dispatch('room_hq', 'Remember our release freeze and assign the Q4 roadmap task');
    await until(() => calls.length === 1);
    const chiefCall = calls[0];
    assert.equal(chiefCall.bot.id, 'bot_chief');
    assert.ok(chiefCall.prompt.includes('[Takt Memory & Pinned Context:'));

    // Mid-run, @chief saves a memory using its run credentials -> attaches MemoryMutationReceipt to message
    const runSaveRes = await app.request('/api/memories', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer test-internal-token',
        'x-takt-run-id': chiefCall.runId,
        'x-takt-task-token': chiefCall.extraEnv!.TAKT_TASK_TOKEN,
      },
      body: JSON.stringify({
        slug: 'release-freeze',
        title: 'Release Freeze Window',
        contentMd: 'No Friday production deploys after 16:00 WIB.',
        scope: 'room',
        pinned: true,
      }),
    });
    assert.equal(runSaveRes.status, 201);

    // Attempting to delegate with @coder's private bot note must fail (chief cannot read coder's bot memory)
    const badDelegate = await app.request('/api/rooms/room_hq/tasks', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer test-internal-token',
      },
      body: JSON.stringify({
        runId: chiefCall.runId,
        token: chiefCall.extraEnv!.TAKT_TASK_TOKEN,
        targetBotId: coder.id,
        prompt: 'Build roadmap item.',
        requestKey: 'bad-ref',
        knowledgeRefs: ['coder-secret-diary'],
      }),
    });
    assert.equal(badDelegate.status, 400);

    // Delegating with #hq's room doc ('hq-roadmap') succeeds and injects the doc into @coder's task prompt!
    const okDelegate = await app.request('/api/rooms/room_hq/tasks', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer test-internal-token',
      },
      body: JSON.stringify({
        runId: chiefCall.runId,
        token: chiefCall.extraEnv!.TAKT_TASK_TOKEN,
        targetBotId: coder.id,
        prompt: 'Implement Q4 feature.',
        requestKey: 'ok-ref',
        knowledgeRefs: ['hq-roadmap'],
      }),
    });
    assert.equal(okDelegate.status, 201);

    await until(() => calls.length === 2);
    assert.ok(
      calls[1].prompt.includes('Launch Shared Memory & Knowledge Base with zero regressions.'),
      'Delegated specialist receives explicitly attached knowledgeRefs content'
    );

    finishSource();
    finishTarget();
    await until(
      () => !queue.isBusy('room_hq:bot_chief') && !queue.isBusy(`${calls[1].roomId}:${coder.id}`)
    );

    // Verify MemoryMutationReceipt persisted on @chief's completed message
    const chiefMsgRow = db
      .select()
      .from(messages)
      .where(eq(messages.id, chiefCall.messageId))
      .get()!;
    const chiefMsg = mapMessageRow(chiefMsgRow);
    assert.equal(chiefMsg.memoryMutations?.length, 1);
    assert.equal(chiefMsg.memoryMutations?.[0].slug, 'release-freeze');
    assert.equal(chiefMsg.memoryMutations?.[0].action, 'created');
  } finally {
    finishSource();
    finishTarget();
    await until(() => calls.every((c) => !queue.isBusy(`${c.roomId}:${c.bot.id}`)));
    cleanup();
  }
});
