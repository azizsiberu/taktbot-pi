import crypto from 'node:crypto';
import { and, eq } from 'drizzle-orm';
import type {
  ComposioCatalogResponse,
  ComposioStatusResponse,
  ComposioToolkitItem,
} from '@takt/shared';
import type { TaktDb } from '../db/index.js';
import { appMeta, bots, composioBotToolkits } from '../db/schema.js';

const COMPOSIO_API_BASE = 'https://backend.composio.dev/api/v3.1';
const COMPOSIO_META_KEY = 'composio_config';

const DEFAULT_USER_ID = 'takt-owner';


export function normalizeComposioCategory(raw?: string | null, slug?: string): string {
  const s = (slug ?? '').trim().toLowerCase();
  if (['instagram', 'tiktok', 'youtube', 'threads', 'twitter', 'linkedin', 'facebook', 'pinterest', 'reddit', 'bluesky'].includes(s)) {
    return 'Social media';
  }
  if (['figma', 'canva', 'dribbble', 'cloudinary', 'elevenlabs', 'loom', 'mux'].includes(s)) {
    return 'Design & media';
  }
  if (['github', 'gitlab', 'supabase', 'sentry', 'vercel', 'linear', 'datadog', 'neon', 'docker'].includes(s)) {
    return 'Developer tools';
  }
  if (['slack', 'discord', 'telegram', 'whatsapp', 'zoom', 'intercom', 'zendesk'].includes(s)) {
    return 'Communication';
  }

  const c = (raw ?? '').trim().toLowerCase();
  if (!c) return 'Productivity';
  if (c.includes('social')) return 'Social media';
  if (c.includes('design') || c.includes('image') || c.includes('video') || c.includes('audio') || c.includes('media')) {
    return 'Design & media';
  }
  if (c.includes('develop') || c.includes('database') || c.includes('code') || c.includes('git') || c.includes('devops') || c.includes('scraping') || c.includes('browser')) {
    return 'Developer tools';
  }
  if (c.includes('chat') || c.includes('communicat') || c.includes('email') || c.includes('messag')) {
    return 'Communication';
  }
  if (c.includes('crm') || c.includes('sales') || c.includes('market') || c.includes('payment') || c.includes('ecommerce') || c.includes('finance') || c.includes('business') || c.includes('signature')) {
    return 'CRM & business';
  }
  if (c.includes('ai') || c.includes('artificial') || c.includes('analytics') || c.includes('search') || c.includes('research') || c.includes('data')) {
    return 'AI & data';
  }
  return 'Productivity';
}

const CURATED_TOOLKITS: Array<{
  slug: string;
  name: string;
  description: string;
  category: string;
}> = [
  {
    slug: 'figma',
    name: 'Figma',
    description: 'Read designs, frames, styles, and assets from Figma files',
    category: 'Design & media',
  },
  {
    slug: 'instagram',
    name: 'Instagram',
    description: 'Publish posts & Reels, read insights, and manage comments',
    category: 'Social media',
  },
  {
    slug: 'tiktok',
    name: 'TikTok',
    description: 'Upload and publish videos, check status, and view stats',
    category: 'Social media',
  },
  {
    slug: 'github',
    name: 'GitHub',
    description: 'Manage repositories, issues, pull requests, and Actions',
    category: 'Developer tools',
  },
  {
    slug: 'slack',
    name: 'Slack',
    description: 'Send messages, read channels, and search threads',
    category: 'Communication',
  },
  {
    slug: 'youtube',
    name: 'YouTube',
    description: 'Manage videos, playlists, comments, and channel analytics',
    category: 'Social media',
  },
  {
    slug: 'threads',
    name: 'Threads',
    description: 'Publish posts, monitor discussions, and manage replies',
    category: 'Social media',
  },
  {
    slug: 'twitter',
    name: 'X (Twitter)',
    description: 'Post updates, read timelines, search tweets, and manage DMs',
    category: 'Social media',
  },
  {
    slug: 'linkedin',
    name: 'LinkedIn',
    description: 'Draft and publish posts and track profile activity',
    category: 'Social media',
  },
  {
    slug: 'supabase',
    name: 'Supabase',
    description: 'Inspect databases, run queries, and manage projects',
    category: 'Developer tools',
  },
  {
    slug: 'sentry',
    name: 'Sentry',
    description: 'Inspect production errors, stack traces, and issues',
    category: 'Developer tools',
  },
  {
    slug: 'linear',
    name: 'Linear',
    description: 'Create and update issues, cycles, and projects',
    category: 'Developer tools',
  },
  {
    slug: 'discord',
    name: 'Discord',
    description: 'Send messages, read channels, and manage servers',
    category: 'Communication',
  },
  {
    slug: 'jira',
    name: 'Jira',
    description: 'Track tickets, sprints, boards, and issue workflows',
    category: 'Productivity',
  },
  {
    slug: 'trello',
    name: 'Trello',
    description: 'Manage boards, lists, cards, checklists, and labels',
    category: 'Productivity',
  },
  {
    slug: 'airtable',
    name: 'Airtable',
    description: 'Query, create, and update bases, tables, and records',
    category: 'Productivity',
  },
  {
    slug: 'asana',
    name: 'Asana',
    description: 'Organize projects, tasks, sections, and deliverables',
    category: 'Productivity',
  },
  {
    slug: 'hubspot',
    name: 'HubSpot',
    description: 'Manage CRM contacts, companies, deals, and pipelines',
    category: 'CRM & business',
  },
  {
    slug: 'stripe',
    name: 'Stripe',
    description: 'Check customers, invoices, subscriptions, and payments',
    category: 'CRM & business',
  },
];

interface StoredComposioConfig {
  apiKeyEnc: string;
  apiKeyIv: string;
  apiKeyHint: string;
  userId: string;
  sessionIdEnc?: string | null;
  sessionIdIv?: string | null;
  mcpUrlEnc?: string | null;
  mcpUrlIv?: string | null;
  mcpHeadersEnc?: string | null;
  mcpHeadersIv?: string | null;
  sessionId?: string | null;
  mcpUrl?: string | null;
  connectedAt: string;
  lastError?: string | null;
}

function deriveKey(sessionSecret: string): Buffer {
  return crypto.createHash('sha256').update(`takt:composio:${sessionSecret}`).digest();
}

function encryptText(plain: string, sessionSecret: string): { enc: string; iv: string } {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', deriveKey(sessionSecret), iv);
  const encrypted = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return {
    enc: Buffer.concat([encrypted, tag]).toString('base64'),
    iv: iv.toString('base64'),
  };
}

function decryptText(encB64: string, ivB64: string, sessionSecret: string): string {
  const raw = Buffer.from(encB64, 'base64');
  const iv = Buffer.from(ivB64, 'base64');
  const ciphertext = raw.subarray(0, raw.length - 16);
  const tag = raw.subarray(raw.length - 16);
  const decipher = crypto.createDecipheriv('aes-256-gcm', deriveKey(sessionSecret), iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8');
}

function maskApiKey(key: string): string {
  const clean = key.trim();
  if (clean.length <= 8) return '••••••••';
  return `${clean.slice(0, 4)}…${clean.slice(-4)}`;
}

function loadStoredConfig(db: TaktDb): StoredComposioConfig | null {
  const row = db.select().from(appMeta).where(eq(appMeta.key, COMPOSIO_META_KEY)).get();
  if (!row?.value) return null;
  try {
    return JSON.parse(row.value) as StoredComposioConfig;
  } catch {
    return null;
  }
}

function loadAndMigrateStoredConfig(db: TaktDb, sessionSecret: string): StoredComposioConfig | null {
  const cfg = loadStoredConfig(db);
  if (!cfg) return null;
  if (cfg.sessionId || cfg.mcpUrl) {
    const sessionIdBox = cfg.sessionId && !cfg.sessionIdEnc
      ? encryptText(cfg.sessionId, sessionSecret)
      : null;
    const mcpUrlBox = cfg.mcpUrl && !cfg.mcpUrlEnc
      ? encryptText(cfg.mcpUrl, sessionSecret)
      : null;
    const migrated = {
      ...cfg,
      ...(sessionIdBox ? { sessionIdEnc: sessionIdBox.enc, sessionIdIv: sessionIdBox.iv } : {}),
      ...(mcpUrlBox ? { mcpUrlEnc: mcpUrlBox.enc, mcpUrlIv: mcpUrlBox.iv } : {}),
    };
    saveStoredConfig(db, migrated);
    return migrated;
  }
  return cfg;
}

function saveStoredConfig(db: TaktDb, cfg: StoredComposioConfig): void {
  const { sessionId: _legacySessionId, mcpUrl: _legacyMcpUrl, ...safeConfig } = cfg;
  db.insert(appMeta)
    .values({ key: COMPOSIO_META_KEY, value: JSON.stringify(safeConfig) })
    .onConflictDoUpdate({
      target: appMeta.key,
      set: { value: JSON.stringify(safeConfig) },
    })
    .run();
}

function optsAuthorizedBotIds(db: TaktDb, toolkitSlug: string): string[] {
  return db
    .select({ botId: composioBotToolkits.botId })
    .from(composioBotToolkits)
    .where(eq(composioBotToolkits.toolkitSlug, toolkitSlug))
    .all()
    .map((row) => row.botId);
}

function readStoredValue(
  enc: string | null | undefined,
  iv: string | null | undefined,
  legacyValue: string | null | undefined,
  sessionSecret: string
): string | null {
  if (enc && iv) return decryptText(enc, iv, sessionSecret);
  return legacyValue ?? null;
}

export interface ComposioRuntimeConnection {
  url: string;
  headers: Record<string, string>;
  toolkitSlugs: string[];
}

export async function getComposioRuntimeConnection(opts: {
  db: TaktDb;
  sessionSecret: string;
  botId: string;
}): Promise<ComposioRuntimeConnection | null> {
  const toolkitSlugs = opts.db
    .select({ toolkitSlug: composioBotToolkits.toolkitSlug })
    .from(composioBotToolkits)
    .where(eq(composioBotToolkits.botId, opts.botId))
    .all()
    .map((row) => row.toolkitSlug);
  if (toolkitSlugs.length === 0) return null;

  const cfg = loadAndMigrateStoredConfig(opts.db, opts.sessionSecret);
  if (!cfg) return null;
  const apiKey = decryptText(cfg.apiKeyEnc, cfg.apiKeyIv, opts.sessionSecret);
  const connectedMap = await fetchConnectedAccountsMap(apiKey, cfg.userId || DEFAULT_USER_ID);
  const activeToolkitSlugs = toolkitSlugs.filter((slug) => connectedMap.has(slug));
  if (activeToolkitSlugs.length === 0) return null;

  const session = await createComposioSession(apiKey, cfg.userId || DEFAULT_USER_ID, activeToolkitSlugs);
  return { url: session.mcpUrl, headers: session.mcpHeaders, toolkitSlugs: activeToolkitSlugs };
}

export async function refreshComposioRuntimeConnection(opts: {
  db: TaktDb;
  sessionSecret: string;
  botId: string;
}): Promise<ComposioRuntimeConnection | null> {
  const cfg = loadAndMigrateStoredConfig(opts.db, opts.sessionSecret);
  if (!cfg) return null;
  const toolkitSlugs = opts.db
    .select({ toolkitSlug: composioBotToolkits.toolkitSlug })
    .from(composioBotToolkits)
    .where(eq(composioBotToolkits.botId, opts.botId))
    .all()
    .map((row) => row.toolkitSlug);
  if (toolkitSlugs.length === 0) return null;

  const apiKey = decryptText(cfg.apiKeyEnc, cfg.apiKeyIv, opts.sessionSecret);
  const connectedMap = await fetchConnectedAccountsMap(apiKey, cfg.userId || DEFAULT_USER_ID);
  const activeToolkitSlugs = toolkitSlugs.filter((slug) => connectedMap.has(slug));
  if (activeToolkitSlugs.length === 0) return null;

  const refreshed = await createComposioSession(apiKey, cfg.userId || DEFAULT_USER_ID, activeToolkitSlugs);
  return { url: refreshed.mcpUrl, headers: refreshed.mcpHeaders, toolkitSlugs: activeToolkitSlugs };
}

export function isComposioToolForToolkit(toolName: string, toolkitSlug: string): boolean {
  const normalizedName = toolName.trim().toLowerCase().replace(/[^a-z0-9]+/g, '_');
  const normalizedSlug = toolkitSlug.trim().toLowerCase().replace(/[^a-z0-9]+/g, '_');
  return Boolean(normalizedName && normalizedSlug && normalizedName.startsWith(`${normalizedSlug}_`));
}

export function isComposioToolkitAuthorized(db: TaktDb, botId: string, toolkitSlug: string): boolean {
  return Boolean(db
    .select({ botId: composioBotToolkits.botId })
    .from(composioBotToolkits)
    .where(and(
      eq(composioBotToolkits.botId, botId),
      eq(composioBotToolkits.toolkitSlug, toolkitSlug)
    ))
    .get());
}

export async function setComposioToolkitAccess(opts: {
  db: TaktDb;
  sessionSecret: string;
  botId: string;
  toolkitSlug: string;
  enabled: boolean;
}): Promise<void> {
  const toolkitSlug = opts.toolkitSlug.trim().toLowerCase();
  if (!/^[a-z0-9_-]{1,100}$/.test(toolkitSlug)) throw new Error('Invalid Composio toolkit slug.');
  if (!opts.db.select({ id: bots.id }).from(bots).where(eq(bots.id, opts.botId)).get()) {
    throw new Error('Bot not found.');
  }
  if (opts.enabled) {
    const cfg = loadAndMigrateStoredConfig(opts.db, opts.sessionSecret);
    if (!cfg) throw new Error('Connect Composio before granting toolkit access.');
    const apiKey = decryptText(cfg.apiKeyEnc, cfg.apiKeyIv, opts.sessionSecret);
    const connected = await fetchConnectedAccountsMap(apiKey, cfg.userId || DEFAULT_USER_ID);
    if (!connected.has(toolkitSlug)) throw new Error('Connect this toolkit in Composio before granting bot access.');
    opts.db.insert(composioBotToolkits).values({
      botId: opts.botId,
      toolkitSlug,
      createdAt: new Date().toISOString(),
    }).onConflictDoNothing().run();
  } else {
    opts.db.delete(composioBotToolkits).where(and(
      eq(composioBotToolkits.botId, opts.botId),
      eq(composioBotToolkits.toolkitSlug, toolkitSlug)
    )).run();
  }
}

async function composioFetch<T>(
  apiKey: string,
  pathname: string,
  init: RequestInit = {}
): Promise<T> {
  const res = await fetch(`${COMPOSIO_API_BASE}${pathname}`, {
    ...init,
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json',
      'x-api-key': apiKey,
      ...(init.headers ?? {}),
    },
    signal: AbortSignal.timeout(20_000),
  });

  const text = await res.text();
  let parsed: unknown = null;
  try {
    parsed = text ? JSON.parse(text) : {};
  } catch {
    parsed = { message: text };
  }

  if (!res.ok) {
    throw new Error(`Composio API request failed (${res.status}).`);
  }
  return parsed as T;
}

async function createComposioSession(
  apiKey: string,
  userId: string,
  toolkitSlugs?: string[]
): Promise<{ sessionId: string; mcpUrl: string; mcpHeaders: Record<string, string> }> {
  const raw = await composioFetch<Record<string, unknown>>(apiKey, '/tool_router/session', {
    method: 'POST',
    body: JSON.stringify({
      user_id: userId,
      ...(toolkitSlugs ? {
        toolkits: { enable: toolkitSlugs },
        manage_connections: { enable: false },
        workbench: { enable: false },
        proxy_execute: { enable: false },
        search: { enable: true },
        execute: { enable_multi_execute: true },
      } : {}),
    }),
  });

  const sessionId = String(raw.session_id ?? raw.id ?? '').trim();
  const mcpObj = (raw.mcp ?? {}) as { url?: string; headers?: Record<string, string> };
  const mcpUrl = String(mcpObj.url ?? raw.mcp_url ?? 'https://connect.composio.dev/mcp').trim();
  let parsedMcpUrl: URL;
  try {
    parsedMcpUrl = new URL(mcpUrl);
  } catch {
    throw new Error('Composio returned an invalid MCP endpoint.');
  }
  if (parsedMcpUrl.protocol !== 'https:' || parsedMcpUrl.username || parsedMcpUrl.password) {
    throw new Error('Composio returned an insecure MCP endpoint.');
  }
  const mcpHeaders: Record<string, string> = {
    ...(mcpObj.headers && typeof mcpObj.headers === 'object' ? mcpObj.headers : {}),
  };
  if (!mcpHeaders['x-api-key'] && !mcpHeaders.Authorization) {
    mcpHeaders['x-api-key'] = apiKey;
  }

  if (!sessionId) {
    throw new Error('Composio did not return a session ID. Check that the API key has session management access.');
  }
  return { sessionId, mcpUrl, mcpHeaders };
}

async function fetchConnectedAccountsMap(
  apiKey: string,
  userId: string
): Promise<Map<string, string>> {
  const connected = new Map<string, string>();
  const data = await composioFetch<{
    items?: Array<{
      id?: string;
      status?: string;
      toolkit?: { slug?: string } | string;
      appUniqueId?: string;
      appName?: string;
    }>;
  }>(apiKey, `/connected_accounts?user_ids=${encodeURIComponent(userId)}&limit=100`);

  for (const item of data.items ?? []) {
    const status = String(item.status ?? '').toUpperCase();
    if (status && status !== 'ACTIVE' && status !== 'CONNECTED') continue;
    const slug =
      typeof item.toolkit === 'string'
        ? item.toolkit
        : item.toolkit?.slug ?? item.appName ?? item.appUniqueId ?? '';
    const norm = slug.trim().toLowerCase();
    if (norm && item.id) {
      connected.set(norm, item.id);
    }
  }
  return connected;
}

export async function connectComposioApiKey(opts: {
  db: TaktDb;
  sessionSecret: string;
  apiKey: string;
}): Promise<ComposioStatusResponse> {
  const cleanKey = opts.apiKey.trim();
  if (!cleanKey || cleanKey.length < 8) {
    throw new Error('The Composio API key is invalid.');
  }

  const userId = DEFAULT_USER_ID;
  const session = await createComposioSession(cleanKey, userId);


  const apiKeyBox = encryptText(cleanKey, opts.sessionSecret);
  const headersBox = encryptText(JSON.stringify(session.mcpHeaders), opts.sessionSecret);
  const connectedAt = new Date().toISOString();

  const sessionIdBox = encryptText(session.sessionId, opts.sessionSecret);
  const mcpUrlBox = encryptText(session.mcpUrl, opts.sessionSecret);
  saveStoredConfig(opts.db, {
    apiKeyEnc: apiKeyBox.enc,
    apiKeyIv: apiKeyBox.iv,
    apiKeyHint: maskApiKey(cleanKey),
    userId,
    sessionIdEnc: sessionIdBox.enc,
    sessionIdIv: sessionIdBox.iv,
    mcpUrlEnc: mcpUrlBox.enc,
    mcpUrlIv: mcpUrlBox.iv,
    mcpHeadersEnc: headersBox.enc,
    mcpHeadersIv: headersBox.iv,
    connectedAt,
    lastError: null,
  });

  let connectedCount = 0;
  let lastError: string | null = null;
  try {
    connectedCount = (await fetchConnectedAccountsMap(cleanKey, userId)).size;
  } catch {
    lastError = 'Composio connected accounts could not be refreshed. Check the API key and try again.';
  }
  return {
    configured: true,
    apiKeyHint: maskApiKey(cleanKey),
    connectedCount,
    connectedAt,
    lastError,
  };
}

export async function getComposioStatus(
  db: TaktDb,
  sessionSecret: string
): Promise<ComposioStatusResponse> {
  const cfg = loadAndMigrateStoredConfig(db, sessionSecret);
  if (!cfg) {
    return {
      configured: false,
      apiKeyHint: null,
      connectedCount: 0,
      connectedAt: null,
      lastError: null,
    };
  }

  let connectedCount = 0;
  let lastError = cfg.lastError ?? null;
  try {
    const apiKey = decryptText(cfg.apiKeyEnc, cfg.apiKeyIv, sessionSecret);
    const map = await fetchConnectedAccountsMap(apiKey, cfg.userId || DEFAULT_USER_ID);
    connectedCount = map.size;
    lastError = null;
  } catch {
    lastError = 'Composio status is temporarily unavailable. Check the API key and connection.';
  }

  return {
    configured: true,
    apiKeyHint: cfg.apiKeyHint,
    connectedCount,
    connectedAt: cfg.connectedAt,
    lastError,
  };
}

export async function getComposioCatalog(
  db: TaktDb,
  sessionSecret: string,
  searchQuery?: string
): Promise<ComposioCatalogResponse> {
  const cfg = loadAndMigrateStoredConfig(db, sessionSecret);
  if (!cfg) {
    return {
      status: {
        configured: false,
        apiKeyHint: null,
        connectedCount: 0,
        connectedAt: null,
        lastError: null,
      },
      toolkits: [],
    };
  }

  const apiKey = decryptText(cfg.apiKeyEnc, cfg.apiKeyIv, sessionSecret);
  const userId = cfg.userId || DEFAULT_USER_ID;
  let connectedMap = new Map<string, string>();
  let accountStatusError: string | null = null;
  try {
    connectedMap = await fetchConnectedAccountsMap(apiKey, userId);
  } catch {
    accountStatusError = 'Composio account status is temporarily unavailable. Use Refresh to try again.';
  }

  const bySlug = new Map<string, ComposioToolkitItem>();

  // Seed curated popular toolkits first; live Composio results are merged below.
  for (const item of CURATED_TOOLKITS) {
    const connectedAccountId = connectedMap.get(item.slug) ?? null;
    const authorizedBotIds = optsAuthorizedBotIds(db, item.slug);
    bySlug.set(item.slug, {
      slug: item.slug,
      name: item.name,
      description: item.description,
      logo: null,
      category: item.category,
      connected: Boolean(connectedAccountId),
      connectedAccountId,
      authorizedBotIds,
    });
  }

  // Load every page of the live toolkit catalog, retaining curated entries as a fallback.
  try {
    type LiveToolkit = {
      slug?: string;
      name?: string;
      meta?: { description?: string; logo?: string; categories?: Array<{ name?: string }> };
      description?: string;
      logo?: string;
    };
    let cursor: string | null = null;
    for (let page = 0; page < 20; page += 1) {
      const query = new URLSearchParams({ limit: '1000' });
      if (searchQuery?.trim()) query.set('search', searchQuery.trim());
      if (cursor) query.set('cursor', cursor);
      const live = await composioFetch<{ items?: LiveToolkit[]; next_cursor?: string | null }>(
        apiKey,
        `/toolkits?${query.toString()}`
      );

      for (const tk of live.items ?? []) {
        const slug = String(tk.slug ?? '').trim().toLowerCase();
        if (!slug) continue;
        const connectedAccountId = connectedMap.get(slug) ?? null;
        const existing = bySlug.get(slug);
        bySlug.set(slug, {
          slug,
          name: tk.name?.trim() || existing?.name || slug,
          description:
            tk.meta?.description?.trim() ||
            tk.description?.trim() ||
            existing?.description ||
            `Connect ${tk.name || slug} via Composio MCP.`,
          logo: tk.meta?.logo ?? tk.logo ?? existing?.logo ?? null,
          category: existing?.category ?? normalizeComposioCategory(tk.meta?.categories?.[0]?.name, slug),
          connected: Boolean(connectedAccountId),
          connectedAccountId,
          authorizedBotIds: optsAuthorizedBotIds(db, slug),
        });
      }
      cursor = live.next_cursor?.trim() || null;
      if (!cursor) break;
    }
  } catch {
    accountStatusError ??= 'The full Composio catalog is temporarily unavailable. Use Refresh to try again.';
  }

  let toolkits = Array.from(bySlug.values());
  const q = searchQuery?.trim().toLowerCase();
  if (q) {
    toolkits = toolkits.filter(
      (t) =>
        t.slug.toLowerCase().includes(q) ||
        t.name.toLowerCase().includes(q) ||
        t.description.toLowerCase().includes(q) ||
        (t.category ?? '').toLowerCase().includes(q)
    );
  }

  // Sort: connected first, then curated order / alphabetical
  const curatedOrder = new Map(CURATED_TOOLKITS.map((c, idx) => [c.slug, idx]));
  toolkits.sort((a, b) => {
    if (a.connected !== b.connected) return a.connected ? -1 : 1;
    const rankA = curatedOrder.has(a.slug) ? curatedOrder.get(a.slug)! : 999;
    const rankB = curatedOrder.has(b.slug) ? curatedOrder.get(b.slug)! : 999;
    if (rankA !== rankB) return rankA - rankB;
    return a.name.localeCompare(b.name);
  });

  return {
    status: {
      configured: true,
      apiKeyHint: cfg.apiKeyHint,
      connectedCount: connectedMap.size,
      connectedAt: cfg.connectedAt,
      lastError: accountStatusError ?? cfg.lastError ?? null,
    },
    toolkits,
  };
}

export async function createComposioConnectLink(opts: {
  db: TaktDb;
  sessionSecret: string;
  toolkit: string;
  callbackUrl?: string;
}): Promise<{ redirectUrl: string; toolkit: string }> {
  const slug = opts.toolkit.trim().toLowerCase();
  if (!slug) throw new Error('A toolkit slug is required.');

  const cfg = loadAndMigrateStoredConfig(opts.db, opts.sessionSecret);
  if (!cfg) {
    throw new Error('Connect a Composio API key before authorizing a toolkit.');
  }

  const apiKey = decryptText(cfg.apiKeyEnc, cfg.apiKeyIv, opts.sessionSecret);
  const userId = cfg.userId || DEFAULT_USER_ID;
  let sessionId = readStoredValue(cfg.sessionIdEnc, cfg.sessionIdIv, cfg.sessionId, opts.sessionSecret);

  const requestLink = async (sid: string) => {
    const body: Record<string, unknown> = { toolkit: slug };
    if (opts.callbackUrl?.trim()) {
      body.callback_url = opts.callbackUrl.trim();
    }
    const res = await composioFetch<{ redirect_url?: string; url?: string; link?: string }>(
      apiKey,
      `/tool_router/session/${encodeURIComponent(sid)}/link`,
      {
        method: 'POST',
        body: JSON.stringify(body),
      }
    );
    const redirectUrl = String(res.redirect_url ?? res.url ?? res.link ?? '').trim();
    let parsedRedirectUrl: URL;
    try {
      parsedRedirectUrl = new URL(redirectUrl);
    } catch {
      throw new Error('Composio did not return a valid OAuth link for this toolkit.');
    }
    if (parsedRedirectUrl.protocol !== 'https:' || parsedRedirectUrl.username || parsedRedirectUrl.password) {
      throw new Error('Composio returned an insecure OAuth link.');
    }
    return redirectUrl;
  };

  try {
    if (!sessionId) {
      const created = await createComposioSession(apiKey, userId);
      sessionId = created.sessionId;
      const sessionIdBox = encryptText(sessionId, opts.sessionSecret);
      const mcpUrlBox = encryptText(created.mcpUrl, opts.sessionSecret);
      const headersBox = encryptText(JSON.stringify(created.mcpHeaders), opts.sessionSecret);
      saveStoredConfig(opts.db, {
        ...cfg,
        sessionIdEnc: sessionIdBox.enc,
        sessionIdIv: sessionIdBox.iv,
        mcpUrlEnc: mcpUrlBox.enc,
        mcpUrlIv: mcpUrlBox.iv,
        mcpHeadersEnc: headersBox.enc,
        mcpHeadersIv: headersBox.iv,
      });
    }
    const redirectUrl = await requestLink(sessionId);
    return { redirectUrl, toolkit: slug };
  } catch {
    // Session might have expired - refresh session once and retry
    const recreated = await createComposioSession(apiKey, userId);
    const headersBox = encryptText(JSON.stringify(recreated.mcpHeaders), opts.sessionSecret);
    const sessionIdBox = encryptText(recreated.sessionId, opts.sessionSecret);
    const mcpUrlBox = encryptText(recreated.mcpUrl, opts.sessionSecret);
    saveStoredConfig(opts.db, {
      ...cfg,
      sessionIdEnc: sessionIdBox.enc,
      sessionIdIv: sessionIdBox.iv,
      mcpUrlEnc: mcpUrlBox.enc,
      mcpUrlIv: mcpUrlBox.iv,
      mcpHeadersEnc: headersBox.enc,
      mcpHeadersIv: headersBox.iv,
    });

    const redirectUrl = await requestLink(recreated.sessionId);
    return { redirectUrl, toolkit: slug };
  }
}

export async function disconnectComposioToolkit(opts: {
  db: TaktDb;
  sessionSecret: string;
  connectedAccountId: string;
}): Promise<{ disconnected: boolean }> {
  const cfg = loadAndMigrateStoredConfig(opts.db, opts.sessionSecret);
  if (!cfg) throw new Error('Composio is not connected.');
  const apiKey = decryptText(cfg.apiKeyEnc, cfg.apiKeyIv, opts.sessionSecret);
  await composioFetch(apiKey, `/connected_accounts/${encodeURIComponent(opts.connectedAccountId)}`, {
    method: 'DELETE',
  });
  return { disconnected: true };
}

export async function disconnectComposio(opts: {
  db: TaktDb;
}): Promise<{ disconnected: boolean }> {
  opts.db.delete(appMeta).where(eq(appMeta.key, COMPOSIO_META_KEY)).run();
  opts.db.delete(composioBotToolkits).run();
  return { disconnected: true };
}
