import fs from 'node:fs';
import path from 'node:path';
import { Hono, type Context } from 'hono';
import { cors } from 'hono/cors';
import { streamSSE } from 'hono/streaming';
import { serveStatic } from '@hono/node-server/serve-static';
import type { ServerConfig } from './config.js';
import type { TaktDb } from './db/index.js';
import type { AgentRunner } from './runner/runner.js';
import { PiRunner } from './runner/pi-runner.js';
import { SessionQueue } from './runner/queue.js';
import { StreamHub } from './runner/stream-hub.js';
import { MessageDispatcher } from './services/dispatcher.js';
import { SecretRequestHub } from './services/secret-requests.js';
import { McpAuthRequestHub } from './services/mcp-auth-requests.js';
import { syncSecretFiles } from './services/secrets.js';
import {
  authenticateLogin,
  clearAuthCookie,
  createAuthMiddleware,
  getAuthStatus,
  getOrCreateSessionSecret,
  registerFirstOwner,
  resolveAuthenticatedUser,
  setAuthCookie,
  getCurrentSessionId,
  listUserSessions,
  revokeUserSession,
  revokeOtherUserSessions,
  verifyUserPassword,
} from './services/auth.js';
import { createHealthRoutes } from './routes/health.js';
import { createBotsRoutes } from './routes/bots.js';
import { createSharedWorkspaceRoutes } from './routes/shared-workspace.js';
import { createRoomsRoutes } from './routes/rooms.js';
import { createRunsRoutes } from './routes/runs.js';
import { createModelsRoutes } from './routes/models.js';
import { createPiProviderRoutes } from './routes/pi-providers.js';
import { createUsageRoutes } from './routes/usage.js';
import { createSecretsRoutes } from './routes/secrets.js';
import { createMcpRoutes } from './routes/mcp.js';
import { createRoutinesRoutes } from './routes/routines.js';
import { createJobsRoutes } from './routes/jobs.js';
import { createComposioRoutes } from './routes/composio.js';
import { createBrandingRoutes } from './routes/branding.js';
import { createMemoriesRoutes } from './routes/memories.js';
import { createUpdatesRoutes } from './routes/updates.js';
import { getAppBranding } from './services/branding.js';
import { AppUpdateChecker } from './services/updates.js';
import { RoutineScheduler } from './services/routines.js';
import { JobManager } from './services/jobs.js';
import { connectComposioApiKey } from './services/composio.js';
import { eq } from 'drizzle-orm';
import { appMeta, routines } from './db/schema.js';
import type { UserPreferences } from '@takt/shared';

export interface TaktAppContext {
  app: Hono;
  runner: AgentRunner;
  agentRunner: AgentRunner;
  queue: SessionQueue;
  streamHub: StreamHub;
  dispatcher: MessageDispatcher;
  shutdown(): Promise<void>;
}

export function createTaktApp(opts: {
  config: ServerConfig;
  db: TaktDb;
  runnerOverride?: AgentRunner;
}): TaktAppContext {
  const startedAtMs = Date.now();
  const app = new Hono();

  const sessionSecret = getOrCreateSessionSecret(opts.db, opts.config);
  const piRunner = new PiRunner({
    agentDir: path.join(opts.config.dataDir, 'pi'),
    sessionDir: path.join(opts.config.dataDir, 'pi-sessions'),
    db: opts.db,
    sessionSecret,
    apiUrl: `http://127.0.0.1:${opts.config.port}`,
    internalToken: opts.config.internalToken,
  });
  const agentRunner: AgentRunner = opts.runnerOverride ?? piRunner;
  const queue = new SessionQueue();
  const streamHub = new StreamHub();
  const secretRequestHub = new SecretRequestHub(streamHub);
  const mcpAuthRequestHub = new McpAuthRequestHub(streamHub);
  const jobManager = new JobManager({ db: opts.db, streamHub });
  jobManager.reconcileStaleJobs();
  syncSecretFiles(opts.db, sessionSecret, opts.config.dataDir);
  const dispatcher = new MessageDispatcher({
    db: opts.db,
    runner: agentRunner,
    queue,
    streamHub,
    printTimeout: opts.config.printTimeout,
    sessionSecret,
    jobManager,
  });
  jobManager.setOnJobFinished((job, tailLogs) => {
    dispatcher.triggerJobReport(job, tailLogs);
  });
  const routineScheduler = new RoutineScheduler({
    db: opts.db,
    runner: agentRunner,
    streamHub,
    dispatcher,
    printTimeout: opts.config.printTimeout,
    sessionSecret,
  });
  routineScheduler.start();

  // Clean up any orphaned queued/streaming messages left behind by a previous process crash/restart
  dispatcher.reconcileStaleMessages();

  app.use(
    '/api/*',
    cors({
      origin: (origin) => origin || '*',
      credentials: true,
    })
  );

  // Public token-authenticated webhook trigger for external events (GitHub, Linear, Slack, n8n, etc.)
  app.post('/api/webhooks/routines/:id', async (c) => {
    const id = c.req.param('id');
    const row = opts.db.select().from(routines).where(eq(routines.id, id)).get();
    if (!row) return c.json({ error: 'Routine tidak ditemukan' }, 404);
    if (!row.enabled) return c.json({ error: 'Routine sedang di-pause' }, 409);

    const queryToken = c.req.query('token') ?? '';
    const headerToken = c.req.header('x-takt-webhook-token') ?? '';
    const bearer = (c.req.header('authorization') ?? '').replace(/^Bearer\s+/i, '').trim();
    const provided = queryToken || headerToken || bearer;
    if (!provided || provided !== row.webhookToken) {
      return c.json({ error: 'Webhook token tidak valid' }, 401);
    }

    const payload = await c.req.json().catch(() => undefined);
    void routineScheduler.executeRoutine(id, 'webhook', payload);
    return c.json({ accepted: true, routineId: id }, 202);
  });

  app.use('/api/*', createAuthMiddleware(opts.db, opts.config, sessionSecret));
  app.route('/api/pi', createPiProviderRoutes({ runner: piRunner }));

  // Auth routes (First-User Owner Setup -> Registration Permanently Closed)
  app.get('/api/auth/status', (c) => {
    return c.json(getAuthStatus(c, opts.db, opts.config, sessionSecret));
  });

  app.post('/api/auth/setup', async (c) => {
    const body = (await c.req.json().catch(() => ({}))) as {
      name?: string;
      username?: string;
      password?: string;
      composioApiKey?: string;
    };
    try {
      const user = registerFirstOwner(opts.db, {
        name: body.name ?? '',
        username: body.username ?? '',
        password: body.password ?? '',
      });

      let composioConnected = false;
      let composioError: string | null = null;
      if (body.composioApiKey?.trim()) {
        try {
          await connectComposioApiKey({
            db: opts.db,
            sessionSecret,
            apiKey: body.composioApiKey.trim(),
          });
          composioConnected = true;
        } catch (err) {
          composioError = err instanceof Error ? err.message : 'Failed to connect Composio';
        }
      }

      setAuthCookie(c, opts.db, user.id, sessionSecret, c.req.header('user-agent') ?? '');
      return c.json({ authenticated: true, user, composioConnected, composioError }, 201);
    } catch (err) {
      const status = (err as Error & { statusCode?: number }).statusCode === 403 ? 403 : 400;
      return c.json(
        { error: err instanceof Error ? err.message : 'Failed to create owner account' },
        status
      );
    }
  });

  app.post('/api/auth/login', async (c) => {
    const body = (await c.req.json().catch(() => ({}))) as {
      username?: string;
      password?: string;
      token?: string;
    };
    const user = authenticateLogin(opts.db, opts.config, {
      username: body.username,
      password: body.password ?? body.token ?? '',
    });
    if (!user) {
      return c.json({ error: 'Username atau password salah' }, 401);
    }
    setAuthCookie(c, opts.db, user.id, sessionSecret, c.req.header('user-agent') ?? '');
    return c.json({ authenticated: true, user });
  });

  app.post('/api/auth/logout', (c) => {
    clearAuthCookie(c, opts.db, sessionSecret);
    return c.json({ authenticated: false, user: null });
  });

  app.get('/api/auth/sessions', (c) => {
    const { user } = resolveAuthenticatedUser(c, opts.db, opts.config, sessionSecret);
    if (!user) return c.json({ sessions: [] });
    const currentSessionId = getCurrentSessionId(c, sessionSecret);
    return c.json({ sessions: listUserSessions(opts.db, user.id, currentSessionId) });
  });

  app.delete('/api/auth/sessions/:id', (c) => {
    const { user } = resolveAuthenticatedUser(c, opts.db, opts.config, sessionSecret);
    if (!user) return c.json({ error: 'Authentication required' }, 401);
    const sessionId = c.req.param('id');
    revokeUserSession(opts.db, user.id, sessionId);
    const currentSessionId = getCurrentSessionId(c, sessionSecret);
    if (sessionId === currentSessionId) {
      clearAuthCookie(c, opts.db, sessionSecret);
    }
    return c.json({ sessions: listUserSessions(opts.db, user.id, currentSessionId) });
  });

  app.post('/api/auth/sessions/revoke-others', (c) => {
    const { user } = resolveAuthenticatedUser(c, opts.db, opts.config, sessionSecret);
    if (!user) return c.json({ error: 'Authentication required' }, 401);
    const currentSessionId = getCurrentSessionId(c, sessionSecret);
    revokeOtherUserSessions(opts.db, user.id, currentSessionId);
    return c.json({ sessions: listUserSessions(opts.db, user.id, currentSessionId) });
  });

  app.post('/api/auth/verify-password', async (c) => {
    const body = (await c.req.json().catch(() => ({}))) as { password?: string };
    const ok = verifyUserPassword(
      c,
      opts.db,
      opts.config,
      sessionSecret,
      typeof body.password === 'string' ? body.password : ''
    );
    return c.json({ ok });
  });

  const DEFAULT_PREFERENCES: UserPreferences = {
    notifyReplies: true,
    notifyRoutines: true,
    notifyMentions: true,
  };

  function resolvePreferencesKey(c: Context): string {
    const { user } = resolveAuthenticatedUser(c, opts.db, opts.config, sessionSecret);
    return `user_prefs:${user?.id ?? 'default'}`;
  }

  app.get('/api/preferences', (c) => {
    const key = resolvePreferencesKey(c);
    const row = opts.db.select().from(appMeta).where(eq(appMeta.key, key)).get();
    let preferences: UserPreferences = { ...DEFAULT_PREFERENCES };
    if (row?.value) {
      try {
        const parsed = JSON.parse(row.value) as Partial<UserPreferences>;
        preferences = {
          notifyReplies: typeof parsed.notifyReplies === 'boolean' ? parsed.notifyReplies : DEFAULT_PREFERENCES.notifyReplies,
          notifyRoutines: typeof parsed.notifyRoutines === 'boolean' ? parsed.notifyRoutines : DEFAULT_PREFERENCES.notifyRoutines,
          notifyMentions: typeof parsed.notifyMentions === 'boolean' ? parsed.notifyMentions : DEFAULT_PREFERENCES.notifyMentions,
        };
      } catch {
        // ignore malformed stored preferences
      }
    }
    return c.json({ preferences });
  });

  app.patch('/api/preferences', async (c) => {
    const key = resolvePreferencesKey(c);
    const body = (await c.req.json().catch(() => null)) as Partial<UserPreferences> | null;
    if (!body || typeof body !== 'object') {
      return c.json({ error: 'Invalid preferences payload' }, 400);
    }
    const existing = opts.db.select().from(appMeta).where(eq(appMeta.key, key)).get();
    let current: UserPreferences = { ...DEFAULT_PREFERENCES };
    if (existing?.value) {
      try {
        const parsed = JSON.parse(existing.value) as Partial<UserPreferences>;
        current = {
          notifyReplies: typeof parsed.notifyReplies === 'boolean' ? parsed.notifyReplies : current.notifyReplies,
          notifyRoutines: typeof parsed.notifyRoutines === 'boolean' ? parsed.notifyRoutines : current.notifyRoutines,
          notifyMentions: typeof parsed.notifyMentions === 'boolean' ? parsed.notifyMentions : current.notifyMentions,
        };
      } catch {
        // ignore malformed stored preferences
      }
    }
    const next: UserPreferences = {
      notifyReplies: typeof body.notifyReplies === 'boolean' ? body.notifyReplies : current.notifyReplies,
      notifyRoutines: typeof body.notifyRoutines === 'boolean' ? body.notifyRoutines : current.notifyRoutines,
      notifyMentions: typeof body.notifyMentions === 'boolean' ? body.notifyMentions : current.notifyMentions,
    };
    opts.db
      .insert(appMeta)
      .values({ key, value: JSON.stringify(next) })
      .onConflictDoUpdate({ target: appMeta.key, set: { value: JSON.stringify(next) } })
      .run();
    return c.json({ preferences: next });
  });

  app.get('/api/events', (c) => {
    return streamSSE(c, async (stream) => {
      let aborted = false;
      let resolveAbort!: () => void;
      const abortPromise = new Promise<void>((resolve) => {
        resolveAbort = resolve;
      });

      const writeQueue: Array<() => Promise<void>> = [];
      let flushing = false;

      const flush = async () => {
        if (flushing) return;
        flushing = true;
        while (writeQueue.length > 0 && !aborted) {
          const job = writeQueue.shift();
          if (job) {
            try {
              await job();
            } catch {
              aborted = true;
              resolveAbort();
              break;
            }
          }
        }
        flushing = false;
      };

      const unsubscribe = streamHub.subscribeGlobal((event) => {
        if (aborted) return;
        writeQueue.push(async () => {
          await stream.writeSSE({
            event: event.type,
            data: JSON.stringify(event),
          });
        });
        void flush();
      });

      const heartbeat = setInterval(() => {
        if (aborted) return;
        writeQueue.push(async () => {
          await stream.writeSSE({ event: 'ping', data: '{}' });
        });
        void flush();
      }, 15_000);

      stream.onAbort(() => {
        aborted = true;
        resolveAbort();
      });

      await abortPromise;
      clearInterval(heartbeat);
      unsubscribe();
    });
  });

  app.route('/api/health', createHealthRoutes({
    config: opts.config,
    runner: agentRunner,
    startedAtMs,
  }));
  const updateChecker = new AppUpdateChecker({ defaultRepo: 'azizsiberu/taktbot-pi' });
  app.route('/api/updates', createUpdatesRoutes({ checker: updateChecker }));
  app.route(
    '/api/bots',
    createBotsRoutes({
      db: opts.db,
      botsDir: opts.config.botsDir,
      control: { port: opts.config.port, internalToken: opts.config.internalToken },
      streamHub,
    })
  );
  app.route(
    '/api/shared-files',
    createSharedWorkspaceRoutes({
      db: opts.db,
      botsDir: opts.config.botsDir,
    })
  );
  app.route(
    '/api/rooms',
    createRoomsRoutes({
      db: opts.db,
      dispatcher,
      streamHub,
      dataDir: opts.config.dataDir,
      internalToken: opts.config.internalToken,
    })
  );
  app.route('/api/runs', createRunsRoutes({ runner: agentRunner, streamHub, dispatcher }));
  app.route('/api/models', createModelsRoutes({ runner: agentRunner }));
  app.route('/api/usage', createUsageRoutes({ db: opts.db, runner: agentRunner }));
  app.route(
    '/api/secrets',
    createSecretsRoutes({
      db: opts.db,
      sessionSecret,
      dataDir: opts.config.dataDir,
      secretRequestHub,
      runner: agentRunner,
    })
  );
  app.route(
    '/api/mcp',
    createMcpRoutes({
      db: opts.db,
      sessionSecret,
      mcpAuthRequestHub,
      runner: agentRunner,
    })
  );
  app.route('/api/routines', createRoutinesRoutes({ db: opts.db, scheduler: routineScheduler }));
  app.route('/api/jobs', createJobsRoutes({ jobManager }));
  app.route(
    '/api/composio',
    createComposioRoutes({ db: opts.db, sessionSecret })
  );
  app.route('/api/branding', createBrandingRoutes({ db: opts.db, dataDir: opts.config.dataDir }));
  app.route(
    '/api/memories',
    createMemoriesRoutes({
      db: opts.db,
      sessionSecret,
      streamHub,
      dispatcher,
      internalToken: opts.config.internalToken,
    })
  );

  // Dynamic PWA manifest reflecting custom workspace appName & PNG/SVG icons
  app.get('/manifest.webmanifest', (c) => {
    const branding = getAppBranding(opts.db, opts.config.dataDir);
    const icons: Array<{ src: string; sizes: string; type?: string; purpose: string }> = [];

    if (branding.pwaIcon192Url) {
      icons.push({
        src: branding.pwaIcon192Url,
        sizes: '192x192',
        type: 'image/png',
        purpose: 'any maskable',
      });
    }
    if (branding.pwaIcon512Url) {
      icons.push({
        src: branding.pwaIcon512Url,
        sizes: '512x512',
        type: 'image/png',
        purpose: 'any maskable',
      });
    }
    if (branding.faviconUrl) {
      icons.push({
        src: branding.faviconUrl,
        sizes: 'any',
        ...(branding.iconType === 'preset' ? { type: 'image/svg+xml' } : {}),
        purpose: 'any',
      });
    }
    if (icons.length === 0) {
      icons.push(
        { src: '/icon-192.png', sizes: '192x192', type: 'image/png', purpose: 'any' },
        { src: '/icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'any' },
        { src: '/favicon.svg', sizes: 'any', type: 'image/svg+xml', purpose: 'any' }
      );
    }

    return c.json(
      {
        name: `${branding.appName} - Multi-Bot Agent Workspace`,
        short_name: branding.appName,
        description: `${branding.appName} - Self-hosted multi-bot agent workspace powered by Pi Agent.`,
        start_url: '/',
        display: 'standalone',
        background_color: '#0A0A0A',
        theme_color: '#0A0A0A',
        icons,
      },
      200,
      { 'Content-Type': 'application/manifest+json; charset=utf-8' }
    );
  });

  // Serve built web app in production (or whenever apps/web/dist exists)
  if (fs.existsSync(opts.config.webDistDir)) {
    const relDist = path.relative(process.cwd(), opts.config.webDistDir);
    app.use('/*', serveStatic({ root: relDist }));
    app.get('*', (c) => {
      const indexHtmlPath = path.join(opts.config.webDistDir, 'index.html');
      if (fs.existsSync(indexHtmlPath)) {
        return c.html(fs.readFileSync(indexHtmlPath, 'utf8'));
      }
      return c.text('Takt API running. Build apps/web to serve the UI.', 200);
    });
  }

  app.onError((err, c) => {
    console.error('[takt-server]', err);
    return c.json({ error: err.message || 'Internal server error' }, 500);
  });

  return {
    app,
    runner: agentRunner,
    agentRunner,
    queue,
    streamHub,
    dispatcher,
    async shutdown() {
      routineScheduler.stop();
      jobManager.shutdownAll();
      await piRunner.shutdown();
    },
  };
}
