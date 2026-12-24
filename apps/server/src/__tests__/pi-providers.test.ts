import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { PiProviderOption } from '@takt/shared';
import type { PiRunner } from '../runner/pi-runner.js';
import { createPiProviderRoutes } from '../routes/pi-providers.js';
import { PiCustomEndpointValidationError } from '../services/pi-custom-providers.js';

function mockRunner() {
  const credentials = new Set<string>();
  const customEndpoints = new Map<string, PiProviderOption>();
  const runner = {
    async listProviders() {
      return [
        { id: 'openai-codex', name: 'OpenAI Codex', authMethods: [{ type: 'oauth' as const, label: 'ChatGPT plan', subscription: true }], connected: credentials.has('openai-codex') },
        { id: 'anthropic', name: 'Anthropic', authMethods: [{ type: 'api_key' as const, label: 'API key', subscription: false }], connected: credentials.has('anthropic') },
        ...customEndpoints.values(),
      ];
    },
    async saveCustomEndpoint(input: unknown, providerId?: string) {
      const data = input as { name?: string; baseUrl?: string; apiType?: PiProviderOption['apiType']; models?: string[] };
      if (!data.name?.trim() || !data.baseUrl?.trim() || !data.models?.length) {
        throw new PiCustomEndpointValidationError('Custom endpoint details are incomplete.');
      }
      const id = providerId ?? 'custom-test-123456';
      const provider: PiProviderOption = {
        id,
        name: data.name.trim(),
        authMethods: [{ type: 'api_key', label: 'API key', subscription: false }],
        connected: true,
        custom: true,
        baseUrl: data.baseUrl.trim(),
        apiType: data.apiType ?? 'openai-completions',
        models: data.models,
      };
      customEndpoints.set(id, provider);
      return provider;
    },
    async discoverCustomEndpoint(input: unknown) {
      const data = input as { baseUrl?: string; apiType?: string };
      if (!data?.baseUrl?.trim() || !data?.apiType?.trim()) {
        throw new PiCustomEndpointValidationError('Enter an endpoint URL and API format to detect models.');
      }
      return {
        source: 'endpoint' as const,
        models: [
          {
            id: 'gpt-4o',
            name: 'GPT-4o',
            input: ['text', 'image', 'pdf'] as const,
            reasoning: false,
            contextWindow: 128_000,
            maxTokens: 16_384,
            detectionSource: 'catalog' as const,
          },
        ],
      };
    },
    async listModels(providerId?: string) {
      return providerId ? [{ providerId, id: 'model-one', name: 'Model One', contextWindow: 128000, reasoning: true, input: ['text'] }] : [];
    },
    async login(providerId: string, authType: 'api_key' | 'oauth', interaction: { prompt: (prompt: { type: 'secret'; message: string }) => Promise<string>; notify: (event: { type: 'info'; message: string }) => void }) {
      interaction.notify({ type: 'info', message: `Starting ${authType}` });
      const value = await interaction.prompt({ type: 'secret', message: 'Enter test credential' });
      assert.equal(value, 'test-secret');
      credentials.add(providerId);
      return { providerId, credentialType: authType };
    },
    async logout(providerId: string) {
      credentials.delete(providerId);
    },
  };
  return runner as unknown as PiRunner;
}

describe('Pi provider routes', () => {
  it('lists providers and authenticated models', async () => {
    const app = createPiProviderRoutes({ runner: mockRunner() });
    const providersResponse = await app.request('/providers');
    assert.equal(providersResponse.status, 200);
    const providers = await providersResponse.json() as { providers: Array<{ id: string }> };
    assert.deepEqual(providers.providers.map((provider) => provider.id), ['openai-codex', 'anthropic']);

    const modelsResponse = await app.request('/models?provider=openai-codex');
    assert.equal(modelsResponse.status, 200);
    const models = await modelsResponse.json() as { models: Array<{ providerId: string }> };
    assert.equal(models.models[0]?.providerId, 'openai-codex');
  });

  it('runs provider login prompt/response flow and disconnects', async () => {
    const app = createPiProviderRoutes({ runner: mockRunner() });
    const startResponse = await app.request('/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ providerId: 'anthropic', authType: 'api_key' }),
    });
    assert.equal(startResponse.status, 202);
    const { flowId } = await startResponse.json() as { flowId: string };

    let promptId = '';
    let promptType = '';
    for (let i = 0; i < 20 && !promptId; i++) {
      const response = await app.request(`/login/${flowId}/next`);
      const state = await response.json() as { id?: string; type?: string; prompt?: { type: string; message: string }; done?: boolean };
      if (state.type === 'prompt' && state.id) {
        promptId = state.id;
        promptType = state.prompt?.type ?? '';
      }
    }
    assert.equal(promptType, 'secret');

    const respond = await app.request(`/login/${flowId}/respond`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: promptId, value: 'test-secret' }),
    });
    assert.equal(respond.status, 200);

    let complete = false;
    for (let i = 0; i < 20 && !complete; i++) {
      const response = await app.request(`/login/${flowId}/next`);
      const state = await response.json() as { done?: boolean };
      complete = Boolean(state.done);
    }
    assert.equal(complete, true);

    const disconnected = await app.request('/providers/anthropic', { method: 'DELETE' });
    assert.equal(disconnected.status, 200);
  });

  it('creates and updates custom endpoints and returns validation errors', async () => {
    const app = createPiProviderRoutes({ runner: mockRunner() });
    const createResponse = await app.request('/providers/custom', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'Local Lab',
        baseUrl: 'http://127.0.0.1:11434/v1',
        apiType: 'openai-completions',
        apiKey: 'sk-test-secret',
        models: ['llama3.1:8b'],
      }),
    });
    assert.equal(createResponse.status, 201);
    const created = await createResponse.json() as { provider: PiProviderOption };
    assert.equal(created.provider.custom, true);
    assert.equal(created.provider.id, 'custom-test-123456');
    assert.deepEqual(created.provider.models, ['llama3.1:8b']);

    const updateResponse = await app.request('/providers/custom/custom-test-123456', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'Updated Lab',
        baseUrl: 'https://example.test/v1',
        apiType: 'openai-responses',
        models: ['new-model'],
      }),
    });
    assert.equal(updateResponse.status, 200);
    const updated = await updateResponse.json() as { provider: PiProviderOption };
    assert.equal(updated.provider.name, 'Updated Lab');
    assert.equal(updated.provider.apiType, 'openai-responses');

    const invalidResponse = await app.request('/providers/custom', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: '' }),
    });
    assert.equal(invalidResponse.status, 400);
    const invalid = await invalidResponse.json() as { error: string };
    assert.match(invalid.error, /incomplete/i);
  });

  it('discovers custom endpoint models and returns 400 on invalid discovery payloads', async () => {
    const app = createPiProviderRoutes({ runner: mockRunner() });
    const okResponse = await app.request('/providers/custom/discover', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        baseUrl: 'https://example.test/v1',
        apiType: 'openai-completions',
      }),
    });
    assert.equal(okResponse.status, 200);
    const discovered = await okResponse.json() as { source: string; models: Array<{ id: string; input: string[] }> };
    assert.equal(discovered.source, 'endpoint');
    assert.equal(discovered.models[0]?.id, 'gpt-4o');
    assert.deepEqual(discovered.models[0]?.input, ['text', 'image', 'pdf']);

    const badResponse = await app.request('/providers/custom/discover', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ baseUrl: '' }),
    });
    assert.equal(badResponse.status, 400);
  });

  it('delivers auth_url events before manual_code prompts in FIFO order', async () => {
    const oauthRunner = {
      ...mockRunner(),
      async login(
        _providerId: string,
        _authType: 'api_key' | 'oauth',
        interaction: {
          prompt: (prompt: { type: 'manual_code'; message: string; placeholder?: string }) => Promise<string>;
          notify: (event: { type: 'auth_url'; url: string; instructions?: string }) => void;
        }
      ) {
        interaction.notify({
          type: 'auth_url',
          url: 'https://auth.openai.com/oauth/authorize?state=test',
          instructions: 'A browser window should open. Complete login to finish.',
        });
        const code = await interaction.prompt({
          type: 'manual_code',
          message: 'Complete login in your browser, or paste the authorization code / redirect URL here:',
          placeholder: 'http://localhost:1455/auth/callback',
        });
        assert.equal(code, 'code_123');
        return { providerId: 'openai-codex', credentialType: 'oauth' as const };
      },
    } as unknown as PiRunner;

    const app = createPiProviderRoutes({ runner: oauthRunner });
    const startResponse = await app.request('/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ providerId: 'openai-codex', authType: 'oauth' }),
    });
    assert.equal(startResponse.status, 202);
    const { flowId } = (await startResponse.json()) as { flowId: string };

    // First /next MUST return the auth_url event, never skip straight to manual_code prompt
    const first = (await (await app.request(`/login/${flowId}/next`)).json()) as {
      type?: string;
      event?: { type?: string; url?: string };
    };
    assert.equal(first.type, 'event');
    assert.equal(first.event?.type, 'auth_url');
    assert.equal(first.event?.url, 'https://auth.openai.com/oauth/authorize?state=test');

    // Second /next returns the manual_code prompt
    const second = (await (await app.request(`/login/${flowId}/next`)).json()) as {
      id?: string;
      type?: string;
      prompt?: { type?: string };
    };
    assert.equal(second.type, 'prompt');
    assert.equal(second.prompt?.type, 'manual_code');
    assert.ok(second.id);

    const respond = await app.request(`/login/${flowId}/respond`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: second.id, value: 'code_123' }),
    });
    assert.equal(respond.status, 200);

    const done = (await (await app.request(`/login/${flowId}/next`)).json()) as { done?: boolean; error?: string | null };
    assert.equal(done.done, true);
    assert.equal(done.error, null);
  });

  it('returns { pending: true } on /next poll timeout and accepts blank text responses', async () => {
    let releaseDeviceFlow!: () => void;
    const deviceReady = new Promise<void>((resolve) => {
      releaseDeviceFlow = resolve;
    });
    const copilotRunner = {
      ...mockRunner(),
      async login(
        _providerId: string,
        _authType: 'api_key' | 'oauth',
        interaction: {
          prompt: (prompt: { type: 'text'; message: string; placeholder?: string }) => Promise<string>;
          notify: (event: { type: 'device_code'; userCode: string; verificationUri: string }) => void;
        }
      ) {
        const domain = await interaction.prompt({
          type: 'text',
          message: 'GitHub Enterprise URL/domain (blank for github.com)',
          placeholder: 'company.ghe.com',
        });
        assert.equal(domain, '');
        interaction.notify({
          type: 'device_code',
          userCode: 'ABCD-1234',
          verificationUri: 'https://github.com/login/device',
        });
        await deviceReady;
        return { providerId: 'github-copilot', credentialType: 'oauth' as const };
      },
    } as unknown as PiRunner;

    const app = createPiProviderRoutes({ runner: copilotRunner, nextTimeoutMs: 60 });
    const startResponse = await app.request('/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ providerId: 'github-copilot', authType: 'oauth' }),
    });
    assert.equal(startResponse.status, 202);
    const { flowId } = (await startResponse.json()) as { flowId: string };

    const domainPrompt = (await (await app.request(`/login/${flowId}/next`)).json()) as {
      id?: string;
      type?: string;
      prompt?: { type?: string };
    };
    assert.equal(domainPrompt.type, 'prompt');
    assert.equal(domainPrompt.prompt?.type, 'text');
    assert.ok(domainPrompt.id);

    // Blank response must be accepted for default github.com
    const blankRespond = await app.request(`/login/${flowId}/respond`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: domainPrompt.id, value: '' }),
    });
    assert.equal(blankRespond.status, 200);

    const deviceEvent = (await (await app.request(`/login/${flowId}/next`)).json()) as {
      type?: string;
      event?: { type?: string; userCode?: string };
    };
    assert.equal(deviceEvent.type, 'event');
    assert.equal(deviceEvent.event?.type, 'device_code');
    assert.equal(deviceEvent.event?.userCode, 'ABCD-1234');

    // While waiting for user authorization, /next returns { pending: true } after timeout
    const heartbeat = (await (await app.request(`/login/${flowId}/next`)).json()) as {
      pending?: boolean;
      done?: boolean;
    };
    assert.equal(heartbeat.pending, true);
    assert.equal(heartbeat.done, undefined);

    // Completing device authorization delivers done on the next poll
    releaseDeviceFlow();
    const done = (await (await app.request(`/login/${flowId}/next`)).json()) as {
      done?: boolean;
      error?: string | null;
    };
    assert.equal(done.done, true);
    assert.equal(done.error, null);
  });
});
