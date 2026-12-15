import {
  Activity,
  BookOpen,
  Clock,
  KeyRound,
  LayoutGrid,
  LogOut,
  Monitor,
  Moon,
  PanelLeftClose,
  Plus,
  Search,
  Settings,
  Sun,
  X,
} from 'lucide-react';
import { motion } from 'motion/react';
import type {
  ActiveRunInfo,
  AppBranding,
  AuthUser,
  Bot,
  HealthResponse,
  Room,
  UsageResponse,
} from '@takt/shared';
import { useTheme, type ThemeMode } from '../lib/theme';
import { BotAvatar } from './BotAvatar';
import { TaktLogo } from './TaktLogo';

function latestRunStartedAt(roomId: string | null, runs: ActiveRunInfo[]): string | null {
  if (!roomId) return null;
  let latest: string | null = null;
  for (const run of runs) {
    if (run.roomId !== roomId) continue;
    if (!latest || run.startedAt > latest) latest = run.startedAt;
  }
  return latest;
}

function maxIso(a: string | null | undefined, b: string | null | undefined): string | null {
  if (a && b) return a >= b ? a : b;
  return a || b || null;
}

function visibleUnread(room: Room | null | undefined, activeRoomId: string | null): number {
  if (!room || room.id === activeRoomId) return 0;
  return room.unreadCount ?? 0;
}

function formatUnread(count: number): string {
  return count > 99 ? '99+' : String(count);
}

function stripMarkdownPreview(raw: string): string {
  return raw
    .replace(/```[\s\S]*?```/g, '[code]')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/^\s{0,3}#{1,6}\s+/gm, '')
    .replace(/(\*\*|__)(.*?)\1/g, '$2')
    .replace(/(\*|_)(.*?)\1/g, '$2')
    .replace(/~~(.*?)~~/g, '$1')
    .replace(/^\s*[-*+]\s+/gm, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function formatRelativeTime(iso: string | null | undefined): string {
  if (!iso) return '';
  const ts = Date.parse(iso);
  if (!Number.isFinite(ts)) return '';
  const diffSec = Math.max(0, Math.floor((Date.now() - ts) / 1000));
  if (diffSec < 45) return 'now';
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin}m`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return `${diffHr}h`;
  const diffDay = Math.floor(diffHr / 24);
  if (diffDay < 7) return `${diffDay}d`;
  const d = new Date(ts);
  return `${d.getMonth() + 1}/${d.getDate()}`;
}

function UnreadBadge({ count }: { count: number }) {
  if (count <= 0) return null;
  return (
    <span className="inline-flex h-[18px] min-w-[18px] items-center justify-center rounded-full bg-[var(--accent-primary)] px-1.5 font-mono-tabular text-[10px] font-semibold leading-none text-white">
      {formatUnread(count)}
    </span>
  );
}

interface LeftRailProps {
  bots: Bot[];
  rooms: Room[];
  activeRoomId: string | null;
  activeRuns: ActiveRunInfo[];
  pendingSecretRoomIds?: Set<string>;
  health: HealthResponse | null;
  usage: UsageResponse | null;
  currentUser: AuthUser | null;
  installedPluginsCount: number;
  collapsed?: boolean;
  onToggleCollapse?: () => void;
  mobileOpen?: boolean;
  onCloseMobile?: () => void;
  onSelectRoom: (roomId: string) => void;
  onOpenBotDm: (bot: Bot) => void;
  onOpenNewBot: () => void;
  onOpenNewRoom: () => void;
  onOpenExtensions: () => void;
  onOpenKnowledge: () => void;
  onOpenSecrets: () => void;
  onOpenRoutines: () => void;
  failedRoutineCount?: number;
  onOpenUsage: () => void;
  onOpenConnection: () => void;
  branding: AppBranding;
  onOpenBranding: () => void;
  onLogout?: () => void;
  onOpenCommandPalette: () => void;
}

const APPEARANCE_OPTIONS: { id: ThemeMode; label: string; icon: typeof Monitor }[] = [
  { id: 'system', label: 'System', icon: Monitor },
  { id: 'light', label: 'Light', icon: Sun },
  { id: 'dark', label: 'Dark', icon: Moon },
];

function RailInner({
  bots,
  rooms,
  activeRoomId,
  activeRuns,
  pendingSecretRoomIds,
  health,
  usage,
  currentUser,
  installedPluginsCount,
  onToggleCollapse,
  onCloseMobile,
  onSelectRoom,
  onOpenBotDm,
  onOpenNewBot,
  onOpenNewRoom,
  onOpenExtensions,
  onOpenKnowledge,
  onOpenSecrets,
  onOpenRoutines,
  failedRoutineCount = 0,
  onOpenUsage,
  onOpenConnection,
  branding,
  onOpenBranding,
  onLogout,
  onOpenCommandPalette,
}: Omit<LeftRailProps, 'mobileOpen'>) {
  const { mode: themeMode, setMode: setThemeMode } = useTheme();

  const botsById = new Map(bots.map((b) => [b.id, b]));
  const runningRoomIds = new Set(activeRuns.map((r) => r.roomId));
  const runningBotIds = new Set(activeRuns.map((r) => r.botId));

  const chiefBot = bots.find((b) => b.id === 'bot_chief') ?? bots[0] ?? null;
  const hqRoom = rooms.find((r) => r.id === 'room_hq') ?? null;
  const hqThreads = rooms.filter((r) => r.id === 'room_hq' || r.parentRoomId === 'room_hq');

  const groupRooms = rooms.filter(
    (r) => r.type === 'group' && r.id !== 'room_hq' && !r.parentRoomId
  );
  const otherBots = bots.filter((b) => b.id !== chiefBot?.id);
  const hqUnread = hqThreads.reduce((sum, r) => sum + visibleUnread(r, activeRoomId), 0);
  const hqNeedsSecret = hqThreads.some((r) => pendingSecretRoomIds?.has(r.id));

  const pickLatestThread = (list: Room[]): Room | null => {
    if (list.length === 0) return null;
    return [...list].sort((a, b) => {
      const aAct = maxIso(a.lastMessageAt, latestRunStartedAt(a.id, activeRuns)) ?? a.createdAt;
      const bAct = maxIso(b.lastMessageAt, latestRunStartedAt(b.id, activeRuns)) ?? b.createdAt;
      return bAct.localeCompare(aAct);
    })[0];
  };

  const latestHqThread = pickLatestThread(hqThreads) ?? hqRoom;
  const hqRunning =
    (chiefBot ? runningBotIds.has(chiefBot.id) : false) ||
    hqThreads.some((r) => runningRoomIds.has(r.id));
  const hqPreview = hqRunning
    ? 'Running verificationâ€¦'
    : stripMarkdownPreview(
        latestHqThread?.lastMessagePreview || chiefBot?.tagline || 'Chief orchestrator'
      );
  const hqRelTime = formatRelativeTime(latestHqThread?.lastMessageAt);

  const directBotItems = otherBots
    .map((bot) => {
      const dmThreads = rooms.filter((r) => r.type === 'direct' && r.defaultBotId === bot.id);
      const room = pickLatestThread(dmThreads);
      const totalUnread = dmThreads.reduce((sum, r) => sum + visibleUnread(r, activeRoomId), 0);
      const anyRunning = dmThreads.some((r) => runningRoomIds.has(r.id));
      const sortRun = dmThreads.reduce<string | null>(
        (acc, r) => maxIso(acc, latestRunStartedAt(r.id, activeRuns)),
        null
      );
      const sortMessage = dmThreads.reduce<string | null>(
        (acc, r) => maxIso(acc, r.lastMessageAt),
        null
      );
      return {
        bot,
        room,
        threads: dmThreads,
        totalUnread,
        anyRunning,
        needsSecret: dmThreads.some((r) => pendingSecretRoomIds?.has(r.id)),
        lastActivityAt: maxIso(sortMessage, sortRun),
        createdAt: room?.createdAt ?? bot.createdAt,
      };
    })
    .sort((a, b) => {
      if (a.needsSecret !== b.needsSecret) return a.needsSecret ? -1 : 1;
      if (a.lastActivityAt && !b.lastActivityAt) return -1;
      if (!a.lastActivityAt && b.lastActivityAt) return 1;
      if (a.lastActivityAt && b.lastActivityAt && a.lastActivityAt !== b.lastActivityAt) {
        return b.lastActivityAt.localeCompare(a.lastActivityAt);
      }
      return a.createdAt.localeCompare(b.createdAt);
    });

  const groupRoomItems = groupRooms
    .map((rootRoom) => {
      const groupThreads = rooms.filter(
        (r) => r.id === rootRoom.id || r.parentRoomId === rootRoom.id
      );
      const room = pickLatestThread(groupThreads) ?? rootRoom;
      const totalUnread = groupThreads.reduce((sum, r) => sum + visibleUnread(r, activeRoomId), 0);
      const anyRunning = groupThreads.some((r) => runningRoomIds.has(r.id));
      const sortRun = groupThreads.reduce<string | null>(
        (acc, r) => maxIso(acc, latestRunStartedAt(r.id, activeRuns)),
        null
      );
      const sortMessage = groupThreads.reduce<string | null>(
        (acc, r) => maxIso(acc, r.lastMessageAt),
        null
      );
      return {
        room,
        rootRoom,
        threads: groupThreads,
        totalUnread,
        anyRunning,
        needsSecret: groupThreads.some((r) => pendingSecretRoomIds?.has(r.id)),
        lastActivityAt: maxIso(sortMessage, sortRun),
        createdAt: rootRoom.createdAt,
      };
    })
    .sort((a, b) => {
      if (a.needsSecret !== b.needsSecret) return a.needsSecret ? -1 : 1;
      if (a.lastActivityAt && !b.lastActivityAt) return -1;
      if (!a.lastActivityAt && b.lastActivityAt) return 1;
      if (a.lastActivityAt && b.lastActivityAt && a.lastActivityAt !== b.lastActivityAt) {
        return b.lastActivityAt.localeCompare(a.lastActivityAt);
      }
      return a.createdAt.localeCompare(b.createdAt);
    });

  const isHeroActive =
    hqThreads.some((r) => r.id === activeRoomId) ||
    (chiefBot &&
      rooms.some(
        (r) => r.id === activeRoomId && r.type === 'direct' && r.defaultBotId === chiefBot.id
      ));

  const handleOpenHero = () => {
    if (hqRoom) {
      onSelectRoom(hqRoom.id);
    } else if (chiefBot) {
      onOpenBotDm(chiefBot);
    }
    onCloseMobile?.();
  };

  return (
    <div className="flex h-full w-full flex-col bg-[var(--bg-panel)] select-none">
      {/* Top Bar: Custom Brand + New Bot Pill */}
      <div className="flex shrink-0 items-center justify-between gap-2 px-3 pt-3.5 pb-2">
        <button
          type="button"
          onClick={() => {
            onCloseMobile?.();
            onOpenBranding();
          }}
          title="Workspace Branding (customize name & icon)"
          aria-label="Customize workspace branding"
          className="flex min-w-0 items-center rounded-[10px] px-1.5 py-1 transition-colors hover:bg-[var(--bg-hover)]"
        >
          <TaktLogo
            size={28}
            appName={branding.appName}
            faviconUrl={branding.faviconUrl}
          />
        </button>

        <div className="flex shrink-0 items-center gap-1.5">
          <button
            type="button"
            onClick={() => {
              onCloseMobile?.();
              onOpenNewBot();
            }}
            className="inline-flex h-[30px] items-center gap-1 rounded-full bg-[var(--accent-primary)] px-3 text-[12.5px] font-semibold text-white transition-colors hover:bg-[var(--accent-primary-hover)]"
          >
            <Plus className="h-3.5 w-3.5" strokeWidth={2.2} />
            <span>New bot</span>
          </button>

          {onToggleCollapse && !onCloseMobile && (
            <button
              type="button"
              onClick={onToggleCollapse}
              title="Collapse sidebar (Cmd/Ctrl + B)"
              aria-label="Collapse sidebar"
              className="hidden h-8 w-8 items-center justify-center rounded-full text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] md:flex"
            >
              <PanelLeftClose className="h-4 w-4" strokeWidth={1.7} />
            </button>
          )}

          {onCloseMobile && (
            <button
              type="button"
              onClick={onCloseMobile}
              aria-label="Close navigation"
              className="flex h-8 w-8 items-center justify-center rounded-full text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] md:hidden"
            >
              <X className="h-4 w-4" strokeWidth={1.7} />
            </button>
          )}
        </div>
      </div>

      {/* Search / Command Palette Trigger */}
      <div className="shrink-0 px-3 pb-2.5">
        <button
          type="button"
          onClick={() => {
            onCloseMobile?.();
            onOpenCommandPalette();
          }}
          className="flex h-[38px] w-full items-center gap-2.5 rounded-[11px] border border-[var(--border-hairline)] bg-[var(--bg-elevated)] px-3 text-left transition-colors hover:border-[var(--border-strong)] hover:bg-[var(--bg-hover)]"
        >
          <Search className="h-4 w-4 shrink-0 text-[var(--text-muted)]" strokeWidth={1.75} />
          <span className="min-w-0 flex-1 truncate text-[13px] text-[var(--text-muted)]">
            Search or jump toâ€¦
          </span>
          <kbd className="rounded-[5px] border border-[var(--border-hairline)] bg-[var(--bg-panel)] px-1.5 py-0.5 font-mono-tabular text-[10px] font-medium text-[var(--text-secondary)]">
            âŒ˜K
          </kbd>
        </button>
      </div>

      {/* Categorized Roster: PINNED / DIRECT BOTS / GROUP ROOMS */}
      <div className="flex-1 overflow-y-auto px-3 pb-3">
        {/* PINNED */}
        {chiefBot && (
          <div className="mb-2">
            <div className="flex items-center justify-between px-2.5 py-1.5">
              <span className="font-mono-tabular text-[10.5px] font-medium tracking-[0.06em] text-[var(--text-muted)] uppercase">
                Pinned
              </span>
              <span className="font-mono-tabular text-[10.5px] text-[var(--text-muted)]">1</span>
            </div>

            <button
              type="button"
              onClick={handleOpenHero}
              className={`group relative flex w-full items-center gap-3 rounded-[12px] px-2.5 py-2.5 text-left transition-colors ${
                isHeroActive
                  ? 'bg-[var(--bg-active)] ring-1 ring-[var(--border-hairline)]'
                  : hqUnread > 0
                    ? 'bg-[var(--accent-primary-soft)] hover:bg-[var(--bg-hover)]'
                    : 'hover:bg-[var(--bg-hover)]'
              }`}
            >
              <div className="relative shrink-0">
                <BotAvatar id={chiefBot.id} isChief size={40} />
                {hqNeedsSecret && (
                  <span
                    title="Waiting for secret input"
                    className="absolute -top-1 -right-1 flex h-4 w-4 items-center justify-center rounded-full bg-[var(--accent-warn)] text-[#111111] ring-2 ring-[var(--bg-panel)]"
                  >
                    <KeyRound className="h-2.5 w-2.5" strokeWidth={2.2} />
                  </span>
                )}
              </div>

              <div className="min-w-0 flex-1">
                <div className="flex items-center justify-between gap-2">
                  <span className="truncate text-[14px] font-semibold text-[var(--text-primary)]">
                    {chiefBot.name}
                  </span>
                  {hqRelTime && (
                    <span
                      className={`shrink-0 font-mono-tabular text-[11px] ${
                        hqRunning || hqUnread > 0
                          ? 'text-[var(--accent-primary)]'
                          : 'text-[var(--text-muted)]'
                      }`}
                    >
                      {hqRelTime}
                    </span>
                  )}
                </div>
                <div className="mt-0.5 flex items-center justify-between gap-2">
                  <p className="min-w-0 flex-1 truncate text-[12px] text-[var(--text-secondary)]">
                    {hqPreview}
                  </p>
                  {hqUnread > 0 ? (
                    <UnreadBadge count={hqUnread} />
                  ) : hqRunning ? (
                    <span className="h-2 w-2 shrink-0 rounded-full bg-[var(--accent-primary)] animate-takt-pulse" />
                  ) : null}
                </div>
              </div>
            </button>
          </div>
        )}

        {/* DIRECT BOTS */}
        <div className="mb-2">
          <div className="flex items-center justify-between px-2.5 py-1.5">
            <span className="font-mono-tabular text-[10.5px] font-medium tracking-[0.06em] text-[var(--text-muted)] uppercase">
              Direct Bots
            </span>
            <span className="font-mono-tabular text-[10.5px] text-[var(--text-muted)]">
              {directBotItems.length}
            </span>
          </div>

          {directBotItems.length === 0 ? (
            <div className="mt-1 rounded-[12px] border border-dashed border-[var(--border-hairline)] bg-[var(--bg-elevated)] px-3 py-3.5 text-center">
              <p className="text-[12px] font-medium text-[var(--text-secondary)]">
                No specialist bots yet
              </p>
              <button
                type="button"
                onClick={() => {
                  onCloseMobile?.();
                  onOpenNewBot();
                }}
                className="mt-2 inline-flex items-center gap-1 rounded-full border border-[var(--border-strong)] bg-[var(--bg-panel)] px-2.5 py-1 text-[11.5px] font-medium text-[var(--text-primary)] transition-colors hover:bg-[var(--bg-hover)]"
              >
                <Plus className="h-3 w-3" strokeWidth={2} />
                <span>Recruit Bot</span>
              </button>
            </div>
          ) : (
            <div className="flex flex-col gap-0.5">
              {directBotItems.map((item) => {
                const { bot, room: dmRoom, threads, totalUnread, anyRunning, needsSecret } = item;
                const active = threads.some((r) => r.id === activeRoomId);
                const isRunning = anyRunning || runningBotIds.has(bot.id);
                const unread = totalUnread;
                const rawPreview =
                  dmRoom?.lastMessagePreview || bot.tagline || `Chat with ${bot.handle}`;
                const preview = stripMarkdownPreview(rawPreview);
                const relTime = formatRelativeTime(dmRoom?.lastMessageAt);

                return (
                  <motion.button
                    key={bot.id}
                    layout="position"
                    transition={{ type: 'spring', stiffness: 480, damping: 38 }}
                    type="button"
                    onClick={() => {
                      onOpenBotDm(bot);
                      onCloseMobile?.();
                    }}
                    className={`group relative flex w-full items-center gap-3 rounded-[12px] px-2.5 py-2 text-left transition-colors ${
                      active
                        ? 'bg-[var(--bg-active)] ring-1 ring-[var(--border-hairline)]'
                        : unread > 0
                          ? 'bg-[var(--accent-primary-soft)] hover:bg-[var(--bg-hover)]'
                          : 'hover:bg-[var(--bg-hover)]'
                    }`}
                  >
                    <div className="relative shrink-0">
                      <BotAvatar id={bot.id} name={bot.name} color={bot.color} size={40} />
                      {needsSecret && (
                        <span
                          title="Waiting for secret input"
                          className="absolute -top-1 -right-1 flex h-4 w-4 items-center justify-center rounded-full bg-[var(--accent-warn)] text-[#111111] ring-2 ring-[var(--bg-panel)]"
                        >
                          <KeyRound className="h-2.5 w-2.5" strokeWidth={2.2} />
                        </span>
                      )}
                    </div>
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center justify-between gap-2">
                        <span
                          className={`truncate text-[13.5px] ${
                            unread > 0
                              ? 'font-bold text-[var(--text-primary)]'
                              : 'font-semibold text-[var(--text-primary)]'
                          }`}
                        >
                          {bot.name}
                        </span>
                        <span className="shrink-0 font-mono-tabular text-[11px]">
                          {isRunning ? (
                            <span className="text-[var(--accent-primary)]">now</span>
                          ) : (
                            relTime && (
                              <span
                                className={
                                  unread > 0
                                    ? 'text-[var(--accent-primary)]'
                                    : 'text-[var(--text-muted)]'
                                }
                              >
                                {relTime}
                              </span>
                            )
                          )}
                        </span>
                      </div>
                      <div className="mt-0.5 flex items-center justify-between gap-2">
                        <p
                          className={`min-w-0 flex-1 truncate text-[12px] ${
                            unread > 0
                              ? 'font-medium text-[var(--text-primary)]'
                              : 'text-[var(--text-secondary)]'
                          }`}
                        >
                          {preview}
                        </p>
                        {unread > 0 ? (
                          <UnreadBadge count={unread} />
                        ) : isRunning ? (
                          <span className="h-2 w-2 shrink-0 rounded-full bg-[var(--accent-primary)] animate-takt-pulse" />
                        ) : null}
                      </div>
                    </div>
                  </motion.button>
                );
              })}
            </div>
          )}
        </div>

        {/* GROUP ROOMS */}
        <div>
          <div className="flex items-center justify-between px-2.5 py-1.5">
            <span className="font-mono-tabular text-[10.5px] font-medium tracking-[0.06em] text-[var(--text-muted)] uppercase">
              Group Rooms
            </span>
            <div className="flex items-center gap-1.5">
              <span className="font-mono-tabular text-[10.5px] text-[var(--text-muted)]">
                {groupRoomItems.length}
              </span>
              <button
                type="button"
                onClick={() => {
                  onCloseMobile?.();
                  onOpenNewRoom();
                }}
                title="Create new group room"
                aria-label="Create new group room"
                className="flex h-5 w-5 items-center justify-center rounded-[6px] text-[var(--text-muted)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
              >
                <Plus className="h-3.5 w-3.5" strokeWidth={2} />
              </button>
            </div>
          </div>

          <div className="flex flex-col gap-0.5">
            {groupRoomItems.map((item) => {
              const { room, rootRoom, threads, totalUnread, anyRunning, needsSecret } = item;
              const active = threads.some((r) => r.id === activeRoomId);
              const isRunning = anyRunning || runningRoomIds.has(room.id);
              const unread = totalUnread;
              const leadBot = rootRoom.defaultBotId ? botsById.get(rootRoom.defaultBotId) : null;
              const fallbackSubtitle = `${room.participantBotIds.length} bots${room.autoRelay ? ' Â· Auto-Relay' : ''}`;
              const preview = room.lastMessagePreview
                ? stripMarkdownPreview(room.lastMessagePreview)
                : fallbackSubtitle;
              const relTime = formatRelativeTime(room.lastMessageAt);

              return (
                <motion.button
                  key={room.id}
                  layout="position"
                  transition={{ type: 'spring', stiffness: 480, damping: 38 }}
                  type="button"
                  onClick={() => {
                    onSelectRoom(room.id);
                    onCloseMobile?.();
                  }}
                  className={`group relative flex w-full items-center gap-3 rounded-[12px] px-2.5 py-2 text-left transition-colors ${
                    active
                      ? 'bg-[var(--bg-active)] ring-1 ring-[var(--border-hairline)]'
                      : unread > 0
                        ? 'bg-[var(--accent-primary-soft)] hover:bg-[var(--bg-hover)]'
                        : 'hover:bg-[var(--bg-hover)]'
                  }`}
                >
                  <div className="relative shrink-0">
                    <BotAvatar
                      id={room.id}
                      color={leadBot?.color ?? '#0099FF'}
                      isGroup
                      size={40}
                    />
                    {needsSecret && (
                      <span
                        title="Waiting for secret input"
                        className="absolute -top-1 -right-1 flex h-4 w-4 items-center justify-center rounded-full bg-[var(--accent-warn)] text-[#111111] ring-2 ring-[var(--bg-panel)]"
                      >
                        <KeyRound className="h-2.5 w-2.5" strokeWidth={2.2} />
                      </span>
                    )}
                  </div>
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center justify-between gap-2">
                      <span
                        className={`truncate text-[13.5px] ${
                          unread > 0
                            ? 'font-bold text-[var(--text-primary)]'
                            : 'font-semibold text-[var(--text-primary)]'
                        }`}
                      >
                        {rootRoom.title.startsWith('#') ? rootRoom.title : `# ${rootRoom.title}`}
                      </span>
                      <span className="shrink-0 font-mono-tabular text-[11px]">
                        {isRunning ? (
                          <span className="text-[var(--accent-primary)]">now</span>
                        ) : (
                          relTime && (
                            <span
                              className={
                                unread > 0
                                  ? 'text-[var(--accent-primary)]'
                                  : 'text-[var(--text-muted)]'
                              }
                            >
                              {relTime}
                            </span>
                          )
                        )}
                      </span>
                    </div>
                    <div className="mt-0.5 flex items-center justify-between gap-2">
                      <p
                        className={`min-w-0 flex-1 truncate text-[12px] ${
                          unread > 0
                            ? 'font-medium text-[var(--text-primary)]'
                            : 'text-[var(--text-secondary)]'
                        }`}
                      >
                        {preview}
                      </p>
                      {unread > 0 ? (
                        <UnreadBadge count={unread} />
                      ) : isRunning ? (
                        <span className="h-2 w-2 shrink-0 rounded-full bg-[var(--accent-primary)] animate-takt-pulse" />
                      ) : null}
                    </div>
                  </div>
                </motion.button>
              );
            })}
          </div>
        </div>
      </div>

      {/* Bottom Utility Dock + Appearance Switcher + Profile Footer */}
      <div className="shrink-0 space-y-2.5 border-t border-[var(--border-hairline)] px-3 pt-2.5 pb-3 pb-safe">
        {/* 5-Button Utility Dock */}
        <div className="grid grid-cols-5 gap-1 rounded-[12px] border border-[var(--border-hairline)] bg-[var(--bg-elevated)] p-1">
          <button
            type="button"
            onClick={() => {
              onCloseMobile?.();
              onOpenKnowledge();
            }}
            title="Shared Memory & Knowledge Base"
            aria-label="Open Memory and Knowledge Base"
            className="flex flex-col items-center justify-center gap-1 rounded-[8px] py-1.5 text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
          >
            <BookOpen className="h-3.5 w-3.5" strokeWidth={1.7} />
            <span className="text-[9.5px] leading-none font-medium">Memory</span>
          </button>

          <button
            type="button"
            onClick={() => {
              onCloseMobile?.();
              onOpenUsage();
            }}
            title="Usage & Quota"
            aria-label="Open Usage and Quota"
            className="flex flex-col items-center justify-center gap-1 rounded-[8px] py-1.5 text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
          >
            <Activity className="h-3.5 w-3.5" strokeWidth={1.7} />
            <span className="text-[9.5px] leading-none font-medium">Usage</span>
          </button>

          <button
            type="button"
            onClick={() => {
              onCloseMobile?.();
              onOpenSecrets();
            }}
            title="Secret Vault (API Keys & Tokens)"
            aria-label="Open secret vault"
            className="flex flex-col items-center justify-center gap-1 rounded-[8px] py-1.5 text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
          >
            <KeyRound className="h-3.5 w-3.5" strokeWidth={1.7} />
            <span className="text-[9.5px] leading-none font-medium">Vault</span>
          </button>

          <button
            type="button"
            onClick={() => {
              onCloseMobile?.();
              onOpenRoutines();
            }}
            title={
              failedRoutineCount > 0
                ? `Routines & Schedules (${failedRoutineCount} failed)`
                : 'Routines & Schedules'
            }
            aria-label="Open routines"
            className="relative flex flex-col items-center justify-center gap-1 rounded-[8px] py-1.5 text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
          >
            <Clock
              className={`h-3.5 w-3.5 ${failedRoutineCount > 0 ? 'text-[var(--accent-danger)]' : ''}`}
              strokeWidth={1.7}
            />
            <span className="text-[9.5px] leading-none font-medium">Routines</span>
            {failedRoutineCount > 0 && (
              <span className="absolute top-0.5 right-1 flex h-3.5 min-w-[14px] items-center justify-center rounded-full bg-[var(--accent-danger)] px-1 font-mono-tabular text-[9px] font-bold text-white">
                {failedRoutineCount > 9 ? '9+' : failedRoutineCount}
              </span>
            )}
          </button>

          <button
            type="button"
            onClick={() => {
              onCloseMobile?.();
              onOpenExtensions();
            }}
            title={
              installedPluginsCount > 0
                ? `Extensions Studio (${installedPluginsCount} plugins installed)`
                : 'Extensions Studio (Plugins, MCP & Skills)'
            }
            aria-label="Open Extensions Studio"
            className="relative flex flex-col items-center justify-center gap-1 rounded-[8px] py-1.5 text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
          >
            <LayoutGrid className="h-3.5 w-3.5" strokeWidth={1.7} />
            <span className="text-[9.5px] leading-none font-medium">Studio</span>
            {installedPluginsCount > 0 && (
              <span className="absolute top-1 right-1.5 h-1.5 w-1.5 rounded-full bg-[var(--accent-primary)]" />
            )}
          </button>
        </div>

        {/* Appearance Segmented Control */}
        <div>
          <div className="mb-1 flex items-center justify-between px-0.5">
            <span className="font-mono-tabular text-[9.5px] font-medium tracking-[0.06em] text-[var(--text-muted)] uppercase">
              Appearance
            </span>
            <span className="text-[10.5px] text-[var(--text-muted)]">
              {themeMode === 'system' ? 'System (default)' : themeMode === 'light' ? 'Light' : 'Dark'}
            </span>
          </div>
          <div className="grid grid-cols-3 gap-1 rounded-[10px] border border-[var(--border-hairline)] bg-[var(--bg-elevated)] p-0.5">
            {APPEARANCE_OPTIONS.map((opt) => {
              const Icon = opt.icon;
              const active = themeMode === opt.id;
              return (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => setThemeMode(opt.id)}
                  className={`flex items-center justify-center gap-1 rounded-[7px] py-1.5 text-[11.5px] font-medium transition-colors ${
                    active
                      ? 'bg-[var(--bg-panel)] text-[var(--text-primary)] shadow-xs ring-1 ring-[var(--border-hairline)]'
                      : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                  }`}
                >
                  <Icon className="h-3 w-3" strokeWidth={1.8} />
                  <span>{opt.label}</span>
                </button>
              );
            })}
          </div>
        </div>

        {/* User Profile & Connection Row */}
        <div className="flex items-center gap-1.5 rounded-[12px] border border-[var(--border-hairline)] bg-[var(--bg-elevated)] px-2 py-1.5">
          <button
            type="button"
            onClick={() => {
              onCloseMobile?.();
              onOpenUsage();
            }}
            title="View Usage & Quota"
            className="flex min-w-0 flex-1 items-center gap-2.5 rounded-[8px] px-1 py-0.5 text-left transition-colors hover:bg-[var(--bg-hover)]"
          >
            <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-[var(--accent-primary-soft)] font-display text-[13px] font-bold text-[var(--accent-primary)]">
              {(currentUser?.name?.[0] || 'T').toUpperCase()}
            </div>
            <div className="min-w-0 flex-1">
              <div className="truncate text-[13px] font-semibold text-[var(--text-primary)]">
                {currentUser?.name || 'Takt Workspace'}
              </div>
              <div className="flex items-center gap-1.5 truncate font-mono-tabular text-[10.5px] text-[var(--text-secondary)]">
                <span
                  className={`h-1.5 w-1.5 shrink-0 rounded-full ${
                    health ? 'bg-[var(--accent-success)]' : 'bg-[var(--accent-danger)]'
                  }`}
                />
                <span className="truncate">
                  {health                     ? `${health.agentAvailable ? 'Pi Agent' : 'Pi offline'} - ${health.providersConnected}/${health.providersTotal} providers`                     : 'Offline'}
                </span>
              </div>
            </div>
          </button>

          <button
            type="button"
            onClick={() => {
              onCloseMobile?.();
              onOpenConnection();
            }}
            title={
              health
                ? `Pi Agent providers: ${health.providersConnected} connected of ${health.providersTotal}`
                : 'Provider connections'
            }
            aria-label="Provider connections"
            className="flex h-7 w-7 shrink-0 items-center justify-center rounded-[8px] text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
          >
            <Settings className="h-3.5 w-3.5" strokeWidth={1.7} />
          </button>

          {currentUser && onLogout && (
            <button
              type="button"
              onClick={onLogout}
              title={`Sign out (${currentUser.username})`}
              aria-label="Sign out"
              className="flex h-7 w-7 shrink-0 items-center justify-center rounded-[8px] text-[var(--text-muted)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--accent-danger)]"
            >
              <LogOut className="h-3.5 w-3.5" strokeWidth={1.7} />
            </button>
          )}
        </div>
      </div>
    </div>
  );
}

export function LeftRail(props: LeftRailProps) {
  const { collapsed = false, onToggleCollapse, mobileOpen, onCloseMobile, ...rest } = props;

  return (
    <>
      {/* Desktop Static Left Rail (280px, collapsible) */}
      {!collapsed && (
        <aside className="hidden h-full w-[280px] shrink-0 border-r border-[var(--border-hairline)] md:flex">
          <RailInner {...rest} onToggleCollapse={onToggleCollapse} />
        </aside>
      )}

      {/* Mobile Slide-Over Drawer */}
      {mobileOpen && (
        <div className="fixed inset-0 z-40 flex md:hidden">
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.16 }}
            onClick={onCloseMobile}
            className="fixed inset-0 bg-[var(--overlay-backdrop)]"
          />
          <motion.aside
            initial={{ x: -280 }}
            animate={{ x: 0 }}
            exit={{ x: -280 }}
            transition={{ type: 'spring', stiffness: 450, damping: 36 }}
            className="relative z-10 h-full w-[280px] max-w-[85vw] border-r border-[var(--border-strong)] shadow-2xl"
          >
            <RailInner {...rest} onCloseMobile={onCloseMobile} />
          </motion.aside>
        </div>
      )}
    </>
  );
}
