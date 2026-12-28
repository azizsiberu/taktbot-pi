import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import http from 'node:http';
import path from 'node:path';
import readline from 'node:readline';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const CONTROL_MCP_PATH = path.resolve(__dirname, '../mcp/takt-control-mcp.mjs');

async function callControlTool(apiUrl: string, toolName: string, args: Record<string, unknown> = {}) {
  const child = spawn(process.execPath, [CONTROL_MCP_PATH], {
    env: {
      ...process.env,
      TAKT_API_URL: apiUrl,
      TAKT_BOT_ID: 'bot_chief',
      TAKT_INTERNAL_TOKEN: 'test-token',
    },
    stdio: ['pipe', 'pipe', 'pipe'],
  });

  const rl = readline.createInterface({ input: child.stdout, terminal: false });
  const responses = new Map<number, Record<string, unknown>>();
  const waiters = new Map<number, (msg: Record<string, unknown>) => void>();

  rl.on('line', (line) => {
    if (!line.trim()) return;
    const msg = JSON.parse(line) as { id?: number } & Record<string, unknown>;
    if (typeof msg.id === 'number') {
      const waiter = waiters.get(msg.id);
      if (waiter) {
        waiters.delete(msg.id);
        waiter(msg);
      } else {
        responses.set(msg.id, msg);
      }
    }
  });

  const rpc = (id: number, method: string, params: Record<string, unknown>) =>
    new Promise<Record<string, unknown>>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`RPC ${method} timed out`)), 5000);
      const finish = (msg: Record<string, unknown>) => {
        clearTimeout(timer);
        resolve(msg);
      };
      const existing = responses.get(id);
      if (existing) {
        responses.delete(id);
        finish(existing);
      } else {
        waiters.set(id, finish);
      }
      child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
    });

  try {
    await rpc(1, 'initialize', { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'test', version: '0.1.0' } });
    const res = await rpc(2, 'tools/call', { name: toolName, arguments: args });
    return res.result as { content: Array<{ type: string; text: string }>; isError?: boolean };
  } finally {
    rl.close();
    child.kill('SIGTERM');
  }
}

test('@chief can list connected providers/models and configure bot providerId/modelId', async () => {
  const botsState: Array<{
    id: string;
    handle: string;
    name: string;
    providerId: string | null;
    modelId: string | null;
    model: string | null;
  }> = [
    {
      id: 'bot_chief',
      handle: '@chief',
      name: 'Chief of Staff',
      providerId: 'openai-codex',
      modelId: 'gpt-5.3-codex',
      model: 'openai-codex/gpt-5.3-codex',
    },
  ];

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url || '/', 'http://127.0.0.1');
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(Buffer.from(chunk));
    const bodyText = Buffer.concat(chunks).toString('utf8');
    const body = bodyText ? JSON.parse(bodyText) : {};

    res.setHeader('Content-Type', 'application/json');

    if (req.method === 'GET' && url.pathname === '/api/pi/providers') {
      res.end(
        JSON.stringify({
          providers: [
            { id: 'openai-codex', name: 'OpenAI Codex', configured: true, authType: 'oauth' },
            { id: 'anthropic', name: 'Anthropic', configured: true, authType: 'api_key' },
            { id: 'xai', name: 'xAI', configured: false, authType: null },
          ],
        })
      );
      return;
    }

    if (req.method === 'GET' && url.pathname === '/api/pi/models') {
      res.end(
        JSON.stringify({
          models: [
            { providerId: 'openai-codex', id: 'gpt-5.3-codex', name: 'GPT-5.3 Codex', reasoning: true, contextWindow: 200000 },
            { providerId: 'anthropic', id: 'claude-sonnet-4-5', name: 'Claude Sonnet 4.5', reasoning: true, contextWindow: 200000 },
            { providerId: 'xai', id: 'grok-4', name: 'Grok 4', reasoning: true, contextWindow: 128000 },
          ],
        })
      );
      return;
    }

    if (req.method === 'GET' && url.pathname === '/api/bots') {
      res.end(JSON.stringify({ bots: botsState }));
      return;
    }

    if (req.method === 'POST' && url.pathname === '/api/bots') {
      const created = {
        id: `bot_${botsState.length + 1}`,
        handle: body.handle,
        name: body.name,
        providerId: body.providerId ?? null,
        modelId: body.modelId ?? null,
        model: body.model ?? null,
      };
      botsState.push(created);
      res.statusCode = 201;
      res.end(JSON.stringify({ bot: created }));
      return;
    }

    if (req.method === 'PATCH' && url.pathname.startsWith('/api/bots/')) {
      const id = decodeURIComponent(url.pathname.slice('/api/bots/'.length));
      const target = botsState.find((b) => b.id === id);
      if (!target) {
        res.statusCode = 404;
        res.end(JSON.stringify({ error: 'Bot not found' }));
        return;
      }
      if ('providerId' in body) target.providerId = body.providerId;
      if ('modelId' in body) target.modelId = body.modelId;
      if ('model' in body) target.model = body.model;
      res.end(JSON.stringify({ bot: target }));
      return;
    }

    res.statusCode = 404;
    res.end(JSON.stringify({ error: 'Not found' }));
  });

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  assert.ok(address && typeof address === 'object');
  const apiUrl = `http://127.0.0.1:${address.port}`;

  try {
    // 1. takt_list_models returns ONLY connected providers and their models
    const listRes = await callControlTool(apiUrl, 'takt_list_models');
    assert.equal(listRes.isError, undefined);
    const listData = JSON.parse(listRes.content[0].text) as {
      connectedProviders: Array<{ providerId: string; models: Array<{ modelId: string }> }>;
      totalConnectedProviders: number;
    };
    assert.equal(listData.totalConnectedProviders, 2);
    assert.deepEqual(
      listData.connectedProviders.map((p) => p.providerId),
      ['openai-codex', 'anthropic']
    );

    // 2. takt_create_bot saves connected providerId + modelId
    const createRes = await callControlTool(apiUrl, 'takt_create_bot', {
      handle: '@coder',
      name: 'Coder',
      providerId: 'anthropic',
      modelId: 'claude-sonnet-4-5',
    });
    assert.equal(createRes.isError, undefined);
    const created = JSON.parse(createRes.content[0].text) as {
      bot: { providerId: string; modelId: string; model: string };
    };
    assert.equal(created.bot.providerId, 'anthropic');
    assert.equal(created.bot.modelId, 'claude-sonnet-4-5');
    assert.equal(created.bot.model, 'anthropic/claude-sonnet-4-5');

    // 3. takt_create_bot rejects unconnected provider cleanly
    const badRes = await callControlTool(apiUrl, 'takt_create_bot', {
      handle: '@bad',
      name: 'Bad',
      providerId: 'xai',
      modelId: 'grok-4',
    });
    assert.equal(badRes.isError, true);
    assert.ok(badRes.content[0].text.includes('not connected'));

    // 4. takt_update_bot switches providerId + modelId cleanly
    const updateRes = await callControlTool(apiUrl, 'takt_update_bot', {
      bot: '@coder',
      providerId: 'openai-codex',
      modelId: 'gpt-5.3-codex',
    });
    assert.equal(updateRes.isError, undefined);
    const updated = JSON.parse(updateRes.content[0].text) as {
      bot: { providerId: string; modelId: string; model: string };
    };
    assert.equal(updated.bot.providerId, 'openai-codex');
    assert.equal(updated.bot.modelId, 'gpt-5.3-codex');

    // 5. takt_create_bot without model inherits @chief's connected model automatically
    const inheritRes = await callControlTool(apiUrl, 'takt_create_bot', {
      handle: '@helper',
      name: 'Helper',
    });
    assert.equal(inheritRes.isError, undefined);
    const inherited = JSON.parse(inheritRes.content[0].text) as {
      bot: { providerId: string; modelId: string };
    };
    assert.equal(inherited.bot.providerId, 'openai-codex');
    assert.equal(inherited.bot.modelId, 'gpt-5.3-codex');
  } finally {
    server.close();
  }
});
