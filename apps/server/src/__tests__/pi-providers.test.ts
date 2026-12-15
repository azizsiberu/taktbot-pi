import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { PiRunner } from '../runner/pi-runner.js';
import { createPiProviderRoutes } from '../routes/pi-providers.js';

function mockRunner() {
  const credentials = new Set<string>();
  const runner = {
    async listProviders() {
      return [
        { id: 'openai-codex', name: 'OpenAI Codex', authMethods: [{ type: 'oauth' as const, label: 'ChatGPT plan', subscription: true }], connected: credentials.has('openai-codex') },
        { id: 'anthropic', name: 'Anthropic', authMethods: [{ type: 'api_key' as const, label: 'API key', subscription: false }], connected: credentials.has('anthropic') },
      ];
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
});
