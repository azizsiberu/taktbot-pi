import { Hono } from 'hono';
import type { HealthResponse } from '@takt/shared';
import type { ServerConfig } from '../config.js';
import type { AgentRunner } from '../runner/runner.js';
import { isAuthEnabled } from '../services/auth.js';

export function createHealthRoutes(deps: {
  config: ServerConfig;
  runner: AgentRunner;
  startedAtMs: number;
}): Hono {
  const app = new Hono();

  app.get('/', async (c) => {
    const runtimeStatus = (await deps.runner.getRuntimeStatus?.()) ?? {
      available: true,
      version: null,
      providers: [],
    };
    const providers = runtimeStatus.providers ?? [];
    const connectedProviders = providers.filter((provider) => provider.connected).length;
    const payload: HealthResponse = {
      status: 'ok',
      uptimeSeconds: Math.floor((Date.now() - deps.startedAtMs) / 1000),
      agentRuntime: 'pi',
      agentAvailable: runtimeStatus.available,
      runtimeVersion: runtimeStatus.version,
      providersConnected: connectedProviders,
      providersTotal: providers.length,
      providers,
      activeRuns: deps.runner.listActiveRuns(),
      authRequired: isAuthEnabled(deps.config),
    };
    return c.json(payload);
  });

  return app;
}
