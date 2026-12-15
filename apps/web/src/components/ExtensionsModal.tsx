import { useEffect, useMemo, useState } from 'react';
import { motion } from 'motion/react';
import {
  AlertCircle,
  BookOpen,
  Check,
  CheckCircle2,
  Download,
  Globe,
  Loader2,
  Package,
  Plug,
  Search,
  Trash2,
  X,
} from 'lucide-react';
import {
  SKILL_TEMPLATES,
  type Bot,
  type BotSkill,
  type BotWorkspaceMeta,
} from '@takt/shared';
import { api } from '../lib/api';
import { ComposioCatalogSection } from './ComposioCatalogSection';

export type ExtensionsTab = 'plugins-mcp' | 'skills';

interface ExtensionsModalProps {
  bots: Bot[];
  initialBotId: string | null;
  initialTab?: ExtensionsTab;
  runtimeAvailable?: boolean;
  providersConnected?: number;
  providersTotal?: number;
  onClose: () => void;
  onBotWorkspaceUpdated: (botId: string, next: BotWorkspaceMeta) => void;
}

export function ExtensionsModal({
  bots,
  initialBotId,
  initialTab = 'plugins-mcp',
  runtimeAvailable = true,
  providersConnected = 0,
  providersTotal = 0,
  onClose,
  onBotWorkspaceUpdated,
}: ExtensionsModalProps) {
  const [tab, setTab] = useState<ExtensionsTab>(initialTab);
  const [targetBotId, setTargetBotId] = useState<string>(
    initialBotId ?? bots[0]?.id ?? ''
  );
  const [workspace, setWorkspace] = useState<BotWorkspaceMeta | null>(null);
  const [query, setQuery] = useState('');
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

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

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Takt Extensions Studio"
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
        className="flex max-h-[90dvh] w-full max-w-[780px] flex-col overflow-hidden rounded-[10px] border border-[var(--border-hairline)] bg-[var(--bg-panel)] shadow-2xl"
      >
        {/* Header */}
        <div className="flex items-center justify-between border-b border-[var(--border-hairline)] px-4 py-3.5 sm:px-5">
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <Package className="h-4 w-4 text-[#0099FF]" strokeWidth={1.5} />
              <h2 className="font-display truncate text-[16px] font-semibold text-[var(--text-primary)]">
                Extensions Studio
              </h2>
            </div>
            <p className="mt-0.5 truncate font-mono-tabular text-[11px] text-[var(--text-muted)]">
              Pi runtime, model providers, Composio tools, and Skills
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded p-1 text-[var(--text-muted)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
          >
            <X className="h-4 w-4" strokeWidth={1.5} />
          </button>
        </div>

        {/* Tabs + Target Bot Selector */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border-hairline)] bg-[var(--bg-input)] px-4 sm:px-5">
          <div className="flex">
            <button
              type="button"
              onClick={() => {
                setTab('plugins-mcp');
                setError(null);
                setNotice(null);
              }}
              className={`flex items-center gap-1.5 border-b-2 px-3 py-2.5 font-mono-tabular text-[12px] transition-colors ${
                tab === 'plugins-mcp'
                  ? 'border-[#0099FF] text-[var(--text-primary)]'
                  : 'border-transparent text-[var(--text-muted)] hover:text-[var(--text-secondary)]'
              }`}
            >
              <Plug className="h-3.5 w-3.5" strokeWidth={1.5} />
              <span>Pi &amp; MCP</span>
            </button>
            <button
              type="button"
              onClick={() => {
                setTab('skills');
                setError(null);
                setNotice(null);
              }}
              className={`flex items-center gap-1.5 border-b-2 px-3 py-2.5 font-mono-tabular text-[12px] transition-colors ${
                tab === 'skills'
                  ? 'border-[#0099FF] text-[var(--text-primary)]'
                  : 'border-transparent text-[var(--text-muted)] hover:text-[var(--text-secondary)]'
              }`}
            >
              <BookOpen className="h-3.5 w-3.5" strokeWidth={1.5} />
              <span>Skills ({workspace?.skills.length ?? 0})</span>
            </button>
          </div>

          {/* Bot scope picker */}
          {bots.length > 0 && (
            <div className="flex items-center gap-2 py-1.5">
              <span className="font-mono-tabular text-[10.5px] uppercase tracking-[0.06em] text-[var(--text-muted)]">
                Bot:
              </span>
              <select
                value={targetBot?.id ?? ''}
                onChange={(e) => setTargetBotId(e.target.value)}
                className="rounded-[5px] border border-[var(--border-hairline)] bg-[var(--bg-elevated)] px-2 py-1 font-mono-tabular text-[11.5px] text-[var(--text-primary)] focus:border-[var(--border-strong)] focus:outline-none"
              >
                {bots.map((b) => (
                  <option key={b.id} value={b.id}>
                    {b.handle} ({b.name})
                  </option>
                ))}
              </select>
            </div>
          )}
        </div>

        {/* Search Bar */}
        <div className="flex items-center gap-2.5 border-b border-[var(--border-hairline)] bg-[var(--bg-panel)] px-4 py-2 sm:px-5">
          <Search className="h-3.5 w-3.5 text-[var(--text-muted)]" strokeWidth={1.5} />
          <input
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={
              tab === 'plugins-mcp'
                ? 'Search Composio toolkits'
                : 'Search skill library (security-audit, repo-audit, docker-triage...)'
            }
            className="w-full bg-transparent text-[13px] text-[var(--text-primary)] placeholder-[var(--text-muted)] focus:outline-none"
          />
        </div>

        {/* Scrollable Content */}
        <div className="flex-1 space-y-5 overflow-y-auto p-4 sm:p-5">
          {error && (
            <div className="flex items-start gap-2 rounded-[6px] border border-[rgba(217,83,79,0.35)] bg-[rgba(217,83,79,0.1)] px-3 py-2 font-mono-tabular text-[12px] text-[#E68A87]">
              <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" strokeWidth={1.5} />
              <span className="min-w-0 flex-1 break-words">{error}</span>
            </div>
          )}
          {notice && (
            <div className="flex items-start gap-2 rounded-[6px] border border-[rgba(95,167,119,0.35)] bg-[rgba(95,167,119,0.1)] px-3 py-2 font-mono-tabular text-[12px] text-[#8AC99E]">
              <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0" strokeWidth={1.5} />
              <span className="min-w-0 flex-1 break-words">{notice}</span>
            </div>
          )}

          {tab === 'plugins-mcp' ? (
            <div className="space-y-4">
              <section className="rounded-[8px] border border-[var(--border-hairline)] bg-[var(--bg-input)] p-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <div className="font-display text-[13.5px] font-semibold text-[var(--text-primary)]">
                      Pi Agent runtime
                    </div>
                    <p className="mt-1 font-mono-tabular text-[11.5px] text-[var(--text-muted)]">
                      {runtimeAvailable
                        ? 'Active - Takt runs bots with Pi Agent built-in tools and Takt MCP bridges.'
                        : 'Unavailable - Check the Takt server logs and restart.'}
                    </p>
                  </div>
                  <span
                    className={`rounded-full border px-2.5 py-1 font-mono-tabular text-[11px] ${
                      runtimeAvailable
                        ? 'border-[rgba(95,167,119,0.4)] bg-[rgba(95,167,119,0.12)] text-[#8AC99E]'
                        : 'border-[rgba(217,83,79,0.4)] bg-[rgba(217,83,79,0.12)] text-[#E68A87]'
                    }`}
                  >
                    {runtimeAvailable ? 'Pi ready' : 'Pi offline'}
                  </span>
                </div>
              </section>

              <section className="rounded-[8px] border border-[var(--border-hairline)] bg-[var(--bg-input)] p-4">
                <div className="mb-2 font-mono-tabular text-[10.5px] uppercase tracking-[0.08em] text-[var(--text-muted)]">
                  Model providers ({providersConnected}/{providersTotal} connected)
                </div>
                <p className="font-mono-tabular text-[12px] leading-relaxed text-[var(--text-secondary)]">
                  {providersConnected > 0
                    ? 'AI provider credentials are stored encrypted in Takt and used directly by Pi Agent. Manage providers and models from Provider Connections.'
                    : 'No AI provider is connected yet. Open Provider Connections to add an API key or sign in with OAuth.'}
                </p>
              </section>

              <section className="rounded-[8px] border border-[var(--border-hairline)] bg-[var(--bg-input)] p-4">
                <div className="mb-2 font-mono-tabular text-[10.5px] uppercase tracking-[0.08em] text-[var(--text-muted)]">
                  MCP tools on Pi
                </div>
                <p className="font-mono-tabular text-[12px] leading-relaxed text-[var(--text-secondary)]">
                  Every Pi run receives Takt internal MCP servers (control, tasks, memory, and vault) plus any authorized
                  Composio MCP toolkits. Provider credentials stay encrypted in Takt and are never exposed to bot workspaces.
                </p>
              </section>

              <ComposioCatalogSection searchQuery={query} />
            </div>
          ) : (
            /* SKILLS TAB */
            targetBot && (
              <>
                {/* Installed Skills on Target Bot */}
                <section>
                  <div className="mb-2 flex items-center justify-between">
                    <span className="font-mono-tabular text-[10.5px] uppercase tracking-[0.08em] text-[var(--text-muted)]">
                      Installed on {targetBot.handle} (.agents/skills/)
                    </span>
                    <span className="font-mono-tabular text-[10.5px] text-[var(--text-muted)]">
                      Tip: You can also ask @chief to install skills
                    </span>
                  </div>

                  {!workspace || workspace.skills.length === 0 ? (
                    <p className="rounded-[6px] border border-[var(--border-hairline)] bg-[var(--bg-input)] px-3 py-2.5 font-mono-tabular text-[12px] text-[var(--text-muted)]">
                      No local skills on {targetBot.handle} yet. Install one from the library or URL below.
                    </p>
                  ) : (
                    <div className="divide-y divide-[var(--border-hairline)] rounded-[6px] border border-[var(--border-hairline)] bg-[var(--bg-input)]">
                      {workspace.skills.map((skill) => (
                        <div
                          key={skill.slug}
                          className="flex items-start justify-between gap-3 px-3.5 py-2.5"
                        >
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
                            <div className="font-mono-tabular text-[12.5px] font-medium text-[var(--text-primary)]">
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
                            className="shrink-0 rounded p-1 text-[var(--text-muted)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[#E68A87]"
                          >
                            <Trash2 className="h-3.5 w-3.5" strokeWidth={1.5} />
                          </button>
                        </div>
                      ))}
                    </div>
                  )}
                </section>

                {/* 1-Click Curated Skill Library */}
                <section>
                  <div className="mb-2 font-mono-tabular text-[10.5px] uppercase tracking-[0.08em] text-[var(--text-muted)]">
                    Skill Library (1-Click Install to {targetBot.handle})
                  </div>
                  <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                    {filteredSkillTemplates.map((tpl) => {
                      const installed = installedSkillSlugs.has(tpl.slug.toLowerCase());
                      const isInstalling = busyKey === `tpl-skill:${tpl.slug}`;
                      return (
                        <div
                          key={tpl.slug}
                          className="flex items-start justify-between gap-3 rounded-[6px] border border-[var(--border-hairline)] bg-[var(--bg-input)] p-3"
                        >
                          <div className="min-w-0 flex-1">
                            <div className="font-mono-tabular text-[12.5px] font-medium text-[var(--text-primary)]">
                              {tpl.name}
                            </div>
                            <p className="mt-1 text-[12px] leading-[1.45] text-[var(--text-secondary)]">
                              {tpl.description}
                            </p>
                          </div>

                          {installed ? (
                            <span className="inline-flex shrink-0 items-center gap-1 rounded-[5px] border border-[rgba(95,167,119,0.3)] bg-[rgba(95,167,119,0.1)] px-2 py-1 font-mono-tabular text-[11px] text-[#8AC99E]">
                              <Check className="h-3 w-3" strokeWidth={1.75} />
                              <span>Installed</span>
                            </span>
                          ) : (
                            <button
                              type="button"
                              disabled={busyKey !== null}
                              onClick={() => void handleQuickInstallSkill(tpl)}
                              className="inline-flex shrink-0 items-center gap-1 rounded-[5px] border border-[var(--border-hairline)] bg-[var(--bg-elevated)] px-2.5 py-1 font-mono-tabular text-[11px] text-[var(--text-primary)] transition-colors hover:border-[#0099FF] hover:bg-[#0099FF] hover:text-white disabled:opacity-40"
                            >
                              {isInstalling ? (
                                <Loader2 className="h-3 w-3 animate-spin" />
                              ) : (
                                <Download className="h-3 w-3" strokeWidth={1.5} />
                              )}
                              <span>Install</span>
                            </button>
                          )}
                        </div>
                      );
                    })}
                  </div>
                </section>

                {/* Install Skill from URL / GitHub */}
                <section className="rounded-[8px] border border-[var(--border-hairline)] bg-[var(--bg-input)] p-3.5">
                  <div className="mb-2 flex items-center gap-1.5 font-mono-tabular text-[10.5px] uppercase tracking-[0.08em] text-[var(--text-muted)]">
                    <Globe className="h-3 w-3" strokeWidth={1.5} />
                    <span>Import SKILL.md from URL or GitHub</span>
                  </div>
                  <form onSubmit={handleImportSkillUrl} className="flex flex-col gap-2 sm:flex-row">
                    <input
                      type="url"
                      value={skillUrl}
                      onChange={(e) => setSkillUrl(e.target.value)}
                      placeholder="https://github.com/org/repo/blob/main/skills/my-skill/SKILL.md"
                      className="flex-1 rounded-[6px] border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3 py-1.5 font-mono-tabular text-[12px] text-[var(--text-primary)] placeholder-[#4E4E4E] focus:border-[var(--border-strong)] focus:outline-none"
                    />
                    <button
                      type="submit"
                      disabled={busyKey !== null || !skillUrl.trim()}
                      className="inline-flex items-center justify-center gap-1.5 rounded-[6px] bg-[#0099FF] px-3.5 py-1.5 text-[12.5px] font-medium text-white transition-colors hover:bg-[#19A3FF] disabled:opacity-40"
                    >
                      {busyKey === 'import-skill-url' && (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      )}
                      <span>Import</span>
                    </button>
                  </form>
                </section>

                {/* Author Custom SKILL.md */}
                <form
                  onSubmit={handleSaveCustomSkill}
                  className="space-y-3 rounded-[8px] border border-[var(--border-hairline)] bg-[var(--bg-input)] p-3.5"
                >
                  <div className="flex items-center justify-between">
                    <span className="font-mono-tabular text-[11px] uppercase tracking-[0.06em] text-[var(--text-secondary)]">
                      {skillSlug ? `Edit Skill: ${skillSlug}` : `Author Custom Skill for ${targetBot.handle}`}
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
                        className="font-mono-tabular text-[11px] text-[var(--text-muted)] hover:text-[var(--text-secondary)]"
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
                      placeholder="Skill slug (e.g. sql-optimizer)"
                      className="w-full rounded-[6px] border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3 py-1.5 font-mono-tabular text-[12px] text-[var(--text-primary)] placeholder-[#4E4E4E] focus:border-[var(--border-strong)] focus:outline-none"
                    />
                    <input
                      type="text"
                      value={skillDesc}
                      onChange={(e) => setSkillDesc(e.target.value)}
                      placeholder="Description (when should this skill activate?)"
                      className="w-full rounded-[6px] border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3 py-1.5 text-[12px] text-[var(--text-primary)] placeholder-[#4E4E4E] focus:border-[var(--border-strong)] focus:outline-none"
                    />
                  </div>

                  <textarea
                    rows={4}
                    value={skillContent}
                    onChange={(e) => setSkillContent(e.target.value)}
                    placeholder="# Skill Instructions (Markdown)"
                    className="w-full resize-none rounded-[6px] border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3 py-2 font-mono-tabular text-[12px] leading-[1.55] text-[var(--text-primary)] placeholder-[#4E4E4E] focus:border-[var(--border-strong)] focus:outline-none"
                  />

                  <div className="flex justify-end">
                    <button
                      type="submit"
                      disabled={busyKey !== null || !skillName.trim() || !skillContent.trim()}
                      className="rounded-[6px] bg-[#0099FF] px-3.5 py-1.5 text-[12.5px] font-medium text-white transition-colors hover:bg-[#19A3FF] disabled:opacity-40"
                    >
                      Save SKILL.md
                    </button>
                  </div>
                </form>
              </>
            )
          )}
        </div>
      </motion.div>
    </div>
  );
}
