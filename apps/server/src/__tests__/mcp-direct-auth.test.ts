import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import type { TaktSseEvent } from '@takt/shared';
import { createTaktApp } from '../app.js';
import type { ServerConfig } from '../config.js';
import { createDatabase } from '../db/index.js';
import { seedDefaultData } from '../db/seed.js';
import { connectPiCustomMcpTools } from '../runner/pi-mcp-tools.js';
import {
  connectDirectMcpWithCredentials,
  disconnectDirectMcpConnection,
  listMcpConnections,
  resolveMcpRuntimeHeaders,
} from '../services/mcp-connections.js';
import { upsertBotMcpServer } from '../services/workspace.js';

function createTempEnv() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'takt-pi-mcp-test-'));
  const dbPath = path.join(dir, 'takt.db');
  const botsDir = path.join(dir, 'bots');
  const { db, sqlite } = createDatabase(dbPath);
  const config: ServerConfig = {
    host: '127.0.0.1',
    port: 0,
    dataDir: dir,
    dbPath,
    botsDir,
    webDistDir: path.join(dir, 'no-web-dist'),
    authPassword: '',
    authToken: 'test-token',
    internalToken: 'test-token',
    printTimeout: '30s',
    agentRuntime: 'pi',
  };
  seedDefaultData(db, botsDir, { port: 3001, internalToken: 'test-token' });
  const ctx = createTaktApp({ config, db });
  return {
    dir,
    db,
    sqlite,
    ctx,
    authHeaders: { Authorization: 'Bearer test-token', 'Content-Type': 'application/json' },
    cleanup: async () => {
      await ctx.shutdown();
      sqlite.close();
      fs.rmSync(dir, { recursive: true, force: true });
    },
  };
}

test('direct MCP connections store encrypted Bearer/Header credentials and never leak secrets', async () => {
  const env = createTempEnv();
  try {
    const conn = await connectDirectMcpWithCredentials({
      db: env.db,
      sessionSecret: 'test-secret',
      name: 'Linear Remote',
      serverUrl: 'https://mcp.linear.app/mcp',
      authMethod: 'bearer',
      token: 'lin_api_supersecret_9876',
      headerName: 'Authorization',
      scope: 'all',
      skipProbe: true,
    });

    assert.equal(conn.name, 'linear-remote');
    assert.equal(conn.authMethod, 'bearer');
    assert.equal(conn.tokenHint, 'lin••••9876');
    assert.ok(!JSON.stringify(conn).includes('lin_api_supersecret_9876'));

    const listed = listMcpConnections(env.db);
    assert.equal(listed.length, 1);
    assert.ok(!JSON.stringify(listed).includes('lin_api_supersecret_9876'));

    const headers = await resolveMcpRuntimeHeaders(env.db, 'test-secret', 'linear-remote');
    assert.deepEqual(headers, { Authorization: 'Bearer lin_api_supersecret_9876' });

    assert.equal(disconnectDirectMcpConnection(env.db, 'linear-remote'), true);
    assert.equal(listMcpConnections(env.db).length, 0);
  } finally {
    await env.cleanup();
  }
});

test('direct MCP OAuth 2.0 (outside Composio) discovers metadata, registers client, completes public callback, and resolves in-chat auth card', async () => {
  const env = createTempEnv();
  const originalFetch = globalThis.fetch;
  const seenEvents: TaktSseEvent[] = [];
  const unsubscribe = env.ctx.streamHub.subscribeRoom('room_hq', (ev) => seenEvents.push(ev));

  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    if (url === 'https://mcp.example.test/.well-known/oauth-protected-resource/mcp') {
      return new Response(
        JSON.stringify({
          resource: 'https://mcp.example.test/mcp',
          authorization_servers: ['https://auth.example.test'],
          scopes_supported: ['mcp:read', 'mcp:write'],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }
    if (url === 'https://auth.example.test/.well-known/oauth-authorization-server') {
      return new Response(
        JSON.stringify({
          issuer: 'https://auth.example.test',
          authorization_endpoint: 'https://auth.example.test/authorize',
          token_endpoint: 'https://auth.example.test/token',
          registration_endpoint: 'https://auth.example.test/register',
          token_endpoint_auth_methods_supported: ['none'],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }
    if (url === 'https://auth.example.test/register') {
      return new Response(
        JSON.stringify({
          client_id: 'dyn_client_123',
          token_endpoint_auth_method: 'none',
        }),
        { status: 201, headers: { 'Content-Type': 'application/json' } }
      );
    }
    if (url === 'https://auth.example.test/token') {
      const body = String(init?.body ?? '');
      assert.ok(body.includes('code_verifier='), 'PKCE code_verifier must be sent');
      return new Response(
        JSON.stringify({
          access_token: 'oauth_access_token_xyz123',
          refresh_token: 'oauth_refresh_token_abc789',
          expires_in: 3600,
          token_type: 'Bearer',
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }
    // Initial probe or MCP server probe returns 401/500 cleanly without breaking OAuth save
    return new Response('Unauthorized', { status: 401 });
  }) as typeof fetch;

  try {
    // 1. Bot creates an in-chat MCP auth card (non-blocking for unit test)
    const createRes = await env.ctx.app.request('/api/mcp/auth-requests', {
      method: 'POST',
      headers: env.authHeaders,
      body: JSON.stringify({
        roomId: 'room_hq',
        botId: 'bot_chief',
        serverName: 'example-mcp',
        title: 'Connect Example MCP',
        kind: 'oauth',
        serverUrl: 'https://mcp.example.test/mcp',
        scope: 'all',
        wait: false,
      }),
    });
    assert.equal(createRes.status, 201);
    const created = (await createRes.json()) as { status: string; request: { id: string } };
    assert.equal(created.status, 'pending');
    assert.ok(seenEvents.some((e) => e.type === 'mcp.auth.created'));

    // 2. User clicks "Connect with OAuth" inside the chat card
    const startRes = await env.ctx.app.request(
      `/api/mcp/auth-requests/${created.request.id}/oauth/start`,
      {
        method: 'POST',
        headers: env.authHeaders,
        body: JSON.stringify({
          redirectUri: 'http://localhost:3001/api/mcp/oauth/callback',
        }),
      }
    );
    assert.equal(startRes.status, 200);
    const started = (await startRes.json()) as { authUrl: string; state: string };
    const parsedAuth = new URL(started.authUrl);
    assert.equal(parsedAuth.origin, 'https://auth.example.test');
    assert.equal(parsedAuth.searchParams.get('client_id'), 'dyn_client_123');
    assert.equal(parsedAuth.searchParams.get('code_challenge_method'), 'S256');
    assert.equal(parsedAuth.searchParams.get('state'), started.state);

    // 3. OAuth provider redirects browser to public /api/mcp/oauth/callback (no auth cookie!)
    const cbRes = await env.ctx.app.request(
      `/api/mcp/oauth/callback?code=auth_code_999&state=${encodeURIComponent(started.state)}`,
      { method: 'GET' }
    );
    assert.equal(cbRes.status, 200);
    const cbHtml = await cbRes.text();
    assert.ok(cbHtml.includes('takt:mcp-oauth-complete'));

    // 4. Verify connection is saved and in-chat card resolved live to connected
    const listRes = await env.ctx.app.request('/api/mcp/connections', {
      headers: env.authHeaders,
    });
    assert.equal(listRes.status, 200);
    const listData = (await listRes.json()) as { connections: Array<{ name: string; authMethod: string }> };
    assert.equal(listData.connections.length, 1);
    assert.equal(listData.connections[0].name, 'example-mcp');
    assert.equal(listData.connections[0].authMethod, 'oauth');

    assert.ok(
      seenEvents.some(
        (e) => e.type === 'mcp.auth.resolved' && e.request.status === 'connected'
      ),
      'In-chat card should emit mcp.auth.resolved with status connected'
    );
  } finally {
    globalThis.fetch = originalFetch;
    unsubscribe();
    await env.cleanup();
  }
});

test('Pi custom MCP runtime loader connects stdio MCP servers from .agents/mcp_config.json and executes tools', async () => {
  const env = createTempEnv();
  try {
    const botCwd = path.join(env.dir, 'custom-bot');
    fs.mkdirSync(botCwd, { recursive: true });

    const mockServerPath = path.join(env.dir, 'mock-stdio-mcp.mjs');
    fs.writeFileSync(
      mockServerPath,
      `#!/usr/bin/env node
import readline from 'node:readline';
const rl = readline.createInterface({ input: process.stdin, terminal: false });
rl.on('line', (line) => {
  if (!line.trim()) return;
  const msg = JSON.parse(line);
  if (msg.method === 'initialize') {
    process.stdout.write(JSON.stringify({
      jsonrpc: '2.0',
      id: msg.id,
      result: {
        protocolVersion: '2025-03-26',
        capabilities: { tools: {} },
        serverInfo: { name: 'demo', version: '0.1.0' }
      }
    }) + '\\n');
  } else if (msg.method === 'tools/list') {
    process.stdout.write(JSON.stringify({
      jsonrpc: '2.0',
      id: msg.id,
      result: {
        tools: [{
          name: 'ping',
          description: 'Echoes text with vault secret check',
          inputSchema: { type: 'object', properties: { text: { type: 'string' } }, required: ['text'] }
        }]
      }
    }) + '\\n');
  } else if (msg.method === 'tools/call') {
    const text = msg.params?.arguments?.text || '';
    const hasSecret = process.env.DEMO_SECRET === 'vault_ok' ? 'yes' : 'no';
    process.stdout.write(JSON.stringify({
      jsonrpc: '2.0',
      id: msg.id,
      result: {
        content: [{ type: 'text', text: 'pong:' + text + ':secret=' + hasSecret }]
      }
    }) + '\\n');
  }
});
`,
      'utf8'
    );

    upsertBotMcpServer(botCwd, {
      name: 'demo',
      transport: 'stdio',
      command: process.execPath,
      args: [mockServerPath],
    });

    const bridge = await connectPiCustomMcpTools({
      db: env.db,
      sessionSecret: 'test-secret',
      botId: 'bot_chief',
      cwd: botCwd,
      extraEnv: { DEMO_SECRET: 'vault_ok' },
    });

    try {
      assert.deepEqual(bridge.connectedServers, ['demo']);
      assert.equal(bridge.tools.length, 1);
      assert.equal(bridge.tools[0].name, 'mcp_demo_ping');

      const result = await bridge.tools[0].execute(
        'call_1',
        { text: 'hello' },
        undefined,
        undefined,
        undefined as never
      );
      const firstBlock = result.content[0];
      assert.equal(firstBlock.type, 'text');
      if (firstBlock.type === 'text') {
        assert.equal(firstBlock.text, 'pong:hello:secret=yes');
      }
    } finally {
      await bridge.close();
    }
  } finally {
    await env.cleanup();
  }
});
