import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import Database from 'better-sqlite3';
import { eq } from 'drizzle-orm';
import { createDatabase } from '../db/index.js';
import { bots } from '../db/schema.js';
import { createBotsRoutes } from '../routes/bots.js';

function createHarness() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'takt-pi-model-'));
  const dbPath = path.join(root, 'data', 'takt.db');
  const botsDir = path.join(root, 'bots');
  const { db, sqlite } = createDatabase(dbPath);
  return { root, botsDir, db, sqlite, app: createBotsRoutes({ db, botsDir }) };
}

test('database migration preserves legacy model strings without inferring providers', () => {
  const harness = createHarness();
  const dbPath = path.join(harness.root, 'data', 'takt.db');
  try {
    harness.db.insert(bots).values({
      id: 'bot_legacy',
      handle: '@legacy',
      name: 'Legacy',
      cwd: harness.botsDir,
      model: 'legacy-model',
      permissionMode: 'workspace',
      systemRules: '',
      isActive: true,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    }).run();
    harness.sqlite.close();

    const legacySqlite = new Database(dbPath);
    legacySqlite.exec('ALTER TABLE bots DROP COLUMN provider_id; ALTER TABLE bots DROP COLUMN model_id;');
    legacySqlite.close();

    const upgraded = createDatabase(dbPath);
    try {
      const row = upgraded.db.select().from(bots).where(eq(bots.id, 'bot_legacy')).get();
      assert.equal(row?.model, 'legacy-model');
      assert.equal(row?.providerId, null);
      assert.equal(row?.modelId, null);
    } finally {
      upgraded.sqlite.close();
    }
  } finally {
    if (harness.sqlite.open) harness.sqlite.close();
    fs.rmSync(harness.root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

test('bot APIs persist provider and model separately without guessing legacy models', async () => {
  const harness = createHarness();
  try {
    const createdResponse = await harness.app.request('/', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        handle: '@pi-bot',
        name: 'Pi Bot',
        providerId: 'anthropic',
        modelId: 'claude-sonnet',
      }),
    });
    assert.equal(createdResponse.status, 201);
    const created = await createdResponse.json() as { bot: { id: string; model: string; providerId: string; modelId: string } };
    assert.equal(created.bot.model, 'anthropic/claude-sonnet');
    assert.equal(created.bot.providerId, 'anthropic');
    assert.equal(created.bot.modelId, 'claude-sonnet');

    const unrelatedPatch = await harness.app.request(`/${created.bot.id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ tagline: 'Still selected' }),
    });
    assert.equal(unrelatedPatch.status, 200);
    const afterUnrelatedPatch = await unrelatedPatch.json() as { bot: { providerId: string; modelId: string } };
    assert.equal(afterUnrelatedPatch.bot.providerId, 'anthropic');
    assert.equal(afterUnrelatedPatch.bot.modelId, 'claude-sonnet');

    const legacyResponse = await harness.app.request('/', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ handle: '@legacy', name: 'Legacy', model: 'legacy-model-name' }),
    });
    assert.equal(legacyResponse.status, 201);
    const legacy = await legacyResponse.json() as { bot: { model: string; providerId: string | null; modelId: string | null } };
    assert.equal(legacy.bot.model, 'legacy-model-name');
    assert.equal(legacy.bot.providerId, null);
    assert.equal(legacy.bot.modelId, null);

    const invalidPatch = await harness.app.request(`/${created.bot.id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ providerId: 'openai', modelId: null }),
    });
    assert.equal(invalidPatch.status, 400);

    const row = harness.db.select().from(bots).where(eq(bots.id, created.bot.id)).get();
    assert.equal(row?.providerId, 'anthropic');
    assert.equal(row?.modelId, 'claude-sonnet');
  } finally {
    harness.sqlite.close();
    fs.rmSync(harness.root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});
