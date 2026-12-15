import { Hono } from 'hono';
import type { HealthResponse } from '@takt/shared';
import type { ServerConfig } from '../config.js';
import type { AgentRunner, AgyManagementRunner } from '../runner/runner.js';
import { isAuthEnabled } from '../services/auth.js';

export function createHealthRoutes(deps: {
  config: ServerConfig;
  runner: AgentRunner;
  agentRuntime: 'agy' | 'pi';
  legacyAgyRunner?: AgyManagementRunner;
  startedAtMs: number;
}): Hono {
  const app = new Hono();

  app.get('/', async (c) => {
    const legacyStatus = deps.legacyAgyRunner?.detectStatus();
    const runtimeStatus = await deps.runner.getRuntimeStatus?.();
    const payload: HealthResponse = {
      status: 'ok',
      uptimeSeconds: Math.floor((Date.now() - deps.startedAtMs) / 1000),
      agentRuntime: deps.agentRuntime,
      agentAvailable: runtimeStatus?.available ?? (deps.agentRuntime === 'pi' ? true : Boolean(legacyStatus?.available)),
      ...(legacyStatus ? {
        agyMode: legacyStatus.effectiveMode,
        agyRequestedMode: legacyStatus.requestedMode,
        agyTransport: legacyStatus.transport,
        agyTargetLabel: legacyStatus.targetLabel,
        agyAvailable: legacyStatus.available,
        agyVersion: legacyStatus.version,
      } : {}),
      activeRuns: deps.runner.listActiveRuns(),
      authRequired: isAuthEnabled(deps.config),
    };
    return c.json(payload);
  });

  return app;
}
