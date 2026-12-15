import { Hono } from 'hono';
import type { TaktDb } from '../db/index.js';
import {
  connectComposioApiKey,
  createComposioConnectLink,
  disconnectComposio,
  disconnectComposioToolkit,
  getComposioCatalog,
  getComposioStatus,
  setComposioToolkitAccess,
} from '../services/composio.js';

export function createComposioRoutes(deps: {
  db: TaktDb;
  sessionSecret: string;
}): Hono {
  const app = new Hono();

  app.get('/status', async (c) => {
    const status = await getComposioStatus(deps.db, deps.sessionSecret);
    return c.json(status);
  });

  app.get('/catalog', async (c) => {
    const q = c.req.query('q');
    const catalog = await getComposioCatalog(deps.db, deps.sessionSecret, q);
    return c.json(catalog);
  });

  app.post('/connect', async (c) => {
    const body = await c.req.json<{ apiKey?: string }>().catch(() => null);
    if (!body?.apiKey?.trim()) {
      return c.json({ error: 'Composio API key is required.' }, 400);
    }
    try {
      const status = await connectComposioApiKey({
        db: deps.db,
        sessionSecret: deps.sessionSecret,
        apiKey: body.apiKey,
      });
      const catalog = await getComposioCatalog(deps.db, deps.sessionSecret);
      return c.json({ status, toolkits: catalog.toolkits });
    } catch (err) {
      return c.json(
        { error: err instanceof Error ? err.message : 'Failed to connect the Composio API key.' },
        400
      );
    }
  });

  app.post('/toolkits/:slug/link', async (c) => {
    const slug = c.req.param('slug');
    const body = await c.req.json<{ callbackUrl?: string }>().catch(() => ({}));
    try {
      const result = await createComposioConnectLink({
        db: deps.db,
        sessionSecret: deps.sessionSecret,
        toolkit: slug,
        callbackUrl: (body as { callbackUrl?: string })?.callbackUrl,
      });
      return c.json(result);
    } catch (err) {
      return c.json(
        { error: err instanceof Error ? err.message : `Failed to create an OAuth link for ${slug}.` },
        400
      );
    }
  });

  app.put('/toolkits/:slug/access/:botId', async (c) => {
    const body = await c.req.json<{ enabled?: boolean }>().catch(() => null);
    if (typeof body?.enabled !== 'boolean') {
      return c.json({ error: 'The enabled field must be a boolean.' }, 400);
    }
    try {
      await setComposioToolkitAccess({
        db: deps.db,
        sessionSecret: deps.sessionSecret,
        botId: c.req.param('botId'),
        toolkitSlug: c.req.param('slug'),
        enabled: body.enabled,
      });
      return c.json(await getComposioCatalog(deps.db, deps.sessionSecret));
    } catch (err) {
      return c.json({ error: err instanceof Error ? err.message : 'Failed to update toolkit access.' }, 400);
    }
  });

  app.delete('/accounts/:accountId', async (c) => {
    const accountId = c.req.param('accountId');
    try {
      await disconnectComposioToolkit({
        db: deps.db,
        sessionSecret: deps.sessionSecret,
        connectedAccountId: accountId,
      });
      const catalog = await getComposioCatalog(deps.db, deps.sessionSecret);
      return c.json(catalog);
    } catch (err) {
      return c.json(
        { error: err instanceof Error ? err.message : 'Failed to disconnect the toolkit.' },
        400
      );
    }
  });

  app.delete('/connect', async (c) => {
    await disconnectComposio({ db: deps.db });
    const status = await getComposioStatus(deps.db, deps.sessionSecret);
    return c.json({ status, toolkits: [] });
  });

  return app;
}
