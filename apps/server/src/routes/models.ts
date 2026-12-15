import { Hono } from 'hono';
import type { PiModelsResponse } from '@takt/shared';
import type { AgentRunner } from '../runner/runner.js';

export function createModelsRoutes(deps: { runner: AgentRunner }): Hono {
  const app = new Hono();

  app.get('/', async (c) => {
    const models = (await deps.runner.listModels?.()) ?? [];
    const payload: PiModelsResponse = { models };
    return c.json(payload);
  });

  return app;
}
