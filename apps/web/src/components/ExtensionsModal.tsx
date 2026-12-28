import { useCallback, useEffect, useMemo, useState } from 'react';
import { motion } from 'motion/react';
import {
  AlertCircle,
  BookOpen,
  Check,
  CheckCircle2,
  Download,
  Globe,
  LayoutGrid,
  Loader2,
  Plug,
  Search,
  Trash2,
  Unplug,
  X,
} from 'lucide-react';
import {
  SKILL_TEMPLATES,
  type Bot,
  type BotSkill,
  type BotWorkspaceMeta,
  type ComposioToolkitItem,
} from '@takt/shared';
import { api } from '../lib/api';
import { ComposioCatalogSection, ToolkitIcon } from './ComposioCatalogSection';
import { McpServersSection } from './McpServersSection';
import { EmptyState } from './ui/EmptyState';

export type ExtensionsTab = 'plugins-mcp' | 'skills';

type AppsView = 'explore' | 'mcp' | 'installed' | 'skills' | 'runtime';

interface ExtensionsModalProps {
  bots: Bot[];
  initialBotId: string | null;
  initialTab?: ExtensionsTab;
  runtimeAvailable?: boolean;
  providersConnected?: number;
  providersTotal?: number;
  onOpenProviders?: () => void;
  onClose: () => void;
  onBotWorkspaceUpdated: (botId: string, next: BotWorkspaceMeta) => void;
}

function InstalledAppsView({ onExplore }: { onExplore: () => void }) {
  const [toolkits, setToolkits] = useState<ComposioToolkitItem[]>([]);
  const [configured, setConfigured] = useState<boolean | null>(null);
  const [loading, setLoading] = useState(true);
  const [query, setQuery] = useState('');
  const [busySlug, setBusySlug] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      setLoading(true);
      const res = await api.getComposioCatalog();
      setConfigured(res.status.configured);
      setToolkits(res.toolkits);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load connected apps.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const connected = useMemo(() => {
    const q = query.trim().toLowerCase();
    return toolkits
      .filter((tk) => tk.connected)
      .filter(
        (tk) =>
          !q ||
          tk.name.toLowerCase().includes(q) ||
          tk.description.toLowerCase().includes(q)
      );
  }, [toolkits, query]);

  const handleDisconnect = async (toolkit: ComposioToolkitItem) => {
    if (!toolkit.connectedAccountId) return;
    setBusySlug(toolkit.slug);
    setError(null);
    try {
      await api.disconnectComposioToolkit(toolkit.connectedAccountId);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to disconnect app.');
    } finally {
      setBusySlug(null);
    }
  };

  return (
    <div className="flex flex-col gap-3">
      <div className="relative">
        <Search
          className="pointer-events-none absolute top-1/2 left-3.5 h-3.5 w-3.5 -translate-y-1/2 text-[var(--text-muted)]"
          strokeWidth={1.8}
        />
        <input
          type="text"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Search your apps"
          className="w-full rounded-full border border-[var(--border-hairline)] bg-[var(--bg-elevated)] py-2.5 pr-4 pl-9 text-[13px] text-[var(--text-primary)] placeholder-[var(--text-muted)] outline-none focus:border-[var(--accent-primary)]"
        />
      </div>

      {error && (
        <div className="rounded-[12px] border border-[var(--accent-danger)]/30 bg-[var(--accent-danger-soft)] px-3 py-2 text-[12px] text-[var(--accent-danger)]">
          {error}
        </div>
      )}

      {loading ? (
        <div className="flex items-center justify-center gap-2 py-10 text-[12.5px] text-[var(--text-secondary)]">
          <Loader2 className="h-4 w-4 animate-spin text-[var(--accent-primary)]" />
          <span>Loading your apps…</span>
        </div>
      ) : configured === false ? (
        <EmptyState
          icon={<LayoutGrid className="h-4 w-4" strokeWidth={1.7} />}
          title="Apps aren't set up yet"
          description="Connect an app provider to add Gmail, Slack, Notion, and more."
          action={
            <button
              type="button"
              onClick={onExplore}
              className="rounded-full bg-[var(--accent-primary)] px-4 py-2 text-[12.5px] font-semibold text-white transition-colors hover:bg-[var(--accent-primary-hover)]"
            >
              Explore apps
            </button>
          }
        />
      ) : connected.length === 0 ? (
        <EmptyState
          icon={<Plug className="h-4 w-4" strokeWidth={1.7} />}
          title="No apps connected"
          description="Connect your first app to let bots use it."
          action={
            <button
              type="button"
              onClick={onExplore}
              className="rounded-full bg-[var(--accent-primary)] px-4 py-2 text-[12.5px] font-semibold text-white transition-colors hover:bg-[var(--accent-primary-hover)]"
            >
              Explore apps
            </button>
          }
        />
      ) : (
        <div className="flex flex-col gap-2">
          {connected.map((toolkit) => (
            <div
              key={toolkit.slug}
              className="flex items-center justify-between gap-3 rounded-[16px] border border-[var(--border-hairline)] bg-[var(--bg-elevated)] px-3.5 py-3"
            >
              <div className="flex min-w-0 flex-1 items-center gap-3">
                <ToolkitIcon toolkit={toolkit} />
                <div className="min-w-0 flex-1">
                  <div className="truncate text-[13.5px] font-medium text-[var(--text-primary)]">
                    {toolkit.name}
                  </div>
                  <div className="truncate text-[12px] text-[var(--text-secondary)]">
                    {toolkit.description}
                  </div>
                </div>
              </div>
              <div className="flex shrink-0 items-center gap-1.5">
                <span className="inline-flex items-center gap-1 rounded-full border border-[var(--accent-success)]/30 bg-[var(--accent-success-soft)] px-2.5 py-1 text-[11.5px] font-medium text-[var(--accent-success)]">
                  <Check className="h-3 w-3" strokeWidth={2} />
                  <span>Connected</span>
                </span>
                {toolkit.connectedAccountId && (
                  <button
                    type="button"
                    disabled={busySlug !== null}
                    onClick={() => void handleDisconnect(toolkit)}
                    title={`Disconnect ${toolkit.name}`}
                    aria-label={`Disconnect ${toolkit.name}`}
                    className="flex h-8 w-8 items-center justify-center rounded-full text-[var(--text-muted)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--accent-danger)] disabled:opacity-40"
                  >
                    {busySlug === toolkit.slug ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    ) : (
                      <Unplug className="h-3.5 w-3.5" strokeWidth={1.7} />
                    )}
                  </button>
                )}
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

export function ExtensionsModal({
  bots,
  initialBotId,
  initialTab = 'plugins-mcp',
  runtimeAvailable = true,
  providersConnected = 0,
  providersTotal = 0,
  onOpenProviders,
  onClose,
  onBotWorkspaceUpdated,
}: ExtensionsModalProps) {
  const [view, setView] = useState<AppsView>(initialTab === 'skills' ? 'skills' : 'explore');
  const [targetBotId, setTargetBotId] = useState<string>(
    initialBotId ?? bots[0]?.id ?? ''
  );
  const [workspace, setWorkspace] = useState<BotWorkspaceMeta | null>(null);
  const [query, setQuery] = useState('');
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [connectedCount, setConnectedCount] = useState(0);
  const [mcpCount, setMcpCount] = useState(0);

  // Skill URL import and custom form
  const [skillUrl, setSkillUrl] = useState('');
  const [skillSlug, setSkillSlug] = useState<string | undefined>(undefined);
  const [skillName, setSkillName] = useState('');
  const [skillDesc, setSkillDesc] = useState('');
  const [skillContent, setSkillContent] = useState('');

  const targetBot = useMemo(
    () => bots.find((b) => b.id === targetBotId) ?? bots[0] ?? null,
    [bots, targetBotId]
  );

  useEffect(() => {
    let active = true;
    void api
      .getMcpConnections()
      .then((res) => {
        if (active) setMcpCount(res.connections.length);
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    if (!targetBot) {
      setWorkspace(null);
      return;
    }
    let active = true;
    void api
      .getBotWorkspace(targetBot.id)
      .then((meta) => {
        if (active) setWorkspace(meta);
      })
      .catch(() => {
        if (active) setWorkspace(null);
      });
    return () => {
      active = false;
    };
  }, [targetBot?.id]);

  const installedSkillSlugs = useMemo(
    () => new Set((workspace?.skills ?? []).map((s) => s.slug.toLowerCase())),
    [workspace]
  );

  const filteredSkillTemplates = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return SKILL_TEMPLATES;
    return SKILL_TEMPLATES.filter(
      (s) =>
        s.name.toLowerCase().includes(q) ||
        s.description.toLowerCase().includes(q)
    );
  }, [query]);

  const syncWorkspace = (botId: string, meta: BotWorkspaceMeta) => {
    setWorkspace(meta);
    onBotWorkspaceUpdated(botId, meta);
  };

  const handleQuickInstallSkill = async (tpl: BotSkill) => {
    if (!targetBot) return;
    setError(null);
    setNotice(null);
    setBusyKey(`tpl-skill:${tpl.slug}`);
    try {
      const res = await api.upsertBotSkill(targetBot.id, tpl);
      syncWorkspace(targetBot.id, res.workspace);
      setNotice(`Installed skill "${tpl.name}" to ${targetBot.handle}`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to install skill');
    } finally {
      setBusyKey(null);
    }
  };

  const handleImportSkillUrl = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!targetBot || !skillUrl.trim()) return;
    setError(null);
    setNotice(null);
    setBusyKey('import-skill-url');
    try {
      const res = await api.importBotSkillUrl(targetBot.id, skillUrl.trim());
      syncWorkspace(targetBot.id, res.workspace);
      setNotice(`Imported skill "${res.skill.name}" into ${targetBot.handle}`);
      setSkillUrl('');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to import skill URL');
    } finally {
      setBusyKey(null);
    }
  };

  const handleSaveCustomSkill = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!targetBot || !skillName.trim() || !skillContent.trim()) return;
    setError(null);
    setNotice(null);
    setBusyKey('save-skill');
    try {
      const res = await api.upsertBotSkill(targetBot.id, {
        slug: skillSlug,
        name: skillName.trim(),
        description: skillDesc.trim(),
        content: skillContent.trim(),
      });
      syncWorkspace(targetBot.id, res.workspace);
      setNotice(`Saved skill "${res.skill.name}" to ${targetBot.handle}`);
      setSkillSlug(undefined);
      setSkillName('');
      setSkillDesc('');
      setSkillContent('');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save skill');
    } finally {
      setBusyKey(null);
    }
  };

  const handleDeleteSkill = async (slug: string) => {
    if (!targetBot) return;
    setError(null);
    setBusyKey(`del-skill:${slug}`);
    try {
      const res = await api.deleteBotSkill(targetBot.id, slug);
      syncWorkspace(targetBot.id, res.workspace);
      setNotice(`Removed skill "${slug}" from ${targetBot.handle}`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to delete skill');
    } finally {
      setBusyKey(null);
    }
  };

  const switchView = (next: AppsView) => {
    setView(next);
    setError(null);
    setNotice(null);
  };

  const tabs: { id: AppsView; label: string }[] = [
    { id: 'explore', label: 'Explore' },
    { id: 'mcp', label: `MCP${mcpCount > 0 ? ` (${mcpCount})` : ''}` },
    { id: 'installed', label: 'Your apps' },
    { id: 'skills', label: `Skills${workspace ? ` (${workspace.skills.length})` : ''}` },
    { id: 'runtime', label: 'Runtime' },
  ];

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Apps"
      className="fixed inset-0 z-50 flex items-center justify-center bg-[var(--overlay-backdrop)] p-3 sm:p-4"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <motion.div
        initial={{ opacity: 0, scale: 0.97, y: 8 }}
        animate={{ opacity: 1, scale: 1, y: 0 }}
        exit={{ opacity: 0, scale: 0.97, y: 8 }}
        transition={{ type: 'spring', stiffness: 450, damping: 36 }}
        className="flex max-h-[92dvh] w-full max-w-[920px] flex-col overflow-hidden rounded-[24px] border border-[var(--border-hairline)] bg-[var(--bg-panel)] shadow-2xl"
      >
        {/* Header */}
        <div className="flex items-center justify-between gap-3 border-b border-[var(--border-hairline)] px-4 py-3.5 sm:px-5">
          <div className="flex min-w-0 items-center gap-2.5">
            <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-[var(--accent-primary-soft)] text-[var(--accent-primary)]">
              <LayoutGrid className="h-4 w-4" strokeWidth={1.8} />
            </span>
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <h2 className="font-display text-[17px] font-bold text-[var(--text-primary)]">
                  Apps &amp; MCP
                </h2>
                {connectedCount + mcpCount > 0 && (
                  <span className="rounded-full border border-[var(--accent-success)]/30 bg-[var(--accent-success-soft)] px-2 py-0.5 text-[11px] font-medium text-[var(--accent-success)]">
                    {connectedCount + mcpCount} connected
                  </span>
                )}
              </div>
              <p className="mt-0.5 truncate text-[11.5px] text-[var(--text-secondary)]">
                Connect Composio apps, direct OAuth / API-key MCP servers, and skills
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close apps"
            className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-[var(--text-muted)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
          >
            <X className="h-4 w-4" strokeWidth={1.7} />
          </button>
        </div>

        {/* Tabs + Bot scope picker */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border-hairline)] px-4 py-2.5 sm:px-5">
          <div className="flex flex-wrap items-center gap-1 rounded-full border border-[var(--border-hairline)] bg-[var(--bg-elevated)] p-1">
            {tabs.map((item) => {
              const active = view === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => switchView(item.id)}
                  className={`rounded-full px-3 py-1.5 text-[12px] font-medium transition-colors ${
                    active
                      ? 'bg-[var(--bg-panel)] text-[var(--text-primary)] shadow-xs ring-1 ring-[var(--border-hairline)]'
                      : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                  }`}
                >
                  {item.label}
                </button>
              );
            })}
          </div>

          {bots.length > 0 && (view === 'mcp' || view === 'skills' || view === 'runtime') && (
            <div className="flex items-center gap-2">
              <span className="text-[11px] text-[var(--text-muted)]">Bot</span>
              <select
                value={targetBot?.id ?? ''}
                onChange={(e) => setTargetBotId(e.target.value)}
                className="rounded-full border border-[var(--border-hairline)] bg-[var(--bg-elevated)] px-3 py-1.5 text-[11.5px] text-[var(--text-primary)] focus:border-[var(--accent-primary)] focus:outline-none"
              >
                {bots.map((b) => (
                  <option key={b.id} value={b.id}>
                    {b.name}
                  </option>
                ))}
              </select>
            </div>
          )}
        </div>

        {/* Search Bar */}
        {(view === 'explore' || view === 'skills') && (
          <div className="flex items-center gap-2.5 border-b border-[var(--border-hairline)] px-4 py-2.5 sm:px-5">
            <Search className="h-3.5 w-3.5 shrink-0 text-[var(--text-muted)]" strokeWidth={1.8} />
            <input
              type="text"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder={
                view === 'explore'
                  ? 'Search apps'
                  : 'Search skills (security-audit, repo-audit, docker-triage...)'
              }
              className="w-full bg-transparent text-[13px] text-[var(--text-primary)] placeholder-[var(--text-muted)] focus:outline-none"
            />
          </div>
        )}

        {/* Scrollable Content */}
        <div className="flex-1 overflow-y-auto p-4 sm:p-5">
          {error && (
            <div className="mb-4 flex items-start gap-2 rounded-[12px] border border-[var(--accent-danger)]/30 bg-[var(--accent-danger-soft)] px-3 py-2 text-[12px] text-[var(--accent-danger)]">
              <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" strokeWidth={1.6} />
              <span className="min-w-0 flex-1 break-words">{error}</span>
            </div>
          )}
          {notice && (
            <div className="mb-4 flex items-start gap-2 rounded-[12px] border border-[var(--accent-success)]/30 bg-[var(--accent-success-soft)] px-3 py-2 text-[12px] text-[var(--accent-success)]">
              <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0" strokeWidth={1.6} />
              <span className="min-w-0 flex-1 break-words">{notice}</span>
            </div>
          )}

          {view === 'explore' && (
            <ComposioCatalogSection
              searchQuery={query}
              onStatusChange={(status) => setConnectedCount(status.connectedCount)}
            />
          )}

          {view === 'mcp' && (
            <McpServersSection
              targetBot={targetBot}
              workspace={workspace}
              onWorkspaceUpdated={syncWorkspace}
              onCountChange={setMcpCount}
            />
          )}

          {view === 'installed' && <InstalledAppsView onExplore={() => switchView('explore')} />}

          {view === 'skills' && targetBot && (
            <div className="space-y-5">
              <section>
                <div className="mb-2 flex items-center justify-between">
                  <span className="text-[13px] font-semibold text-[var(--text-primary)]">
                    Installed on {targetBot.name}
                  </span>
                  <span className="text-[11.5px] text-[var(--text-muted)]">
                    You can also ask @chief to install skills
                  </span>
                </div>

                {!workspace || workspace.skills.length === 0 ? (
                  <EmptyState
                    title="No skills yet"
                    description={`No local skills on ${targetBot.name}. Install one from the library or add a URL below.`}
                  />
                ) : (
                  <div className="overflow-hidden rounded-[18px] border border-[var(--border-hairline)] bg-[var(--bg-panel)]">
                    {workspace.skills.map((skill, idx) => (
                      <div key={skill.slug}>
                        {idx > 0 && <div className="mx-3.5 h-px bg-[var(--border-hairline)]" />}
                        <div className="flex items-start justify-between gap-3 px-3.5 py-3">
                          <button
                            type="button"
                            onClick={() => {
                              setSkillSlug(skill.slug);
                              setSkillName(skill.name);
                              setSkillDesc(skill.description);
                              setSkillContent(skill.content);
                            }}
                            className="min-w-0 flex-1 text-left transition-opacity hover:opacity-80"
                          >
                            <div className="text-[13px] font-medium text-[var(--text-primary)]">
                              {skill.name}
                            </div>
                            {skill.description && (
                              <p className="mt-0.5 truncate text-[12px] text-[var(--text-secondary)]">
                                {skill.description}
                              </p>
                            )}
                          </button>
                          <button
                            type="button"
                            disabled={busyKey !== null}
                            onClick={() => void handleDeleteSkill(skill.slug)}
                            title="Delete skill"
                            aria-label={`Delete ${skill.name}`}
                            className="shrink-0 rounded-full p-1.5 text-[var(--text-muted)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--accent-danger)]"
                          >
                            <Trash2 className="h-3.5 w-3.5" strokeWidth={1.6} />
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </section>

              <section>
                <div className="mb-2 text-[13px] font-semibold text-[var(--text-primary)]">
                  Skill library
                </div>
                <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                  {filteredSkillTemplates.map((tpl) => {
                    const installed = installedSkillSlugs.has(tpl.slug.toLowerCase());
                    const isInstalling = busyKey === `tpl-skill:${tpl.slug}`;
                    return (
                      <div
                        key={tpl.slug}
                        className="flex items-start justify-between gap-3 rounded-[16px] border border-[var(--border-hairline)] bg-[var(--bg-elevated)] p-3.5"
                      >
                        <div className="min-w-0 flex-1">
                          <div className="text-[13px] font-medium text-[var(--text-primary)]">
                            {tpl.name}
                          </div>
                          <p className="mt-1 text-[12px] leading-[1.45] text-[var(--text-secondary)]">
                            {tpl.description}
                          </p>
                        </div>

                        {installed ? (
                          <span className="inline-flex shrink-0 items-center gap-1 rounded-full border border-[var(--accent-success)]/30 bg-[var(--accent-success-soft)] px-2.5 py-1 text-[11.5px] font-medium text-[var(--accent-success)]">
                            <Check className="h-3 w-3" strokeWidth={1.75} />
                            <span>Installed</span>
                          </span>
                        ) : (
                          <button
                            type="button"
                            disabled={busyKey !== null}
                            onClick={() => void handleQuickInstallSkill(tpl)}
                            className="inline-flex shrink-0 items-center gap-1 rounded-full bg-[var(--accent-primary)] px-3 py-1.5 text-[11.5px] font-semibold text-white transition-colors hover:bg-[var(--accent-primary-hover)] disabled:opacity-40"
                          >
                            {isInstalling ? (
                              <Loader2 className="h-3 w-3 animate-spin" />
                            ) : (
                              <Download className="h-3 w-3" strokeWidth={1.6} />
                            )}
                            <span>Install</span>
                          </button>
                        )}
                      </div>
                    );
                  })}
                </div>
              </section>

              <section className="rounded-[18px] border border-[var(--border-hairline)] bg-[var(--bg-panel)] p-4">
                <div className="mb-2 flex items-center gap-1.5 text-[13px] font-semibold text-[var(--text-primary)]">
                  <Globe className="h-3.5 w-3.5 text-[var(--accent-primary)]" strokeWidth={1.7} />
                  <span>Import from URL or GitHub</span>
                </div>
                <form onSubmit={handleImportSkillUrl} className="flex flex-col gap-2 sm:flex-row">
                  <input
                    type="url"
                    value={skillUrl}
                    onChange={(e) => setSkillUrl(e.target.value)}
                    placeholder="https://github.com/org/repo/blob/main/skills/my-skill/SKILL.md"
                    className="flex-1 rounded-full border border-[var(--border-hairline)] bg-[var(--bg-elevated)] px-4 py-2 text-[12.5px] text-[var(--text-primary)] placeholder-[var(--text-muted)] focus:border-[var(--accent-primary)] focus:outline-none"
                  />
                  <button
                    type="submit"
                    disabled={busyKey !== null || !skillUrl.trim()}
                    className="inline-flex items-center justify-center gap-1.5 rounded-full bg-[var(--accent-primary)] px-4 py-2 text-[12.5px] font-semibold text-white transition-colors hover:bg-[var(--accent-primary-hover)] disabled:opacity-40"
                  >
                    {busyKey === 'import-skill-url' && (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    )}
                    <span>Import</span>
                  </button>
                </form>
              </section>

              <form
                onSubmit={handleSaveCustomSkill}
                className="space-y-3 rounded-[18px] border border-[var(--border-hairline)] bg-[var(--bg-panel)] p-4"
              >
                <div className="flex items-center justify-between">
                  <span className="text-[13px] font-semibold text-[var(--text-primary)]">
                    {skillSlug ? `Edit skill: ${skillSlug}` : `Write a custom skill for ${targetBot.name}`}
                  </span>
                  {skillSlug && (
                    <button
                      type="button"
                      onClick={() => {
                        setSkillSlug(undefined);
                        setSkillName('');
                        setSkillDesc('');
                        setSkillContent('');
                      }}
                      className="text-[11.5px] text-[var(--text-muted)] hover:text-[var(--text-secondary)]"
                    >
                      Clear
                    </button>
                  )}
                </div>

                <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                  <input
                    type="text"
                    value={skillName}
                    onChange={(e) => setSkillName(e.target.value)}
                    placeholder="Skill name (e.g. sql-optimizer)"
                    className="w-full rounded-[12px] border border-[var(--border-hairline)] bg-[var(--bg-elevated)] px-3 py-2 text-[12.5px] text-[var(--text-primary)] placeholder-[var(--text-muted)] focus:border-[var(--accent-primary)] focus:outline-none"
                  />
                  <input
                    type="text"
                    value={skillDesc}
                    onChange={(e) => setSkillDesc(e.target.value)}
                    placeholder="Description (when should this skill activate?)"
                    className="w-full rounded-[12px] border border-[var(--border-hairline)] bg-[var(--bg-elevated)] px-3 py-2 text-[12.5px] text-[var(--text-primary)] placeholder-[var(--text-muted)] focus:border-[var(--accent-primary)] focus:outline-none"
                  />
                </div>

                <textarea
                  rows={4}
                  value={skillContent}
                  onChange={(e) => setSkillContent(e.target.value)}
                  placeholder="# Skill Instructions (Markdown)"
                  className="w-full resize-none rounded-[12px] border border-[var(--border-hairline)] bg-[var(--bg-elevated)] px-3 py-2 font-mono-tabular text-[12px] leading-[1.55] text-[var(--text-primary)] placeholder-[var(--text-muted)] focus:border-[var(--accent-primary)] focus:outline-none"
                />

                <div className="flex justify-end">
                  <button
                    type="submit"
                    disabled={busyKey !== null || !skillName.trim() || !skillContent.trim()}
                    className="rounded-full bg-[var(--accent-primary)] px-4 py-2 text-[12.5px] font-semibold text-white transition-colors hover:bg-[var(--accent-primary-hover)] disabled:opacity-40"
                  >
                    Save skill
                  </button>
                </div>
              </form>
            </div>
          )}

          {view === 'runtime' && (
            <div className="space-y-3">
              <section className="rounded-[18px] border border-[var(--border-hairline)] bg-[var(--bg-panel)] p-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <div className="text-[13.5px] font-semibold text-[var(--text-primary)]">
                      Bot runtime
                    </div>
                    <p className="mt-1 text-[12px] text-[var(--text-secondary)]">
                      {runtimeAvailable
                        ? 'Active - bots run with Pi Agent built-in tools and Takt bridges.'
                        : 'Unavailable - check the Takt server logs and restart.'}
                    </p>
                  </div>
                  <span
                    className={`rounded-full border px-2.5 py-1 text-[11px] font-medium ${
                      runtimeAvailable
                        ? 'border-[var(--accent-success)]/35 bg-[var(--accent-success-soft)] text-[var(--accent-success)]'
                        : 'border-[var(--accent-danger)]/35 bg-[var(--accent-danger-soft)] text-[var(--accent-danger)]'
                    }`}
                  >
                    {runtimeAvailable ? 'Ready' : 'Offline'}
                  </span>
                </div>
              </section>

              <section className="rounded-[18px] border border-[var(--border-hairline)] bg-[var(--bg-panel)] p-4">
                <div className="mb-1.5 flex items-center justify-between">
                  <span className="text-[13.5px] font-semibold text-[var(--text-primary)]">
                    Model providers
                  </span>
                  <span className="text-[11.5px] text-[var(--text-secondary)]">
                    {providersConnected}/{providersTotal} connected
                  </span>
                </div>
                <p className="text-[12px] leading-[1.55] text-[var(--text-secondary)]">
                  {providersConnected > 0
                    ? 'AI provider credentials are stored encrypted in Takt and used directly by bots.'
                    : 'No AI provider is connected yet. Add an API key or sign in with OAuth to get started.'}
                </p>
                {onOpenProviders && (
                  <button
                    type="button"
                    onClick={onOpenProviders}
                    className="mt-3 rounded-full bg-[var(--accent-primary)] px-3.5 py-1.5 text-[12px] font-semibold text-white transition-colors hover:bg-[var(--accent-primary-hover)]"
                  >
                    Manage providers
                  </button>
                )}
              </section>

              <section className="rounded-[18px] border border-[var(--border-hairline)] bg-[var(--bg-panel)] p-4">
                <div className="mb-1.5 text-[13.5px] font-semibold text-[var(--text-primary)]">
                  Tools &amp; MCP
                </div>
                <p className="text-[12px] leading-[1.55] text-[var(--text-secondary)]">
                  Every run gets Takt's built-in tools (control, tasks, memory, vault) plus any
                  authorized Composio toolkits. Credentials stay encrypted in Takt and are never
                  exposed to bot workspaces.
                </p>
              </section>
            </div>
          )}
        </div>
      </motion.div>
    </div>
  );
}
