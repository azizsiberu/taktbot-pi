import { Hono } from 'hono';
import { PLUGIN_CATALOG, type AgyPlugin, type PluginsResponse } from '@takt/shared';
import type { TaktDb } from '../db/index.js';
import type { AgyManagementRunner } from '../runner/runner.js';
import {
  completePluginOAuth,
  connectPluginWithCredentials,
  disconnectPluginConnection,
  enrichPluginsWithConnections,
  startPluginOAuth,
  testPluginConnection,
} from '../services/plugin-connections.js';

function runAgyPluginCmd(
  runner: AgyManagementRunner,
  args: string[],
  timeoutMs = 90_000
): Promise<{ code: number; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    let stdout = '';
    let stderr = '';
    let finished = false;

    const child = runner.spawnAgyCommand(['plugin', ...args]);

    const timer = setTimeout(() => {
      if (!finished) {
        finished = true;
        try {
          child.kill('SIGTERM');
        } catch {
          // ignore
        }
        resolve({ code: 124, stdout, stderr: stderr || 'Command timed out' });
      }
    }, timeoutMs);

    child.stdout?.on('data', (chunk: Buffer) => {
      stdout += chunk.toString('utf8');
    });
    child.stderr?.on('data', (chunk: Buffer) => {
      stderr += chunk.toString('utf8');
    });

    child.on('error', (err) => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      resolve({ code: 1, stdout, stderr: err.message });
    });

    child.on('close', (code) => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      resolve({ code: code ?? 1, stdout, stderr });
    });
  });
}

function isSafeTarget(value: string): boolean {
  const trimmed = value.trim();
  if (!trimmed || trimmed.startsWith('-')) return false;
  if (/[\r\n\0]/.test(trimmed)) return false;
  return true;
}

function isSafePluginName(value: string): boolean {
  return /^[a-zA-Z0-9._-]+$/.test(value);
}

async function listInstalledPlugins(db: TaktDb, runner: AgyManagementRunner): Promise<AgyPlugin[]> {
  const res = await runAgyPluginCmd(runner, ['list', '--json'], 15_000);
  if (res.code !== 0) return [];
  try {
    const parsed = JSON.parse(res.stdout) as Array<Partial<AgyPlugin>>;
    if (!Array.isArray(parsed)) return [];
    const base = parsed
      .filter((p): p is Partial<AgyPlugin> & { name: string } => typeof p?.name === 'string')
      .map((p) => ({
        name: p.name,
        enabled: Boolean(p.enabled),
        version: p.version,
        source: p.source,
        path: p.path,
        skills: Array.isArray(p.skills) ? p.skills : [],
        mcpServers: Array.isArray(p.mcpServers) ? p.mcpServers : [],
      }));
    return enrichPluginsWithConnections(db, runner, base);
  } catch {
    return [];
  }
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function renderOAuthCallbackHtml(opts: {
  ok: boolean;
  pluginName?: string;
  title: string;
  detail: string;
  toolCount?: number | null;
}): string {
  const payload = JSON.stringify({
    type: 'takt:oauth-complete',
    ok: opts.ok,
    plugin: opts.pluginName ?? '',
    detail: opts.detail,
    toolCount: opts.toolCount ?? null,
  });
  const accent = opts.ok ? '#5FA777' : '#D9534F';
  const badge = opts.ok ? 'CONNECTED' : 'AUTH FAILED';

  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1" />
  <title>${escapeHtml(opts.title)} — Takt</title>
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
      border-radius: 10px;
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
      border-radius: 4px;
      padding: 3px 8px;
      margin-bottom: 12px;
    }
    h1 {
      margin: 0 0 8px;
      font-size: 18px;
      font-weight: 600;
    }
    p {
      margin: 0 0 18px;
      font-size: 13.5px;
      line-height: 1.5;
      color: #A0A0A0;
      word-break: break-word;
    }
    button {
      background: #1D1D1D;
      color: #F4F4F4;
      border: 1px solid rgba(255,255,255,0.14);
      border-radius: 6px;
      padding: 8px 14px;
      font-size: 13px;
      cursor: pointer;
    }
    button:hover {
      background: #272727;
    }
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

export function createPluginsRoutes(deps: { db: TaktDb; runner: AgyManagementRunner }): Hono {
  const app = new Hono();

  app.get('/', async (c) => {
    const status = deps.runner.detectStatus();
    const plugins = status.available ? await listInstalledPlugins(deps.db, deps.runner) : [];

    const payload: PluginsResponse = {
      agyAvailable: status.available,
      plugins,
      catalog: PLUGIN_CATALOG,
    };
    return c.json(payload);
  });

  // OAuth 2.0 callback (validated via cryptographic one-time `state` token)
  app.get('/oauth/callback', async (c) => {
    const errorParam = c.req.query('error');
    const errorDesc = c.req.query('error_description');
    if (errorParam) {
      return c.html(
        renderOAuthCallbackHtml({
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
        renderOAuthCallbackHtml({
          ok: false,
          title: 'Invalid OAuth callback',
          detail: 'Parameter code atau state tidak ditemukan.',
        }),
        400
      );
    }

    try {
      const result = await completePluginOAuth({
        db: deps.db,
        runner: deps.runner,
        code,
        state,
      });
      const detailParts: string[] = [];
      if (result.accountLabel) detailParts.push(result.accountLabel);
      if (typeof result.toolCount === 'number') {
        detailParts.push(`${result.toolCount} MCP tools aktif`);
      }
      if (result.coveredPlugins.length > 1) {
        detailParts.push(`plugin aktif: ${result.coveredPlugins.join(', ')}`);
      }
      const suffix = detailParts.length > 0 ? ` (${detailParts.join(' · ')})` : '';
      return c.html(
        renderOAuthCallbackHtml({
          ok: true,
          pluginName: result.pluginName,
          toolCount: result.toolCount,
          title: `${result.pluginName} connected!`,
          detail: `Berhasil terhubung dan disinkronkan ke semua bot Takt${suffix}. Jendela ini akan tertutup otomatis.`,
        })
      );
    } catch (err) {
      return c.html(
        renderOAuthCallbackHtml({
          ok: false,
          title: 'Failed to connect plugin',
          detail: err instanceof Error ? err.message : 'OAuth token exchange failed',
        }),
        400
      );
    }
  });

  // Manual OAuth callback completion (used when Takt is hosted on a remote domain/VPS IP
  // and Google OAuth redirects to http://127.0.0.1/oauth2callback?code=...&state=...)
  app.post('/oauth/complete', async (c) => {
    const body = (await c.req.json().catch(() => ({}))) as {
      callbackUrl?: string;
      code?: string;
      state?: string;
    };

    let code = body.code?.trim() ?? '';
    let state = body.state?.trim() ?? '';

    if (body.callbackUrl?.trim()) {
      try {
        const parsed = new URL(body.callbackUrl.trim());
        const errParam = parsed.searchParams.get('error');
        const errDesc = parsed.searchParams.get('error_description');
        if (errParam) {
          return c.json({ error: errDesc || errParam }, 400);
        }
        code = parsed.searchParams.get('code')?.trim() ?? code;
        state = parsed.searchParams.get('state')?.trim() ?? state;
      } catch {
        return c.json(
          { error: 'URL redirect tidak valid. Copy seluruh URL dari address bar browser.' },
          400
        );
      }
    }

    if (!code || !state) {
      return c.json(
        { error: 'Parameter code atau state tidak ditemukan di URL redirect.' },
        400
      );
    }

    try {
      const result = await completePluginOAuth({
        db: deps.db,
        runner: deps.runner,
        code,
        state,
      });
      const plugins = await listInstalledPlugins(deps.db, deps.runner);
      return c.json({
        ok: true,
        ...result,
        plugins,
      });
    } catch (err) {
      return c.json(
        { error: err instanceof Error ? err.message : 'OAuth token exchange failed' },
        400
      );
    }
  });

  app.post('/install', async (c) => {
    const status = deps.runner.detectStatus();
    if (!status.available) {
      return c.json({ error: 'agy CLI binary is not available on the configured target' }, 400);
    }

    const body = (await c.req.json().catch(() => ({}))) as { target?: string };
    const target = body.target?.trim() ?? '';
    if (!isSafeTarget(target)) {
      return c.json({ error: 'Invalid plugin target' }, 400);
    }

    const res = await runAgyPluginCmd(deps.runner, ['install', target], 120_000);
    const plugins = await listInstalledPlugins(deps.db, deps.runner);

    if (res.code !== 0) {
      return c.json(
        {
          error: (res.stderr || res.stdout || `Install failed (exit ${res.code})`).trim(),
          plugins,
        },
        400
      );
    }

    return c.json(
      {
        installed: true,
        target,
        output: (res.stdout || res.stderr).trim(),
        plugins,
      },
      201
    );
  });

  app.post('/:name/oauth/start', async (c) => {
    const name = c.req.param('name');
    if (!isSafePluginName(name)) {
      return c.json({ error: 'Invalid plugin name' }, 400);
    }

    const body = (await c.req.json().catch(() => ({}))) as {
      redirectUri?: string;
      serverUrl?: string;
    };

    const reqUrl = new URL(c.req.url);
    const fwdProto = c.req.header('x-forwarded-proto')?.split(',')[0]?.trim();
    const fwdHost = c.req.header('x-forwarded-host')?.split(',')[0]?.trim() || c.req.header('host');
    const fallbackOrigin = fwdHost
      ? `${fwdProto || reqUrl.protocol.replace(':', '')}://${fwdHost}`
      : reqUrl.origin;

    const redirectUri = body.redirectUri?.trim() || `${fallbackOrigin}/api/plugins/oauth/callback`;
    try {
      const parsedRedirect = new URL(redirectUri);
      if (parsedRedirect.protocol !== 'http:' && parsedRedirect.protocol !== 'https:') {
        return c.json({ error: 'Invalid redirect URI protocol' }, 400);
      }
    } catch {
      return c.json({ error: 'Invalid redirect URI' }, 400);
    }

    const installed = await listInstalledPlugins(deps.db, deps.runner);
    const plugin = installed.find((p) => p.name.toLowerCase() === name.toLowerCase());
    const existingGoogleEmail = installed.find(
      (p) =>
        p.connection?.status === 'connected' &&
        p.connection.accountLabel &&
        p.connection.accountLabel.includes('@')
    )?.connection?.accountLabel ?? undefined;

    try {
      const started = await startPluginOAuth({
        runner: deps.runner,
        pluginName: plugin?.name ?? name,
        pluginPath: plugin?.path,
        allInstalledPlugins: installed,
        overrideServerUrl: body.serverUrl,
        redirectUri,
        loginHint: existingGoogleEmail,
      });
      return c.json(started);
    } catch (err) {
      return c.json(
        { error: err instanceof Error ? err.message : 'Failed to initialize OAuth flow' },
        400
      );
    }
  });

  app.post('/:name/connect', async (c) => {
    const name = c.req.param('name');
    if (!isSafePluginName(name)) {
      return c.json({ error: 'Invalid plugin name' }, 400);
    }

    const body = (await c.req.json().catch(() => ({}))) as {
      method?: 'stdio_token' | 'bearer' | 'variables';
      token?: string;
      serverUrl?: string;
      variables?: Record<string, string>;
    };

    const method = body.method;
    if (method !== 'stdio_token' && method !== 'bearer' && method !== 'variables') {
      return c.json({ error: 'Invalid connection method' }, 400);
    }

    const installed = await listInstalledPlugins(deps.db, deps.runner);
    const plugin = installed.find((p) => p.name.toLowerCase() === name.toLowerCase());

    try {
      const result = await connectPluginWithCredentials({
        db: deps.db,
        runner: deps.runner,
        pluginName: plugin?.name ?? name,
        pluginPath: plugin?.path,
        method,
        token: body.token,
        serverUrl: body.serverUrl,
        variables: body.variables,
      });
      const plugins = await listInstalledPlugins(deps.db, deps.runner);
      return c.json({
        connected: true,
        accountLabel: result.accountLabel,
        toolCount: result.toolCount,
        plugins,
      });
    } catch (err) {
      return c.json(
        { error: err instanceof Error ? err.message : 'Failed to connect plugin' },
        400
      );
    }
  });

  app.post('/:name/test', async (c) => {
    const name = c.req.param('name');
    if (!isSafePluginName(name)) {
      return c.json({ error: 'Invalid plugin name' }, 400);
    }

    const result = await testPluginConnection({
      db: deps.db,
      runner: deps.runner,
      pluginName: name,
    });
    const plugins = await listInstalledPlugins(deps.db, deps.runner);
    return c.json({ ...result, plugins }, result.ok ? 200 : 400);
  });

  app.delete('/:name/connection', async (c) => {
    const name = c.req.param('name');
    if (!isSafePluginName(name)) {
      return c.json({ error: 'Invalid plugin name' }, 400);
    }

    try {
      await disconnectPluginConnection({
        db: deps.db,
        runner: deps.runner,
        pluginName: name,
      });
      const plugins = await listInstalledPlugins(deps.db, deps.runner);
      return c.json({ disconnected: true, name, plugins });
    } catch (err) {
      return c.json(
        { error: err instanceof Error ? err.message : 'Failed to disconnect plugin' },
        400
      );
    }
  });

  app.post('/:name/enable', async (c) => {
    const status = deps.runner.detectStatus();
    if (!status.available) {
      return c.json({ error: 'agy CLI binary is not available on the configured target' }, 400);
    }

    const name = c.req.param('name');
    if (!isSafePluginName(name)) {
      return c.json({ error: 'Invalid plugin name' }, 400);
    }

    const res = await runAgyPluginCmd(deps.runner, ['enable', name], 30_000);
    const plugins = await listInstalledPlugins(deps.db, deps.runner);

    if (res.code !== 0) {
      return c.json(
        { error: (res.stderr || res.stdout || 'Failed to enable plugin').trim(), plugins },
        400
      );
    }
    return c.json({ enabled: true, name, output: res.stdout.trim(), plugins });
  });

  app.post('/:name/disable', async (c) => {
    const status = deps.runner.detectStatus();
    if (!status.available) {
      return c.json({ error: 'agy CLI binary is not available on the configured target' }, 400);
    }

    const name = c.req.param('name');
    if (!isSafePluginName(name)) {
      return c.json({ error: 'Invalid plugin name' }, 400);
    }

    const res = await runAgyPluginCmd(deps.runner, ['disable', name], 30_000);
    const plugins = await listInstalledPlugins(deps.db, deps.runner);

    if (res.code !== 0) {
      return c.json(
        { error: (res.stderr || res.stdout || 'Failed to disable plugin').trim(), plugins },
        400
      );
    }
    return c.json({ disabled: true, name, output: res.stdout.trim(), plugins });
  });

  app.delete('/:name', async (c) => {
    const status = deps.runner.detectStatus();
    if (!status.available) {
      return c.json({ error: 'agy CLI binary is not available on the configured target' }, 400);
    }

    const name = c.req.param('name');
    if (!isSafePluginName(name)) {
      return c.json({ error: 'Invalid plugin name' }, 400);
    }

    const res = await runAgyPluginCmd(deps.runner, ['uninstall', name], 30_000);
    // Clean up any synced Takt MCP connection for this plugin
    await disconnectPluginConnection({
      db: deps.db,
      runner: deps.runner,
      pluginName: name,
    }).catch(() => {});
    const plugins = await listInstalledPlugins(deps.db, deps.runner);

    if (res.code !== 0) {
      return c.json(
        { error: (res.stderr || res.stdout || 'Failed to uninstall plugin').trim(), plugins },
        400
      );
    }
    return c.json({ deleted: true, name, output: res.stdout.trim(), plugins });
  });

  return app;
}
