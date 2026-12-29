import { Hono } from 'hono';
import type { AppUpdateChecker } from '../services/updates.js';

export function createUpdatesRoutes(deps: { checker: AppUpdateChecker }): Hono {
  const app = new Hono();

  app.get('/check', async (c) => {
    const force = c.req.query('force') === '1' || c.req.query('force') === 'true';
    const status = await deps.checker.check({ force });
    return c.json(status);
  });

  return app;
}
