import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { ModelRuntime } from '@earendil-works/pi-coding-agent';
import { inferCustomModelCapabilities } from '@takt/shared';
import { createDatabase } from '../db/index.js';
import { appMeta } from '../db/schema.js';
import { EncryptedPiCredentialStore, PiRunner } from '../runner/pi-runner.js';
import {
  discoverCustomPiModels,
  listStoredCustomPiEndpoints,
  PiCustomEndpointNotFoundError,
  PiCustomEndpointValidationError,
  registerCustomPiProviders,
} from '../services/pi-custom-providers.js';

function cleanupDir(dir: string): void {
  try {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  } catch {
    // Windows may hold transient handles briefly.
  }
}

async function withMockHttpServer(
  handler: http.RequestListener,
  fn: (baseUrl: string) => Promise<void>
): Promise<void> {
  const server = http.createServer(handler);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  try {
    await fn(`http://127.0.0.1:${port}`);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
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
      {
        id: 'llama3.1:8b',
        name: 'llama3.1:8b',
        input: ['text'],
        reasoning: false,
        contextWindow: 128_000,
        maxTokens: 16_384,
        detectionSource: 'heuristic',
      },
      {
        id: 'vendor/model-x',
        name: 'vendor/model-x',
        input: ['text'],
        reasoning: false,
        contextWindow: 128_000,
        maxTokens: 16_384,
        detectionSource: 'heuristic',
      },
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
    assert.deepEqual(models[0]?.input, ['text']);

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
    assert.deepEqual(updated.modelOptions, [
      {
        id: 'new-model',
        name: 'New Model',
        input: ['text'],
        reasoning: false,
        contextWindow: 128_000,
        maxTokens: 16_384,
        detectionSource: 'heuristic',
      },
    ]);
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
    assert.deepEqual(models[0]?.input, ['text']);
    assert.equal(models[0]?.reasoning, false);
    await runner.logout(endpoint.id);
  } finally {
    sqlite.close();
    cleanupDir(baseDir);
  }
});

test('discoverCustomPiModels parses OpenAI/OpenRouter, Ollama, Anthropic, and Gemini endpoints with fallbacks', async () => {
  const seenAuthHeaders: Record<string, string | undefined> = {};

  await withMockHttpServer((req, res) => {
    const url = req.url ?? '/';
    if (url === '/openai/v1/models') {
      seenAuthHeaders.openai = req.headers.authorization;
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        data: [
          {
            id: 'anthropic/claude-sonnet-4.5',
            name: 'Claude Sonnet 4.5 (OpenRouter)',
            architecture: { input_modalities: ['text', 'image', 'file'] },
            supported_parameters: ['temperature', 'reasoning'],
            context_length: 200_000,
            top_provider: { max_completion_tokens: 64_000 },
          },
          {
            id: 'gpt-4o',
            object: 'model',
          },
          {
            id: 'custom/multimodal-gateway',
            capabilities: { vision: true, audio: true, reasoning: true },
            max_model_len: 65_536,
            max_output_tokens: 8_192,
          },
          {
            id: 'local-vision-box:latest',
            owned_by: 'library',
          },
        ],
      }));
      return;
    }

    if (url === '/api/show' && req.method === 'POST') {
      let body = '';
      req.on('data', (chunk) => { body += chunk; });
      req.on('end', () => {
        const parsed = JSON.parse(body) as { name?: string };
        if (parsed.name === 'local-vision-box:latest') {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({
            capabilities: ['completion', 'vision', 'thinking'],
            model_info: { 'qwen2vl.context_length': 32_768 },
          }));
        } else {
          res.writeHead(404, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: 'not found' }));
        }
      });
      return;
    }

    if (url === '/anthropic/v1/models') {
      seenAuthHeaders.anthropicKey = req.headers['x-api-key'] as string | undefined;
      seenAuthHeaders.anthropicVersion = req.headers['anthropic-version'] as string | undefined;
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        data: [
          { id: 'claude-sonnet-4-5', display_name: 'Claude Sonnet 4.5' },
        ],
      }));
      return;
    }

    if (url === '/gemini/v1beta/models') {
      seenAuthHeaders.geminiKey = req.headers['x-goog-api-key'] as string | undefined;
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        models: [
          {
            name: 'models/gemini-2.5-pro',
            displayName: 'Gemini 2.5 Pro',
            inputTokenLimit: 1_048_576,
            outputTokenLimit: 65_536,
            supportedGenerationMethods: ['generateContent', 'countTokens'],
          },
          {
            name: 'models/text-embedding-004',
            displayName: 'Text Embedding 004',
            supportedGenerationMethods: ['embedContent'],
          },
        ],
      }));
      return;
    }

    if (url === '/broken/v1/models') {
      res.writeHead(401, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'unauthorized' }));
      return;
    }

    res.writeHead(404);
    res.end();
  }, async (serverUrl) => {
    // 1. OpenAI / OpenRouter + Ollama /api/show enrichment
    const openAiResult = await discoverCustomPiModels({
      input: {
        baseUrl: `${serverUrl}/openai/v1`,
        apiType: 'openai-completions',
        apiKey: 'sk-openrouter-test-key-123456',
      },
    });
    assert.equal(seenAuthHeaders.openai, 'Bearer sk-openrouter-test-key-123456');
    assert.equal(openAiResult.source, 'endpoint');
    assert.equal(openAiResult.models.length, 4);

    const openRouterClaude = openAiResult.models.find((m) => m.id === 'anthropic/claude-sonnet-4.5');
    assert.ok(openRouterClaude);
    assert.equal(openRouterClaude.name, 'Claude Sonnet 4.5 (OpenRouter)');
    assert.deepEqual(openRouterClaude.input, ['text', 'image', 'pdf']);
    assert.equal(openRouterClaude.reasoning, true);
    assert.equal(openRouterClaude.contextWindow, 200_000);
    assert.equal(openRouterClaude.maxTokens, 64_000);
    assert.equal(openRouterClaude.detectionSource, 'endpoint');

    const minimalGpt4o = openAiResult.models.find((m) => m.id === 'gpt-4o');
    assert.ok(minimalGpt4o);
    assert.deepEqual(minimalGpt4o.input, ['text', 'image', 'pdf']);
    assert.equal(minimalGpt4o.detectionSource, 'catalog');

    const customGateway = openAiResult.models.find((m) => m.id === 'custom/multimodal-gateway');
    assert.ok(customGateway);
    assert.deepEqual(customGateway.input, ['text', 'image', 'audio']);
    assert.equal(customGateway.reasoning, true);
    assert.equal(customGateway.contextWindow, 65_536);
    assert.equal(customGateway.maxTokens, 8_192);
    assert.equal(customGateway.detectionSource, 'endpoint');

    const ollamaVision = openAiResult.models.find((m) => m.id === 'local-vision-box:latest');
    assert.ok(ollamaVision);
    assert.deepEqual(ollamaVision.input, ['text', 'image']);
    assert.equal(ollamaVision.reasoning, true);
    assert.equal(ollamaVision.contextWindow, 32_768);
    assert.equal(ollamaVision.detectionSource, 'endpoint');

    // 2. Anthropic (both without /v1 and with /v1 suffix)
    const anthropicResult = await discoverCustomPiModels({
      input: {
        baseUrl: `${serverUrl}/anthropic`,
        apiType: 'anthropic-messages',
        apiKey: 'sk-ant-test-key-123456',
      },
    });
    assert.equal(seenAuthHeaders.anthropicKey, 'sk-ant-test-key-123456');
    assert.equal(seenAuthHeaders.anthropicVersion, '2023-06-01');
    assert.equal(anthropicResult.source, 'endpoint');
    assert.equal(anthropicResult.models.length, 1);
    assert.equal(anthropicResult.models[0]?.id, 'claude-sonnet-4-5');
    assert.equal(anthropicResult.models[0]?.name, 'Claude Sonnet 4.5');
    assert.deepEqual(anthropicResult.models[0]?.input, ['text', 'image', 'pdf']);
    assert.equal(anthropicResult.models[0]?.reasoning, true);

    const anthropicWithV1 = await discoverCustomPiModels({
      input: {
        baseUrl: `${serverUrl}/anthropic/v1`,
        apiType: 'anthropic-messages',
        apiKey: 'sk-ant-test-key-123456',
      },
    });
    assert.equal(anthropicWithV1.source, 'endpoint');
    assert.equal(anthropicWithV1.models[0]?.id, 'claude-sonnet-4-5');

    // 3. Google Gemini
    const geminiResult = await discoverCustomPiModels({
      input: {
        baseUrl: `${serverUrl}/gemini/v1beta`,
        apiType: 'google-generative-ai',
        apiKey: 'AIzaSyTestGeminiKey1234567890',
      },
    });
    assert.equal(seenAuthHeaders.geminiKey, 'AIzaSyTestGeminiKey1234567890');
    assert.equal(geminiResult.source, 'endpoint');
    assert.equal(geminiResult.models.length, 1, 'non-generative embedding models should be filtered out');
    assert.equal(geminiResult.models[0]?.id, 'gemini-2.5-pro');
    assert.equal(geminiResult.models[0]?.name, 'Gemini 2.5 Pro');
    assert.deepEqual(geminiResult.models[0]?.input, ['text', 'image', 'audio', 'video', 'pdf']);
    assert.equal(geminiResult.models[0]?.reasoning, true);
    assert.equal(geminiResult.models[0]?.contextWindow, 1_048_576);
    assert.equal(geminiResult.models[0]?.maxTokens, 65_536);

    // 4. Stored credential lookup when editing an existing custom provider without re-entering key
    const baseDir = fs.mkdtempSync(path.join(os.tmpdir(), 'takt-pi-discover-cred-'));
    const { db, sqlite } = createDatabase(path.join(baseDir, 'takt.db'));
    try {
      const credentials = new EncryptedPiCredentialStore(db, 'discover-cred-secret');
      await credentials.modify('custom-saved-123456', async () => ({
        type: 'api_key',
        key: 'sk-stored-secret-key-999999',
      }));
      seenAuthHeaders.openai = undefined;
      const fromStored = await discoverCustomPiModels({
        input: {
          baseUrl: `${serverUrl}/openai/v1`,
          apiType: 'openai-completions',
          providerId: 'custom-saved-123456',
        },
        credentials,
      });
      assert.equal(fromStored.source, 'endpoint');
      assert.equal(seenAuthHeaders.openai, 'Bearer sk-stored-secret-key-999999');
    } finally {
      sqlite.close();
      cleanupDir(baseDir);
    }

    // 5. Fallback on HTTP error without crashing
    const failed = await discoverCustomPiModels({
      input: {
        baseUrl: `${serverUrl}/broken/v1`,
        apiType: 'openai-completions',
        apiKey: 'sk-bad-secret-key-999999',
      },
    });
    assert.equal(failed.source, 'fallback');
    assert.deepEqual(failed.models, []);
    assert.match(failed.warning ?? '', /HTTP 401/i);
    assert.equal((failed.warning ?? '').includes('sk-bad-secret-key-999999'), false);

    // 6. Strict URL validation
    await assert.rejects(
      () => discoverCustomPiModels({
        input: { baseUrl: 'ftp://example.test/v1', apiType: 'openai-completions' },
      }),
      PiCustomEndpointValidationError
    );
  });
});

test('capability inference distinguishes multimodal and reasoning models from text-only models', () => {
  // Text-only models remain strictly ['text'] with reasoning: false
  for (const id of ['llama3.1:8b', 'qwen2.5:7b', 'deepseek-chat', 'mistral-7b', 'vendor/model-x']) {
    const caps = inferCustomModelCapabilities(id);
    assert.deepEqual(caps.input, ['text'], `${id} should be text-only`);
    assert.equal(caps.reasoning, false, `${id} should not be flagged as reasoning`);
  }

  // Vision models
  for (const id of [
    'qwen2.5-vl-72b-instruct',
    'llama-3.2-11b-vision-instruct',
    'llava:13b',
    'glm-4.5v',
    'pixtral-12b',
    'gemma-3-27b-it',
    'custom/acme-vl-8b',
  ]) {
    const caps = inferCustomModelCapabilities(id);
    assert.equal(caps.input.includes('image'), true, `${id} should support image input`);
  }

  // Audio / Omni models
  assert.equal(inferCustomModelCapabilities('gpt-4o-audio-preview').input.includes('audio'), true);
  assert.equal(inferCustomModelCapabilities('qwen2.5-omni-7b').input.includes('audio'), true);
  assert.equal(inferCustomModelCapabilities('qwen2.5-omni-7b').input.includes('image'), true);
  assert.equal(inferCustomModelCapabilities('voxtral-mini').input.includes('audio'), true);

  // Full multimodal Gemini + reasoning
  const gemini = inferCustomModelCapabilities('google/gemini-2.5-pro');
  assert.deepEqual(gemini.input, ['text', 'image', 'audio', 'video', 'pdf']);
  assert.equal(gemini.reasoning, true);

  // Reasoning text-only models
  const deepseekR1 = inferCustomModelCapabilities('deepseek-r1');
  assert.deepEqual(deepseekR1.input, ['text']);
  assert.equal(deepseekR1.reasoning, true);

  assert.equal(inferCustomModelCapabilities('qwen3:14b').reasoning, true);
  assert.equal(inferCustomModelCapabilities('claude-3-7-sonnet').reasoning, true);
  assert.equal(inferCustomModelCapabilities('grok-3-mini').reasoning, true);
});

test('manual overrides and auto-detected vision capabilities register with Pi ModelRuntime and surface in PiRunner.listModels', async () => {
  const baseDir = fs.mkdtempSync(path.join(os.tmpdir(), 'takt-pi-custom-caps-runtime-'));
  const { db, sqlite } = createDatabase(path.join(baseDir, 'takt.db'));
  const sessionSecret = 'test-custom-caps-runtime-secret';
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

    const saved = await runner.saveCustomEndpoint({
      name: 'Gateway Hub',
      baseUrl: 'https://gateway.example.test/v1',
      apiType: 'openai-completions',
      apiKey: 'sk-gateway-test-key',
      models: [
        'openai/gpt-4o',
        'google/gemini-2.5-pro',
        'llama3.1:8b',
        {
          id: 'custom-override-model',
          name: 'Custom Override',
          input: ['text', 'image', 'audio'],
          reasoning: true,
          contextWindow: 64_000,
          maxTokens: 8_192,
        },
      ],
    });

    // Verify Pi ModelRuntime receives Pi-compatible ['text', 'image'] for vision models
    const runtime = await ModelRuntime.create({
      credentials: new EncryptedPiCredentialStore(db, sessionSecret),
      modelsPath: null,
      allowModelNetwork: false,
      refreshOnCreate: false,
    });
    registerCustomPiProviders(runtime, listStoredCustomPiEndpoints(db, sessionSecret));

    const rtGpt4o = runtime.getModel(saved.id, 'openai/gpt-4o');
    assert.ok(rtGpt4o);
    assert.deepEqual(rtGpt4o.input, ['text', 'image']);

    const rtGemini = runtime.getModel(saved.id, 'google/gemini-2.5-pro');
    assert.ok(rtGemini);
    assert.deepEqual(rtGemini.input, ['text', 'image']);
    assert.equal(rtGemini.reasoning, true);

    const rtLlama = runtime.getModel(saved.id, 'llama3.1:8b');
    assert.ok(rtLlama);
    assert.deepEqual(rtLlama.input, ['text']);
    assert.equal(rtLlama.reasoning, false);

    const rtOverride = runtime.getModel(saved.id, 'custom-override-model');
    assert.ok(rtOverride);
    assert.deepEqual(rtOverride.input, ['text', 'image']);
    assert.equal(rtOverride.reasoning, true);
    assert.equal(rtOverride.contextWindow, 64_000);
    assert.equal(rtOverride.maxTokens, 8_192);

    // Verify PiRunner.listModels exposes full multimodal capabilities (including audio/video/pdf)
    const listed = await runner.listModels(saved.id);
    const byId = new Map(listed.map((m) => [m.id, m]));
    assert.deepEqual(byId.get('openai/gpt-4o')?.input, ['text', 'image', 'pdf']);
    assert.deepEqual(byId.get('google/gemini-2.5-pro')?.input, ['text', 'image', 'audio', 'video', 'pdf']);
    assert.equal(byId.get('google/gemini-2.5-pro')?.reasoning, true);
    assert.deepEqual(byId.get('llama3.1:8b')?.input, ['text']);
    assert.deepEqual(byId.get('custom-override-model')?.input, ['text', 'image', 'audio']);
    assert.equal(byId.get('custom-override-model')?.reasoning, true);
    assert.equal(byId.get('custom-override-model')?.contextWindow, 64_000);

    // Verify catalog cross-match source for openai/gpt-4o
    const savedGpt4o = saved.modelOptions?.find((m) => m.id === 'openai/gpt-4o');
    assert.equal(savedGpt4o?.detectionSource, 'catalog');
    const savedOverride = saved.modelOptions?.find((m) => m.id === 'custom-override-model');
    assert.equal(savedOverride?.detectionSource, 'manual');
  } finally {
    sqlite.close();
    cleanupDir(baseDir);
  }
});

test('legacy stored custom endpoints without an input field hydrate capabilities automatically', async () => {
  const baseDir = fs.mkdtempSync(path.join(os.tmpdir(), 'takt-pi-custom-legacy-'));
  const { db, sqlite } = createDatabase(path.join(baseDir, 'takt.db'));
  const sessionSecret = 'test-custom-legacy-secret';
  try {
    // Write a pre-upgrade encrypted record lacking the `input` field on each model
    const legacyEndpoints = [
      {
        id: 'custom-legacy-aabbcc',
        name: 'Legacy Gateway',
        baseUrl: 'https://legacy.example.test/v1',
        apiType: 'openai-completions',
        models: [
          { id: 'gpt-4o', name: 'GPT-4o', reasoning: false, contextWindow: 128_000, maxTokens: 16_384 },
          { id: 'gemini-2.5-pro', name: 'Gemini 2.5 Pro', reasoning: false, contextWindow: 128_000, maxTokens: 16_384 },
          { id: 'llama3.1:8b', name: 'Llama 3.1', reasoning: false, contextWindow: 128_000, maxTokens: 16_384 },
        ],
        createdAt: '2026-01-01T00:00:00.000Z',
        updatedAt: '2026-01-01T00:00:00.000Z',
      },
    ];
    const key = crypto.createHash('sha256').update(`takt:pi-custom-endpoints:${sessionSecret}`).digest();
    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
    const ciphertext = Buffer.concat([cipher.update(JSON.stringify(legacyEndpoints), 'utf8'), cipher.final()]);
    const encrypted = JSON.stringify({
      ciphertext: ciphertext.toString('base64'),
      iv: iv.toString('base64'),
      tag: cipher.getAuthTag().toString('base64'),
    });
    db.insert(appMeta).values({ key: 'pi_custom_endpoints_v1', value: encrypted }).run();

    const credentials = new EncryptedPiCredentialStore(db, sessionSecret);
    await credentials.modify('custom-legacy-aabbcc', async () => ({ type: 'api_key', key: 'sk-legacy-key' }));

    const hydrated = listStoredCustomPiEndpoints(db, sessionSecret);
    assert.equal(hydrated.length, 1);
    const hydratedById = new Map(hydrated[0]!.models.map((m) => [m.id, m]));
    assert.deepEqual(hydratedById.get('gpt-4o')?.input, ['text', 'image', 'pdf']);
    assert.deepEqual(hydratedById.get('gemini-2.5-pro')?.input, ['text', 'image', 'audio', 'video', 'pdf']);
    assert.equal(hydratedById.get('gemini-2.5-pro')?.reasoning, true);
    assert.deepEqual(hydratedById.get('llama3.1:8b')?.input, ['text']);
    assert.equal(hydratedById.get('llama3.1:8b')?.reasoning, false);

    // Also verify registration with Pi ModelRuntime grants vision support to legacy vision models
    const runtime = await ModelRuntime.create({
      credentials,
      modelsPath: null,
      allowModelNetwork: false,
      refreshOnCreate: false,
    });
    registerCustomPiProviders(runtime, hydrated);
    assert.deepEqual(runtime.getModel('custom-legacy-aabbcc', 'gpt-4o')?.input, ['text', 'image']);
    assert.deepEqual(runtime.getModel('custom-legacy-aabbcc', 'gemini-2.5-pro')?.input, ['text', 'image']);
    assert.deepEqual(runtime.getModel('custom-legacy-aabbcc', 'llama3.1:8b')?.input, ['text']);
  } finally {
    sqlite.close();
    cleanupDir(baseDir);
  }
});
