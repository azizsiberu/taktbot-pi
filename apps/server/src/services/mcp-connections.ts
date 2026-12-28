import crypto from 'node:crypto';
import { eq } from 'drizzle-orm';
import { McpClient, StreamableHttpTransport } from '@earendil-works/pi-mcp';
import type { McpAuthMethod, McpConnectionInfo, SecretScope } from '@takt/shared';
import type { TaktDb } from '../db/index.js';
import { appMeta } from '../db/schema.js';

const MCP_CONNECTIONS_META_KEY = 'mcp_connections_v1';
const OAUTH_PENDING_TTL_MS = 10 * 60 * 1000;
const TOKEN_REFRESH_MARGIN_MS = 5 * 60 * 1000;

interface EncryptedBlob {
  enc: string;
  iv: string;
}

interface StoredMcpConnection {
  name: string;
  serverUrl: string;
  authMethod: McpAuthMethod;
  scope: SecretScope;
  botId?: string | null;
  headerName?: string | null;
  credentialsBox?: EncryptedBlob | null;
  tokenEndpoint?: string;
  clientId?: string;
  clientSecretBox?: EncryptedBlob | null;
  tokenEndpointAuthMethod?: string;
  resource?: string;
  expiresAt?: string | null;
  hasRefreshToken?: boolean;
  tokenHint?: string | null;
  accountLabel?: string | null;
  toolCount?: number | null;
  connectedAt: string;
  lastError?: string | null;
}

interface DecryptedMcpCredentials {
  accessToken?: string;
  refreshToken?: string;
  token?: string;
  headers?: Record<string, string>;
}

interface PendingMcpOAuthSession {
  state: string;
  name: string;
  serverUrl: string;
  scope: SecretScope;
  botId: string | null;
  authRequestId?: string | null;
  redirectUri: string;
  codeVerifier: string;
  tokenEndpoint: string;
  clientId: string;
  clientSecret?: string;
  tokenEndpointAuthMethod: string;
  resource?: string;
  createdAt: number;
}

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

const pendingOAuthSessions = new Map<string, PendingMcpOAuthSession>();

function deriveKey(sessionSecret: string): Buffer {
  return crypto.createHash('sha256').update(`takt-mcp-v1:${sessionSecret}`).digest();
}

function encryptJson(value: unknown, sessionSecret: string): EncryptedBlob {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', deriveKey(sessionSecret), iv);
  const plain = JSON.stringify(value);
  const encrypted = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return {
    enc: Buffer.concat([encrypted, tag]).toString('base64'),
    iv: iv.toString('base64'),
  };
}

function decryptJson<T>(box: EncryptedBlob | null | undefined, sessionSecret: string): T | null {
  if (!box?.enc || !box?.iv) return null;
  try {
    const raw = Buffer.from(box.enc, 'base64');
    if (raw.length < 17) return null;
    const tag = raw.subarray(raw.length - 16);
    const data = raw.subarray(0, raw.length - 16);
    const decipher = crypto.createDecipheriv(
      'aes-256-gcm',
      deriveKey(sessionSecret),
      Buffer.from(box.iv, 'base64')
    );
    decipher.setAuthTag(tag);
    const plain = Buffer.concat([decipher.update(data), decipher.final()]).toString('utf8');
    return JSON.parse(plain) as T;
  } catch {
    return null;
  }
}

export function sanitizeMcpName(raw: string): string {
  const clean = raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, '-')
    .replace(/^-+|-+$/g, '');
  if (!clean) {
    throw new Error('MCP server name is required');
  }
  return clean;
}

function maskToken(value: string): string {
  const trimmed = value.trim();
  if (trimmed.length <= 6) return '••••';
  return `${trimmed.slice(0, 3)}••••${trimmed.slice(-4)}`;
}

function assertValidHttpUrl(raw: string): string {
  let parsed: URL;
  try {
    parsed = new URL(raw.trim());
  } catch {
    throw new Error('Invalid MCP server URL. Provide an http:// or https:// URL.');
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('MCP server URL must start with http:// or https://');
  }
  return parsed.toString();
}

function loadConnectionsMap(db: TaktDb): Record<string, StoredMcpConnection> {
  const row = db
    .select()
    .from(appMeta)
    .where(eq(appMeta.key, MCP_CONNECTIONS_META_KEY))
    .get();
  if (!row?.value) return {};
  try {
    const parsed = JSON.parse(row.value) as Record<string, StoredMcpConnection>;
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

function saveConnectionsMap(db: TaktDb, map: Record<string, StoredMcpConnection>): void {
  const value = JSON.stringify(map);
  db.insert(appMeta)
    .values({ key: MCP_CONNECTIONS_META_KEY, value })
    .onConflictDoUpdate({
      target: appMeta.key,
      set: { value },
    })
    .run();
}

function toPublicInfo(entry: StoredMcpConnection): McpConnectionInfo {
  return {
    name: entry.name,
    serverUrl: entry.serverUrl,
    authMethod: entry.authMethod,
    scope: entry.scope,
    botId: entry.botId ?? null,
    status: entry.lastError ? 'error' : 'connected',
    connectedAt: entry.connectedAt,
    expiresAt: entry.expiresAt ?? null,
    hasRefreshToken: Boolean(entry.hasRefreshToken),
    headerName: entry.headerName ?? null,
    tokenHint: entry.tokenHint ?? null,
    accountLabel: entry.accountLabel ?? null,
    toolCount: entry.toolCount ?? null,
    lastError: entry.lastError ?? null,
  };
}

export function listMcpConnections(db: TaktDb, botId?: string): McpConnectionInfo[] {
  const map = loadConnectionsMap(db);
  return Object.values(map)
    .filter((entry) => !botId || entry.scope === 'all' || entry.botId === botId)
    .map(toPublicInfo)
    .sort((a, b) => a.name.localeCompare(b.name));
}

export function getMcpConnectionInfo(db: TaktDb, name: string): McpConnectionInfo | null {
  const clean = name.trim().toLowerCase();
  const map = loadConnectionsMap(db);
  const match =
    map[clean] ??
    Object.values(map).find((entry) => entry.name.toLowerCase() === clean) ??
    null;
  return match ? toPublicInfo(match) : null;
}

function cleanupExpiredPendingSessions(): void {
  const now = Date.now();
  for (const [state, session] of pendingOAuthSessions.entries()) {
    if (now - session.createdAt > OAUTH_PENDING_TTL_MS) {
      pendingOAuthSessions.delete(state);
    }
  }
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

function parseResourceMetadataUrlFromHeader(wwwAuth: string | null): string | null {
  if (!wwwAuth) return null;
  const match = wwwAuth.match(/resource_metadata\s*=\s*"([^"]+)"/i);
  return match?.[1]?.trim() || null;
}

async function discoverMcpOAuthMetadata(serverUrl: string): Promise<{
  protectedMeta: ProtectedResourceMetadata;
  authMeta: AuthServerMetadata;
}> {
  const parsed = new URL(serverUrl);
  const pathSuffix = parsed.pathname && parsed.pathname !== '/' ? parsed.pathname : '';

  // 1. Probe MCP server to catch WWW-Authenticate resource_metadata hints (RFC 9728 / MCP spec)
  let hintedResourceMetaUrl: string | null = null;
  try {
    const probe = await fetch(serverUrl, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json, text/event-stream',
      },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'initialize',
        params: {
          protocolVersion: '2025-03-26',
          capabilities: {},
          clientInfo: { name: 'Takt MCP Discovery', version: '0.1.0' },
        },
      }),
      signal: AbortSignal.timeout(8_000),
    });
    hintedResourceMetaUrl = parseResourceMetadataUrlFromHeader(
      probe.headers.get('www-authenticate')
    );
  } catch {
    // Best-effort probe; continue with well-known URLs below.
  }

  const protectedMeta =
    (hintedResourceMetaUrl
      ? await fetchJsonWithTimeout<ProtectedResourceMetadata>(hintedResourceMetaUrl)
      : null) ||
    (pathSuffix
      ? await fetchJsonWithTimeout<ProtectedResourceMetadata>(
          `${parsed.origin}/.well-known/oauth-protected-resource${pathSuffix}`
        )
      : null) ||
    (await fetchJsonWithTimeout<ProtectedResourceMetadata>(
      `${parsed.origin}/.well-known/oauth-protected-resource`
    )) ||
    {};

  const authServerRaw = (protectedMeta.authorization_servers?.[0] || parsed.origin).replace(
    /\/+$/,
    ''
  );
  const authServerUrl = new URL(authServerRaw);
  const authPath =
    authServerUrl.pathname && authServerUrl.pathname !== '/' ? authServerUrl.pathname : '';

  const authMeta =
    (authPath
      ? await fetchJsonWithTimeout<AuthServerMetadata>(
          `${authServerUrl.origin}/.well-known/oauth-authorization-server${authPath}`
        )
      : null) ||
    (await fetchJsonWithTimeout<AuthServerMetadata>(
      `${authServerRaw}/.well-known/oauth-authorization-server`
    )) ||
    (await fetchJsonWithTimeout<AuthServerMetadata>(
      `${authServerUrl.origin}/.well-known/oauth-authorization-server`
    )) ||
    (await fetchJsonWithTimeout<AuthServerMetadata>(
      `${authServerRaw}/.well-known/openid-configuration`
    )) ||
    (await fetchJsonWithTimeout<AuthServerMetadata>(
      `${authServerUrl.origin}/.well-known/openid-configuration`
    ));

  if (!authMeta?.authorization_endpoint || !authMeta?.token_endpoint) {
    throw new Error(
      `MCP server (${serverUrl}) does not expose OAuth 2.0 metadata. Use Bearer Token / API Key or Custom Headers instead.`
    );
  }

  return { protectedMeta, authMeta };
}

function generatePkce(): { codeVerifier: string; codeChallenge: string } {
  const codeVerifier = crypto.randomBytes(32).toString('base64url');
  const codeChallenge = crypto.createHash('sha256').update(codeVerifier).digest('base64url');
  return { codeVerifier, codeChallenge };
}

export async function startDirectMcpOAuth(opts: {
  name: string;
  serverUrl: string;
  redirectUri: string;
  scope?: SecretScope;
  botId?: string | null;
  authRequestId?: string | null;
  clientId?: string;
  clientSecret?: string;
  scopes?: string[];
}): Promise<{
  authUrl: string;
  state: string;
  serverUrl: string;
  name: string;
  manualCallback: boolean;
}> {
  cleanupExpiredPendingSessions();
  const name = sanitizeMcpName(opts.name);
  const serverUrl = assertValidHttpUrl(opts.serverUrl);
  const scope: SecretScope = opts.scope === 'bots' && opts.botId ? 'bots' : 'all';

  const { protectedMeta, authMeta } = await discoverMcpOAuthMetadata(serverUrl);

  let clientId = opts.clientId?.trim() || '';
  let clientSecret = opts.clientSecret?.trim() || undefined;
  let tokenEndpointAuthMethod = clientSecret ? 'client_secret_post' : 'none';

  if (!clientId) {
    if (!authMeta.registration_endpoint) {
      throw new Error(
        `OAuth server (${authMeta.issuer || serverUrl}) does not support Dynamic Client Registration. Provide a clientId or use Bearer Token / API Key.`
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
        `Dynamic OAuth client registration failed (${regRes.status}): ${errBody.slice(0, 220)}`
      );
    }

    const regData = (await regRes.json()) as {
      client_id?: string;
      client_secret?: string;
      token_endpoint_auth_method?: string;
    };
    if (!regData.client_id) {
      throw new Error('OAuth registration response did not include client_id');
    }
    clientId = regData.client_id;
    clientSecret = regData.client_secret;
    if (regData.token_endpoint_auth_method) {
      tokenEndpointAuthMethod = regData.token_endpoint_auth_method;
    }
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

  const scopes =
    opts.scopes && opts.scopes.length > 0
      ? opts.scopes
      : Array.isArray(protectedMeta.scopes_supported) && protectedMeta.scopes_supported.length > 0
        ? protectedMeta.scopes_supported
        : [];
  if (scopes.length > 0) {
    authUrl.searchParams.set('scope', scopes.join(' '));
  }
  if (protectedMeta.resource) {
    authUrl.searchParams.set('resource', protectedMeta.resource);
  }

  pendingOAuthSessions.set(state, {
    state,
    name,
    serverUrl,
    scope,
    botId: scope === 'bots' ? opts.botId ?? null : null,
    authRequestId: opts.authRequestId ?? null,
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
    name,
    manualCallback: false,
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
    throw new Error(`OAuth token exchange failed (${res.status}): ${errText.slice(0, 220)}`);
  }

  const data = (await res.json()) as {
    access_token?: string;
    refresh_token?: string;
    expires_in?: number;
    token_type?: string;
  };
  if (!data.access_token) {
    throw new Error('OAuth token response did not include access_token');
  }

  return {
    access_token: data.access_token,
    refresh_token: data.refresh_token,
    expires_in: data.expires_in,
    token_type: data.token_type,
  };
}

export async function probeHttpMcpServer(
  serverUrl: string,
  headers?: Record<string, string>
): Promise<{ ok: boolean; toolCount: number | null; error?: string }> {
  const client = new McpClient({
    name: 'Takt MCP Probe',
    version: '0.1.0',
    connectTimeoutMs: 12_000,
    requestTimeoutMs: 15_000,
  });
  try {
    await client.connect(
      new StreamableHttpTransport({
        url: serverUrl,
        headers,
        openGetStream: false,
      })
    );
    const tools = await client.listTools({ timeoutMs: 15_000 });
    return { ok: true, toolCount: tools.length };
  } catch (err) {
    return {
      ok: false,
      toolCount: null,
      error: err instanceof Error ? err.message : 'Failed to connect to MCP server',
    };
  } finally {
    await client.close().catch(() => {});
  }
}

export async function completeDirectMcpOAuth(opts: {
  db: TaktDb;
  sessionSecret: string;
  code: string;
  state: string;
}): Promise<{
  connection: McpConnectionInfo;
  authRequestId: string | null;
}> {
  cleanupExpiredPendingSessions();
  const session = pendingOAuthSessions.get(opts.state);
  if (!session) {
    throw new Error('OAuth session expired or invalid. Please restart authorization.');
  }
  pendingOAuthSessions.delete(opts.state);

  const tokenParams: Record<string, string> = {
    grant_type: 'authorization_code',
    code: opts.code,
    redirect_uri: session.redirectUri,
    code_verifier: session.codeVerifier,
  };
  if (session.resource) {
    tokenParams.resource = session.resource;
  }

  const tokenData = await exchangeTokenEndpoint({
    tokenEndpoint: session.tokenEndpoint,
    params: tokenParams,
    clientId: session.clientId,
    clientSecret: session.clientSecret,
    tokenEndpointAuthMethod: session.tokenEndpointAuthMethod,
  });

  const expiresAt =
    typeof tokenData.expires_in === 'number' && tokenData.expires_in > 0
      ? new Date(Date.now() + tokenData.expires_in * 1000).toISOString()
      : null;

  const probe = await probeHttpMcpServer(session.serverUrl, {
    Authorization: `Bearer ${tokenData.access_token}`,
  });

  const stored: StoredMcpConnection = {
    name: session.name,
    serverUrl: session.serverUrl,
    authMethod: 'oauth',
    scope: session.scope,
    botId: session.botId,
    headerName: 'Authorization',
    credentialsBox: encryptJson(
      {
        accessToken: tokenData.access_token,
        refreshToken: tokenData.refresh_token,
      } satisfies DecryptedMcpCredentials,
      opts.sessionSecret
    ),
    tokenEndpoint: session.tokenEndpoint,
    clientId: session.clientId,
    clientSecretBox: session.clientSecret
      ? encryptJson({ secret: session.clientSecret }, opts.sessionSecret)
      : null,
    tokenEndpointAuthMethod: session.tokenEndpointAuthMethod,
    resource: session.resource,
    expiresAt,
    hasRefreshToken: Boolean(tokenData.refresh_token),
    tokenHint: maskToken(tokenData.access_token),
    accountLabel: null,
    toolCount: probe.ok ? probe.toolCount : null,
    connectedAt: new Date().toISOString(),
    lastError: probe.ok ? null : probe.error ?? null,
  };

  const map = loadConnectionsMap(opts.db);
  map[session.name] = stored;
  saveConnectionsMap(opts.db, map);

  return {
    connection: toPublicInfo(stored),
    authRequestId: session.authRequestId ?? null,
  };
}

export async function completeDirectMcpOAuthFromCallbackUrl(opts: {
  db: TaktDb;
  sessionSecret: string;
  callbackUrl: string;
  fallbackState?: string;
}): Promise<{
  connection: McpConnectionInfo;
  authRequestId: string | null;
}> {
  let parsed: URL;
  try {
    parsed = new URL(opts.callbackUrl.trim());
  } catch {
    throw new Error('Invalid callback URL. Paste the full URL from your browser address bar.');
  }
  const errorParam = parsed.searchParams.get('error');
  if (errorParam) {
    throw new Error(parsed.searchParams.get('error_description') || errorParam);
  }
  const code = parsed.searchParams.get('code')?.trim() ?? '';
  const state = parsed.searchParams.get('state')?.trim() || opts.fallbackState?.trim() || '';
  if (!code || !state) {
    throw new Error('Callback URL must include both code and state query parameters.');
  }
  return completeDirectMcpOAuth({
    db: opts.db,
    sessionSecret: opts.sessionSecret,
    code,
    state,
  });
}

export async function connectDirectMcpWithCredentials(opts: {
  db: TaktDb;
  sessionSecret: string;
  name: string;
  serverUrl: string;
  authMethod: 'bearer' | 'headers' | 'none';
  token?: string;
  headerName?: string;
  headers?: Record<string, string>;
  scope?: SecretScope;
  botId?: string | null;
  skipProbe?: boolean;
}): Promise<McpConnectionInfo> {
  const name = sanitizeMcpName(opts.name);
  const serverUrl = assertValidHttpUrl(opts.serverUrl);
  const scope: SecretScope = opts.scope === 'bots' && opts.botId ? 'bots' : 'all';

  let resolvedHeaders: Record<string, string> = {};
  let tokenHint: string | null = null;
  let headerName: string | null = null;

  if (opts.authMethod === 'bearer') {
    const cleanToken = opts.token?.trim() ?? '';
    if (!cleanToken) {
      throw new Error('API key / Bearer token is required');
    }
    const targetHeader = opts.headerName?.trim() || 'Authorization';
    headerName = targetHeader;
    if (targetHeader.toLowerCase() === 'authorization') {
      resolvedHeaders[targetHeader] = /^bearer\s+/i.test(cleanToken)
        ? cleanToken
        : `Bearer ${cleanToken}`;
    } else {
      resolvedHeaders[targetHeader] = cleanToken;
    }
    tokenHint = maskToken(cleanToken);
  } else if (opts.authMethod === 'headers') {
    const cleanHeaders: Record<string, string> = {};
    for (const [k, v] of Object.entries(opts.headers ?? {})) {
      const key = k.trim();
      const val = v.trim();
      if (key && val) cleanHeaders[key] = val;
    }
    if (Object.keys(cleanHeaders).length === 0) {
      throw new Error('At least one HTTP header is required');
    }
    resolvedHeaders = cleanHeaders;
    const firstVal = Object.values(cleanHeaders)[0] ?? '';
    tokenHint = firstVal ? maskToken(firstVal) : null;
  }

  let toolCount: number | null = null;
  let lastError: string | null = null;
  if (!opts.skipProbe) {
    const probe = await probeHttpMcpServer(serverUrl, resolvedHeaders);
    if (probe.ok) {
      toolCount = probe.toolCount;
    } else {
      lastError = probe.error ?? 'Connection probe failed';
    }
  }

  const stored: StoredMcpConnection = {
    name,
    serverUrl,
    authMethod: opts.authMethod,
    scope,
    botId: scope === 'bots' ? opts.botId ?? null : null,
    headerName,
    credentialsBox:
      opts.authMethod === 'none'
        ? null
        : encryptJson(
            {
              token: opts.token?.trim() || undefined,
              headers: resolvedHeaders,
            } satisfies DecryptedMcpCredentials,
            opts.sessionSecret
          ),
    expiresAt: null,
    hasRefreshToken: false,
    tokenHint,
    accountLabel: null,
    toolCount,
    connectedAt: new Date().toISOString(),
    lastError,
  };

  const map = loadConnectionsMap(opts.db);
  map[name] = stored;
  saveConnectionsMap(opts.db, map);

  return toPublicInfo(stored);
}

export async function resolveMcpRuntimeHeaders(
  db: TaktDb,
  sessionSecret: string,
  name: string
): Promise<Record<string, string> | null> {
  const map = loadConnectionsMap(db);
  const key = name.trim().toLowerCase();
  const entry =
    map[key] ?? Object.values(map).find((item) => item.name.toLowerCase() === key);
  if (!entry) return null;

  if (entry.authMethod === 'none') {
    return {};
  }

  const creds = decryptJson<DecryptedMcpCredentials>(entry.credentialsBox, sessionSecret);
  if (!creds) return null;

  if (entry.authMethod === 'oauth') {
    let accessToken = creds.accessToken;
    const refreshToken = creds.refreshToken;
    const expiresMs = entry.expiresAt ? Date.parse(entry.expiresAt) : NaN;
    const needsRefresh =
      Number.isFinite(expiresMs) && Date.now() >= expiresMs - TOKEN_REFRESH_MARGIN_MS;

    if (needsRefresh && refreshToken && entry.tokenEndpoint && entry.clientId) {
      try {
        const clientSecretData = decryptJson<{ secret?: string }>(
          entry.clientSecretBox,
          sessionSecret
        );
        const refreshed = await exchangeTokenEndpoint({
          tokenEndpoint: entry.tokenEndpoint,
          params: {
            grant_type: 'refresh_token',
            refresh_token: refreshToken,
            ...(entry.resource ? { resource: entry.resource } : {}),
          },
          clientId: entry.clientId,
          clientSecret: clientSecretData?.secret,
          tokenEndpointAuthMethod: entry.tokenEndpointAuthMethod || 'none',
        });
        accessToken = refreshed.access_token;
        const nextExpiresAt =
          typeof refreshed.expires_in === 'number' && refreshed.expires_in > 0
            ? new Date(Date.now() + refreshed.expires_in * 1000).toISOString()
            : entry.expiresAt ?? null;
        map[entry.name] = {
          ...entry,
          credentialsBox: encryptJson(
            {
              accessToken: refreshed.access_token,
              refreshToken: refreshed.refresh_token || refreshToken,
            } satisfies DecryptedMcpCredentials,
            sessionSecret
          ),
          expiresAt: nextExpiresAt,
          hasRefreshToken: Boolean(refreshed.refresh_token || refreshToken),
          tokenHint: maskToken(refreshed.access_token),
          lastError: null,
        };
        saveConnectionsMap(db, map);
      } catch (err) {
        map[entry.name] = {
          ...entry,
          lastError: err instanceof Error ? err.message : 'OAuth token refresh failed',
        };
        saveConnectionsMap(db, map);
      }
    }

    if (!accessToken) return null;
    return { Authorization: `Bearer ${accessToken}` };
  }

  if (creds.headers && Object.keys(creds.headers).length > 0) {
    return { ...creds.headers };
  }
  if (creds.token) {
    const header = entry.headerName || 'Authorization';
    return {
      [header]:
        header.toLowerCase() === 'authorization' && !/^bearer\s+/i.test(creds.token)
          ? `Bearer ${creds.token}`
          : creds.token,
    };
  }
  return {};
}

export async function testDirectMcpConnection(opts: {
  db: TaktDb;
  sessionSecret: string;
  name: string;
}): Promise<{ ok: boolean; toolCount: number | null; error?: string; connection: McpConnectionInfo | null }> {
  const map = loadConnectionsMap(opts.db);
  const key = opts.name.trim().toLowerCase();
  const entry =
    map[key] ?? Object.values(map).find((item) => item.name.toLowerCase() === key);
  if (!entry) {
    return { ok: false, toolCount: null, error: 'MCP connection not found', connection: null };
  }

  const headers = (await resolveMcpRuntimeHeaders(opts.db, opts.sessionSecret, entry.name)) ?? {};
  const probe = await probeHttpMcpServer(entry.serverUrl, headers);

  const updated: StoredMcpConnection = {
    ...entry,
    toolCount: probe.ok ? probe.toolCount : entry.toolCount,
    lastError: probe.ok ? null : probe.error ?? 'Connection probe failed',
  };
  map[entry.name] = updated;
  saveConnectionsMap(opts.db, map);

  return {
    ok: probe.ok,
    toolCount: probe.toolCount,
    error: probe.error,
    connection: toPublicInfo(updated),
  };
}

export function disconnectDirectMcpConnection(db: TaktDb, name: string): boolean {
  const map = loadConnectionsMap(db);
  const key = name.trim().toLowerCase();
  const targetKey = Object.keys(map).find((k) => k.toLowerCase() === key);
  if (!targetKey) return false;
  delete map[targetKey];
  saveConnectionsMap(db, map);
  return true;
}
