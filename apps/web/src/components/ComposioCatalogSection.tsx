import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Check,
  ChevronDown,
  ExternalLink,
  KeyRound,
  Loader2,
  PlugZap,
  RefreshCw,
  Unplug,
} from 'lucide-react';
import type { Bot, ComposioStatusResponse, ComposioToolkitItem } from '@takt/shared';
import { api } from '../lib/api';

interface ComposioCatalogSectionProps {
  searchQuery: string;
  onStatusChange?: (status: ComposioStatusResponse) => void;
}

const PRIMARY_CATEGORIES = [
  'Social media',
  'Productivity',
  'Communication',
  'Design & media',
  'Developer tools',
];

const FALLBACK_COLORS = [
  '#5B8DEF',
  '#8B7EC8',
  '#5FA777',
  '#D4A359',
  '#C97A63',
  '#6CA0A8',
];

function pickColor(slug: string): string {
  let hash = 0;
  for (let i = 0; i < slug.length; i++) {
    hash = (hash * 31 + slug.charCodeAt(i)) >>> 0;
  }
  return FALLBACK_COLORS[hash % FALLBACK_COLORS.length];
}

export function ToolkitIcon({ toolkit }: { toolkit: ComposioToolkitItem }) {
  const [imgFailed, setImgFailed] = useState(false);

  if (toolkit.logo && !imgFailed) {
    return (
      <div className="flex h-9 w-9 shrink-0 items-center justify-center overflow-hidden rounded-[10px] border border-[var(--border-hairline)] bg-[var(--bg-hover)] p-1.5">
        <img
          src={toolkit.logo}
          alt={toolkit.name}
          loading="lazy"
          onError={() => setImgFailed(true)}
          className="h-full w-full object-contain"
        />
      </div>
    );
  }

  const bg = pickColor(toolkit.slug);
  const initials = toolkit.name
    .split(/\s+/)
    .slice(0, 2)
    .map((w) => w[0]?.toUpperCase() ?? '')
    .join('');

  return (
    <div
      className="flex h-9 w-9 shrink-0 items-center justify-center rounded-[10px] text-[12px] font-semibold text-white"
      style={{ backgroundColor: bg }}
    >
      {initials || toolkit.slug.slice(0, 2).toUpperCase()}
    </div>
  );
}

function ToolkitRow({
  toolkit,
  isBusy,
  disabled,
  awaiting,
  onConnect,
  onDisconnect,
  bots,
  onToggleAccess,
}: {
  toolkit: ComposioToolkitItem;
  isBusy: boolean;
  disabled: boolean;
  awaiting?: boolean;
  onConnect: (tk: ComposioToolkitItem) => void;
  onDisconnect: (tk: ComposioToolkitItem) => void;
  bots: Bot[];
  onToggleAccess: (tk: ComposioToolkitItem, botId: string, enabled: boolean) => void;
}) {
  return (
    <div className="group flex items-center justify-between gap-3 rounded-[14px] border border-[var(--border-hairline)] bg-[var(--bg-elevated)] px-3 py-2.5 transition-colors hover:border-[var(--border-strong)]">
      <div className="flex min-w-0 flex-1 items-center gap-3">
        <ToolkitIcon toolkit={toolkit} />
        <div className="min-w-0 flex-1">
          <div className="truncate text-[13.5px] font-medium text-[var(--text-primary)]">{toolkit.name}</div>
          <div className="truncate text-[12px] text-[var(--text-secondary)]">
            {toolkit.connected ? 'Connected via Composio' : toolkit.description}
          </div>
          {toolkit.connected && (
            <details className="mt-1.5 text-[11px] text-[var(--text-secondary)]">
              <summary className="w-fit cursor-pointer select-none text-[var(--text-secondary)] hover:text-[var(--text-primary)]">Bot access</summary>
              <div className="mt-1.5 flex flex-wrap gap-x-3 gap-y-1">
                {bots.map((bot) => (
                  <label key={bot.id} className="inline-flex items-center gap-1.5">
                    <input
                      type="checkbox"
                      checked={toolkit.authorizedBotIds?.includes(bot.id) ?? false}
                      disabled={disabled}
                      onChange={(event) => onToggleAccess(toolkit, bot.id, event.currentTarget.checked)}
                      className="accent-[var(--accent-primary)]"
                    />
                    <span>{bot.name}</span>
                  </label>
                ))}
                {bots.length === 0 && <span>No bots available.</span>}
              </div>
            </details>
          )}
        </div>
      </div>

      {toolkit.connected ? (
        <div className="flex shrink-0 items-center gap-1.5">
          <span className="inline-flex items-center gap-1 rounded-full border border-[var(--accent-success)]/30 bg-[var(--accent-success-soft)] px-3 py-1 text-[12px] font-medium text-[var(--accent-success)]">
            <Check className="h-3 w-3" strokeWidth={2} />
            <span>Connected</span>
          </span>
          {toolkit.connectedAccountId && (
            <button
              type="button"
              disabled={disabled}
              onClick={() => onDisconnect(toolkit)}
              title={`Disconnect ${toolkit.name}`}
              className="rounded-full p-1.5 text-[var(--text-muted)] opacity-100 transition-all hover:bg-[var(--bg-hover)] hover:text-[var(--accent-danger)] disabled:opacity-40 sm:opacity-0 sm:group-hover:opacity-100"
            >
              {isBusy ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Unplug className="h-3.5 w-3.5" strokeWidth={1.7} />
              )}
            </button>
          )}
        </div>
      ) : (
        <button
          type="button"
          disabled={disabled}
          onClick={() => onConnect(toolkit)}
          className="inline-flex shrink-0 items-center justify-center gap-1.5 rounded-full bg-[var(--accent-primary)] px-4 py-1.5 text-[12px] font-semibold text-white transition-colors hover:bg-[var(--accent-primary-hover)] disabled:opacity-40"
        >
          {isBusy && <Loader2 className="h-3 w-3 animate-spin" />}
          <span>{awaiting ? 'Authorize' : 'Connect'}</span>
        </button>
      )}
    </div>
  );
}

export function ComposioCatalogSection({ searchQuery, onStatusChange }: ComposioCatalogSectionProps) {
  const [status, setStatus] = useState<ComposioStatusResponse | null>(null);
  const [toolkits, setToolkits] = useState<ComposioToolkitItem[]>([]);
  const [bots, setBots] = useState<Bot[]>([]);
  const [loading, setLoading] = useState(true);
  const [apiKeyInput, setApiKeyInput] = useState('');
  const [busySlug, setBusySlug] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [awaitingOAuth, setAwaitingOAuth] = useState(false);
  const [awaitingSlug, setAwaitingSlug] = useState<string | null>(null);
  const [selectedCategory, setSelectedCategory] = useState<string>('all');
  const [moreOpen, setMoreOpen] = useState(false);
  const moreMenuRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!moreOpen) return;
    const onDocClick = (e: MouseEvent) => {
      if (moreMenuRef.current && !moreMenuRef.current.contains(e.target as Node)) {
        setMoreOpen(false);
      }
    };
    document.addEventListener('mousedown', onDocClick);
    return () => document.removeEventListener('mousedown', onDocClick);
  }, [moreOpen]);

  const { primaryPills, overflowPills } = useMemo(() => {
    const present = new Set<string>();
    for (const tk of toolkits) {
      present.add(tk.category?.trim() || 'Productivity');
    }
    const primary = PRIMARY_CATEGORIES.filter((c) => present.has(c));
    const overflow = Array.from(present)
      .filter((c) => !PRIMARY_CATEGORIES.includes(c))
      .sort((a, b) => a.localeCompare(b));
    return { primaryPills: primary, overflowPills: overflow };
  }, [toolkits]);

  const recommendedToolkits = useMemo(() => {
    const slugs = ['figma', 'instagram', 'tiktok', 'github', 'slack', 'youtube'];
    const bySlug = new Map(toolkits.map((t) => [t.slug, t]));
    const picked: ComposioToolkitItem[] = [];
    for (const s of slugs) {
      const item = bySlug.get(s);
      if (item) picked.push(item);
    }
    if (picked.length < 6) {
      for (const tk of toolkits) {
        if (!picked.some((p) => p.slug === tk.slug)) {
          picked.push(tk);
        }
        if (picked.length >= 6) break;
      }
    }
    return picked;
  }, [toolkits]);

  const featuredToolkits = useMemo(() => {
    const slugs = [
      'gmail',
      'googlecalendar',
      'notion',
      'slack',
      'telegram',
      'discord',
      'github',
      'figma',
      'google_drive',
      'google_sheets',
    ];
    const bySlug = new Map(toolkits.map((t) => [t.slug, t]));
    return slugs
      .map((slug) => bySlug.get(slug))
      .filter(
        (item): item is ComposioToolkitItem =>
          Boolean(item) && !recommendedToolkits.some((r) => r.slug === item!.slug)
      );
  }, [toolkits, recommendedToolkits]);

  const groupedToolkits = useMemo(() => {
    const filtered =
      selectedCategory === 'all'
        ? toolkits
        : selectedCategory === 'connected'
          ? toolkits.filter((t) => t.connected)
          : toolkits.filter((t) => (t.category?.trim() || 'Productivity') === selectedCategory);

    const map = new Map<string, ComposioToolkitItem[]>();
    for (const tk of filtered) {
      const cat = tk.category?.trim() || 'Productivity';
      const arr = map.get(cat) ?? [];
      arr.push(tk);
      map.set(cat, arr);
    }
    return Array.from(map.entries()).sort(([a], [b]) => {
      const ia = PRIMARY_CATEGORIES.indexOf(a);
      const ib = PRIMARY_CATEGORIES.indexOf(b);
      if (ia !== -1 && ib !== -1) return ia - ib;
      if (ia !== -1) return -1;
      if (ib !== -1) return 1;
      return a.localeCompare(b);
    });
  }, [toolkits, selectedCategory]);

  const applyStatus = useCallback(
    (next: ComposioStatusResponse) => {
      setStatus(next);
      onStatusChange?.(next);
    },
    [onStatusChange]
  );

  const loadCatalog = useCallback(async (q?: string) => {
    try {
      setLoading(true);
      const res = await api.getComposioCatalog(q);
      applyStatus(res.status);
      setToolkits(res.toolkits);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load Composio catalog.');
    } finally {
      setLoading(false);
    }
  }, [applyStatus]);

  useEffect(() => {
    void api.getBots().then((result) => setBots(result.bots)).catch(() => setBots([]));
  }, []);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      void loadCatalog(searchQuery);
    }, 200);
    return () => window.clearTimeout(timer);
  }, [loadCatalog, searchQuery]);

  // Auto-refresh catalog when user finishes OAuth in the external tab and returns
  useEffect(() => {
    if (!awaitingOAuth) return;
    const onReturn = () => {
      if (!document.hidden) {
        setAwaitingOAuth(false);
        setAwaitingSlug(null);
        void loadCatalog(searchQuery);
      }
    };
    window.addEventListener('focus', onReturn);
    document.addEventListener('visibilitychange', onReturn);
    return () => {
      window.removeEventListener('focus', onReturn);
      document.removeEventListener('visibilitychange', onReturn);
    };
  }, [awaitingOAuth, loadCatalog, searchQuery]);

  const handleConnectKey = async (e: React.FormEvent) => {
    e.preventDefault();
    const key = apiKeyInput.trim();
    if (!key) return;
    setError(null);
    setNotice(null);
    setBusySlug('__connect_key__');
    try {
      const res = await api.connectComposio(key);
      applyStatus(res.status);
      setToolkits(res.toolkits);
      setApiKeyInput('');
      setNotice('Composio connected. Grant access to each toolkit per bot.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to connect Composio API key.');
    } finally {
      setBusySlug(null);
    }
  };

  const handleDisconnectComposio = async () => {
    setError(null);
    setNotice(null);
    setBusySlug('__disconnect_all__');
    try {
      const res = await api.disconnectComposio();
      applyStatus(res.status);
      setToolkits([]);
      setNotice('Disconnected Composio and removed all bot toolkit grants.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to disconnect Composio.');
    } finally {
      setBusySlug(null);
    }
  };

  const handleConnectToolkit = async (toolkit: ComposioToolkitItem) => {
    setError(null);
    setNotice(null);
    setBusySlug(toolkit.slug);
    try {
      const res = await api.createComposioToolkitLink(toolkit.slug);
      setAwaitingOAuth(true);
      setAwaitingSlug(toolkit.slug);
      window.open(res.redirectUrl, '_blank', 'noopener,noreferrer');
      setNotice(
        `Opened OAuth tab for ${toolkit.name}. Finish signing in and return here to refresh automatically.`
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : `Failed to open OAuth for ${toolkit.name}.`);
    } finally {
      setBusySlug(null);
    }
  };

  const handleToggleAccess = async (toolkit: ComposioToolkitItem, botId: string, enabled: boolean) => {
    setError(null);
    setNotice(null);
    setBusySlug(toolkit.slug);
    try {
      const response = await api.setComposioToolkitAccess(toolkit.slug, botId, enabled);
      applyStatus(response.status);
      setToolkits(response.toolkits);
      const bot = bots.find((item) => item.id === botId);
      setNotice(`${toolkit.name} access ${enabled ? 'granted to' : 'removed from'} ${bot?.name ?? 'bot'}.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to update bot access.');
      void loadCatalog(searchQuery);
    } finally {
      setBusySlug(null);
    }
  };

  const handleDisconnectToolkit = async (toolkit: ComposioToolkitItem) => {
    if (!toolkit.connectedAccountId) return;
    setError(null);
    setNotice(null);
    setBusySlug(toolkit.slug);
    try {
      const res = await api.disconnectComposioToolkit(toolkit.connectedAccountId);
      applyStatus(res.status);
      setToolkits(res.toolkits);
      if (awaitingSlug === toolkit.slug) setAwaitingSlug(null);
      setNotice(`Disconnected ${toolkit.name}.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : `Failed to disconnect ${toolkit.name}.`);
    } finally {
      setBusySlug(null);
    }
  };

  const isSearching = searchQuery.trim().length > 0;
  const isOverflowSelected =
    selectedCategory === 'connected' || overflowPills.includes(selectedCategory);

  return (
    <section className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <span className="text-[13px] font-semibold text-[var(--text-primary)]">
            Explore apps
          </span>
          {status?.configured && (
            <span className="inline-flex items-center gap-1 rounded-full border border-[rgba(95,167,119,0.3)] bg-[rgba(95,167,119,0.1)] px-2 py-0.5 font-mono-tabular text-[10px] text-[var(--accent-success)]">
              <Check className="h-2.5 w-2.5" strokeWidth={2} />
              <span>
                {status.connectedCount} connected · {status.apiKeyHint}
              </span>
            </span>
          )}
        </div>

        {status?.configured && (
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              disabled={loading || busySlug !== null}
              onClick={() => void loadCatalog(searchQuery)}
              className="inline-flex items-center gap-1 rounded-full border border-[var(--border-hairline)] bg-[var(--bg-elevated)] px-2.5 py-1 text-[11px] text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-active)] hover:text-white disabled:opacity-40"
            >
              <RefreshCw className={`h-3 w-3 ${loading ? 'animate-spin' : ''}`} strokeWidth={1.7} />
              <span>Refresh</span>
            </button>
            <button
              type="button"
              disabled={busySlug !== null}
              onClick={() => void handleDisconnectComposio()}
              className="inline-flex items-center gap-1 rounded-full border border-[var(--accent-danger)]/30 bg-[var(--accent-danger-soft)] px-2.5 py-1 text-[11px] text-[var(--accent-danger)] transition-colors hover:bg-[rgba(217,83,79,0.18)] disabled:opacity-40"
            >
              <Unplug className="h-3 w-3" strokeWidth={1.7} />
              <span>Disconnect</span>
            </button>
          </div>
        )}
      </div>

      {error && (
        <div className="rounded-[10px] border border-[var(--accent-danger)]/30 bg-[var(--accent-danger-soft)] px-3 py-2 text-[11.5px] text-[var(--accent-danger)]">
          {error}
        </div>
      )}

      {status?.lastError && (
        <div className="rounded-[10px] border border-[rgba(217,83,79,0.3)] bg-[rgba(217,83,79,0.07)] px-3 py-2 text-[12px] text-[var(--accent-danger)]">
          {status.lastError}
        </div>
      )}

      {notice && (
        <div className="rounded-[10px] border border-[var(--accent-primary-border)] bg-[var(--accent-primary-soft)] px-3 py-2 text-[12px] text-[var(--accent-primary)]">
          {notice}
        </div>
      )}

      {loading && !status ? (
        <div className="flex items-center justify-center gap-2 rounded-[12px] border border-[var(--border-hairline)] bg-[var(--bg-panel)] px-4 py-8 text-[12.5px] text-[var(--text-secondary)]">
          <Loader2 className="h-4 w-4 animate-spin text-[var(--accent-primary)]" />
          <span>Loading Composio apps…</span>
        </div>
      ) : !status?.configured ? (
        <div className="rounded-[12px] border border-[var(--border-hairline)] bg-[var(--bg-panel)] p-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2 text-[13.5px] font-medium text-[var(--text-primary)]">
              <PlugZap className="h-4 w-4 text-[var(--accent-primary)]" strokeWidth={1.7} />
              <span>Enable 1-Click OAuth App Catalog via Composio</span>
            </div>
            <a
              href="https://app.composio.dev/settings"
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1 text-[12px] text-[var(--accent-primary)] hover:underline"
            >
              <span>Get API Key</span>
              <ExternalLink className="h-3 w-3" strokeWidth={1.6} />
            </a>
          </div>
          <p className="mt-1.5 text-[12px] leading-[1.5] text-[var(--text-secondary)]">
            Add your Composio API key to browse and connect external services, then grant each connected toolkit to specific bots.
          </p>
          <form onSubmit={(e) => void handleConnectKey(e)} className="mt-3 flex flex-col gap-2 sm:flex-row">
            <div className="relative flex-1">
              <KeyRound className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[var(--text-muted)]" />
              <input
                type="password"
                value={apiKeyInput}
                onChange={(e) => setApiKeyInput(e.target.value)}
                placeholder="ak_xxxxxxxxxxxxxxxxxxxx"
                autoComplete="off"
                className="w-full rounded-[8px] border border-[var(--border-hairline)] bg-[var(--bg-input)] py-1.5 pl-9 pr-3 font-mono-tabular text-[12px] text-[var(--text-primary)] placeholder-[var(--text-muted)] focus:border-[var(--accent-primary)] focus:outline-none"
              />
            </div>
            <button
              type="submit"
              disabled={!apiKeyInput.trim() || busySlug !== null}
              className="inline-flex items-center justify-center gap-1.5 rounded-[8px] bg-[var(--accent-primary)] px-4 py-1.5 text-[12.5px] font-semibold text-white transition-colors hover:bg-[var(--accent-primary-hover)] disabled:opacity-40"
            >
              {busySlug === '__connect_key__' && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
              <span>Connect Composio</span>
            </button>
          </form>
        </div>
      ) : (
        <div className="space-y-5">
          {/* Category filters keep the complete Composio catalog easy to browse. */}
          {toolkits.length > 0 && (
            <div className="flex flex-wrap items-center gap-1.5">
              <button
                type="button"
                onClick={() => setSelectedCategory('all')}
                className={`rounded-full px-3.5 py-1.5 text-[12.5px] font-medium transition-colors ${
                  selectedCategory === 'all'
                    ? 'bg-[var(--text-primary)] text-[var(--bg-panel)]'
                    : 'bg-[var(--bg-elevated)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]'
                }`}
              >
                All
              </button>

              {primaryPills.map((cat) => (
                <button
                  key={cat}
                  type="button"
                  onClick={() => setSelectedCategory(cat)}
                  className={`rounded-full px-3.5 py-1.5 text-[12.5px] font-medium transition-colors ${
                    selectedCategory === cat
                      ? 'bg-[var(--text-primary)] text-[var(--bg-panel)]'
                      : 'bg-[var(--bg-elevated)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]'
                  }`}
                >
                  {cat}
                </button>
              ))}

              {(overflowPills.length > 0 || status.connectedCount > 0) && (
                <div className="relative" ref={moreMenuRef}>
                  <button
                    type="button"
                    onClick={() => setMoreOpen((v) => !v)}
                    className={`inline-flex items-center gap-1 rounded-full px-3.5 py-1.5 text-[12.5px] font-medium transition-colors ${
                      isOverflowSelected
                        ? 'bg-[var(--text-primary)] text-[var(--bg-panel)]'
                        : 'bg-[var(--bg-elevated)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]'
                    }`}
                  >
                    <span>
                      {selectedCategory === 'connected'
                        ? 'Connected'
                        : overflowPills.includes(selectedCategory)
                          ? selectedCategory
                          : 'More'}
                    </span>
                    <ChevronDown className="h-3.5 w-3.5" strokeWidth={1.8} />
                  </button>

                  {moreOpen && (
                    <div className="absolute left-0 top-full z-30 mt-1.5 min-w-[170px] rounded-[12px] border border-[var(--border-hairline)] bg-[var(--bg-elevated)] p-1 shadow-2xl">
                      {status.connectedCount > 0 && (
                        <button
                          type="button"
                          onClick={() => {
                            setSelectedCategory('connected');
                            setMoreOpen(false);
                          }}
                          className={`flex w-full items-center justify-between rounded-[8px] px-3 py-1.5 text-left text-[12.5px] transition-colors ${
                            selectedCategory === 'connected'
                              ? 'bg-[var(--bg-active)] text-[var(--text-primary)]'
                              : 'text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]'
                          }`}
                        >
                          <span>Connected</span>
                          <span className="font-mono-tabular text-[11px] text-[var(--accent-success)]">
                            {status.connectedCount}
                          </span>
                        </button>
                      )}
                      {overflowPills.map((cat) => (
                        <button
                          key={cat}
                          type="button"
                          onClick={() => {
                            setSelectedCategory(cat);
                            setMoreOpen(false);
                          }}
                          className={`flex w-full items-center rounded-[8px] px-3 py-1.5 text-left text-[12.5px] transition-colors ${
                            selectedCategory === cat
                              ? 'bg-[var(--bg-active)] text-[var(--text-primary)]'
                              : 'text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]'
                          }`}
                        >
                          {cat}
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              )}
            </div>
          )}

          {loading && toolkits.length === 0 ? (
            <div className="flex items-center gap-2 py-4 text-[12.5px] text-[var(--text-secondary)]">
              <Loader2 className="h-4 w-4 animate-spin text-[var(--accent-primary)]" />
              <span>Loading app catalog…</span>
            </div>
          ) : groupedToolkits.length === 0 ? (
            <div className="rounded-[10px] border border-[var(--border-hairline)] bg-[var(--bg-panel)] px-4 py-3 text-[12.5px] text-[var(--text-muted)]">
              No apps match your current filter.
            </div>
          ) : (
            <div className="space-y-6">
              {/* Recommended for you - shown in default "All" overview */}
              {selectedCategory === 'all' && !isSearching && recommendedToolkits.length > 0 && (
                <div className="space-y-2.5">
                  <div className="flex items-center justify-between">
                    <h3 className="text-[14px] font-semibold text-[var(--text-primary)]">
                      For you
                    </h3>
                  </div>
                  <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                    {recommendedToolkits.map((tk) => (
                      <ToolkitRow
                        key={`rec-${tk.slug}`}
                        toolkit={tk}
                        isBusy={busySlug === tk.slug}
                        awaiting={awaitingSlug === tk.slug}
                        disabled={busySlug !== null}
                        onConnect={(item) => void handleConnectToolkit(item)}
                        onDisconnect={(item) => void handleDisconnectToolkit(item)}
                        bots={bots}
                        onToggleAccess={(item, botId, enabled) => void handleToggleAccess(item, botId, enabled)}
                      />
                    ))}
                  </div>
                </div>
              )}

              {selectedCategory === 'all' && !isSearching && featuredToolkits.length > 0 && (
                <div className="space-y-2.5">
                  <h3 className="text-[14px] font-semibold text-[var(--text-primary)]">
                    Featured apps
                  </h3>
                  <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                    {featuredToolkits.map((tk) => (
                      <ToolkitRow
                        key={`feat-${tk.slug}`}
                        toolkit={tk}
                        isBusy={busySlug === tk.slug}
                        awaiting={awaitingSlug === tk.slug}
                        disabled={busySlug !== null}
                        onConnect={(item) => void handleConnectToolkit(item)}
                        onDisconnect={(item) => void handleDisconnectToolkit(item)}
                        bots={bots}
                        onToggleAccess={(item, botId, enabled) => void handleToggleAccess(item, botId, enabled)}
                      />
                    ))}
                  </div>
                </div>
              )}

              {/* Categorized sections */}
              {groupedToolkits.map(([categoryName, items]) => {
                const isOverview = selectedCategory === 'all' && !isSearching;
                const visibleItems = isOverview ? items.slice(0, 6) : items;
                const hasMore = isOverview && items.length > visibleItems.length;

                return (
                  <div key={categoryName} className="space-y-2.5">
                    <div className="flex items-center justify-between">
                      <h3 className="text-[14px] font-semibold text-[var(--text-primary)]">
                        {categoryName}
                      </h3>
                      {isOverview && (
                        <button
                          type="button"
                          onClick={() => setSelectedCategory(categoryName)}
                          className="text-[12px] font-medium text-[var(--text-secondary)] transition-colors hover:text-[var(--text-primary)]"
                        >
                          {hasMore ? `View all (${items.length})` : 'View all'}
                        </button>
                      )}
                    </div>
                    <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                      {visibleItems.map((tk) => (
                        <ToolkitRow
                          key={tk.slug}
                          toolkit={tk}
                          isBusy={busySlug === tk.slug}
                        awaiting={awaitingSlug === tk.slug}
                          disabled={busySlug !== null}
                          onConnect={(item) => void handleConnectToolkit(item)}
                          onDisconnect={(item) => void handleDisconnectToolkit(item)}
                          bots={bots}
                          onToggleAccess={(item, botId, enabled) => void handleToggleAccess(item, botId, enabled)}
                        />
                      ))}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}
    </section>
  );
}
