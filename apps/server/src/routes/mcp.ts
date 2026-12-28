import { and, eq } from 'drizzle-orm';
import { Hono } from 'hono';
import type {
  CreateMcpAuthRequestInput,
  McpAuthRequestKind,
  SecretScope,
} from '@takt/shared';
import type { TaktDb } from '../db/index.js';
import { bots, rooms } from '../db/schema.js';
import type { AgentRunner } from '../runner/runner.js';
import {
  createComposioConnectLink,
  getComposioCatalog,
} from '../services/composio.js';
import type { McpAuthRequestHub } from '../services/mcp-auth-requests.js';
import {
  completeDirectMcpOAuth,
  completeDirectMcpOAuthFromCallbackUrl,
  connectDirectMcpWithCredentials,
  disconnectDirectMcpConnection,
  getMcpConnectionInfo,
  listMcpConnections,
  sanitizeMcpName,
  startDirectMcpOAuth,
  testDirectMcpConnection,
} from '../services/mcp-connections.js';
import { listBotMcpServers } from '../services/workspace.js';

const INTERNAL_MCP_NAMES = new Set([
  'takt-control',
  'takt-tasks',
  'takt-memory',
  'takt-vault',
]);

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function renderMcpOAuthCallbackHtml(opts: {
  ok: boolean;
  serverName?: string;
  authRequestId?: string | null;
  title: string;
  detail: string;
  toolCount?: number | null;
}): string {
  const payload = JSON.stringify({
    type: 'takt:mcp-oauth-complete',
    ok: opts.ok,
    serverName: opts.serverName ?? '',
    authRequestId: opts.authRequestId ?? null,
    detail: opts.detail,
    toolCount: opts.toolCount ?? null,
  });
  const accent = opts.ok ? '#34A853' : '#D9534F';
  const badge = opts.ok ? 'CONNECTED' : 'AUTH FAILED';

  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1" />
  <title>${escapeHtml(opts.title)} - Takt</title>
  <style>
    body {
      margin: 0;
      min-height: 100vh;
      display: flex;
      align-items: center;
      justify-content: center;
      background: #0A0A0A;
      color: #F4F4F4;
      font-family: ui-sans-serif, system-ui, -apple-system, sans-serif;
      padding: 24px;
    }
    .card {
      max-width: 420px;
      width: 100%;
      background: #121212;
      border: 1px solid rgba(255,255,255,0.12);
      border-radius: 12px;
      padding: 24px;
      box-sizing: border-box;
    }
    .badge {
      display: inline-block;
      font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
      font-size: 11px;
      letter-spacing: 0.08em;
      color: ${accent};
      border: 1px solid ${accent}55;
      background: ${accent}18;
      border-radius: 999px;
      padding: 3px 10px;
      margin-bottom: 12px;
    }
    h1 { margin: 0 0 8px; font-size: 18px; font-weight: 600; }
    p { margin: 0 0 18px; font-size: 13.5px; line-height: 1.5; color: #A0A0A0; word-break: break-word; }
    button {
      background: #1D1D1D;
      color: #F4F4F4;
      border: 1px solid rgba(255,255,255,0.14);
      border-radius: 999px;
      padding: 8px 16px;
      font-size: 13px;
      cursor: pointer;
    }
    button:hover { background: #272727; }
  </style>
</head>
<body>
  <div class="card">
    <div class="badge">${badge}</div>
    <h1>${escapeHtml(opts.title)}</h1>
    <p>${escapeHtml(opts.detail)}</p>
    <button type="button" onclick="window.close()">Close window</button>
  </div>
  <script>
    (function () {
      try {
        if (window.opener && !window.opener.closed) {
          window.opener.postMessage(${payload}, window.location.origin);
          if (${opts.ok ? 'true' : 'false'}) {
            setTimeout(function () { window.close(); }, 900);
          }
        }
      } catch (e) {}
    })();
  </script>
</body>
</html>`;
}

function resolveRequestOrigin(req: { url: string; header: (name: string) => string | undefined }): string {
  const forwardedProto = req.header('x-forwarded-proto')?.split(',')[0]?.trim();
  const forwardedHost = req.header('x-forwarded-host')?.split(',')[0]?.trim();
  if (forwardedHost) {
    return `${forwardedProto || 'https'}://${forwardedHost}`;
  }
  return new URL(req.url).origin;
}

export function createMcpRoutes(deps: {
  db: TaktDb;
  sessionSecret: string;
  mcpAuthRequestHub: McpAuthRequestHub;
  runner: AgentRunner;
}): Hono {
  const app = new Hono();

  app.get('/connections', (c) => {
    const botId = (c.req.query('botId') ?? '').trim() || undefined;
    return c.json({ connections: listMcpConnections(deps.db, botId) });
  });

  app.get('/summary', async (c) => {
    const botId = (c.req.query('botId') ?? '').trim() || undefined;
    const directConnections = listMcpConnections(deps.db, botId);

    let workspaceServers: ReturnType<typeof listBotMcpServers> = [];
    if (botId) {
      const bot = deps.db.select().from(bots).where(eq(bots.id, botId)).get();
      if (bot) {
        workspaceServers = listBotMcpServers(bot.cwd).filter(
          (srv) => !INTERNAL_MCP_NAMES.has(srv.name.toLowerCase())
        );
      }
    }

    let composioConnected: Array<{ slug: string; name: string }> = [];
    let composioConfigured = false;
    try {
      const catalog = await getComposioCatalog(deps.db, deps.sessionSecret);
      composioConfigured = catalog.status.configured;
      composioConnected = catalog.toolkits
        .filter((tk) => tk.connected)
        .map((tk) => ({ slug: tk.slug, name: tk.name }));
    } catch {
      // Optional
    }

    return c.json({
      connections: directConnections,
      workspaceServers: workspaceServers.map((s) => ({
        name: s.name,
        transport: s.transport,
        url: s.url ?? null,
        command: s.command ?? null,
        disabled: Boolean(s.disabled),
      })),
      composio: {
        configured: composioConfigured,
        connectedToolkits: composioConnected,
      },
      settingsLocation:
        'Extensions Studio -> MCP tab (for direct OAuth 2.0, Bearer/API key, Custom Headers, or stdio MCP servers) and Explore tab (for Composio apps).',
    });
  });

  app.post('/oauth/start', async (c) => {
    const body = (await c.req.json().catch(() => ({}))) as {
      name?: string;
      serverUrl?: string;
      scope?: SecretScope;
      botId?: string | null;
      authRequestId?: string | null;
      redirectUri?: string;
      clientId?: string;
      clientSecret?: string;
      scopes?: string[];
    };
    const origin = resolveRequestOrigin(c.req);
    const redirectUri = body.redirectUri?.trim() || `${origin}/api/mcp/oauth/callback`;
    try {
      const started = await startDirectMcpOAuth({
        name: body.name ?? '',
        serverUrl: body.serverUrl ?? '',
        redirectUri,
        scope: body.scope === 'bots' ? 'bots' : 'all',
        botId: body.botId ?? null,
        authRequestId: body.authRequestId ?? null,
        clientId: body.clientId,
        clientSecret: body.clientSecret,
        scopes: body.scopes,
      });
      return c.json(started);
    } catch (err) {
      return c.json(
        { error: err instanceof Error ? err.message : 'Failed to initialize MCP OAuth flow' },
        400
      );
    }
  });

  // Public OAuth 2.0 callback (validated via cryptographic one-time state token)
  app.get('/oauth/callback', async (c) => {
    const errorParam = c.req.query('error');
    const errorDesc = c.req.query('error_description');
    if (errorParam) {
      return c.html(
        renderMcpOAuthCallbackHtml({
          ok: false,
          title: 'Authorization cancelled',
          detail: errorDesc || errorParam,
        }),
        400
      );
    }

    const code = c.req.query('code')?.trim() ?? '';
    const state = c.req.query('state')?.trim() ?? '';
    if (!code || !state) {
      return c.html(
        renderMcpOAuthCallbackHtml({
          ok: false,
          title: 'Invalid OAuth callback',
          detail: 'Missing code or state parameter.',
        }),
        400
      );
    }

    try {
      const { connection, authRequestId } = await completeDirectMcpOAuth({
        db: deps.db,
        sessionSecret: deps.sessionSecret,
        code,
        state,
      });

      const resolvedMeta = {
        toolCount: connection.toolCount ?? null,
        accountLabel: connection.accountLabel ?? null,
        tokenHint: connection.tokenHint ?? null,
        scope: connection.scope,
        serverUrl: connection.serverUrl,
      };
      if (authRequestId) {
        deps.mcpAuthRequestHub.resolveConnected(authRequestId, resolvedMeta);
      }
      deps.mcpAuthRequestHub.resolveMatchingPending(
        { serverName: connection.name },
        resolvedMeta
      );

      const toolText =
        typeof connection.toolCount === 'number'
          ? ` (${connection.toolCount} MCP tools active)`
          : '';
      return c.html(
        renderMcpOAuthCallbackHtml({
          ok: true,
          serverName: connection.name,
          authRequestId,
          title: `${connection.name} connected`,
          detail: `OAuth credentials saved encrypted in Takt${toolText}. You can return to chat now.`,
          toolCount: connection.toolCount,
        })
      );
    } catch (err) {
      return c.html(
        renderMcpOAuthCallbackHtml({
          ok: false,
          title: 'OAuth connection failed',
          detail: err instanceof Error ? err.message : 'Failed to exchange OAuth token',
        }),
        400
      );
    }
  });

  app.post('/oauth/complete', async (c) => {
    const body = (await c.req.json().catch(() => ({}))) as {
      callbackUrl?: string;
      state?: string;
      authRequestId?: string;
    };
    try {
      const { connection, authRequestId } = await completeDirectMcpOAuthFromCallbackUrl({
        db: deps.db,
        sessionSecret: deps.sessionSecret,
        callbackUrl: body.callbackUrl ?? '',
        fallbackState: body.state,
      });
      const resolvedMeta = {
        toolCount: connection.toolCount ?? null,
        accountLabel: connection.accountLabel ?? null,
        tokenHint: connection.tokenHint ?? null,
        scope: connection.scope,
        serverUrl: connection.serverUrl,
      };
      const targetReqId = body.authRequestId || authRequestId;
      if (targetReqId) {
        deps.mcpAuthRequestHub.resolveConnected(targetReqId, resolvedMeta);
      }
      deps.mcpAuthRequestHub.resolveMatchingPending(
        { serverName: connection.name },
        resolvedMeta
      );
      return c.json({
        connected: true,
        connection,
        connections: listMcpConnections(deps.db),
      });
    } catch (err) {
      return c.json(
        { error: err instanceof Error ? err.message : 'Failed to complete MCP OAuth flow' },
        400
      );
    }
  });

  app.post('/connect', async (c) => {
    const body = (await c.req.json().catch(() => ({}))) as {
      name?: string;
      serverUrl?: string;
      authMethod?: 'bearer' | 'headers' | 'none';
      token?: string;
      headerName?: string;
      headers?: Record<string, string>;
      scope?: SecretScope;
      botId?: string | null;
      skipProbe?: boolean;
    };
    const method =
      body.authMethod === 'headers' || body.authMethod === 'none'
        ? body.authMethod
        : 'bearer';
    try {
      const connection = await connectDirectMcpWithCredentials({
        db: deps.db,
        sessionSecret: deps.sessionSecret,
        name: body.name ?? '',
        serverUrl: body.serverUrl ?? '',
        authMethod: method,
        token: body.token,
        headerName: body.headerName,
        headers: body.headers,
        scope: body.scope === 'bots' ? 'bots' : 'all',
        botId: body.botId ?? null,
        skipProbe: Boolean(body.skipProbe),
      });
      deps.mcpAuthRequestHub.resolveMatchingPending(
        { serverName: connection.name },
        {
          toolCount: connection.toolCount ?? null,
          tokenHint: connection.tokenHint ?? null,
          serverUrl: connection.serverUrl,
        }
      );
      return c.json({
        connected: true,
        connection,
        connections: listMcpConnections(deps.db),
      });
    } catch (err) {
      return c.json(
        { error: err instanceof Error ? err.message : 'Failed to connect MCP server' },
        400
      );
    }
  });

  app.post('/connections/:name/test', async (c) => {
    const name = c.req.param('name');
    const result = await testDirectMcpConnection({
      db: deps.db,
      sessionSecret: deps.sessionSecret,
      name,
    });
    return c.json(
      { ...result, connections: listMcpConnections(deps.db) },
      result.ok ? 200 : 400
    );
  });

  app.delete('/connections/:name', (c) => {
    const name = c.req.param('name');
    const deleted = disconnectDirectMcpConnection(deps.db, name);
    if (!deleted) {
      return c.json({ error: 'MCP connection not found' }, 404);
    }
    return c.json({ deleted: true, name, connections: listMcpConnections(deps.db) });
  });

  // --- Interactive In-Chat MCP Auth Cards ---

  app.get('/auth-requests', (c) => {
    const roomId = (c.req.query('roomId') ?? '').trim() || undefined;
    return c.json({ requests: deps.mcpAuthRequestHub.listRequests(roomId) });
  });

  app.post('/auth-requests', async (c) => {
    const body = (await c.req.json().catch(() => ({}))) as Partial<CreateMcpAuthRequestInput>;
    try {
      const serverName = sanitizeMcpName(body.serverName ?? body.toolkitSlug ?? body.pluginName ?? '');
      const botId = body.botId?.trim() || null;
      const scope: SecretScope = body.scope === 'bots' && botId ? 'bots' : 'all';
      const kind: McpAuthRequestKind =
        body.kind === 'bearer' ||
        body.kind === 'headers' ||
        body.kind === 'composio' ||
        body.kind === 'plugin'
          ? body.kind
          : 'oauth';

      // Check existing connection unless force: true
      if (!body.force) {
        if (kind === 'composio' && body.toolkitSlug) {
          const catalog = await getComposioCatalog(deps.db, deps.sessionSecret).catch(() => null);
          const match = catalog?.toolkits.find(
            (tk) => tk.slug.toLowerCase() === body.toolkitSlug!.trim().toLowerCase() && tk.connected
          );
          if (match) {
            return c.json({
              status: 'already_connected',
              serverName: match.slug,
              accountLabel: match.name,
            });
          }
        } else {
          const existing = getMcpConnectionInfo(deps.db, serverName);
          if (existing && existing.status === 'connected' && (existing.scope === 'all' || existing.botId === botId)) {
            return c.json({
              status: 'already_connected',
              serverName: existing.name,
              toolCount: existing.toolCount ?? null,
              tokenHint: existing.tokenHint ?? null,
            });
          }
        }
      }

      // Resolve target room: explicit -> active run -> bot DM -> #hq
      let roomId = body.roomId?.trim() || '';
      if (!roomId && botId) {
        const activeRun = deps.runner.listActiveRuns().find((r) => r.botId === botId);
        if (activeRun) roomId = activeRun.roomId;
      }
      if (!roomId && botId) {
        const dmRoom = deps.db
          .select({ id: rooms.id })
          .from(rooms)
          .where(and(eq(rooms.type, 'direct'), eq(rooms.defaultBotId, botId)))
          .get();
        if (dmRoom) roomId = dmRoom.id;
      }
      if (!roomId) roomId = 'room_hq';

      const request = deps.mcpAuthRequestHub.createRequest({
        roomId,
        botId,
        serverName,
        title: body.title?.trim() || `Connect ${serverName} MCP`,
        description: body.description?.trim() || null,
        kind,
        serverUrl: body.serverUrl?.trim() || null,
        pluginName: body.pluginName?.trim() || null,
        toolkitSlug: body.toolkitSlug?.trim() || null,
        headerName: body.headerName?.trim() || null,
        placeholder: body.placeholder?.trim() || null,
        scope,
      });

      if (body.wait) {
        const resolution = await deps.mcpAuthRequestHub.waitForResolution(request.id);
        return c.json({
          status: resolution.status,
          serverName: resolution.serverName,
          toolCount: resolution.toolCount ?? null,
          accountLabel: resolution.accountLabel ?? null,
          tokenHint: resolution.tokenHint ?? null,
          request: deps.mcpAuthRequestHub.getRequest(request.id) ?? request,
        });
      }

      return c.json({ status: 'pending', request }, 201);
    } catch (err) {
      return c.json(
        { error: err instanceof Error ? err.message : 'Failed to create MCP auth request' },
        400
      );
    }
  });

  app.post('/auth-requests/:id/oauth/start', async (c) => {
    const id = c.req.param('id');
    const existing = deps.mcpAuthRequestHub.getRequest(id);
    if (!existing) {
      return c.json({ error: 'MCP auth request not found or expired' }, 404);
    }
    if (existing.status !== 'pending') {
      return c.json({ error: `MCP auth request is already ${existing.status}` }, 409);
    }

    const body = (await c.req.json().catch(() => ({}))) as {
      serverUrl?: string;
      scope?: SecretScope;
      redirectUri?: string;
      clientId?: string;
      clientSecret?: string;
    };

    if (existing.kind === 'composio') {
      const slug = (existing.toolkitSlug || existing.serverName).trim();
      try {
        const res = await createComposioConnectLink({
          db: deps.db,
          sessionSecret: deps.sessionSecret,
          toolkit: slug,
        });
        return c.json({
          authUrl: res.redirectUrl,
          state: '',
          serverUrl: '',
          composio: true,
        });
      } catch (err) {
        return c.json(
          { error: err instanceof Error ? err.message : 'Failed to start Composio OAuth' },
          400
        );
      }
    }

    const serverUrl = (body.serverUrl?.trim() || existing.serverUrl || '').trim();
    if (!serverUrl) {
      return c.json({ error: 'MCP server URL is required for OAuth 2.0' }, 400);
    }
    const origin = resolveRequestOrigin(c.req);
    const redirectUri = body.redirectUri?.trim() || `${origin}/api/mcp/oauth/callback`;
    const scope: SecretScope =
      body.scope === 'bots' && existing.botId
        ? 'bots'
        : body.scope === 'all'
          ? 'all'
          : existing.scope;

    try {
      const started = await startDirectMcpOAuth({
        name: existing.serverName,
        serverUrl,
        redirectUri,
        scope,
        botId: existing.botId,
        authRequestId: id,
        clientId: body.clientId,
        clientSecret: body.clientSecret,
      });
      return c.json(started);
    } catch (err) {
      return c.json(
        { error: err instanceof Error ? err.message : 'Failed to initialize MCP OAuth flow' },
        400
      );
    }
  });

  app.post('/auth-requests/:id/oauth/complete', async (c) => {
    const id = c.req.param('id');
    const existing = deps.mcpAuthRequestHub.getRequest(id);
    if (!existing) {
      return c.json({ error: 'MCP auth request not found or expired' }, 404);
    }
    const body = (await c.req.json().catch(() => ({}))) as {
      callbackUrl?: string;
      state?: string;
    };
    try {
      const { connection } = await completeDirectMcpOAuthFromCallbackUrl({
        db: deps.db,
        sessionSecret: deps.sessionSecret,
        callbackUrl: body.callbackUrl ?? '',
        fallbackState: body.state,
      });
      const resolved = deps.mcpAuthRequestHub.resolveConnected(id, {
        toolCount: connection.toolCount ?? null,
        tokenHint: connection.tokenHint ?? null,
        scope: connection.scope,
        serverUrl: connection.serverUrl,
      });
      return c.json({ status: 'connected', request: resolved, connection });
    } catch (err) {
      return c.json(
        { error: err instanceof Error ? err.message : 'Failed to complete OAuth callback' },
        400
      );
    }
  });

  app.post('/auth-requests/:id/connect', async (c) => {
    const id = c.req.param('id');
    const existing = deps.mcpAuthRequestHub.getRequest(id);
    if (!existing) {
      return c.json({ error: 'MCP auth request not found or expired' }, 404);
    }
    if (existing.status !== 'pending') {
      return c.json({ error: `MCP auth request is already ${existing.status}` }, 409);
    }

    const body = (await c.req.json().catch(() => ({}))) as {
      authMethod?: 'bearer' | 'headers' | 'none';
      serverUrl?: string;
      token?: string;
      headerName?: string;
      headers?: Record<string, string>;
      scope?: SecretScope;
    };

    const serverUrl = (body.serverUrl?.trim() || existing.serverUrl || '').trim();
    if (!serverUrl) {
      return c.json({ error: 'MCP server URL is required' }, 400);
    }
    const authMethod =
      body.authMethod === 'headers' || body.authMethod === 'none'
        ? body.authMethod
        : 'bearer';
    const scope: SecretScope =
      body.scope === 'bots' && existing.botId
        ? 'bots'
        : body.scope === 'all'
          ? 'all'
          : existing.scope;

    try {
      const connection = await connectDirectMcpWithCredentials({
        db: deps.db,
        sessionSecret: deps.sessionSecret,
        name: existing.serverName,
        serverUrl,
        authMethod,
        token: body.token,
        headerName: body.headerName || existing.headerName || 'Authorization',
        headers: body.headers,
        scope,
        botId: existing.botId,
      });

      const resolved = deps.mcpAuthRequestHub.resolveConnected(id, {
        toolCount: connection.toolCount ?? null,
        tokenHint: connection.tokenHint ?? null,
        scope: connection.scope,
        serverUrl: connection.serverUrl,
      });

      return c.json({ status: 'connected', request: resolved, connection });
    } catch (err) {
      return c.json(
        { error: err instanceof Error ? err.message : 'Failed to connect MCP server' },
        400
      );
    }
  });

  app.post('/auth-requests/:id/confirm-composio', async (c) => {
    const id = c.req.param('id');
    const existing = deps.mcpAuthRequestHub.getRequest(id);
    if (!existing) {
      return c.json({ error: 'MCP auth request not found or expired' }, 404);
    }
    const slug = (existing.toolkitSlug || existing.serverName).trim().toLowerCase();
    const catalog = await getComposioCatalog(deps.db, deps.sessionSecret);
    const match = catalog.toolkits.find((tk) => tk.slug.toLowerCase() === slug && tk.connected);
    if (!match) {
      return c.json({ connected: false, request: existing });
    }
    const resolved = deps.mcpAuthRequestHub.resolveConnected(id, {
      accountLabel: match.name,
    });
    return c.json({ connected: true, request: resolved });
  });

  app.post('/auth-requests/:id/skip', (c) => {
    const id = c.req.param('id');
    const existing = deps.mcpAuthRequestHub.getRequest(id);
    if (!existing) {
      return c.json({ error: 'MCP auth request not found or expired' }, 404);
    }
    const resolved = deps.mcpAuthRequestHub.resolveSkipped(id);
    return c.json({ status: 'skipped', request: resolved });
  });

  return app;
}
