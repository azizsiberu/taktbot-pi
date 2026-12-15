import assert from 'node:assert/strict';
import test from 'node:test';
import type { ServerConfig } from '../config.js';
import { createHealthRoutes } from '../routes/health.js';

test('health response describes Pi runtime without querying Agy status', async () => {
  const config = { disableAuth: true } as ServerConfig;
  const app = createHealthRoutes({
    config,
    runner: { listActiveRuns: () => [] } as never,
    agentRuntime: 'pi',
    startedAtMs: Date.now() - 1_000,
  });

  const response = await app.request('/');
  assert.equal(response.status, 200);
  const payload = await response.json() as Record<string, unknown>;
  assert.equal(payload.agentRuntime, 'pi');
  assert.equal(payload.agentAvailable, true);
  assert.equal(payload.authRequired, false);
  assert.equal('agyMode' in payload, false);
});
