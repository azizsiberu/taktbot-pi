import { useEffect, useMemo, useState } from 'react';
import {
  Activity,
  ArrowLeft,
  Bell,
  BookOpen,
  ChevronRight,
  Clock,
  Download,
  FileText,
  FolderOpen,
  Image as ImageIcon,
  Link2,
  Loader2,
  Monitor,
  Pin,
  Plug,
  Plus,
  RotateCcw,
  Search,
  Settings,
  Sparkles,
  Square,
  Star,
  X,
} from 'lucide-react';
import type {
  ActiveRunInfo,
  Bot,
  BotLibraryItem,
  BotWorkspaceMeta,
  MemoryContextPreview,
  PermissionMode,
  PiModelOption,
  Room,
  Routine,
  UpdateBotInput,
  UsageResponse,
} from '@takt/shared';
import { api } from '../lib/api';
import { shortenPath } from '../lib/format';
import { BotAvatar } from './BotAvatar';
import { EmptyState } from './ui/EmptyState';
import { GroupedCard, GroupedRow } from './ui/GroupedCard';
import { SegmentedControl } from './ui/SegmentedControl';
import { Toggle } from './ui/Toggle';

interface RightInspectorProps {
  bot: Bot | null;
  room: Room | null;
  workspaceMeta: BotWorkspaceMeta | null;
  agentRuntime?: 'pi';
  models?: PiModelOption[];
  piModels: PiModelOption[];
  providerStatus?: { connected: number; total: number };
  usage: UsageResponse | null;
  activeRuns: ActiveRunInfo[];
  memoryRefreshTick?: number;
  onCloseMobile: () => void;
  onEditBot: (bot: Bot) => void;
  onOpenExtensions: (tab: 'plugins-mcp' | 'skills') => void;
  onOpenProviders: () => void;
  onOpenKnowledge: (opts?: { entryId?: string; createNew?: boolean }) => void;
  onOpenUsage: () => void;
  onOpenRoutines?: () => void;
  onOpenFile: (botId: string, fileRef: string, label?: string) => void;
  onQuickUpdateBot: (botId: string, patch: UpdateBotInput) => Promise<void>;
  onResetSession: (roomId: string, botId: string) => Promise<void>;
  onCancelRun: (runId: string) => void;
}

const PERMISSION_OPTIONS: Array<{ value: PermissionMode; label: string }> = [
  { value: 'read-only', label: 'Read only (search & read tools)' },
  { value: 'workspace', label: 'Workspace (edit inside bot workspace)' },
  { value: 'sandbox', label: 'Sandbox (all tools, restricted shell)' },
  { value: 'full', label: 'Full access (all tools)' },
];

type ProfileView =
  | 'overview'
  | 'library'
  | 'skills'
  | 'routines'
  | 'channels'
  | 'runtime'
  | 'files'
  | 'memory';

const VIEW_TITLES: Record<ProfileView, string> = {
  overview: 'Bot profile',
  library: 'Library',
  skills: 'Skills',
  routines: 'Routines',
  channels: 'Channels',
  runtime: 'Computer',
  files: 'Files',
  memory: 'Memory',
};

const CHANNELS = [
  { name: 'Slack', description: 'Chat with this bot in Slack channels and DMs.' },
  { name: 'Telegram', description: 'Reach this bot from Telegram chats.' },
  { name: 'Discord', description: 'Bring this bot into your Discord server.' },
];

function formatWhen(iso: string | null): string {
  if (!iso) return '';
  const ts = Date.parse(iso);
  if (!Number.isFinite(ts)) return '';
  const d = new Date(ts);
  return d.toLocaleString(undefined, {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

const BOOKMARKS_KEY = 'takt.libraryBookmarks';

function loadBookmarks(): Set<string> {
  try {
    const raw = window.localStorage.getItem(BOOKMARKS_KEY);
    if (!raw) return new Set();
    const parsed = JSON.parse(raw) as unknown;
    return new Set(Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === 'string') : []);
  } catch {
    return new Set();
  }
}

export function RightInspector({
  bot,
  room,
  workspaceMeta,
  piModels,
  providerStatus,
  activeRuns,
  memoryRefreshTick = 0,
  onCloseMobile,
  onEditBot,
  onOpenExtensions,
  onOpenProviders,
  onOpenKnowledge,
  onOpenUsage,
  onOpenRoutines,
  onOpenFile,
  onQuickUpdateBot,
  onResetSession,
  onCancelRun,
}: RightInspectorProps) {
  const [view, setView] = useState<ProfileView>('overview');
  const [resetting, setResetting] = useState(false);
  const [memoryCtx, setMemoryCtx] = useState<MemoryContextPreview | null>(null);

  const [routines, setRoutines] = useState<Routine[]>([]);
  const [routinesLoaded, setRoutinesLoaded] = useState(false);
  const [routineBusyId, setRoutineBusyId] = useState<string | null>(null);

  const [libraryItems, setLibraryItems] = useState<BotLibraryItem[]>([]);
  const [libraryLoading, setLibraryLoading] = useState(false);
  const [libraryLoaded, setLibraryLoaded] = useState(false);
  const [libraryTab, setLibraryTab] = useState<'all' | 'media' | 'links' | 'files'>('all');
  const [libraryQuery, setLibraryQuery] = useState('');
  const [bookmarks, setBookmarks] = useState<Set<string>>(() => loadBookmarks());

  const [notificationsEnabled, setNotificationsEnabled] = useState(true);

  useEffect(() => {
    setView('overview');
    setLibraryItems([]);
    setLibraryLoaded(false);
    setLibraryTab('all');
    setLibraryQuery('');
  }, [bot?.id]);

  useEffect(() => {
    if (!bot) return;
    try {
      setNotificationsEnabled(
        window.localStorage.getItem(`takt.botNotify.${bot.id}`) !== '0'
      );
    } catch {
      setNotificationsEnabled(true);
    }
  }, [bot?.id]);

  useEffect(() => {
    let active = true;
    void api
      .getMemoryContext(room?.id ?? null, bot?.id ?? null)
      .then((res) => {
        if (active) setMemoryCtx(res.context);
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [room?.id, bot?.id, memoryRefreshTick]);

  useEffect(() => {
    if (!bot) return;
    let active = true;
    setRoutinesLoaded(false);
    void api
      .getRoutines()
      .then((res) => {
        if (active) setRoutines(res.routines);
      })
      .catch(() => {})
      .finally(() => {
        if (active) setRoutinesLoaded(true);
      });
    return () => {
      active = false;
    };
  }, [bot?.id]);

  useEffect(() => {
    if (view !== 'library' || !bot) return;
    let active = true;
    setLibraryLoading(true);
    void api
      .getBotLibrary(bot.id)
      .then((res) => {
        if (active) setLibraryItems(res.items);
      })
      .catch(() => {
        if (active) setLibraryItems([]);
      })
      .finally(() => {
        if (active) {
          setLibraryLoading(false);
          setLibraryLoaded(true);
        }
      });
    return () => {
      active = false;
    };
  }, [view, bot?.id]);

  const groupedPiModels = useMemo(() => {
    const groups = new Map<string, PiModelOption[]>();
    for (const model of piModels) {
      const list = groups.get(model.providerId) ?? [];
      list.push(model);
      groups.set(model.providerId, list);
    }
    return Array.from(groups.entries());
  }, [piModels]);

  const botSession =
    room && bot ? room.sessions?.find((s) => s.botId === bot.id) ?? null : null;

  const activeRun = bot
    ? activeRuns.find((r) => r.botId === bot.id && (!room || r.roomId === room.id)) ??
      activeRuns.find((r) => r.botId === bot.id) ??
      null
    : null;

  const workspaceFiles = workspaceMeta?.workspaceFiles.filter((f) => !f.endsWith('/')) ?? [];
  const skills = workspaceMeta?.skills ?? [];

  const botRoutines = useMemo(
    () => routines.filter((r) => r.botId === bot?.id),
    [routines, bot?.id]
  );
  const activeRoutineCount = botRoutines.filter((r) => r.enabled).length;

  const workspaceFileItems = useMemo<BotLibraryItem[]>(
    () =>
      workspaceFiles.map((name) => ({
        id: `ws:${name}`,
        kind: 'file',
        name,
        subtitle: 'Workspace file',
        createdAt: '',
      })),
    [workspaceFiles]
  );

  const allLibraryItems = useMemo(
    () => [...libraryItems, ...workspaceFileItems],
    [libraryItems, workspaceFileItems]
  );

  const filteredLibrary = useMemo(() => {
    const q = libraryQuery.trim().toLowerCase();
    return allLibraryItems.filter((item) => {
      if (libraryTab === 'media' && item.kind !== 'media') return false;
      if (libraryTab === 'links' && item.kind !== 'link') return false;
      if (libraryTab === 'files' && item.kind !== 'file') return false;
      if (!q) return true;
      return (
        item.name.toLowerCase().includes(q) ||
        (item.subtitle ?? '').toLowerCase().includes(q) ||
        (item.roomTitle ?? '').toLowerCase().includes(q)
      );
    });
  }, [allLibraryItems, libraryTab, libraryQuery]);

  const toggleBookmark = (id: string) => {
    setBookmarks((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      try {
        window.localStorage.setItem(BOOKMARKS_KEY, JSON.stringify([...next]));
      } catch {
        // ignore storage errors
      }
      return next;
    });
  };

  const toggleNotifications = (next: boolean) => {
    setNotificationsEnabled(next);
    if (!bot) return;
    try {
      window.localStorage.setItem(`takt.botNotify.${bot.id}`, next ? '1' : '0');
    } catch {
      // ignore storage errors
    }
  };

  const handleToggleRoutine = async (routine: Routine) => {
    if (routineBusyId) return;
    setRoutineBusyId(routine.id);
    try {
      const res = await api.updateRoutine(routine.id, { enabled: !routine.enabled });
      setRoutines((prev) =>
        prev.map((item) => (item.id === routine.id ? res.routine : item))
      );
    } catch {
      // keep previous state on failure
    } finally {
      setRoutineBusyId(null);
    }
  };

  const handleReset = async () => {
    if (!room || !bot || resetting) return;
    setResetting(true);
    try {
      await onResetSession(room.id, bot.id);
    } finally {
      setResetting(false);
    }
  };

  const handleOpenLibraryItem = (item: BotLibraryItem) => {
    if (!bot) return;
    if (item.id.startsWith('ws:')) {
      onOpenFile(bot.id, `workspace/${item.name}`, item.name);
      return;
    }
    if (item.url) {
      window.open(item.url, '_blank', 'noopener,noreferrer');
    }
  };

  return (
    <div className="flex h-full w-full flex-col bg-[var(--bg-panel)]">
      {/* Header */}
      <div className="flex h-[60px] shrink-0 items-center justify-between gap-2 border-b border-[var(--border-hairline)] px-4">
        <div className="flex min-w-0 items-center gap-1.5">
          {view !== 'overview' && (
            <button
              type="button"
              onClick={() => setView('overview')}
              aria-label="Back to profile"
              className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
            >
              <ArrowLeft className="h-4 w-4" strokeWidth={1.8} />
            </button>
          )}
          <span className="truncate font-display text-[15px] font-bold text-[var(--text-primary)]">
            {VIEW_TITLES[view]}
          </span>
        </div>
        <div className="flex shrink-0 items-center gap-1.5">
          {bot && (
            <button
              type="button"
              onClick={() => onEditBot(bot)}
              title="Edit bot"
              aria-label="Edit bot"
              className="flex h-8 w-8 items-center justify-center rounded-full border border-[var(--border-hairline)] bg-[var(--bg-elevated)] text-[var(--text-secondary)] transition-colors hover:border-[var(--border-strong)] hover:text-[var(--text-primary)]"
            >
              <Settings className="h-3.5 w-3.5" strokeWidth={1.7} />
            </button>
          )}
          <button
            type="button"
            onClick={onCloseMobile}
            aria-label="Close profile"
            className="flex h-8 w-8 items-center justify-center rounded-full border border-[var(--border-hairline)] bg-[var(--bg-elevated)] text-[var(--text-secondary)] transition-colors hover:border-[var(--border-strong)] hover:text-[var(--text-primary)]"
          >
            <X className="h-3.5 w-3.5" strokeWidth={1.8} />
          </button>
        </div>
      </div>

      {!bot ? (
        <div className="flex flex-1 items-center justify-center p-4">
          <EmptyState
            title="No bot selected"
            description="Select a bot to view its profile."
          />
        </div>
      ) : (
        <div className="flex flex-1 flex-col gap-3 overflow-y-auto p-4 pb-safe">
          {view === 'overview' && (
            <>
              <div className="flex flex-col items-center gap-2 pt-1 text-center">
                <BotAvatar
                  id={bot.id}
                  name={bot.name}
                  color={bot.color}
                  isChief={bot.id === 'bot_chief'}
                  size={64}
                />
                <div className="min-w-0">
                  <div className="truncate font-display text-[19px] font-bold tracking-[-0.02em] text-[var(--text-primary)]">
                    {bot.name}
                  </div>
                  <div className="mt-0.5 truncate text-[12px] text-[var(--text-secondary)]">
                    {bot.tagline || bot.handle}
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => onEditBot(bot)}
                  className="mt-1 inline-flex items-center gap-1.5 rounded-full border border-[var(--border-hairline)] bg-[var(--bg-elevated)] px-3.5 py-1.5 text-[12px] font-medium text-[var(--text-primary)] transition-colors hover:border-[var(--border-strong)] hover:bg-[var(--bg-hover)]"
                >
                  <Settings className="h-3.5 w-3.5" strokeWidth={1.7} />
                  <span>Edit</span>
                </button>
              </div>

              <GroupedCard>
                <GroupedRow
                  icon={<BookOpen className="h-4 w-4" strokeWidth={1.7} />}
                  title="Library"
                  subtitle="Files, links, and media from chats"
                  trailing={<ChevronRight className="h-4 w-4 text-[var(--text-muted)]" strokeWidth={1.7} />}
                  onClick={() => setView('library')}
                />
              </GroupedCard>

              <GroupedCard>
                <GroupedRow
                  icon={<Monitor className="h-4 w-4" strokeWidth={1.7} />}
                  title="Computer"
                  subtitle={activeRun ? 'Running a task' : 'Idle'}
                  trailing={
                    <span
                      className={`inline-flex items-center gap-1.5 text-[11.5px] font-medium ${
                        activeRun ? 'text-[var(--accent-primary)]' : 'text-[var(--accent-success)]'
                      }`}
                    >
                      <span
                        className={`h-1.5 w-1.5 rounded-full ${
                          activeRun
                            ? 'bg-[var(--accent-primary)] animate-takt-pulse'
                            : 'bg-[var(--accent-success)]'
                        }`}
                      />
                      {activeRun ? 'Running' : 'Idle'}
                    </span>
                  }
                  onClick={() => setView('runtime')}
                />
                <div className="mx-3.5 h-px bg-[var(--border-hairline)]" />
                <GroupedRow
                  icon={<Plug className="h-4 w-4" strokeWidth={1.7} />}
                  title="Channels"
                  subtitle="Slack, Telegram & more"
                  trailing={<ChevronRight className="h-4 w-4 text-[var(--text-muted)]" strokeWidth={1.7} />}
                  onClick={() => setView('channels')}
                />
              </GroupedCard>

              <GroupedCard>
                <GroupedRow
                  icon={<Clock className="h-4 w-4" strokeWidth={1.7} />}
                  title="Routines"
                  subtitle={
                    botRoutines.length > 0
                      ? `${activeRoutineCount} active of ${botRoutines.length}`
                      : 'No routines yet'
                  }
                  trailing={<ChevronRight className="h-4 w-4 text-[var(--text-muted)]" strokeWidth={1.7} />}
                  onClick={() => setView('routines')}
                />
                <div className="mx-3.5 h-px bg-[var(--border-hairline)]" />
                <GroupedRow
                  icon={<Sparkles className="h-4 w-4" strokeWidth={1.7} />}
                  title="Skills"
                  subtitle={`${skills.length} installed`}
                  trailing={<ChevronRight className="h-4 w-4 text-[var(--text-muted)]" strokeWidth={1.7} />}
                  onClick={() => setView('skills')}
                />
              </GroupedCard>

              <GroupedCard>
                <GroupedRow
                  icon={<Bell className="h-4 w-4" strokeWidth={1.7} />}
                  title="Notifications"
                  subtitle="Notify me about replies"
                  trailing={
                    <Toggle
                      checked={notificationsEnabled}
                      onChange={toggleNotifications}
                      label="Notifications"
                    />
                  }
                />
              </GroupedCard>

              <GroupedCard>
                <GroupedRow
                  icon={<Pin className="h-4 w-4" strokeWidth={1.7} />}
                  title="Memory"
                  subtitle="Pinned context and notes"
                  trailing={<ChevronRight className="h-4 w-4 text-[var(--text-muted)]" strokeWidth={1.7} />}
                  onClick={() => setView('memory')}
                />
                <div className="mx-3.5 h-px bg-[var(--border-hairline)]" />
                <GroupedRow
                  icon={<FolderOpen className="h-4 w-4" strokeWidth={1.7} />}
                  title="Files"
                  subtitle={`${workspaceFiles.length} workspace files`}
                  trailing={<ChevronRight className="h-4 w-4 text-[var(--text-muted)]" strokeWidth={1.7} />}
                  onClick={() => setView('files')}
                />
                <div className="mx-3.5 h-px bg-[var(--border-hairline)]" />
                <GroupedRow
                  icon={<Activity className="h-4 w-4" strokeWidth={1.7} />}
                  title="Usage & quota"
                  subtitle="Token usage and limits"
                  trailing={<ChevronRight className="h-4 w-4 text-[var(--text-muted)]" strokeWidth={1.7} />}
                  onClick={onOpenUsage}
                />
              </GroupedCard>
            </>
          )}

          {view === 'library' && (
            <div className="flex min-h-0 flex-1 flex-col gap-3">
              <div className="relative">
                <Search
                  className="pointer-events-none absolute top-1/2 left-3 h-3.5 w-3.5 -translate-y-1/2 text-[var(--text-muted)]"
                  strokeWidth={1.8}
                />
                <input
                  type="text"
                  value={libraryQuery}
                  onChange={(e) => setLibraryQuery(e.target.value)}
                  placeholder="Search library"
                  className="w-full rounded-full border border-[var(--border-hairline)] bg-[var(--bg-elevated)] py-2 pr-3 pl-8 text-[12.5px] text-[var(--text-primary)] placeholder-[var(--text-muted)] outline-none focus:border-[var(--accent-primary)]"
                />
              </div>

              <SegmentedControl
                options={[
                  { id: 'all', label: 'All' },
                  { id: 'media', label: 'Media' },
                  { id: 'links', label: 'Links' },
                  { id: 'files', label: 'Files' },
                ]}
                value={libraryTab}
                onChange={(next) => setLibraryTab(next)}
              />

              {libraryLoading && !libraryLoaded ? (
                <div className="flex items-center justify-center gap-2 py-8 text-[12px] text-[var(--text-muted)]">
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  <span>Loading library…</span>
                </div>
              ) : filteredLibrary.length === 0 ? (
                <EmptyState
                  icon={<BookOpen className="h-4 w-4" strokeWidth={1.7} />}
                  title="Nothing here yet"
                  description="Files, links, and media shared in this bot's chats will appear here."
                />
              ) : (
                <div className="flex flex-col gap-1.5">
                  {filteredLibrary.map((item) => (
                    <div
                      key={item.id}
                      className="flex items-center gap-2 rounded-[14px] border border-[var(--border-hairline)] bg-[var(--bg-elevated)] p-2 pl-2.5 transition-colors hover:border-[var(--border-strong)]"
                    >
                      <button
                        type="button"
                        onClick={() => handleOpenLibraryItem(item)}
                        className="flex min-w-0 flex-1 items-center gap-2.5 text-left"
                      >
                        <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-[10px] bg-[var(--bg-panel)] text-[var(--text-secondary)]">
                          {item.kind === 'media' ? (
                            <ImageIcon className="h-4 w-4" strokeWidth={1.7} />
                          ) : item.kind === 'link' ? (
                            <Link2 className="h-4 w-4" strokeWidth={1.7} />
                          ) : (
                            <FileText className="h-4 w-4" strokeWidth={1.7} />
                          )}
                        </span>
                        <span className="min-w-0 flex-1">
                          <span className="block truncate text-[12.5px] font-medium text-[var(--text-primary)]">
                            {item.name}
                          </span>
                          <span className="block truncate text-[11px] text-[var(--text-secondary)]">
                            {item.roomTitle
                              ? `${item.roomTitle}${
                                  item.kind === 'link' && item.url ? ` · ${item.url}` : ''
                                }`
                              : item.subtitle || item.kind}
                          </span>
                        </span>
                      </button>
                      <button
                        type="button"
                        onClick={() => toggleBookmark(item.id)}
                        title={bookmarks.has(item.id) ? 'Remove bookmark' : 'Bookmark'}
                        aria-label="Bookmark"
                        className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-full transition-colors hover:bg-[var(--bg-hover)] ${
                          bookmarks.has(item.id)
                            ? 'text-[var(--accent-warn)]'
                            : 'text-[var(--text-muted)] hover:text-[var(--text-primary)]'
                        }`}
                      >
                        <Star
                          className={`h-3.5 w-3.5 ${bookmarks.has(item.id) ? 'fill-current' : ''}`}
                          strokeWidth={1.7}
                        />
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          {view === 'skills' && (
            <div className="flex flex-col gap-2.5">
              <div className="flex items-center justify-between">
                <span className="text-[12px] text-[var(--text-secondary)]">
                  {skills.length} installed
                </span>
                <button
                  type="button"
                  onClick={() => onOpenExtensions('skills')}
                  className="inline-flex items-center gap-1 rounded-full bg-[var(--accent-primary)] px-3 py-1.5 text-[12px] font-semibold text-white transition-colors hover:bg-[var(--accent-primary-hover)]"
                >
                  <Plus className="h-3.5 w-3.5" strokeWidth={2} />
                  <span>Add skill</span>
                </button>
              </div>

              {skills.length === 0 ? (
                <EmptyState
                  icon={<Sparkles className="h-4 w-4" strokeWidth={1.7} />}
                  title="No skills yet"
                  description="Add skills to extend what this bot can do."
                  action={
                    <button
                      type="button"
                      onClick={() => onOpenExtensions('skills')}
                      className="rounded-full border border-[var(--border-strong)] bg-[var(--bg-panel)] px-3 py-1.5 text-[11.5px] font-medium text-[var(--text-primary)] transition-colors hover:bg-[var(--bg-hover)]"
                    >
                      Browse skills
                    </button>
                  }
                />
              ) : (
                <GroupedCard>
                  {skills.map((skill, idx) => (
                    <div key={skill.slug}>
                      {idx > 0 && <div className="mx-3.5 h-px bg-[var(--border-hairline)]" />}
                      <GroupedRow
                        icon={<Sparkles className="h-4 w-4" strokeWidth={1.7} />}
                        title={skill.name}
                        subtitle={skill.description || skill.slug}
                        trailing={
                          <span className="font-mono-tabular text-[10.5px] text-[var(--text-muted)]">
                            skill
                          </span>
                        }
                        onClick={() => onOpenExtensions('skills')}
                      />
                    </div>
                  ))}
                </GroupedCard>
              )}
            </div>
          )}

          {view === 'routines' && (
            <div className="flex flex-col gap-2.5">
              <div className="flex items-center justify-between">
                <span className="text-[12px] text-[var(--text-secondary)]">
                  {botRoutines.length} total · {activeRoutineCount} active
                </span>
                {onOpenRoutines && (
                  <button
                    type="button"
                    onClick={onOpenRoutines}
                    className="inline-flex items-center gap-1 rounded-full border border-[var(--border-hairline)] bg-[var(--bg-elevated)] px-3 py-1.5 text-[12px] font-medium text-[var(--text-primary)] transition-colors hover:bg-[var(--bg-hover)]"
                  >
                    <Plus className="h-3.5 w-3.5" strokeWidth={2} />
                    <span>Manage</span>
                  </button>
                )}
              </div>

              {!routinesLoaded ? (
                <div className="flex items-center justify-center gap-2 py-8 text-[12px] text-[var(--text-muted)]">
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  <span>Loading routines…</span>
                </div>
              ) : botRoutines.length === 0 ? (
                <EmptyState
                  icon={<Clock className="h-4 w-4" strokeWidth={1.7} />}
                  title="No routines yet"
                  description="Schedule this bot to run tasks automatically."
                  action={
                    onOpenRoutines ? (
                      <button
                        type="button"
                        onClick={onOpenRoutines}
                        className="rounded-full border border-[var(--border-strong)] bg-[var(--bg-panel)] px-3 py-1.5 text-[11.5px] font-medium text-[var(--text-primary)] transition-colors hover:bg-[var(--bg-hover)]"
                      >
                        New routine
                      </button>
                    ) : undefined
                  }
                />
              ) : (
                <GroupedCard>
                  {botRoutines.map((routine, idx) => (
                    <div key={routine.id}>
                      {idx > 0 && <div className="mx-3.5 h-px bg-[var(--border-hairline)]" />}
                      <div className="flex items-center gap-3 px-3.5 py-3">
                        <div className="min-w-0 flex-1">
                          <div className="truncate text-[13px] font-medium text-[var(--text-primary)]">
                            {routine.name}
                          </div>
                          <div className="mt-0.5 truncate text-[11.5px] text-[var(--text-secondary)]">
                            {routine.triggerType === 'webhook'
                              ? 'Webhook'
                              : routine.schedule || 'Scheduled'}
                            {routine.nextRunAt && routine.enabled
                              ? ` · next ${formatWhen(routine.nextRunAt)}`
                              : ''}
                          </div>
                        </div>
                        <Toggle
                          checked={routine.enabled}
                          disabled={routineBusyId === routine.id}
                          onChange={() => void handleToggleRoutine(routine)}
                          label={`Toggle ${routine.name}`}
                        />
                      </div>
                    </div>
                  ))}
                </GroupedCard>
              )}
            </div>
          )}

          {view === 'channels' && (
            <div className="flex flex-col gap-2.5">
              <p className="text-[12px] leading-[1.55] text-[var(--text-secondary)]">
                Connect this bot to chat channels through Apps &amp; plugins.
              </p>
              <GroupedCard>
                {CHANNELS.map((channel, idx) => (
                  <div key={channel.name}>
                    {idx > 0 && <div className="mx-3.5 h-px bg-[var(--border-hairline)]" />}
                    <GroupedRow
                      icon={<Plug className="h-4 w-4" strokeWidth={1.7} />}
                      title={channel.name}
                      subtitle={channel.description}
                      trailing={
                        <button
                          type="button"
                          onClick={() => onOpenExtensions('plugins-mcp')}
                          className="rounded-full bg-[var(--accent-primary)] px-3 py-1.5 text-[11.5px] font-semibold text-white transition-colors hover:bg-[var(--accent-primary-hover)]"
                        >
                          Connect
                        </button>
                      }
                    />
                  </div>
                ))}
              </GroupedCard>
            </div>
          )}

          {view === 'runtime' && (
            <div className="flex flex-col gap-3">
              <GroupedCard>
                <div className="flex items-center justify-between gap-2 px-3.5 py-3">
                  <div className="flex items-center gap-3">
                    <span className="flex h-9 w-9 items-center justify-center rounded-[12px] bg-[var(--bg-elevated)] text-[var(--text-secondary)]">
                      <Monitor className="h-4 w-4" strokeWidth={1.7} />
                    </span>
                    <div>
                      <div className="text-[13.5px] font-medium text-[var(--text-primary)]">
                        {activeRun ? 'Running' : 'Idle'}
                      </div>
                      <div className="mt-0.5 text-[11.5px] text-[var(--text-secondary)]">
                        {activeRun ? 'Bot is working on a task' : 'Ready for your next message'}
                      </div>
                    </div>
                  </div>
                  {activeRun && (
                    <button
                      type="button"
                      onClick={() => onCancelRun(activeRun.runId)}
                      className="inline-flex items-center gap-1 rounded-full border border-[var(--accent-danger)]/35 bg-[var(--accent-danger-soft)] px-2.5 py-1 text-[11.5px] font-semibold text-[var(--accent-danger)] transition-opacity hover:opacity-85"
                    >
                      <Square className="h-2.5 w-2.5 fill-current" />
                      <span>Stop</span>
                    </button>
                  )}
                </div>
              </GroupedCard>

              <GroupedCard className="p-3.5">
                <div className="mb-2 flex items-center justify-between gap-2">
                  <label className="text-[12px] font-medium text-[var(--text-secondary)]">
                    Model
                  </label>
                  {providerStatus && (
                    <span className="font-mono-tabular text-[10.5px] text-[var(--text-muted)]">
                      {providerStatus.connected}/{providerStatus.total} providers
                    </span>
                  )}
                </div>
                <select
                  value={bot.providerId && bot.modelId ? `${bot.providerId}/${bot.modelId}` : ''}
                  onChange={(event) => {
                    const selected = piModels.find(
                      (model) => `${model.providerId}/${model.id}` === event.target.value
                    );
                    if (selected) {
                      void onQuickUpdateBot(bot.id, {
                        model: `${selected.providerId}/${selected.id}`,
                        providerId: selected.providerId,
                        modelId: selected.id,
                      });
                    }
                  }}
                  className="w-full rounded-[12px] border border-[var(--border-hairline)] bg-[var(--bg-elevated)] px-3 py-2 text-[12.5px] text-[var(--text-primary)] focus:border-[var(--accent-primary)] focus:outline-none"
                >
                  <option value="">Select a connected provider model</option>
                  {groupedPiModels.map(([providerId, options]) => (
                    <optgroup key={providerId} label={options[0]?.providerName ?? providerId}>
                      {options.map((model) => (
                        <option
                          key={`${model.providerId}/${model.id}`}
                          value={`${model.providerId}/${model.id}`}
                        >
                          {model.name}
                        </option>
                      ))}
                    </optgroup>
                  ))}
                  {bot.providerId &&
                    bot.modelId &&
                    !piModels.some(
                      (model) => model.providerId === bot.providerId && model.id === bot.modelId
                    ) && (
                      <option value={`${bot.providerId}/${bot.modelId}`}>
                        {bot.providerId}/{bot.modelId} (reselect)
                      </option>
                    )}
                </select>
                {piModels.length === 0 && (
                  <button
                    type="button"
                    onClick={onOpenProviders}
                    className="mt-1.5 text-[11.5px] text-[var(--accent-primary)] hover:underline"
                  >
                    Connect a model provider
                  </button>
                )}

                <div className="mt-3">
                  <label className="mb-1.5 block text-[12px] font-medium text-[var(--text-secondary)]">
                    Permissions
                  </label>
                  <select
                    value={bot.permissionMode}
                    onChange={(e) =>
                      void onQuickUpdateBot(bot.id, {
                        permissionMode: e.target.value as PermissionMode,
                      })
                    }
                    className="w-full rounded-[12px] border border-[var(--border-hairline)] bg-[var(--bg-elevated)] px-3 py-2 text-[12.5px] text-[var(--text-primary)] focus:border-[var(--accent-primary)] focus:outline-none"
                  >
                    {PERMISSION_OPTIONS.map((opt) => (
                      <option key={opt.value} value={opt.value}>
                        {opt.label}
                      </option>
                    ))}
                  </select>
                </div>
              </GroupedCard>

              <GroupedCard className="p-3.5">
                <div className="flex items-center justify-between text-[11.5px] text-[var(--text-secondary)]">
                  <span>Workspace</span>
                  <span className="truncate text-[var(--text-primary)]" title={bot.cwd}>
                    {shortenPath(bot.cwd)}
                  </span>
                </div>
                <div className="mt-2 flex items-center justify-between text-[11.5px] text-[var(--text-secondary)]">
                  <span>Session</span>
                  <span className="font-mono-tabular text-[var(--text-primary)]">
                    {botSession?.conversationId
                      ? `${botSession.conversationId.slice(0, 12)}…`
                      : 'new on next prompt'}
                  </span>
                </div>
                <div className="mt-3 grid grid-cols-2 gap-2">
                  <button
                    type="button"
                    onClick={handleReset}
                    disabled={!room || resetting}
                    className="inline-flex items-center justify-center gap-1.5 rounded-full border border-[var(--border-hairline)] bg-[var(--bg-elevated)] px-3 py-2 text-[12px] font-medium text-[var(--text-primary)] transition-colors hover:border-[var(--border-strong)] hover:bg-[var(--bg-hover)] disabled:opacity-40"
                  >
                    <RotateCcw className="h-3.5 w-3.5" strokeWidth={1.6} />
                    <span>Reset session</span>
                  </button>
                  {room && (
                    <a
                      href={api.exportRoomUrl(room.id)}
                      download
                      className="inline-flex items-center justify-center gap-1.5 rounded-full border border-[var(--border-hairline)] bg-[var(--bg-elevated)] px-3 py-2 text-[12px] font-medium text-[var(--text-primary)] transition-colors hover:border-[var(--border-strong)] hover:bg-[var(--bg-hover)]"
                    >
                      <Download className="h-3.5 w-3.5" strokeWidth={1.6} />
                      <span>Export chat</span>
                    </a>
                  )}
                </div>
              </GroupedCard>
            </div>
          )}

          {view === 'files' && (
            <div className="flex flex-col gap-2.5">
              {workspaceFiles.length === 0 ? (
                <EmptyState
                  icon={<FolderOpen className="h-4 w-4" strokeWidth={1.7} />}
                  title="No files yet"
                  description="Files created in this bot's workspace will appear here."
                />
              ) : (
                <GroupedCard>
                  {workspaceFiles.map((fileName, idx) => (
                    <div key={fileName}>
                      {idx > 0 && <div className="mx-3.5 h-px bg-[var(--border-hairline)]" />}
                      <GroupedRow
                        icon={<FileText className="h-4 w-4" strokeWidth={1.7} />}
                        title={fileName}
                        onClick={() => onOpenFile(bot.id, `workspace/${fileName}`, fileName)}
                      />
                    </div>
                  ))}
                </GroupedCard>
              )}
            </div>
          )}

          {view === 'memory' && (
            <div className="flex flex-col gap-2.5">
              <div className="flex items-center justify-between">
                <span className="text-[12px] text-[var(--text-secondary)]">
                  Pinned context ({memoryCtx?.pinnedEntries.length ?? 0})
                </span>
                <button
                  type="button"
                  onClick={() => onOpenKnowledge({ createNew: true })}
                  className="inline-flex items-center gap-1 rounded-full bg-[var(--accent-primary)] px-3 py-1.5 text-[12px] font-semibold text-white transition-colors hover:bg-[var(--accent-primary-hover)]"
                >
                  <Plus className="h-3.5 w-3.5" strokeWidth={2} />
                  <span>New</span>
                </button>
              </div>

              {memoryCtx && memoryCtx.pinnedEntries.length > 0 ? (
                <GroupedCard>
                  {memoryCtx.pinnedEntries.map((entry, idx) => (
                    <div key={entry.id}>
                      {idx > 0 && <div className="mx-3.5 h-px bg-[var(--border-hairline)]" />}
                      <GroupedRow
                        icon={<Pin className="h-4 w-4" strokeWidth={1.7} />}
                        title={entry.title}
                        subtitle={entry.scope}
                        trailing={
                          <ChevronRight
                            className="h-4 w-4 text-[var(--text-muted)]"
                            strokeWidth={1.7}
                          />
                        }
                        onClick={() => onOpenKnowledge({ entryId: entry.id })}
                      />
                    </div>
                  ))}
                </GroupedCard>
              ) : (
                <EmptyState
                  icon={<Pin className="h-4 w-4" strokeWidth={1.7} />}
                  title="No pinned notes"
                  description="Pin important context so this bot remembers it."
                />
              )}

              <button
                type="button"
                onClick={() => onOpenKnowledge()}
                className="w-full rounded-full border border-[var(--border-hairline)] bg-[var(--bg-elevated)] py-2.5 text-[12px] font-medium text-[var(--text-primary)] transition-colors hover:bg-[var(--bg-hover)]"
              >
                Open memory &amp; knowledge base
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
