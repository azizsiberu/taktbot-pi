import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createDatabase } from '../db/index.js';
import { appMeta, bots } from '../db/schema.js';
import {
  getComposioCatalog,
  getComposioRuntimeConnection,
  getComposioStatus,
  isComposioToolForToolkit,
  isComposioToolkitAuthorized,
  setComposioToolkitAccess,
} from '../services/composio.js';

test('Composio catalog keeps toolkits available for Pi external connections', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'takt-composio-full-catalog-'));
  const { db, sqlite } = createDatabase(path.join(tmpDir, 'takt.db'));
  const sessionSecret = 'test-composio-session-secret';
  const apiKey = 'test-composio-api-key';
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv(
    'aes-256-gcm',
    crypto.createHash('sha256').update(`takt:composio:${sessionSecret}`).digest(),
    iv
  );
  const encrypted = Buffer.concat([cipher.update(apiKey, 'utf8'), cipher.final()]);
  const apiKeyEnc = Buffer.concat([encrypted, cipher.getAuthTag()]).toString('base64');
  db.insert(appMeta).values({
    key: 'composio_config',
    value: JSON.stringify({
      apiKeyEnc,
      apiKeyIv: iv.toString('base64'),
      apiKeyHint: 'test…key',
      userId: 'test-owner',
      sessionId: 'test-session',
      mcpUrl: 'https://connect.composio.dev/mcp',
      connectedAt: new Date().toISOString(),
    }),
  }).run();

  const originalFetch = globalThis.fetch;
  let scopedSessionBody: Record<string, unknown> | null = null;
  globalThis.fetch = async (input, init) => {
    const url = String(input);
    if (url.includes('/connected_accounts?')) return new Response(JSON.stringify({ items: [
      { id: 'connected_gmail', status: 'ACTIVE', toolkit: { slug: 'gmail' } },
    ] }), { status: 200 });
    if (url.endsWith('/tool_router/session')) {
      scopedSessionBody = JSON.parse(String(init?.body)) as Record<string, unknown>;
      return new Response(JSON.stringify({
        session_id: 'runtime-session-secret',
        mcp: { url: 'https://mcp.composio.dev/runtime-secret', headers: { Authorization: 'Bearer runtime-mcp-secret' } },
      }), { status: 200 });
    }
    if (url.includes('/toolkits?')) {
      const query = new URL(url).searchParams;
      if (query.has('cursor')) {
        return new Response(JSON.stringify({ items: [
          { slug: 'catalog_page_two', name: 'Catalog Page Two' },
        ] }), { status: 200 });
      }
      return new Response(JSON.stringify({ items: [
        { slug: 'gmail', name: 'Gmail' },
        { slug: 'notion', name: 'Notion' },
        { slug: 'cloudflare', name: 'Cloudflare' },
        { slug: 'clickup', name: 'ClickUp' },
        { slug: 'chrome_devtools', name: 'Chrome DevTools' },
      ], next_cursor: 'page-two' }), { status: 200 });
    }
    return new Response('{}', { status: 404 });
  };

  try {
    const catalog = await getComposioCatalog(db, sessionSecret);
    const slugs = catalog.toolkits.map((toolkit) => toolkit.slug);
    for (const slug of ['gmail', 'notion', 'cloudflare', 'clickup', 'chrome_devtools', 'catalog_page_two']) {
      assert.ok(slugs.includes(slug), `Expected full Composio catalog to include ${slug}`);
    }

    const now = new Date().toISOString();
    db.insert(bots).values([
      { id: 'bot_allowed', handle: 'allowed', name: 'Allowed Bot', cwd: tmpDir, createdAt: now, updatedAt: now },
      { id: 'bot_denied', handle: 'denied', name: 'Denied Bot', cwd: tmpDir, createdAt: now, updatedAt: now },
    ]).run();
    await setComposioToolkitAccess({ db, sessionSecret, botId: 'bot_allowed', toolkitSlug: 'gmail', enabled: true });
    assert.equal(isComposioToolkitAuthorized(db, 'bot_allowed', 'gmail'), true);
    assert.equal(isComposioToolkitAuthorized(db, 'bot_denied', 'gmail'), false);
    const deniedConnection = await getComposioRuntimeConnection({ db, sessionSecret, botId: 'bot_denied' });
    assert.equal(deniedConnection, null);
    const runtimeConnection = await getComposioRuntimeConnection({ db, sessionSecret, botId: 'bot_allowed' });
    assert.deepEqual(runtimeConnection?.toolkitSlugs, ['gmail']);
    assert.equal(runtimeConnection?.headers.Authorization, 'Bearer runtime-mcp-secret');
    assert.deepEqual((scopedSessionBody as { toolkits?: { enable?: string[] } } | null)?.toolkits?.enable, ['gmail']);
    assert.deepEqual((scopedSessionBody as { workbench?: { enable?: boolean } } | null)?.workbench, { enable: false });
    const storedConfig = db.select().from(appMeta).all().find((row) => row.key === 'composio_config');
    assert.ok(storedConfig);
    assert.equal(storedConfig.value.includes('runtime-session-secret'), false);
    assert.equal(storedConfig.value.includes('runtime-secret'), false);
    assert.equal(storedConfig.value.includes('runtime-mcp-secret'), false);

    await setComposioToolkitAccess({ db, sessionSecret, botId: 'bot_allowed', toolkitSlug: 'gmail', enabled: false });
    assert.equal(isComposioToolkitAuthorized(db, 'bot_allowed', 'gmail'), false);
    const revokedConnection = await getComposioRuntimeConnection({ db, sessionSecret, botId: 'bot_allowed' });
    assert.equal(revokedConnection, null);

    assert.equal(isComposioToolForToolkit('GMAIL_SEND_EMAIL', 'gmail'), true);
    assert.equal(isComposioToolForToolkit('NOTION_SEARCH', 'gmail'), false);
    assert.equal(isComposioToolForToolkit('CHROME_DEVTOOLS_CLICK', 'chrome_devtools'), true);
    const statusKeys = Object.keys(catalog.status);
    assert.equal(statusKeys.includes('sessionId'), false);
    assert.equal(statusKeys.includes('mcpUrl'), false);
  } finally {
    globalThis.fetch = originalFetch;
    sqlite.close();
    fs.rmSync(tmpDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

test('getComposioStatus and getComposioCatalog report unconfigured cleanly when no key is stored', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'takt-composio-test-'));
  const { db, sqlite } = createDatabase(path.join(tmpDir, 'takt.db'));
  try {
    const status = await getComposioStatus(db, 'test-secret-1234567890');
    assert.equal(status.configured, false);
    assert.equal(status.apiKeyHint, null);
    assert.equal('sessionId' in status, false);
    assert.equal('mcpUrl' in status, false);

    const catalog = await getComposioCatalog(db, 'test-secret-1234567890');
    assert.equal(catalog.status.configured, false);
    assert.deepEqual(catalog.toolkits, []);
  } finally {
    sqlite.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
