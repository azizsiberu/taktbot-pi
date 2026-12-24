import type { QuotaBucket } from '@takt/shared';

export interface ProviderQuotaSnapshot {
  accountUsageAvailable: boolean;
  quotas: QuotaBucket[];
  remainingCredits: number | null;
}

export interface StoredOAuthQuotaCredential {
  providerId: string;
  access: string;
  refresh?: string;
  accountId?: string;
  enterpriseUrl?: string;
}

type FetchLike = typeof fetch;

const QUOTA_FETCH_TIMEOUT_MS = 8_000;
const OPENAI_WHAM_USAGE_URL = 'https://chatgpt.com/backend-api/wham/usage';
const ANTHROPIC_OAUTH_USAGE_URL = 'https://api.anthropic.com/api/oauth/usage';
const GITHUB_COPILOT_USAGE_URL = 'https://api.github.com/copilot_internal/user';

function clampPercent(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(100, Math.round(value)));
}

function capitalize(input: string): string {
  const trimmed = input.trim();
  if (!trimmed) return '';
  return trimmed.charAt(0).toUpperCase() + trimmed.slice(1).toLowerCase();
}

function toIsoTimestamp(raw: unknown): string | null {
  if (typeof raw === 'string' && raw.trim()) {
    const parsed = Date.parse(raw);
    return Number.isNaN(parsed) ? null : new Date(parsed).toISOString();
  }
  if (typeof raw === 'number' && Number.isFinite(raw) && raw > 0) {
    // Epoch seconds (< 1e12) vs milliseconds (>= 1e12)
    const ms = raw < 1e12 ? raw * 1000 : raw;
    return new Date(ms).toISOString();
  }
  return null;
}

function formatOpenAiWindowLabel(windowSeconds: unknown, fallback: string): string {
  if (typeof windowSeconds !== 'number' || !Number.isFinite(windowSeconds) || windowSeconds <= 0) {
    return fallback;
  }
  if (windowSeconds === 18_000) return '5h window';
  if (windowSeconds === 604_800) return 'Weekly window';
  if (windowSeconds < 86_400) {
    const hours = Math.max(1, Math.round(windowSeconds / 3600));
    return `${hours}h window`;
  }
  const days = Math.max(1, Math.round(windowSeconds / 86_400));
  return days === 7 ? 'Weekly window' : `${days}d window`;
}

function parseOpenAiWindow(
  raw: unknown,
  family: string,
  fallbackLabel: string,
  nowMs: number,
): QuotaBucket | null {
  if (!raw || typeof raw !== 'object') return null;
  const win = raw as Record<string, unknown>;
  const usedRaw = win.used_percent;
  const usedPercent = typeof usedRaw === 'number' ? usedRaw : Number(usedRaw);
  if (!Number.isFinite(usedPercent)) return null;

  let resetsAt = toIsoTimestamp(win.reset_at);
  if (!resetsAt && typeof win.reset_after_seconds === 'number' && Number.isFinite(win.reset_after_seconds)) {
    resetsAt = new Date(nowMs + Math.max(0, win.reset_after_seconds) * 1000).toISOString();
  }

  return {
    family,
    window: formatOpenAiWindowLabel(win.limit_window_seconds, fallbackLabel),
    remainingPercent: clampPercent(100 - usedPercent),
    resetsAt,
  };
}

export function parseOpenAiWhamUsageResponse(
  providerId: string,
  data: unknown,
  nowMs = Date.now(),
): { quotas: QuotaBucket[]; remainingCredits: number | null } {
  if (!data || typeof data !== 'object') return { quotas: [], remainingCredits: null };
  const payload = data as Record<string, unknown>;
  const baseName = providerId === 'openai-codex' ? 'OpenAI Codex' : 'ChatGPT';
  const plan = typeof payload.plan_type === 'string' && payload.plan_type.trim()
    ? ` (${capitalize(payload.plan_type)})`
    : '';
  const family = `${baseName}${plan}`;

  const quotas: QuotaBucket[] = [];
  const rateLimit = payload.rate_limit as Record<string, unknown> | undefined;
  if (rateLimit && typeof rateLimit === 'object') {
    const primary = parseOpenAiWindow(rateLimit.primary_window, family, '5h window', nowMs);
    if (primary) quotas.push(primary);
    const secondary = parseOpenAiWindow(rateLimit.secondary_window, family, 'Weekly window', nowMs);
    if (secondary && !quotas.some((q) => q.window === secondary.window)) {
      quotas.push(secondary);
    }
  }

  let remainingCredits: number | null = null;
  const credits = payload.credits as Record<string, unknown> | undefined;
  if (credits && typeof credits === 'object' && credits.balance !== undefined && credits.balance !== null) {
    const parsedBalance = typeof credits.balance === 'number' ? credits.balance : Number(credits.balance);
    if (Number.isFinite(parsedBalance)) {
      remainingCredits = parsedBalance;
    }
  }

  return { quotas, remainingCredits };
}

function parseAnthropicWindow(raw: unknown, family: string, windowLabel: string): QuotaBucket | null {
  if (!raw || typeof raw !== 'object') return null;
  const bucket = raw as Record<string, unknown>;
  const utilRaw = bucket.utilization;
  const util = typeof utilRaw === 'number' ? utilRaw : Number(utilRaw);
  if (!Number.isFinite(util)) return null;
  return {
    family,
    window: windowLabel,
    remainingPercent: clampPercent(100 - util),
    resetsAt: toIsoTimestamp(bucket.resets_at),
  };
}

export function parseAnthropicOAuthUsageResponse(data: unknown): QuotaBucket[] {
  if (!data || typeof data !== 'object') return [];
  const payload = data as Record<string, unknown>;
  const quotas: QuotaBucket[] = [];
  const fiveHour = parseAnthropicWindow(payload.five_hour, 'Claude', '5h window');
  if (fiveHour) quotas.push(fiveHour);
  const sevenDay = parseAnthropicWindow(payload.seven_day, 'Claude', 'Weekly window');
  if (sevenDay) quotas.push(sevenDay);
  const sonnet = parseAnthropicWindow(payload.seven_day_sonnet, 'Claude Sonnet', 'Weekly window');
  if (sonnet) quotas.push(sonnet);
  const opus = parseAnthropicWindow(payload.seven_day_opus, 'Claude Opus', 'Weekly window');
  if (opus) quotas.push(opus);
  return quotas;
}

function parseCopilotSnapshot(
  raw: unknown,
  family: string,
  resetsAt: string | null,
): QuotaBucket | null {
  if (!raw || typeof raw !== 'object') return null;
  const snap = raw as Record<string, unknown>;
  if (snap.unlimited === true) return null;

  const entitlement = typeof snap.entitlement === 'number' ? snap.entitlement : Number(snap.entitlement);
  const percentRemaining = typeof snap.percent_remaining === 'number' ? snap.percent_remaining : Number(snap.percent_remaining);
  const remaining = typeof snap.remaining === 'number' ? snap.remaining : Number(snap.remaining);

  if (Number.isFinite(entitlement) && entitlement <= 0) return null;

  let pct: number | null = null;
  if (Number.isFinite(percentRemaining)) {
    pct = clampPercent(percentRemaining);
  } else if (Number.isFinite(entitlement) && entitlement > 0 && Number.isFinite(remaining)) {
    pct = clampPercent((remaining / entitlement) * 100);
  }
  if (pct === null) return null;

  return {
    family,
    window: 'Monthly window',
    remainingPercent: pct,
    resetsAt,
  };
}

export function parseGitHubCopilotUsageResponse(data: unknown): QuotaBucket[] {
  if (!data || typeof data !== 'object') return [];
  const payload = data as Record<string, unknown>;
  const snapshots = payload.quota_snapshots as Record<string, unknown> | undefined;
  if (!snapshots || typeof snapshots !== 'object') return [];

  const resetsAt = toIsoTimestamp(payload.quota_reset_date_utc) ?? toIsoTimestamp(payload.quota_reset_date);
  const quotas: QuotaBucket[] = [];
  const entries: Array<[string, string]> = [
    ['premium_interactions', 'GitHub Copilot (Premium)'],
    ['chat', 'GitHub Copilot (Chat)'],
    ['completions', 'GitHub Copilot (Completions)'],
  ];
  for (const [key, label] of entries) {
    const parsed = parseCopilotSnapshot(snapshots[key], label, resetsAt);
    if (parsed) quotas.push(parsed);
  }
  return quotas;
}

function normalizeEnterpriseApiUrl(enterpriseUrl: string | undefined): string {
  if (!enterpriseUrl || !enterpriseUrl.trim()) return GITHUB_COPILOT_USAGE_URL;
  const cleaned = enterpriseUrl.trim().replace(/^https?:\/\//i, '').replace(/\/.*$/, '');
  if (!cleaned || cleaned.toLowerCase() === 'github.com') return GITHUB_COPILOT_USAGE_URL;
  return `https://api.${cleaned}/copilot_internal/user`;
}

export const SUPPORTED_OAUTH_QUOTA_PROVIDERS = new Set([
  'openai-codex',
  'openai',
  'anthropic',
  'github-copilot',
]);

async function fetchJsonWithTimeout(
  fetchFn: FetchLike,
  url: string,
  headers: Record<string, string>,
): Promise<unknown | null> {
  try {
    const response = await fetchFn(url, {
      method: 'GET',
      headers,
      signal: AbortSignal.timeout(QUOTA_FETCH_TIMEOUT_MS),
    });
    if (!response.ok) return null;
    return await response.json();
  } catch {
    return null;
  }
}

export async function fetchProviderQuotas(
  credentials: StoredOAuthQuotaCredential[],
  options?: { fetchFn?: FetchLike; nowMs?: number },
): Promise<ProviderQuotaSnapshot> {
  const supported = credentials.filter((cred) => SUPPORTED_OAUTH_QUOTA_PROVIDERS.has(cred.providerId));
  if (supported.length === 0) {
    return { accountUsageAvailable: false, quotas: [], remainingCredits: null };
  }

  const fetchFn = options?.fetchFn ?? globalThis.fetch;
  const nowMs = options?.nowMs ?? Date.now();

  const results = await Promise.all(
    supported.map(async (cred): Promise<{ quotas: QuotaBucket[]; remainingCredits: number | null }> => {
      if (cred.providerId === 'openai-codex' || cred.providerId === 'openai') {
        if (!cred.access) return { quotas: [], remainingCredits: null };
        const headers: Record<string, string> = {
          Authorization: `Bearer ${cred.access}`,
          Accept: 'application/json',
          'User-Agent': 'Taktbot/1.0',
        };
        if (cred.accountId) headers['ChatGPT-Account-Id'] = cred.accountId;
        const json = await fetchJsonWithTimeout(fetchFn, OPENAI_WHAM_USAGE_URL, headers);
        return parseOpenAiWhamUsageResponse(cred.providerId, json, nowMs);
      }

      if (cred.providerId === 'anthropic') {
        if (!cred.access) return { quotas: [], remainingCredits: null };
        const json = await fetchJsonWithTimeout(fetchFn, ANTHROPIC_OAUTH_USAGE_URL, {
          Authorization: `Bearer ${cred.access}`,
          'anthropic-beta': 'oauth-2025-04-20',
          Accept: 'application/json',
          'User-Agent': 'Taktbot/1.0',
        });
        return { quotas: parseAnthropicOAuthUsageResponse(json), remainingCredits: null };
      }

      if (cred.providerId === 'github-copilot') {
        const token = cred.refresh || cred.access;
        if (!token) return { quotas: [], remainingCredits: null };
        const url = normalizeEnterpriseApiUrl(cred.enterpriseUrl);
        const json = await fetchJsonWithTimeout(fetchFn, url, {
          Authorization: `token ${token}`,
          Accept: 'application/json',
          'Editor-Version': 'vscode/1.99.0',
          'User-Agent': 'Taktbot/1.0',
        });
        return { quotas: parseGitHubCopilotUsageResponse(json), remainingCredits: null };
      }

      return { quotas: [], remainingCredits: null };
    }),
  );

  const quotas: QuotaBucket[] = [];
  let remainingCredits: number | null = null;
  for (const res of results) {
    quotas.push(...res.quotas);
    if (remainingCredits === null && res.remainingCredits !== null) {
      remainingCredits = res.remainingCredits;
    }
  }

  return {
    accountUsageAvailable: true,
    quotas,
    remainingCredits,
  };
}
