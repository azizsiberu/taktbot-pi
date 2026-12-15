import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { ModelRuntime } from '@earendil-works/pi-coding-agent';
import { createDatabase } from '../db/index.js';
import { appMeta } from '../db/schema.js';
import { EncryptedPiCredentialStore, PiRunner } from '../runner/pi-runner.js';
import {
  listStoredCustomPiEndpoints,
  PiCustomEndpointNotFoundError,
  PiCustomEndpointValidationError,
} from '../services/pi-custom-providers.js';

function cleanupDir(dir: string): void {
  try {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  } catch {
    // Windows may hold transient handles briefly.
  }
}

test('custom endpoints register with Pi, keep keys encrypted, and support edit and removal', async () => {
  const baseDir = fs.mkdtempSync(path.join(os.tmpdir(), 'takt-pi-custom-provider-'));
  const { db, sqlite } = createDatabase(path.join(baseDir, 'takt.db'));
  const sessionSecret = 'test-custom-endpoint-session-secret';
  try {
    const runner = new PiRunner({
      agentDir: path.join(baseDir, 'agent'),
      sessionDir: path.join(baseDir, 'sessions'),
      db,
      sessionSecret,
      runtimeFactory: async () => ModelRuntime.create({
        credentials: new EncryptedPiCredentialStore(db, sessionSecret),
        modelsPath: null,
        allowModelNetwork: false,
      }),
    });

    const apiKey = 'sk-custom-provider-supersecret-0123456789';
    const saved = await runner.saveCustomEndpoint({
      name: 'Local Lab',
      baseUrl: 'http://127.0.0.1:11434/v1',
      apiType: 'openai-completions',
      apiKey,
      models: ['llama3.1:8b', 'vendor/model-x'],
    });
    assert.equal(saved.custom, true);
    assert.equal(saved.connected, true);
    assert.match(saved.id, /^custom-local-lab-[a-f0-9]{6}$/);
    assert.deepEqual(saved.models, ['llama3.1:8b', 'vendor/model-x']);
    assert.deepEqual(saved.modelOptions, [
      { id: 'llama3.1:8b', name: 'llama3.1:8b' },
      { id: 'vendor/model-x', name: 'vendor/model-x' },
    ]);

    const providers = await runner.listProviders();
    const customProvider = providers.find((provider) => provider.id === saved.id);
    assert.ok(customProvider, 'custom provider should appear in provider listing');
    assert.equal(customProvider.custom, true);
    assert.equal(customProvider.connected, true);
    assert.equal(customProvider.baseUrl, 'http://127.0.0.1:11434/v1');
    assert.equal(customProvider.apiType, 'openai-completions');
    assert.deepEqual(customProvider.models, ['llama3.1:8b', 'vendor/model-x']);
    assert.deepEqual(customProvider.modelOptions, saved.modelOptions);

    const models = await runner.listModels(saved.id);
    assert.deepEqual(models.map((model) => model.id), ['llama3.1:8b', 'vendor/model-x']);
    assert.equal(models[0]?.providerName, 'Local Lab');
    assert.equal(models[0]?.name, 'llama3.1:8b');

    const persisted = db.select().from(appMeta).all().map((row) => row.value).join('\n');
    assert.equal(persisted.includes(apiKey), false, 'API key must never be stored in plaintext');
    assert.equal(persisted.includes('127.0.0.1:11434'), false, 'custom endpoint metadata must be encrypted');
    const store = new EncryptedPiCredentialStore(db, sessionSecret);
    assert.deepEqual(await store.read(saved.id), { type: 'api_key', key: apiKey });

    const updated = await runner.saveCustomEndpoint({
      name: 'Local Lab Updated',
      baseUrl: 'https://example.test/v1/',
      apiType: 'openai-responses',
      models: [{ id: 'new-model', name: 'New Model' }],
      apiKey: '',
    }, saved.id);
    assert.equal(updated.id, saved.id);
    assert.equal(updated.name, 'Local Lab Updated');
    assert.equal(updated.baseUrl, 'https://example.test/v1');
    assert.equal(updated.apiType, 'openai-responses');
    assert.deepEqual(updated.models, ['new-model']);
    assert.deepEqual(updated.modelOptions, [{ id: 'new-model', name: 'New Model' }]);
    assert.deepEqual(await store.read(saved.id), { type: 'api_key', key: apiKey });

    const updatedModels = await runner.listModels(saved.id);
    assert.deepEqual(updatedModels.map((model) => model.id), ['new-model']);
    assert.equal(updatedModels[0]?.name, 'New Model');
    assert.equal((await runner.listProviders()).find((provider) => provider.id === saved.id)?.name, 'Local Lab Updated');

    await assert.rejects(
      () => runner.saveCustomEndpoint({ name: '', baseUrl: 'not-a-url', apiType: 'openai-completions', models: [] }),
      PiCustomEndpointValidationError
    );
    await assert.rejects(
      () => runner.saveCustomEndpoint({ name: 'Bad URL', baseUrl: 'https://user:pass@example.test/v1', apiType: 'openai-completions', models: ['m'] }),
      PiCustomEndpointValidationError
    );
    await assert.rejects(
      () => runner.saveCustomEndpoint({ name: 'Unknown format', baseUrl: 'https://example.test/v1', apiType: 'unknown-api', models: ['m'] }),
      PiCustomEndpointValidationError
    );
    await assert.rejects(
      () => runner.saveCustomEndpoint({ name: 'Missing', baseUrl: 'https://example.test/v1', apiType: 'openai-completions', models: ['m'] }, 'custom-missing-000000'),
      PiCustomEndpointNotFoundError
    );

    await runner.logout(saved.id);
    assert.equal((await runner.listProviders()).some((provider) => provider.id === saved.id), false);
    assert.equal(await store.read(saved.id), undefined);
    assert.deepEqual(listStoredCustomPiEndpoints(db, sessionSecret), []);
  } finally {
    sqlite.close();
    cleanupDir(baseDir);
  }
});

test('custom endpoints allow local servers without an API key while still storing a placeholder credential', async () => {
  const baseDir = fs.mkdtempSync(path.join(os.tmpdir(), 'takt-pi-custom-keyless-'));
  const { db, sqlite } = createDatabase(path.join(baseDir, 'takt.db'));
  const sessionSecret = 'test-custom-keyless-session-secret';
  try {
    const runner = new PiRunner({
      agentDir: path.join(baseDir, 'agent'),
      sessionDir: path.join(baseDir, 'sessions'),
      db,
      sessionSecret,
      runtimeFactory: async () => ModelRuntime.create({
        credentials: new EncryptedPiCredentialStore(db, sessionSecret),
        modelsPath: null,
        allowModelNetwork: false,
      }),
    });
    const endpoint = await runner.saveCustomEndpoint({
      name: 'Local Ollama',
      baseUrl: 'http://127.0.0.1:11434/v1',
      apiType: 'openai-completions',
      models: ['qwen2.5:7b'],
    });
    assert.equal(endpoint.connected, true);
    const credential = await new EncryptedPiCredentialStore(db, sessionSecret).read(endpoint.id);
    assert.equal(credential?.type, 'api_key');
    const models = await runner.listModels(endpoint.id);
    assert.deepEqual(models.map((model) => model.id), ['qwen2.5:7b']);
    await runner.logout(endpoint.id);
  } finally {
    sqlite.close();
    cleanupDir(baseDir);
  }
});
