import assert from 'node:assert/strict';
import test from 'node:test';
import type { ServerConfig } from '../config.js';
import { createHealthRoutes } from '../routes/health.js';

test('health response describes Pi runtime and provider status', async () => {
  const config = { disableAuth: true } as ServerConfig;
  const app = createHealthRoutes({
    config,
    runner: {
      listActiveRuns: () => [],
      getRuntimeStatus: async () => ({
        available: true,
        version: null,
        providers: [
          { id: 'openai', name: 'OpenAI', connected: true },
          { id: 'anthropic', name: 'Anthropic', connected: false },
        ],
      }),
    } as never,
    startedAtMs: Date.now() - 1_000,
  });

  const response = await app.request('/');
  assert.equal(response.status, 200);
  const payload = await response.json() as Record<string, unknown>;
  assert.equal(payload.agentRuntime, 'pi');
  assert.equal(payload.agentAvailable, true);
  assert.equal(payload.providersConnected, 1);
  assert.equal(payload.providersTotal, 2);
  assert.equal(payload.authRequired, false);
  assert.equal('agyMode' in payload, false);
  assert.deepEqual(
    (payload.providers as Array<{ id: string; connected: boolean }>).map((provider) => [provider.id, provider.connected]),
    [['openai', true], ['anthropic', false]]
  );
});

test('health endpoint remains reachable without configured AI providers', async () => {
  const app = createHealthRoutes({
    config: { disableAuth: true } as ServerConfig,
    runner: { listActiveRuns: () => [] } as never,
    startedAtMs: Date.now(),
  });
  const response = await app.request('/');
  assert.equal(response.status, 200);
  const payload = await response.json() as Record<string, unknown>;
  assert.equal(payload.agentRuntime, 'pi');
  assert.equal(payload.providersConnected, 0);
  assert.equal(payload.providersTotal, 0);
});
