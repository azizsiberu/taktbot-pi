import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { eq } from 'drizzle-orm';
import type {
  AgyPlugin,
  PluginAuthMethod,
  PluginConnectionInfo,
  PluginVariableDef,
} from '@takt/shared';
import type { TaktDb } from '../db/index.js';
import { appMeta } from '../db/schema.js';
import type { AgyManagementRunner } from '../runner/runner.js';

const PLUGIN_CONNECTIONS_META_KEY = 'plugin_connections_v1';
const OAUTH_PENDING_TTL_MS = 10 * 60 * 1000;
const TOKEN_REFRESH_MARGIN_MS = 5 * 60 * 1000;

interface StoredPluginConnection {
  pluginName: string;
  authMethod: PluginAuthMethod;
  delivery?: 'mcp' | 'env';
  mcpKey: string;
  serverUrl?: string;
  accessToken?: string;
  refreshToken?: string;
  expiresAt?: string | null;
  tokenEndpoint?: string;
  clientId?: string;
  clientSecret?: string;
  tokenEndpointAuthMethod?: string;
  resource?: string;
  envTemplate?: Record<string, string>;
  identityUrl?: string;
  identityJsonPath?: string;
  variables?: Record<string, string>;
  accountLabel?: string | null;
  tokenHint?: string | null;
  toolCount?: number | null;
  connectedAt: string;
  lastError?: string | null;
}

interface PendingOAuthSession {
  kind: 'mcp' | 'auth_json';
  state: string;
  pluginName: string;
  coveredPlugins: string[];
  serverUrl: string;
  redirectUri: string;
  codeVerifier: string;
  tokenEndpoint: string;
  clientId: string;
  clientSecret?: string;
  tokenEndpointAuthMethod: string;
  resource?: string;
  envTemplate?: Record<string, string>;
  identityUrl?: string;
  identityJsonPath?: string;
  createdAt: number;
}

interface RawPluginMcpEntry {
  command?: string;
  args?: string[];
  url?: string;
  serverUrl?: string;
  env?: Record<string, string>;
  headers?: Record<string, string>;
  oauth?: {
    clientId?: string;
    clientSecret?: string;
  };
  variables?: PluginVariableDef[];
  disabled?: boolean;
}

interface RawPluginMcpFile {
  mcpServers?: Record<string, RawPluginMcpEntry>;
}

interface RawAuthProviderConfig {
  type?: string;
  domains?: string[];
  clis?: string[];
  oauth2?: {
    authorizeUrl?: string;
    tokenUrl?: string;
    clientId?: string;
    clientSecret?: string;
    scopes?: string[];
  };
  delivery?: string;
  env?: Record<string, string>;
  identity?: {
    url?: string;
    jsonPath?: string;
  };
}

interface RawPluginAuthFile {
  providers?: Record<string, RawAuthProviderConfig>;
}

interface KnownPluginProfile {
  defaultServerUrl?: string;
  supportedMethods: PluginAuthMethod[];
  isCliOnlyAuth?: boolean;
  cliHint?: string;
  tokenLabel?: string;
  tokenPlaceholder?: string;
  tokenHelpUrl?: string;
  tokenHelpHint?: string;
  stdioTokenSpec?: {
    command: string;
    args: string[];
    envVar: string;
  };
}

const KNOWN_PLUGIN_PROFILES: Record<string, KnownPluginProfile> = {
  notion: {
    defaultServerUrl: 'https://mcp.notion.com/mcp',
    supportedMethods: ['oauth', 'stdio_token'],
    tokenLabel: 'Notion Internal Integration Secret',
    tokenPlaceholder: 'ntn_xxxxxxxxxxxxxxxxxxxxxxxx',
    tokenHelpUrl: 'https://www.notion.so/profile/integrations',
    tokenHelpHint:
      'Buat Internal Integration di Notion, lalu invite integration tersebut ke halaman/database lewat menu "..." → Connections.',
    stdioTokenSpec: {
      command: 'npx',
      args: ['-y', '@notionhq/notion-mcp-server'],
      envVar: 'NOTION_TOKEN',
    },
  },
  clickup: {
    supportedMethods: ['oauth', 'bearer'],
    tokenLabel: 'ClickUp API Token',
    tokenPlaceholder: 'pk_xxxxxxxxxxxxxxxxxxxxxxxx',
    tokenHelpUrl: 'https://app.clickup.com/settings/apps',
  },
  cloudflare: {
    supportedMethods: ['oauth', 'bearer'],
    tokenLabel: 'Cloudflare API Token',
    tokenPlaceholder: 'xxxxxxxxxxxxxxxxxxxxxxxx',
    tokenHelpUrl: 'https://dash.cloudflare.com/profile/api-tokens',
  },
};

const pendingOAuthSessions = new Map<string, PendingOAuthSession>();
const pluginFileCache = new Map<string, { expiresAt: number; data: unknown }>();

function cleanupPendingOAuth(): void {
  const now = Date.now();
  for (const [state, sess] of pendingOAuthSessions.entries()) {
    if (now - sess.createdAt > OAUTH_PENDING_TTL_MS) {
      pendingOAuthSessions.delete(state);
    }
  }
}

export function sanitizeMcpKey(pluginName: string): string {
  const clean = pluginName
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return `takt-${clean || 'plugin'}`;
}

function maskToken(token: string): string {
  const trimmed = token.trim();
  if (trimmed.length <= 8) return '••••••••';
  const prefix = trimmed.slice(0, 4);
  const suffix = trimmed.slice(-4);
  return `${prefix}••••${suffix}`;
}

function quotePosix(arg: string): string {
  return `'${arg.replace(/'/g, `'\\''`)}'`;
}

function runSshCommand(
  runner: AgyManagementRunner,
  remoteCmd: string,
  timeoutMs = 10_000
): Promise<{ code: number; stdout: string; stderr: string }> {
  const settings = runner.getSettings();
  const ssh = settings.ssh;
  const sshArgs: string[] = [
    '-o',
    'BatchMode=yes',
    '-o',
    'ConnectTimeout=8',
    '-o',
    'StrictHostKeyChecking=accept-new',
  ];
  if (ssh.port && ssh.port !== 22) {
    sshArgs.push('-p', String(ssh.port));
  }
  if (ssh.identityFile.trim()) {
    sshArgs.push('-i', ssh.identityFile.trim());
  }
  const target = ssh.username.trim()
    ? `${ssh.username.trim()}@${ssh.host.trim()}`
    : ssh.host.trim();
  sshArgs.push(target, remoteCmd);

  return new Promise((resolve) => {
    let stdout = '';
    let stderr = '';
    let finished = false;
    const child = spawn('ssh', sshArgs, {
      shell: false,
      stdio: ['ignore', 'pipe', 'pipe'],
      env: process.env,
    });
    const timer = setTimeout(() => {
      if (!finished) {
        finished = true;
        try {
          child.kill('SIGTERM');
        } catch {
          // ignore
        }
        resolve({ code: 124, stdout, stderr: stderr || 'SSH command timed out' });
      }
    }, timeoutMs);

    child.stdout?.on('data', (c: Buffer) => {
      stdout += c.toString('utf8');
    });
    child.stderr?.on('data', (c: Buffer) => {
      stderr += c.toString('utf8');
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

// --- SQLite persistence in app_meta ---

function loadStoredConnections(db: TaktDb): Record<string, StoredPluginConnection> {
  const row = db
    .select()
    .from(appMeta)
    .where(eq(appMeta.key, PLUGIN_CONNECTIONS_META_KEY))
    .get();
  if (!row?.value) return {};
  try {
    const parsed = JSON.parse(row.value) as Record<string, StoredPluginConnection>;
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

function saveStoredConnections(db: TaktDb, map: Record<string, StoredPluginConnection>): void {
  const serialized = JSON.stringify(map);
  db.insert(appMeta)
    .values({ key: PLUGIN_CONNECTIONS_META_KEY, value: serialized })
    .onConflictDoUpdate({
      target: appMeta.key,
      set: { value: serialized },
    })
    .run();
}

// --- Global ~/.gemini/config/mcp_config.json Sync (Local + SSH) ---

function getLocalGlobalMcpConfigPath(): string {
  const home = process.env.HOME || os.homedir();
  return path.join(home, '.gemini', 'config', 'mcp_config.json');
}

async function readGlobalMcpConfig(
  runner: AgyManagementRunner
): Promise<{ mcpServers: Record<string, RawPluginMcpEntry> }> {
  const settings = runner.getSettings();
  if (settings.transport === 'ssh') {
    if (!settings.ssh.host.trim()) return { mcpServers: {} };
    const res = await runSshCommand(
      runner,
      'if [ -f "$HOME/.gemini/config/mcp_config.json" ]; then cat "$HOME/.gemini/config/mcp_config.json"; fi'
    );
    if (res.code !== 0 || !res.stdout.trim()) return { mcpServers: {} };
    try {
      const parsed = JSON.parse(res.stdout) as RawPluginMcpFile;
      return {
        mcpServers:
          parsed && typeof parsed.mcpServers === 'object' && parsed.mcpServers !== null
            ? parsed.mcpServers
            : {},
      };
    } catch {
      return { mcpServers: {} };
    }
  }

  const filePath = getLocalGlobalMcpConfigPath();
  if (!fs.existsSync(filePath)) return { mcpServers: {} };
  try {
    const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8')) as RawPluginMcpFile;
    return {
      mcpServers:
        parsed && typeof parsed.mcpServers === 'object' && parsed.mcpServers !== null
          ? parsed.mcpServers
          : {},
    };
  } catch {
    return { mcpServers: {} };
  }
}

async function writeGlobalMcpConfig(
  runner: AgyManagementRunner,
  data: { mcpServers: Record<string, RawPluginMcpEntry> }
): Promise<void> {
  const payload = JSON.stringify(data, null, 2) + '\n';
  const settings = runner.getSettings();

  if (settings.transport === 'ssh') {
    if (!settings.ssh.host.trim()) {
      throw new Error('SSH host is not configured');
    }
    const b64 = Buffer.from(payload, 'utf8').toString('base64');
    const cmd = `mkdir -p "$HOME/.gemini/config" && printf '%s' ${quotePosix(b64)} | base64 -d > "$HOME/.gemini/config/mcp_config.json.tmp" && mv "$HOME/.gemini/config/mcp_config.json.tmp" "$HOME/.gemini/config/mcp_config.json"`;
    const res = await runSshCommand(runner, cmd);
    if (res.code !== 0) {
      throw new Error(res.stderr.trim() || 'Failed to update remote ~/.gemini/config/mcp_config.json');
    }
    return;
  }

  const filePath = getLocalGlobalMcpConfigPath();
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmpPath = `${filePath}.tmp`;
  fs.writeFileSync(tmpPath, payload, 'utf8');
  fs.renameSync(tmpPath, filePath);
}

export async function upsertGlobalMcpEntry(
  runner: AgyManagementRunner,
  key: string,
  entry: RawPluginMcpEntry
): Promise<void> {
  const cfg = await readGlobalMcpConfig(runner);
  cfg.mcpServers[key] = entry;
  await writeGlobalMcpConfig(runner, cfg);
}

export async function deleteGlobalMcpEntry(runner: AgyManagementRunner, key: string): Promise<void> {
  const cfg = await readGlobalMcpConfig(runner);
  if (key in cfg.mcpServers) {
    delete cfg.mcpServers[key];
    await writeGlobalMcpConfig(runner, cfg);
  }
}

// --- Read installed plugin's mcp_config.json & auth.json (Local + SSH, cached) ---

async function readPluginJsonFile<T>(
  runner: AgyManagementRunner,
  pluginPath: string | undefined,
  fileName: string
): Promise<T | null> {
  if (!pluginPath) return null;
  const settings = runner.getSettings();
  const cacheKey = `${settings.transport}:${settings.ssh.host}:${pluginPath}:${fileName}`;
  const cached = pluginFileCache.get(cacheKey);
  if (cached && cached.expiresAt > Date.now()) {
    return cached.data as T | null;
  }

  let data: T | null = null;
  if (settings.transport === 'ssh') {
    const cleanPath = pluginPath.replace(/\/+$/, '');
    const remoteFile = `${cleanPath}/${fileName}`;
    const res = await runSshCommand(
      runner,
      `if [ -f ${quotePosix(remoteFile)} ]; then cat ${quotePosix(remoteFile)}; fi`,
      6_000
    );
    if (res.code === 0 && res.stdout.trim()) {
      try {
        data = JSON.parse(res.stdout) as T;
      } catch {
        data = null;
      }
    }
  } else {
    const localFile = path.join(pluginPath, fileName);
    if (fs.existsSync(localFile)) {
      try {
        data = JSON.parse(fs.readFileSync(localFile, 'utf8')) as T;
      } catch {
        data = null;
      }
    }
  }

  pluginFileCache.set(cacheKey, { expiresAt: Date.now() + 60_000, data });
  return data;
}

function readPluginMcpConfig(runner: AgyManagementRunner, pluginPath?: string): Promise<RawPluginMcpFile | null> {
  return readPluginJsonFile<RawPluginMcpFile>(runner, pluginPath, 'mcp_config.json');
}

function readPluginAuthConfig(
  runner: AgyManagementRunner,
  pluginPath?: string
): Promise<RawPluginAuthFile | null> {
  return readPluginJsonFile<RawPluginAuthFile>(runner, pluginPath, 'auth.json');
}

function extractPrimaryAuthProvider(
  authFile: RawPluginAuthFile | null
): { providerName: string; provider: RawAuthProviderConfig } | null {
  const providers = authFile?.providers;
  if (!providers || typeof providers !== 'object') return null;
  for (const [providerName, provider] of Object.entries(providers)) {
    if (
      provider &&
      provider.type === 'oauth2' &&
      provider.oauth2?.authorizeUrl &&
      provider.oauth2?.tokenUrl &&
      provider.oauth2?.clientId
    ) {
      return { providerName, provider };
    }
  }
  return null;
}

function inspectPluginMcpMetadata(
  pluginName: string,
  rawMcp: RawPluginMcpFile | null
): {
  serverUrl?: string;
  variables: PluginVariableDef[];
  hasStdioOnly: boolean;
  primaryEntry?: RawPluginMcpEntry;
} {
  const entries = Object.values(rawMcp?.mcpServers ?? {});
  const variables: PluginVariableDef[] = [];
  let serverUrl: string | undefined;
  let primaryEntry: RawPluginMcpEntry | undefined;
  let hasRemote = false;
  let hasStdio = false;

  for (const entry of entries) {
    const url = entry.url || entry.serverUrl;
    if (url) {
      hasRemote = true;
      if (!serverUrl) {
        serverUrl = url;
        primaryEntry = entry;
      }
    } else if (entry.command) {
      hasStdio = true;
      if (!primaryEntry) primaryEntry = entry;
    }
    if (Array.isArray(entry.variables)) {
      for (const v of entry.variables) {
        if (v && typeof v.name === 'string' && !variables.some((x) => x.name === v.name)) {
          variables.push(v);
        }
      }
    }
  }

  const profile = KNOWN_PLUGIN_PROFILES[pluginName.toLowerCase()];
  if (!serverUrl && profile?.defaultServerUrl) {
    serverUrl = profile.defaultServerUrl;
  }

  return {
    serverUrl,
    variables,
    hasStdioOnly: hasStdio && !hasRemote,
    primaryEntry,
  };
}

export async function enrichPluginsWithConnections(
  db: TaktDb,
  runner: AgyManagementRunner,
  plugins: AgyPlugin[]
): Promise<AgyPlugin[]> {
  const storedMap = loadStoredConnections(db);
  const globalMcp = await readGlobalMcpConfig(runner).catch(() => ({
    mcpServers: {} as Record<string, RawPluginMcpEntry>,
  }));

  const enriched = await Promise.all(
    plugins.map(async (plugin): Promise<AgyPlugin> => {
      const keyLower = plugin.name.toLowerCase();
      const profile = KNOWN_PLUGIN_PROFILES[keyLower];
      const [rawMcp, rawAuth] = await Promise.all([
        readPluginMcpConfig(runner, plugin.path),
        readPluginAuthConfig(runner, plugin.path),
      ]);
      const meta = inspectPluginMcpMetadata(plugin.name, rawMcp);
      const authProviderInfo = extractPrimaryAuthProvider(rawAuth);
      const stored = storedMap[keyLower];
      const expectedMcpKey = stored?.mcpKey || sanitizeMcpKey(plugin.name);

      // Plugin uses auth.json OAuth2 (e.g. Gmail, Google Drive, Docs, Sheets, Slides, Calendar)
      if (authProviderInfo) {
        const isConnected = Boolean(stored && stored.delivery === 'env' && stored.accessToken);
        const providerLabel =
          authProviderInfo.providerName === 'google'
            ? 'Google Account (OAuth 2.0)'
            : `${authProviderInfo.providerName} (OAuth 2.0)`;

        const connection: PluginConnectionInfo = {
          status: isConnected ? 'connected' : 'needs_auth',
          authMethod: isConnected ? stored!.authMethod : null,
          supportedMethods: ['oauth'],
          serverUrl: providerLabel,
          mcpKey: undefined,
          connectedAt: stored?.connectedAt,
          expiresAt: stored?.expiresAt ?? null,
          hasRefreshToken: Boolean(stored?.refreshToken),
          accountLabel: stored?.accountLabel ?? null,
          tokenHint: stored?.tokenHint ?? null,
          toolCount: null,
          lastError: stored?.lastError ?? null,
        };

        return {
          ...plugin,
          connection,
        };
      }

      // Standard MCP plugin flow
      const syncedInGlobal = Boolean(globalMcp.mcpServers[expectedMcpKey]);
      const supportedMethods: PluginAuthMethod[] = [];
      if (meta.variables.length > 0) {
        supportedMethods.push('variables');
      }
      if (profile?.supportedMethods) {
        for (const m of profile.supportedMethods) {
          if (!supportedMethods.includes(m)) supportedMethods.push(m);
        }
      } else if (meta.serverUrl) {
        supportedMethods.push('oauth', 'bearer');
      }

      let status: PluginConnectionInfo['status'] = 'ready';
      if (stored && syncedInGlobal) {
        status = 'connected';
      } else if (profile?.isCliOnlyAuth && plugin.mcpServers.length === 0) {
        status = 'cli_auth';
      } else if (meta.variables.length > 0 || meta.serverUrl || supportedMethods.length > 0) {
        status = 'needs_auth';
      }

      const connection: PluginConnectionInfo = {
        status,
        authMethod: stored && syncedInGlobal ? stored.authMethod : null,
        supportedMethods,
        serverUrl: stored?.serverUrl || meta.serverUrl,
        mcpKey: expectedMcpKey,
        connectedAt: stored?.connectedAt,
        expiresAt: stored?.expiresAt ?? null,
        hasRefreshToken: Boolean(stored?.refreshToken),
        accountLabel: stored?.accountLabel ?? null,
        tokenHint: stored?.tokenHint ?? null,
        toolCount: stored?.toolCount ?? null,
        lastError: stored?.lastError ?? null,
        variables: meta.variables.length > 0 ? meta.variables : undefined,
        tokenLabel: profile?.tokenLabel,
        tokenPlaceholder: profile?.tokenPlaceholder,
        tokenHelpUrl: profile?.tokenHelpUrl,
        tokenHelpHint: profile?.tokenHelpHint,
        cliHint: profile?.cliHint,
      };

      return {
        ...plugin,
        connection,
      };
    })
  );

  // Append custom Remote MCP connections (e.g. Supabase, Linear, Vercel connected via OAuth/Bearer)
  // that are not installed as agy CLI plugins so they appear in Extensions Studio with full controls.
  const installedLower = new Set(enriched.map((p) => p.name.toLowerCase()));
  for (const [keyLower, stored] of Object.entries(storedMap)) {
    if (installedLower.has(keyLower)) continue;
    if (stored.delivery !== 'mcp') continue;
    const syncedInGlobal = Boolean(globalMcp.mcpServers[stored.mcpKey]);
    if (!syncedInGlobal) continue;

    enriched.push({
      name: stored.pluginName,
      enabled: true,
      source: 'custom-mcp',
      skills: [],
      mcpServers: [stored.mcpKey],
      connection: {
        status: 'connected',
        authMethod: stored.authMethod,
        supportedMethods: ['oauth', 'bearer'],
        serverUrl: stored.serverUrl,
        mcpKey: stored.mcpKey,
        connectedAt: stored.connectedAt,
        expiresAt: stored.expiresAt ?? null,
        hasRefreshToken: Boolean(stored.refreshToken),
        accountLabel: stored.accountLabel ?? null,
        tokenHint: stored.tokenHint ?? null,
        toolCount: stored.toolCount ?? null,
        lastError: stored.lastError ?? null,
      },
    });
  }

  return enriched;
}

// --- OAuth 2.0 + PKCE + Dynamic Client Registration (MCP & auth.json) ---

interface ProtectedResourceMetadata {
  resource?: string;
  authorization_servers?: string[];
  scopes_supported?: string[];
}

interface AuthServerMetadata {
  issuer?: string;
  authorization_endpoint?: string;
  token_endpoint?: string;
  registration_endpoint?: string;
  scopes_supported?: string[];
  token_endpoint_auth_methods_supported?: string[];
}

async function fetchJsonWithTimeout<T>(
  url: string,
  init?: RequestInit,
  timeoutMs = 12_000
): Promise<T | null> {
  try {
    const res = await fetch(url, {
      ...init,
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!res.ok) return null;
    return (await res.json()) as T;
  } catch {
    return null;
  }
}

async function discoverOAuthMetadata(serverUrl: string): Promise<{
  protectedMeta: ProtectedResourceMetadata;
  authMeta: AuthServerMetadata;
}> {
  const parsed = new URL(serverUrl);
  const pathSuffix = parsed.pathname && parsed.pathname !== '/' ? parsed.pathname : '';

  const protectedMeta =
    (pathSuffix
      ? await fetchJsonWithTimeout<ProtectedResourceMetadata>(
          `${parsed.origin}/.well-known/oauth-protected-resource${pathSuffix}`
        )
      : null) ||
    (await fetchJsonWithTimeout<ProtectedResourceMetadata>(
      `${parsed.origin}/.well-known/oauth-protected-resource`
    )) ||
    {};

  const authServerBase = (protectedMeta.authorization_servers?.[0] || parsed.origin).replace(
    /\/+$/,
    ''
  );

  const authMeta =
    (await fetchJsonWithTimeout<AuthServerMetadata>(
      `${authServerBase}/.well-known/oauth-authorization-server`
    )) ||
    (await fetchJsonWithTimeout<AuthServerMetadata>(
      `${authServerBase}/.well-known/openid-configuration`
    ));

  if (!authMeta?.authorization_endpoint || !authMeta?.token_endpoint) {
    throw new Error(
      `Server MCP (${serverUrl}) tidak mengekspos metadata OAuth 2.0. Gunakan tab API Token / Bearer Token.`
    );
  }

  return { protectedMeta, authMeta };
}

function generatePkce(): { codeVerifier: string; codeChallenge: string } {
  const codeVerifier = crypto.randomBytes(32).toString('base64url');
  const codeChallenge = crypto.createHash('sha256').update(codeVerifier).digest('base64url');
  return { codeVerifier, codeChallenge };
}

function extractJsonPathValue(obj: unknown, jsonPath?: string): string | null {
  if (!obj || typeof obj !== 'object' || !jsonPath) return null;
  const segments = jsonPath.replace(/^\$\.?/, '').split('.').filter(Boolean);
  let cur: unknown = obj;
  for (const seg of segments) {
    if (cur && typeof cur === 'object' && seg in (cur as Record<string, unknown>)) {
      cur = (cur as Record<string, unknown>)[seg];
    } else {
      return null;
    }
  }
  return typeof cur === 'string' && cur.trim() ? cur.trim() : null;
}

async function fetchAuthIdentityLabel(
  accessToken: string,
  identityUrl?: string,
  identityJsonPath?: string
): Promise<{ ok: boolean; label: string | null; error?: string }> {
  if (!identityUrl) {
    return { ok: true, label: null };
  }
  try {
    const res = await fetch(identityUrl, {
      headers: {
        Authorization: `Bearer ${accessToken}`,
        Accept: 'application/json',
      },
      signal: AbortSignal.timeout(10_000),
    });
    if (res.status === 401 || res.status === 403) {
      return {
        ok: false,
        label: null,
        error: `Token ditolak atau sudah kedaluwarsa (${res.status})`,
      };
    }
    if (!res.ok) {
      return { ok: false, label: null, error: `Identity check error (${res.status})` };
    }
    const data = (await res.json()) as Record<string, unknown>;
    const extracted =
      extractJsonPathValue(data, identityJsonPath) ||
      (typeof data.email === 'string' ? data.email : null) ||
      (typeof data.name === 'string' ? data.name : null);
    return { ok: true, label: extracted };
  } catch (err) {
    return {
      ok: false,
      label: null,
      error: err instanceof Error ? err.message : 'Gagal verifikasi identitas akun',
    };
  }
}

export async function startPluginOAuth(opts: {
  runner: AgyManagementRunner;
  pluginName: string;
  pluginPath?: string;
  allInstalledPlugins?: AgyPlugin[];
  overrideServerUrl?: string;
  redirectUri: string;
  loginHint?: string;
}): Promise<{ authUrl: string; state: string; serverUrl: string; manualCallback?: boolean }> {
  cleanupPendingOAuth();

  // 1. Check if plugin ships native `auth.json` (e.g. Google Workspace: gmail, gdrive, gdocs, ...)
  const rawAuth = await readPluginAuthConfig(opts.runner, opts.pluginPath);
  const authProviderInfo = extractPrimaryAuthProvider(rawAuth);

  if (authProviderInfo) {
    const { provider } = authProviderInfo;
    const oauth2 = provider.oauth2!;
    const scopeSet = new Set<string>(oauth2.scopes ?? []);
    const coveredPlugins = new Set<string>([opts.pluginName.toLowerCase()]);
    const primaryEnvKeys = Object.keys(provider.env ?? {}).sort().join(',');

    // Union scopes across all installed sibling plugins sharing the same OAuth clientId & env key
    // (e.g. signing into Gmail also grants scopes for installed Google Drive/Docs/Calendar in 1 click!)
    if (opts.allInstalledPlugins && opts.allInstalledPlugins.length > 0) {
      for (const other of opts.allInstalledPlugins) {
        const otherLower = other.name.toLowerCase();
        if (otherLower === opts.pluginName.toLowerCase() || !other.path) continue;
        const otherAuth = await readPluginAuthConfig(opts.runner, other.path);
        const otherInfo = extractPrimaryAuthProvider(otherAuth);
        if (!otherInfo) continue;
        const otherEnvKeys = Object.keys(otherInfo.provider.env ?? {}).sort().join(',');
        if (
          otherInfo.provider.oauth2?.clientId === oauth2.clientId &&
          otherEnvKeys === primaryEnvKeys
        ) {
          coveredPlugins.add(otherLower);
          for (const s of otherInfo.provider.oauth2?.scopes ?? []) {
            scopeSet.add(s);
          }
        }
      }
    }

    const { codeVerifier, codeChallenge } = generatePkce();
    const state = crypto.randomBytes(24).toString('hex');

    const authUrl = new URL(oauth2.authorizeUrl!);
    const isGoogleOAuth = authUrl.hostname.includes('accounts.google.com');

    let effectiveRedirectUri = opts.redirectUri;
    let manualCallback = false;
    if (isGoogleOAuth) {
      try {
        const parsedRedirect = new URL(opts.redirectUri);
        const host = parsedRedirect.hostname.toLowerCase();
        const isLoopback = host === 'localhost' || host === '127.0.0.1' || host === '[::1]';
        if (!isLoopback) {
          // Google Desktop/Installed App OAuth clients only accept loopback redirect URIs.
          // When Takt is accessed via a public domain/VPS IP, use loopback + manual paste callback.
          effectiveRedirectUri = 'http://127.0.0.1/oauth2callback';
          manualCallback = true;
        }
      } catch {
        // keep original
      }
    }

    authUrl.searchParams.set('response_type', 'code');
    authUrl.searchParams.set('client_id', oauth2.clientId!);
    authUrl.searchParams.set('redirect_uri', effectiveRedirectUri);
    authUrl.searchParams.set('code_challenge', codeChallenge);
    authUrl.searchParams.set('code_challenge_method', 'S256');
    authUrl.searchParams.set('state', state);

    if (scopeSet.size > 0) {
      authUrl.searchParams.set('scope', Array.from(scopeSet).join(' '));
    }

    // Google OAuth requires offline + consent so a persistent refresh_token is always issued
    if (isGoogleOAuth) {
      authUrl.searchParams.set('access_type', 'offline');
      authUrl.searchParams.set('prompt', 'consent');
      if (opts.loginHint && opts.loginHint.includes('@')) {
        authUrl.searchParams.set('login_hint', opts.loginHint);
      }
    }

    pendingOAuthSessions.set(state, {
      kind: 'auth_json',
      state,
      pluginName: opts.pluginName.toLowerCase(),
      coveredPlugins: Array.from(coveredPlugins),
      serverUrl: oauth2.authorizeUrl!,
      redirectUri: effectiveRedirectUri,
      codeVerifier,
      tokenEndpoint: oauth2.tokenUrl!,
      clientId: oauth2.clientId!,
      clientSecret: oauth2.clientSecret,
      tokenEndpointAuthMethod: oauth2.clientSecret ? 'client_secret_post' : 'none',
      envTemplate: provider.env ?? { GCLI_ACCESS_TOKEN: '{access_token}' },
      identityUrl: provider.identity?.url,
      identityJsonPath: provider.identity?.jsonPath,
      createdAt: Date.now(),
    });

    return {
      authUrl: authUrl.toString(),
      state,
      serverUrl: oauth2.authorizeUrl!,
      manualCallback,
    };
  }

  // 2. Otherwise run Remote MCP OAuth 2.0 + PKCE + Dynamic Client Registration
  const rawMcp = await readPluginMcpConfig(opts.runner, opts.pluginPath);
  const meta = inspectPluginMcpMetadata(opts.pluginName, rawMcp);
  const serverUrl = (opts.overrideServerUrl?.trim() || meta.serverUrl || '').trim();

  if (!serverUrl) {
    throw new Error(`URL MCP server untuk plugin "${opts.pluginName}" tidak ditemukan.`);
  }

  const { protectedMeta, authMeta } = await discoverOAuthMetadata(serverUrl);

  let clientId = meta.primaryEntry?.oauth?.clientId;
  let clientSecret = meta.primaryEntry?.oauth?.clientSecret;
  let tokenEndpointAuthMethod = 'none';

  if (!clientId) {
    if (!authMeta.registration_endpoint) {
      throw new Error(
        `OAuth server (${authMeta.issuer || serverUrl}) tidak mendukung Dynamic Client Registration. Gunakan tab API Token / Bearer Token.`
      );
    }

    const supported = authMeta.token_endpoint_auth_methods_supported ?? [];
    if (supported.length === 0 || supported.includes('none')) {
      tokenEndpointAuthMethod = 'none';
    } else if (supported.includes('client_secret_post')) {
      tokenEndpointAuthMethod = 'client_secret_post';
    } else if (supported.includes('client_secret_basic')) {
      tokenEndpointAuthMethod = 'client_secret_basic';
    }

    const regRes = await fetch(authMeta.registration_endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      body: JSON.stringify({
        client_name: 'Takt Workspace',
        redirect_uris: [opts.redirectUri],
        grant_types: ['authorization_code', 'refresh_token'],
        response_types: ['code'],
        token_endpoint_auth_method: tokenEndpointAuthMethod,
      }),
      signal: AbortSignal.timeout(15_000),
    });

    if (!regRes.ok) {
      const errBody = await regRes.text().catch(() => '');
      throw new Error(
        `Dynamic OAuth client registration gagal (${regRes.status}): ${errBody.slice(0, 220)}`
      );
    }

    const regData = (await regRes.json()) as {
      client_id?: string;
      client_secret?: string;
      token_endpoint_auth_method?: string;
    };
    if (!regData.client_id) {
      throw new Error('OAuth registration tidak mengembalikan client_id');
    }
    clientId = regData.client_id;
    clientSecret = regData.client_secret;
    if (regData.token_endpoint_auth_method) {
      tokenEndpointAuthMethod = regData.token_endpoint_auth_method;
    }
  } else if (clientSecret) {
    tokenEndpointAuthMethod = 'client_secret_post';
  }

  const { codeVerifier, codeChallenge } = generatePkce();
  const state = crypto.randomBytes(24).toString('hex');

  const authUrl = new URL(authMeta.authorization_endpoint!);
  authUrl.searchParams.set('response_type', 'code');
  authUrl.searchParams.set('client_id', clientId);
  authUrl.searchParams.set('redirect_uri', opts.redirectUri);
  authUrl.searchParams.set('code_challenge', codeChallenge);
  authUrl.searchParams.set('code_challenge_method', 'S256');
  authUrl.searchParams.set('state', state);

  const scopes = protectedMeta.scopes_supported;
  if (Array.isArray(scopes) && scopes.length > 0) {
    authUrl.searchParams.set('scope', scopes.join(' '));
  }
  if (protectedMeta.resource) {
    authUrl.searchParams.set('resource', protectedMeta.resource);
  }

  pendingOAuthSessions.set(state, {
    kind: 'mcp',
    state,
    pluginName: opts.pluginName.toLowerCase(),
    coveredPlugins: [opts.pluginName.toLowerCase()],
    serverUrl,
    redirectUri: opts.redirectUri,
    codeVerifier,
    tokenEndpoint: authMeta.token_endpoint!,
    clientId,
    clientSecret,
    tokenEndpointAuthMethod,
    resource: protectedMeta.resource,
    createdAt: Date.now(),
  });

  return {
    authUrl: authUrl.toString(),
    state,
    serverUrl,
  };
}

async function exchangeTokenEndpoint(opts: {
  tokenEndpoint: string;
  params: Record<string, string>;
  clientId: string;
  clientSecret?: string;
  tokenEndpointAuthMethod: string;
}): Promise<{
  access_token: string;
  refresh_token?: string;
  expires_in?: number;
  token_type?: string;
}> {
  const form = new URLSearchParams(opts.params);
  const headers: Record<string, string> = {
    'Content-Type': 'application/x-www-form-urlencoded',
    Accept: 'application/json',
  };

  if (opts.tokenEndpointAuthMethod === 'client_secret_basic' && opts.clientSecret) {
    const basic = Buffer.from(`${opts.clientId}:${opts.clientSecret}`).toString('base64');
    headers.Authorization = `Basic ${basic}`;
  } else {
    form.set('client_id', opts.clientId);
    if (opts.clientSecret) {
      form.set('client_secret', opts.clientSecret);
    }
  }

  const res = await fetch(opts.tokenEndpoint, {
    method: 'POST',
    headers,
    body: form.toString(),
    signal: AbortSignal.timeout(15_000),
  });

  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    throw new Error(`OAuth token exchange gagal (${res.status}): ${errText.slice(0, 220)}`);
  }

  const data = (await res.json()) as {
    access_token?: string;
    refresh_token?: string;
    expires_in?: number;
    token_type?: string;
  };
  if (!data.access_token) {
    throw new Error('OAuth token response tidak berisi access_token');
  }

  return {
    access_token: data.access_token,
    refresh_token: data.refresh_token,
    expires_in: data.expires_in,
    token_type: data.token_type,
  };
}

// --- Live MCP / Notion API Verification ---

function parseMcpJsonOrSse(raw: string): Record<string, unknown> | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (trimmed.startsWith('{')) {
    try {
      return JSON.parse(trimmed) as Record<string, unknown>;
    } catch {
      return null;
    }
  }
  const lines = trimmed.split(/\r?\n/);
  for (const line of lines) {
    if (line.startsWith('data:')) {
      const payload = line.slice(5).trim();
      if (payload.startsWith('{')) {
        try {
          return JSON.parse(payload) as Record<string, unknown>;
        } catch {
          // continue
        }
      }
    }
  }
  return null;
}

export async function probeRemoteHttpMcp(
  serverUrl: string,
  bearerToken: string
): Promise<{ ok: boolean; toolCount: number | null; serverName: string | null; error?: string }> {
  try {
    const baseHeaders: Record<string, string> = {
      'Content-Type': 'application/json',
      Accept: 'application/json, text/event-stream',
      Authorization: `Bearer ${bearerToken}`,
    };

    const initRes = await fetch(serverUrl, {
      method: 'POST',
      headers: baseHeaders,
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'initialize',
        params: {
          protocolVersion: '2025-03-26',
          capabilities: {},
          clientInfo: { name: 'takt', version: '1.0.0' },
        },
      }),
      signal: AbortSignal.timeout(15_000),
    });

    if (initRes.status === 401 || initRes.status === 403) {
      return {
        ok: false,
        toolCount: null,
        serverName: null,
        error: `Unauthorized (${initRes.status}) — token ditolak atau kedaluwarsa.`,
      };
    }

    if (!initRes.ok) {
      const txt = await initRes.text().catch(() => '');
      return {
        ok: false,
        toolCount: null,
        serverName: null,
        error: `MCP server error (${initRes.status}): ${txt.slice(0, 160)}`,
      };
    }

    const sessionId = initRes.headers.get('mcp-session-id');
    const initRaw = await initRes.text();
    const initJson = parseMcpJsonOrSse(initRaw) as {
      result?: { serverInfo?: { name?: string } };
      error?: { message?: string };
    } | null;

    if (initJson?.error?.message) {
      return { ok: false, toolCount: null, serverName: null, error: initJson.error.message };
    }

    const serverName = initJson?.result?.serverInfo?.name ?? null;
    let toolCount: number | null = null;

    try {
      const listHeaders = { ...baseHeaders };
      if (sessionId) listHeaders['mcp-session-id'] = sessionId;

      const listRes = await fetch(serverUrl, {
        method: 'POST',
        headers: listHeaders,
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 2,
          method: 'tools/list',
          params: {},
        }),
        signal: AbortSignal.timeout(12_000),
      });

      if (listRes.ok) {
        const listJson = parseMcpJsonOrSse(await listRes.text()) as {
          result?: { tools?: unknown[] };
        } | null;
        if (Array.isArray(listJson?.result?.tools)) {
          toolCount = listJson.result.tools.length;
        }
      }
    } catch {
      // initialize already succeeded; tools/list count is best-effort
    }

    return { ok: true, toolCount, serverName };
  } catch (err) {
    return {
      ok: false,
      toolCount: null,
      serverName: null,
      error: err instanceof Error ? err.message : 'Gagal menghubungi MCP server',
    };
  }
}

async function verifyNotionToken(
  token: string
): Promise<{ ok: boolean; accountLabel: string | null; error?: string }> {
  try {
    const res = await fetch('https://api.notion.com/v1/users/me', {
      headers: {
        Authorization: `Bearer ${token}`,
        'Notion-Version': '2022-06-28',
      },
      signal: AbortSignal.timeout(12_000),
    });
    if (res.status === 401) {
      return {
        ok: false,
        accountLabel: null,
        error: 'Token Notion tidak valid atau sudah dicabut (401 Unauthorized).',
      };
    }
    if (!res.ok) {
      return {
        ok: false,
        accountLabel: null,
        error: `Notion API error (${res.status})`,
      };
    }
    const data = (await res.json()) as {
      name?: string;
      bot?: { workspace_name?: string };
    };
    const label = data.bot?.workspace_name
      ? `${data.name || 'Integration'} (${data.bot.workspace_name})`
      : data.name || 'Notion Integration';
    return { ok: true, accountLabel: label };
  } catch (err) {
    return {
      ok: false,
      accountLabel: null,
      error: err instanceof Error ? err.message : 'Gagal verifikasi token ke Notion API',
    };
  }
}

export async function completePluginOAuth(opts: {
  db: TaktDb;
  runner: AgyManagementRunner;
  code: string;
  state: string;
}): Promise<{
  pluginName: string;
  coveredPlugins: string[];
  toolCount: number | null;
  accountLabel: string | null;
}> {
  cleanupPendingOAuth();
  const session = pendingOAuthSessions.get(opts.state);
  if (!session) {
    throw new Error('Sesi OAuth sudah kadaluarsa atau tidak valid. Silakan ulangi dari Extensions Studio.');
  }
  pendingOAuthSessions.delete(opts.state);

  const tokenParams: Record<string, string> = {
    grant_type: 'authorization_code',
    code: opts.code,
    redirect_uri: session.redirectUri,
    code_verifier: session.codeVerifier,
  };
  if (session.kind === 'mcp' && session.resource) {
    tokenParams.resource = session.resource;
  }

  const tokenRes = await exchangeTokenEndpoint({
    tokenEndpoint: session.tokenEndpoint,
    params: tokenParams,
    clientId: session.clientId,
    clientSecret: session.clientSecret,
    tokenEndpointAuthMethod: session.tokenEndpointAuthMethod,
  });

  const expiresAt =
    typeof tokenRes.expires_in === 'number' && tokenRes.expires_in > 0
      ? new Date(Date.now() + tokenRes.expires_in * 1000).toISOString()
      : null;

  const nowIso = new Date().toISOString();

  // Case A: Native auth.json plugin (e.g. Google Workspace: gmail, gdrive, gdocs, ...)
  if (session.kind === 'auth_json') {
    const idCheck = await fetchAuthIdentityLabel(
      tokenRes.access_token,
      session.identityUrl,
      session.identityJsonPath
    );
    const storedMap = loadStoredConnections(opts.db);
    for (const pName of session.coveredPlugins) {
      storedMap[pName] = {
        pluginName: pName,
        authMethod: 'oauth',
        delivery: 'env',
        mcpKey: sanitizeMcpKey(pName),
        serverUrl: session.serverUrl,
        accessToken: tokenRes.access_token,
        refreshToken: tokenRes.refresh_token || storedMap[pName]?.refreshToken,
        expiresAt,
        tokenEndpoint: session.tokenEndpoint,
        clientId: session.clientId,
        clientSecret: session.clientSecret,
        tokenEndpointAuthMethod: session.tokenEndpointAuthMethod,
        envTemplate: session.envTemplate,
        identityUrl: session.identityUrl,
        identityJsonPath: session.identityJsonPath,
        accountLabel: idCheck.label || 'Google Account',
        tokenHint: 'OAuth 2.0 (auto-refresh)',
        toolCount: null,
        connectedAt: nowIso,
        lastError: idCheck.ok ? null : idCheck.error ?? null,
      };
    }
    saveStoredConnections(opts.db, storedMap);

    return {
      pluginName: session.pluginName,
      coveredPlugins: session.coveredPlugins,
      toolCount: null,
      accountLabel: idCheck.label,
    };
  }

  // Case B: Remote MCP OAuth plugin (Notion, ClickUp, etc.)
  const probe = await probeRemoteHttpMcp(session.serverUrl, tokenRes.access_token);
  const mcpKey = sanitizeMcpKey(session.pluginName);

  await upsertGlobalMcpEntry(opts.runner, mcpKey, {
    serverUrl: session.serverUrl,
    headers: {
      Authorization: `Bearer ${tokenRes.access_token}`,
    },
  });

  const storedMap = loadStoredConnections(opts.db);
  storedMap[session.pluginName] = {
    pluginName: session.pluginName,
    authMethod: 'oauth',
    delivery: 'mcp',
    mcpKey,
    serverUrl: session.serverUrl,
    accessToken: tokenRes.access_token,
    refreshToken: tokenRes.refresh_token,
    expiresAt,
    tokenEndpoint: session.tokenEndpoint,
    clientId: session.clientId,
    clientSecret: session.clientSecret,
    tokenEndpointAuthMethod: session.tokenEndpointAuthMethod,
    resource: session.resource,
    accountLabel: probe.serverName || 'OAuth 2.0',
    tokenHint: 'OAuth Bearer',
    toolCount: probe.toolCount,
    connectedAt: nowIso,
    lastError: probe.ok ? null : probe.error ?? null,
  };
  saveStoredConnections(opts.db, storedMap);

  return {
    pluginName: session.pluginName,
    coveredPlugins: [session.pluginName],
    toolCount: probe.toolCount,
    accountLabel: probe.serverName,
  };
}

// --- Connect via API Token / Bearer Token / Plugin Variables ---

function interpolateString(template: string, vars: Record<string, string>): string {
  return template.replace(/\$\{([A-Za-z0-9_]+)\}/g, (_, k: string) => vars[k] ?? '');
}

export async function connectPluginWithCredentials(opts: {
  db: TaktDb;
  runner: AgyManagementRunner;
  pluginName: string;
  pluginPath?: string;
  method: 'stdio_token' | 'bearer' | 'variables';
  token?: string;
  serverUrl?: string;
  variables?: Record<string, string>;
}): Promise<{ ok: boolean; accountLabel: string | null; toolCount: number | null }> {
  const keyLower = opts.pluginName.toLowerCase();
  const profile = KNOWN_PLUGIN_PROFILES[keyLower];
  const rawMcp = await readPluginMcpConfig(opts.runner, opts.pluginPath);
  const meta = inspectPluginMcpMetadata(opts.pluginName, rawMcp);
  const mcpKey = sanitizeMcpKey(opts.pluginName);

  if (opts.method === 'stdio_token') {
    const token = (opts.token ?? '').trim();
    if (!token) {
      throw new Error('API token wajib diisi.');
    }
    const spec = profile?.stdioTokenSpec;
    if (!spec) {
      throw new Error(`Plugin "${opts.pluginName}" tidak memiliki preset stdio token.`);
    }

    let accountLabel: string | null = null;
    if (keyLower === 'notion') {
      const check = await verifyNotionToken(token);
      if (!check.ok) {
        throw new Error(check.error || 'Token Notion gagal diverifikasi.');
      }
      accountLabel = check.accountLabel;
    }

    await upsertGlobalMcpEntry(opts.runner, mcpKey, {
      command: spec.command,
      args: spec.args,
      env: {
        [spec.envVar]: token,
      },
    });

    const storedMap = loadStoredConnections(opts.db);
    storedMap[keyLower] = {
      pluginName: keyLower,
      authMethod: 'stdio_token',
      delivery: 'mcp',
      mcpKey,
      accessToken: token,
      accountLabel: accountLabel || 'API Token',
      tokenHint: maskToken(token),
      toolCount: null,
      connectedAt: new Date().toISOString(),
      lastError: null,
    };
    saveStoredConnections(opts.db, storedMap);

    return { ok: true, accountLabel, toolCount: null };
  }

  if (opts.method === 'bearer') {
    const token = (opts.token ?? '').trim();
    const serverUrl = (opts.serverUrl?.trim() || meta.serverUrl || '').trim();
    if (!token) throw new Error('Bearer token wajib diisi.');
    if (!serverUrl) throw new Error('URL MCP server wajib diisi.');

    const probe = await probeRemoteHttpMcp(serverUrl, token);
    if (!probe.ok) {
      throw new Error(probe.error || 'Token ditolak oleh MCP server.');
    }

    await upsertGlobalMcpEntry(opts.runner, mcpKey, {
      serverUrl,
      headers: {
        Authorization: `Bearer ${token}`,
      },
    });

    const storedMap = loadStoredConnections(opts.db);
    storedMap[keyLower] = {
      pluginName: keyLower,
      authMethod: 'bearer',
      delivery: 'mcp',
      mcpKey,
      serverUrl,
      accessToken: token,
      accountLabel: probe.serverName || 'Bearer Token',
      tokenHint: maskToken(token),
      toolCount: probe.toolCount,
      connectedAt: new Date().toISOString(),
      lastError: null,
    };
    saveStoredConnections(opts.db, storedMap);

    return { ok: true, accountLabel: probe.serverName, toolCount: probe.toolCount };
  }

  // variables
  const vars = opts.variables ?? {};
  const primary = meta.primaryEntry;
  if (!primary) {
    throw new Error(`Definisi MCP server untuk plugin "${opts.pluginName}" tidak ditemukan.`);
  }
  for (const def of meta.variables) {
    if (!vars[def.name]?.trim()) {
      throw new Error(`Field "${def.title || def.name}" wajib diisi.`);
    }
  }

  const resolvedEntry: RawPluginMcpEntry = {};
  if (primary.url || primary.serverUrl) {
    resolvedEntry.serverUrl = interpolateString(primary.url || primary.serverUrl || '', vars);
  }
  if (primary.command) {
    resolvedEntry.command = interpolateString(primary.command, vars);
  }
  if (Array.isArray(primary.args)) {
    resolvedEntry.args = primary.args.map((a) => interpolateString(a, vars));
  }
  if (primary.headers) {
    resolvedEntry.headers = Object.fromEntries(
      Object.entries(primary.headers).map(([k, v]) => [k, interpolateString(v, vars)])
    );
  }
  if (primary.env) {
    resolvedEntry.env = Object.fromEntries(
      Object.entries(primary.env).map(([k, v]) => [k, interpolateString(v, vars)])
    );
  }

  await upsertGlobalMcpEntry(opts.runner, mcpKey, resolvedEntry);

  const firstSecret = Object.values(vars)[0] ?? '';
  const storedMap = loadStoredConnections(opts.db);
  storedMap[keyLower] = {
    pluginName: keyLower,
    authMethod: 'variables',
    delivery: 'mcp',
    mcpKey,
    serverUrl: resolvedEntry.serverUrl,
    variables: vars,
    accountLabel: `${Object.keys(vars).length} credential${Object.keys(vars).length === 1 ? '' : 's'}`,
    tokenHint: firstSecret ? maskToken(firstSecret) : 'Configured',
    toolCount: null,
    connectedAt: new Date().toISOString(),
    lastError: null,
  };
  saveStoredConnections(opts.db, storedMap);

  return { ok: true, accountLabel: storedMap[keyLower].accountLabel ?? null, toolCount: null };
}

// --- Auto-Refresh OAuth Tokens & Runtime Env Injection ---

async function refreshSingleConnection(
  db: TaktDb,
  runner: AgyManagementRunner,
  conn: StoredPluginConnection
): Promise<StoredPluginConnection> {
  if (
    conn.authMethod !== 'oauth' ||
    !conn.refreshToken ||
    !conn.tokenEndpoint ||
    !conn.clientId
  ) {
    return conn;
  }

  const tokenParams: Record<string, string> = {
    grant_type: 'refresh_token',
    refresh_token: conn.refreshToken,
  };
  if (conn.delivery !== 'env' && conn.resource) {
    tokenParams.resource = conn.resource;
  }

  const refreshed = await exchangeTokenEndpoint({
    tokenEndpoint: conn.tokenEndpoint,
    params: tokenParams,
    clientId: conn.clientId,
    clientSecret: conn.clientSecret,
    tokenEndpointAuthMethod: conn.tokenEndpointAuthMethod || 'none',
  });

  const expiresAt =
    typeof refreshed.expires_in === 'number' && refreshed.expires_in > 0
      ? new Date(Date.now() + refreshed.expires_in * 1000).toISOString()
      : conn.expiresAt ?? null;

  if (conn.delivery !== 'env' && conn.serverUrl) {
    await upsertGlobalMcpEntry(runner, conn.mcpKey, {
      serverUrl: conn.serverUrl,
      headers: {
        Authorization: `Bearer ${refreshed.access_token}`,
      },
    });
  }

  const updated: StoredPluginConnection = {
    ...conn,
    accessToken: refreshed.access_token,
    refreshToken: refreshed.refresh_token || conn.refreshToken,
    expiresAt,
    lastError: null,
  };

  // Update all stored records sharing the same refreshToken (e.g. sibling Google Workspace plugins)
  const storedMap = loadStoredConnections(db);
  storedMap[conn.pluginName] = updated;
  for (const [name, entry] of Object.entries(storedMap)) {
    if (name !== conn.pluginName && entry.refreshToken && entry.refreshToken === conn.refreshToken) {
      storedMap[name] = {
        ...entry,
        accessToken: refreshed.access_token,
        refreshToken: refreshed.refresh_token || entry.refreshToken,
        expiresAt,
        lastError: null,
      };
    }
  }
  saveStoredConnections(db, storedMap);

  return updated;
}

export async function refreshExpiringPluginTokens(db: TaktDb, runner: AgyManagementRunner): Promise<void> {
  const storedMap = loadStoredConnections(db);
  const now = Date.now();
  const refreshedTokens = new Set<string>();

  for (const conn of Object.values(storedMap)) {
    if (conn.authMethod !== 'oauth' || !conn.refreshToken || !conn.expiresAt) continue;
    if (refreshedTokens.has(conn.refreshToken)) continue;
    const expMs = Date.parse(conn.expiresAt);
    if (!Number.isFinite(expMs)) continue;
    if (expMs - now <= TOKEN_REFRESH_MARGIN_MS) {
      refreshedTokens.add(conn.refreshToken);
      try {
        await refreshSingleConnection(db, runner, conn);
      } catch (err) {
        const latest = loadStoredConnections(db);
        if (latest[conn.pluginName]) {
          latest[conn.pluginName].lastError =
            err instanceof Error ? err.message : 'OAuth token refresh failed';
          saveStoredConnections(db, latest);
        }
      }
    }
  }
}

/**
 * Refreshes any expiring OAuth tokens and returns environment variables
 * (such as `GCLI_ACCESS_TOKEN` from Google Workspace `auth.json` plugins)
 * to inject into spawned `agy` bot processes.
 */
export async function getPluginRuntimeEnv(
  db: TaktDb,
  runner: AgyManagementRunner
): Promise<Record<string, string>> {
  await refreshExpiringPluginTokens(db, runner).catch(() => {});

  const storedMap = loadStoredConnections(db);
  const env: Record<string, string> = {};

  for (const conn of Object.values(storedMap)) {
    if (conn.delivery !== 'env' || !conn.accessToken || !conn.envTemplate) continue;
    for (const [envKey, tmpl] of Object.entries(conn.envTemplate)) {
      if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(envKey)) continue;
      env[envKey] = tmpl.replace(/\{access_token\}/g, conn.accessToken);
    }
  }

  return env;
}

export function buildPluginAuthRuntimeHint(env: Record<string, string>): string | null {
  if (!env.GCLI_ACCESS_TOKEN) return null;
  return [
    '[Takt Google Workspace Auth Active]',
    'GCLI_ACCESS_TOKEN is already authenticated and auto-refreshed in your shell environment ($GCLI_ACCESS_TOKEN).',
    'If bare plugin CLIs (gdrive, gmail, gdocs, gsheets, gslides, gcalendar) say "needs authentication (not signed in)", DO NOT emit <plugin-card> and DO NOT ask the user to sign in again — instead use $GCLI_ACCESS_TOKEN directly with Google Workspace REST APIs via curl/node/python (`Authorization: Bearer $GCLI_ACCESS_TOKEN`) or run the underlying plugin binary directly with GCLI_ACCESS_TOKEN.',
  ].join(' ');
}

// --- Test & Disconnect ---

export async function testPluginConnection(opts: {
  db: TaktDb;
  runner: AgyManagementRunner;
  pluginName: string;
}): Promise<{ ok: boolean; toolCount: number | null; accountLabel: string | null; error?: string }> {
  const keyLower = opts.pluginName.toLowerCase();
  const storedMap = loadStoredConnections(opts.db);
  let conn = storedMap[keyLower];
  if (!conn) {
    return {
      ok: false,
      toolCount: null,
      accountLabel: null,
      error: `Plugin "${opts.pluginName}" belum terhubung.`,
    };
  }

  // Native auth.json OAuth plugin (e.g. Gmail / Google Drive / Calendar)
  if (conn.delivery === 'env' && conn.accessToken) {
    let check = await fetchAuthIdentityLabel(
      conn.accessToken,
      conn.identityUrl,
      conn.identityJsonPath
    );
    if (!check.ok && conn.refreshToken) {
      try {
        conn = await refreshSingleConnection(opts.db, opts.runner, conn);
        if (conn.accessToken) {
          check = await fetchAuthIdentityLabel(
            conn.accessToken,
            conn.identityUrl,
            conn.identityJsonPath
          );
        }
      } catch (err) {
        check = {
          ok: false,
          label: null,
          error: err instanceof Error ? err.message : 'Token refresh gagal',
        };
      }
    }

    const latest = loadStoredConnections(opts.db);
    if (latest[keyLower]) {
      if (check.label) latest[keyLower].accountLabel = check.label;
      latest[keyLower].lastError = check.ok ? null : check.error ?? null;
      saveStoredConnections(opts.db, latest);
    }

    return {
      ok: check.ok,
      toolCount: null,
      accountLabel: check.label ?? conn.accountLabel ?? null,
      error: check.error,
    };
  }

  if (conn.authMethod === 'stdio_token') {
    if (keyLower === 'notion' && conn.accessToken) {
      const check = await verifyNotionToken(conn.accessToken);
      conn.lastError = check.ok ? null : check.error ?? null;
      if (check.accountLabel) conn.accountLabel = check.accountLabel;
      storedMap[keyLower] = conn;
      saveStoredConnections(opts.db, storedMap);
      return {
        ok: check.ok,
        toolCount: null,
        accountLabel: check.accountLabel,
        error: check.error,
      };
    }
    return { ok: true, toolCount: null, accountLabel: conn.accountLabel ?? null };
  }

  if (
    (conn.authMethod === 'oauth' || conn.authMethod === 'bearer') &&
    conn.serverUrl &&
    conn.accessToken
  ) {
    let probe = await probeRemoteHttpMcp(conn.serverUrl, conn.accessToken);
    if (!probe.ok && conn.authMethod === 'oauth' && conn.refreshToken) {
      try {
        conn = await refreshSingleConnection(opts.db, opts.runner, conn);
        if (conn.accessToken && conn.serverUrl) {
          probe = await probeRemoteHttpMcp(conn.serverUrl, conn.accessToken);
        }
      } catch (err) {
        probe = {
          ok: false,
          toolCount: null,
          serverName: null,
          error: err instanceof Error ? err.message : 'Token refresh gagal',
        };
      }
    }

    const latest = loadStoredConnections(opts.db);
    if (latest[keyLower]) {
      latest[keyLower].toolCount = probe.toolCount;
      if (probe.serverName) latest[keyLower].accountLabel = probe.serverName;
      latest[keyLower].lastError = probe.ok ? null : probe.error ?? null;
      saveStoredConnections(opts.db, latest);
    }

    return {
      ok: probe.ok,
      toolCount: probe.toolCount,
      accountLabel: probe.serverName ?? conn.accountLabel ?? null,
      error: probe.error,
    };
  }

  return { ok: true, toolCount: conn.toolCount ?? null, accountLabel: conn.accountLabel ?? null };
}

export async function disconnectPluginConnection(opts: {
  db: TaktDb;
  runner: AgyManagementRunner;
  pluginName: string;
}): Promise<void> {
  const keyLower = opts.pluginName.toLowerCase();
  const storedMap = loadStoredConnections(opts.db);
  const existing = storedMap[keyLower];

  if (existing?.delivery !== 'env') {
    const mcpKey = existing?.mcpKey || sanitizeMcpKey(opts.pluginName);
    await deleteGlobalMcpEntry(opts.runner, mcpKey);
  }

  if (keyLower in storedMap) {
    delete storedMap[keyLower];
    saveStoredConnections(opts.db, storedMap);
  }
}
