import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createDatabase } from '../db/index.js';
import { seedDefaultData } from '../db/seed.js';
import { connectPiComposioTools } from '../runner/pi-composio-tools.js';
import { setComposioToolkitAccess } from '../services/composio.js';

interface FakeMcpServer {
  url: string;
  calls: Array<{ name: string; args: Record<string, unknown>; authorization?: string }>;
  close(): Promise<void>;
}

async function startFakeMcpServer(): Promise<FakeMcpServer> {
  const calls: FakeMcpServer['calls'] = [];
  const sockets = new Set<import('node:net').Socket>();
  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (chunk) => chunks.push(Buffer.from(chunk)));
    req.on('end', () => {
      if (req.method !== 'POST') {
        res.writeHead(202);
        res.end();
        return;
      }
      let message: Record<string, unknown> = {};
      try {
        message = JSON.parse(Buffer.concat(chunks).toString('utf8')) as Record<string, unknown>;
      } catch {
        res.writeHead(400);
        res.end();
        return;
      }
      if (message.id === undefined) {
        res.writeHead(202);
        res.end();
        return;
      }
      const method = String(message.method ?? '');
      const params = (message.params ?? {}) as Record<string, unknown>;
      let result: unknown;
      if (method === 'initialize') {
        result = {
          protocolVersion: typeof params.protocolVersion === 'string' ? params.protocolVersion : '2025-06-18',
          capabilities: { tools: {} },
          serverInfo: { name: 'fake-composio', version: '1.0.0' },
        };
      } else if (method === 'tools/list') {
        result = {
          tools: [
            {
              name: 'gmail_send_email',
              description: 'Send an email.',
              inputSchema: {
                type: 'object',
                properties: { to: { type: 'string' } },
                required: ['to'],
              },
            },
            {
              name: 'github_create_issue',
              description: 'Unauthorized toolkit tool that must not be discovered.',
              inputSchema: { type: 'object', properties: {} },
            },
            {
              name: 'COMPOSIO_SEARCH_TOOLS',
              description: 'Search authorized Composio tools.',
              inputSchema: { type: 'object', properties: {} },
            },
          ],
        };
      } else if (method === 'tools/call') {
        const name = String(params.name ?? '');
        const args = (params.arguments ?? {}) as Record<string, unknown>;
        calls.push({ name, args, authorization: req.headers.authorization });
        if (args.to === 'timeout') {
          setTimeout(() => {
            if (!res.writableEnded) {
              res.writeHead(200, { 'content-type': 'application/json' });
              res.end(JSON.stringify({ jsonrpc: '2.0', id: message.id, result: { content: [] } }));
            }
          }, 2_000);
          return;
        }
        result = {
          content: [{ type: 'text', text: `sent email to ${String(args.to ?? '')}` }],
          isError: false,
        };
      } else {
        result = {};
      }
      if (!res.writableEnded) {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ jsonrpc: '2.0', id: message.id, result }));
      }
    });
  });
  server.on('connection', (socket) => {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  assert.ok(address && typeof address === 'object');
  return {
    url: `http://127.0.0.1:${address.port}/mcp`,
    calls,
    close: async () => {
      for (const socket of sockets) socket.destroy();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

function setupDb(tmpDir: string) {
  const { db, sqlite } = createDatabase(path.join(tmpDir, 'takt.db'));
  seedDefaultData(db, path.join(tmpDir, 'bots'));
  const now = new Date().toISOString();
  sqlite
    .prepare(
      `INSERT INTO bots (id, handle, name, cwd, permission_mode, system_rules, is_active, created_at, updated_at)
       VALUES (?, ?, ?, ?, 'workspace', '', 1, ?, ?)`
    )
    .run('bot_denied', '@denied', 'Denied', path.join(tmpDir, 'bots', 'denied'), now, now);
  return { db, sqlite };
}

test('Pi Composio tools expose only authorized toolkits, enforce runtime revocation, and time out cleanly', async () => {
  const server = await startFakeMcpServer();
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'takt-pi-composio-'));
  const { db, sqlite } = setupDb(tmpDir);
  try {
    sqlite
      .prepare('INSERT INTO composio_bot_toolkits (bot_id, toolkit_slug, created_at) VALUES (?, ?, ?)')
      .run('bot_chief', 'gmail', new Date().toISOString());

    const connection = {
      url: server.url,
      headers: { Authorization: 'Bearer runtime-mcp-secret' },
      toolkitSlugs: ['gmail'],
    };
    const bridge = await connectPiComposioTools({
      db,
      sessionSecret: 'test-secret',
      botId: 'bot_chief',
      requestTimeoutMs: 250,
      getConnection: async () => connection,
      refreshConnection: async () => connection,
    });
    assert.ok(bridge);
    try {
      const names = bridge.tools.map((tool) => tool.name).sort();
      assert.deepEqual(names, ['composio_composio_search_tools', 'composio_gmail_send_email']);
      assert.equal(names.includes('composio_github_create_issue'), false);

      const sendTool = bridge.tools.find((tool) => tool.name === 'composio_gmail_send_email');
      assert.ok(sendTool);
      const sent = await sendTool.execute('call_1', { to: 'owner@example.com' }, undefined, undefined, undefined);
      assert.match(sent.content[0]?.type === 'text' ? sent.content[0].text : '', /sent email to owner@example.com/);
      assert.equal(server.calls[0]?.authorization, 'Bearer runtime-mcp-secret');

      const timedOut = await sendTool.execute('call_2', { to: 'timeout' }, undefined, undefined, undefined);
      assert.match(timedOut.content[0]?.type === 'text' ? timedOut.content[0].text : '', /Composio connection failed/i);
      assert.equal(timedOut.details.isError, true);

      await setComposioToolkitAccess({
        db,
        sessionSecret: 'test-secret',
        botId: 'bot_chief',
        toolkitSlug: 'gmail',
        enabled: false,
      });
      const callsBeforeRevoked = server.calls.length;
      const revoked = await sendTool.execute('call_3', { to: 'owner@example.com' }, undefined, undefined, undefined);
      assert.match(revoked.content[0]?.type === 'text' ? revoked.content[0].text : '', /no longer authorized/i);
      assert.equal(server.calls.length, callsBeforeRevoked);
    } finally {
      await bridge.close();
    }

    const denied = await connectPiComposioTools({
      db,
      sessionSecret: 'test-secret',
      botId: 'bot_denied',
      getConnection: async () => null,
    });
    assert.equal(denied, null);
  } finally {
    sqlite.close();
    await server.close();
    fs.rmSync(tmpDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

test('Pi Composio tool initialization converts outages and handshake failures into bounded errors', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'takt-pi-composio-outage-'));
  const { db, sqlite } = setupDb(tmpDir);
  try {
    await assert.rejects(
      () => connectPiComposioTools({
        db,
        sessionSecret: 'test-secret',
        botId: 'bot_chief',
        getConnection: async () => {
          throw new Error('network down with secret sk-live-should-not-appear');
        },
      }),
      (error: Error) => /temporarily unavailable/i.test(error.message) && !/sk-live/.test(error.message)
    );

    let refreshCalls = 0;
    await assert.rejects(
      () => connectPiComposioTools({
        db,
        sessionSecret: 'test-secret',
        botId: 'bot_chief',
        connectTimeoutMs: 150,
        getConnection: async () => ({
          url: 'http://127.0.0.1:1/unreachable',
          headers: {},
          toolkitSlugs: ['gmail'],
        }),
        refreshConnection: async () => {
          refreshCalls += 1;
          throw new Error('refresh outage');
        },
      }),
      /temporarily unavailable/i
    );
    assert.equal(refreshCalls, 1);
  } finally {
    sqlite.close();
    fs.rmSync(tmpDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});
