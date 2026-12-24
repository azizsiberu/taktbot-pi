import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { eq } from 'drizzle-orm';
import { createTaktApp } from '../app.js';
import type { ServerConfig } from '../config.js';
import { createDatabase } from '../db/index.js';
import { seedDefaultData } from '../db/seed.js';
import { bots, memoryEntries, messages, roomBotSessions, rooms } from '../db/schema.js';
import { createPiBuiltinTools } from '../runner/pi-builtin-tools.js';
import { upsertBotSkill } from '../services/workspace.js';
import type { TaktSseEvent } from '@takt/shared';

function createTestEnv(tmpDir: string) {
  const dbPath = path.join(tmpDir, 'data', 'takt.db');
  const botsDir = path.join(tmpDir, 'bots');
  const { db, sqlite } = createDatabase(dbPath);
  const internalToken = 'test-internal-token';
  seedDefaultData(db, botsDir, { port: 3001, internalToken });

  const config: ServerConfig = {
    port: 0,
    host: '127.0.0.1',
    nodeEnv: 'test',
    dataDir: path.join(tmpDir, 'data'),
    dbPath,
    botsDir,
    runtimeMode: 'mock',
    printTimeout: '10s',
    sessionSecret: 'test-session-secret',
    internalToken,
    webDistDir: path.join(tmpDir, 'web-dist'),
  };

  const { app, streamHub, dispatcher } = createTaktApp({ db, config });
  const authHeaders = { Authorization: `Bearer ${internalToken}` };
  return { db, sqlite, app, streamHub, dispatcher, config, authHeaders };
}

function callMcpTool(
  mcpPath: string,
  env: Record<string, string>,
  requests: Array<Record<string, unknown>>
): Promise<Array<Record<string, unknown>>> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [mcpPath], {
      stdio: ['pipe', 'pipe', 'pipe'],
      env: { ...process.env, ...env },
      shell: false,
    });
    const responses: Array<Record<string, unknown>> = [];
    let buf = '';
    child.stdout.on('data', (chunk: Buffer) => {
      buf += chunk.toString('utf8');
      let nl: number;
      while ((nl = buf.indexOf('\n')) !== -1) {
        const line = buf.slice(0, nl).trim();
        buf = buf.slice(nl + 1);
        if (line) responses.push(JSON.parse(line) as Record<string, unknown>);
      }
    });
    child.on('error', reject);
    child.on('close', () => resolve(responses));

    for (const req of requests) {
      child.stdin.write(JSON.stringify(req) + '\n');
    }
    child.stdin.end();
  });
}

describe('taktbot-pi cleanup, bot deletion, shared workspace, and vault shell', () => {
  it('clears room history with preserveRunId while preserving skills and memories', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'taktpi-cleanup-'));
    try {
      const { db, sqlite, app, streamHub, authHeaders } = createTestEnv(tmpDir);
      const now = new Date().toISOString();

      const botRes = await app.request('/api/bots', { headers: authHeaders });
      const { bots: botList } = (await botRes.json()) as { bots: Array<{ id: string; cwd: string }> };
      const chiefBot = botList.find((b) => b.id === 'bot_chief');
      assert.ok(chiefBot);
      upsertBotSkill(chiefBot.cwd, {
        slug: 'keep-me',
        name: 'keep-me',
        description: 'Should stay after chat clear',
        content: '# Keep Me',
      });

      db.insert(memoryEntries)
        .values({
          id: 'mem_1',
          slug: 'arch-note',
          scope: 'global',
          scopeKey: 'global',
          title: 'Architecture Note',
          summary: 'Keep durable knowledge',
          contentMd: 'Durable knowledge.',
          tagsJson: '[]',
          pinned: true,
          createdByType: 'user',
          createdAt: now,
          updatedAt: now,
        })
        .run();

      db.insert(messages)
        .values([
          {
            id: 'msg_old',
            roomId: 'room_hq',
            senderType: 'user',
            contentMd: 'Old message',
            status: 'done',
            createdAt: now,
          },
          {
            id: 'msg_active',
            roomId: 'room_hq',
            senderType: 'bot',
            botId: 'bot_chief',
            runId: 'run_active_1',
            contentMd: 'Clearing...',
            status: 'streaming',
            createdAt: now,
          },
        ])
        .run();

      db.insert(roomBotSessions)
        .values({
          roomId: 'room_hq',
          botId: 'bot_chief',
          agyConversationId: 'sess_old',
          lastActiveAt: now,
        })
        .run();

      const events: TaktSseEvent[] = [];
      const unsub = streamHub.subscribeGlobal((ev) => events.push(ev));

      const clearRes = await app.request('/api/rooms/room_hq/clear', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...authHeaders },
        body: JSON.stringify({ preserveRunId: 'run_active_1' }),
      });
      unsub();

      assert.equal(clearRes.status, 200);
      const remaining = db.select().from(messages).where(eq(messages.roomId, 'room_hq')).all();
      assert.equal(remaining.length, 1);
      assert.equal(remaining[0].id, 'msg_active');
      assert.equal(
        db.select().from(roomBotSessions).where(eq(roomBotSessions.roomId, 'room_hq')).all().length,
        0
      );
      assert.ok(events.some((e) => e.type === 'room.cleared' && e.roomId === 'room_hq'));

      const wsRes = await app.request('/api/bots/bot_chief/workspace', { headers: authHeaders });
      const ws = (await wsRes.json()) as { skills: Array<{ slug: string }> };
      assert.ok(ws.skills.some((s) => s.slug === 'keep-me'));
      assert.equal(db.select().from(memoryEntries).all().length, 1);

      sqlite.close();
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('deletes unused bots via takt_delete_bot, protects @chief, and supports cross-bot shared workspace', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'taktpi-bots-shared-'));
    let server: http.Server | null = null;
    try {
      const { db, sqlite, app, config, streamHub, authHeaders } = createTestEnv(tmpDir);

      server = http.createServer(async (req, res) => {
        const chunks: Buffer[] = [];
        for await (const chunk of req) chunks.push(chunk as Buffer);
        const body = chunks.length > 0 ? Buffer.concat(chunks) : undefined;
        const url = `http://127.0.0.1${req.url || '/'}`;
        const headers: Record<string, string> = {};
        for (const [k, v] of Object.entries(req.headers)) {
          if (typeof v === 'string') headers[k] = v;
        }
        const honoRes = await app.request(url, {
          method: req.method,
          headers,
          body: req.method === 'GET' || req.method === 'HEAD' ? undefined : body,
        });
        res.statusCode = honoRes.status;
        honoRes.headers.forEach((v, k) => res.setHeader(k, v));
        const arrBuf = await honoRes.arrayBuffer();
        res.end(Buffer.from(arrBuf));
      });
      await new Promise<void>((resolve) => server!.listen(0, '127.0.0.1', () => resolve()));
      const addr = server.address() as { port: number };
      const apiUrl = `http://127.0.0.1:${addr.port}`;

      // Create two specialist bots: @coder and @writer
      const coderRes = await app.request('/api/bots', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...authHeaders },
        body: JSON.stringify({ handle: '@coder', name: 'Coder' }),
      });
      assert.equal(coderRes.status, 201);
      const { bot: coder } = (await coderRes.json()) as { bot: { id: string; cwd: string } };

      const writerRes = await app.request('/api/bots', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...authHeaders },
        body: JSON.stringify({ handle: '@writer', name: 'Writer' }),
      });
      assert.equal(writerRes.status, 201);
      const { bot: writer } = (await writerRes.json()) as { bot: { id: string; cwd: string } };

      // @coder writes a file in its workspace
      fs.writeFileSync(path.join(coder.cwd, 'workspace', 'spec.md'), '# Shared Spec\nHello Writer!', 'utf8');

      const mcpPath = path.resolve(
        path.dirname(fileURLToPath(import.meta.url)),
        '../mcp/takt-control-mcp.mjs'
      );

      // @coder (with TAKT_TASK_ONLY=1) puts spec.md into Shared Workspace
      const coderMcp = await callMcpTool(
        mcpPath,
        {
          TAKT_API_URL: apiUrl,
          TAKT_INTERNAL_TOKEN: config.internalToken,
          TAKT_BOT_ID: coder.id,
          TAKT_TASK_ONLY: '1',
        },
        [
          { jsonrpc: '2.0', id: 1, method: 'initialize', params: {} },
          { jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} },
          {
            jsonrpc: '2.0',
            id: 3,
            method: 'tools/call',
            params: {
              name: 'takt_shared_put',
              arguments: { sourcePath: 'workspace/spec.md', sharedPath: 'handoff/spec.md' },
            },
          },
        ]
      );
      const coderTools = (coderMcp[1].result as { tools: Array<{ name: string }> }).tools.map((t) => t.name);
      assert.ok(coderTools.includes('takt_shared_put'));
      assert.ok(coderTools.includes('takt_shared_get'));
      assert.notEqual((coderMcp[2].result as { isError?: boolean }).isError, true);

      // @writer lists, reads, and pulls handoff/spec.md into its own workspace
      const writerMcp = await callMcpTool(
        mcpPath,
        {
          TAKT_API_URL: apiUrl,
          TAKT_INTERNAL_TOKEN: config.internalToken,
          TAKT_BOT_ID: writer.id,
          TAKT_TASK_ONLY: '1',
        },
        [
          { jsonrpc: '2.0', id: 1, method: 'initialize', params: {} },
          { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'takt_shared_list', arguments: {} } },
          {
            jsonrpc: '2.0',
            id: 3,
            method: 'tools/call',
            params: { name: 'takt_shared_read', arguments: { sharedPath: 'handoff/spec.md' } },
          },
          {
            jsonrpc: '2.0',
            id: 4,
            method: 'tools/call',
            params: { name: 'takt_shared_get', arguments: { sharedPath: 'handoff/spec.md' } },
          },
        ]
      );
      assert.notEqual((writerMcp[1].result as { isError?: boolean }).isError, true);
      assert.ok(
        JSON.stringify(writerMcp[2].result).includes('Hello Writer!')
      );
      assert.equal(
        fs.readFileSync(path.join(writer.cwd, 'workspace', 'spec.md'), 'utf8'),
        '# Shared Spec\nHello Writer!'
      );

      // @chief deletes @writer, and cannot delete @chief
      const events: TaktSseEvent[] = [];
      const unsub = streamHub.subscribeGlobal((ev) => events.push(ev));
      const chiefMcp = await callMcpTool(
        mcpPath,
        {
          TAKT_API_URL: apiUrl,
          TAKT_INTERNAL_TOKEN: config.internalToken,
          TAKT_BOT_ID: 'bot_chief',
          TAKT_ROOM_ID: 'room_hq',
        },
        [
          { jsonrpc: '2.0', id: 1, method: 'initialize', params: {} },
          {
            jsonrpc: '2.0',
            id: 2,
            method: 'tools/call',
            params: { name: 'takt_delete_bot', arguments: { bot: '@chief' } },
          },
          {
            jsonrpc: '2.0',
            id: 3,
            method: 'tools/call',
            params: { name: 'takt_delete_bot', arguments: { bot: '@writer', deleteWorkspace: true } },
          },
        ]
      );
      unsub();

      assert.equal((chiefMcp[1].result as { isError?: boolean }).isError, true);
      assert.notEqual((chiefMcp[2].result as { isError?: boolean }).isError, true);
      assert.equal(db.select().from(bots).where(eq(bots.id, writer.id)).get(), undefined);
      assert.equal(db.select().from(rooms).where(eq(rooms.id, `room_dm_${writer.id}`)).get(), undefined);
      assert.equal(fs.existsSync(writer.cwd), false);
      assert.ok(events.some((e) => e.type === 'bot.deleted' && e.botId === writer.id));

      sqlite.close();
    } finally {
      server?.close();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('exposes Secret Vault extraEnv variables to bot bash shell while hiding internal tokens', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'taktpi-vault-shell-'));
    try {
      const botWorkspace = path.join(tmpDir, 'bot-ws');
      const tools = createPiBuiltinTools({
        cwd: botWorkspace,
        permissionMode: 'full',
        extraEnv: {
          MY_VAULT_API_KEY: 'sk-vault-secret-123',
          TAKT_TASK_TOKEN: 'internal-secret-token',
          TAKT_INTERNAL_TOKEN: 'internal-secret-token',
        },
      });
      const bashTool = tools.find((t) => t.name === 'bash');
      assert.ok(bashTool);

      const res = await bashTool.execute(
        'call_1',
        { command: 'node -e "console.log(process.env.MY_VAULT_API_KEY + \'|\' + (process.env.TAKT_INTERNAL_TOKEN || \'none\'))"' },
        undefined,
        undefined,
        {} as never
      );
      const outputText = res.content
        .filter((c): c is { type: 'text'; text: string } => c.type === 'text')
        .map((c) => c.text)
        .join('\n');
      assert.ok(outputText.includes('sk-vault-secret-123|none'), `Unexpected bash output: ${outputText}`);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
