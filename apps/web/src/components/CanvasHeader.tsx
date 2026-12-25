import { useEffect, useState } from 'react';
import {
  ArrowRightLeft,
  BookOpen,
  Check,
  ChevronDown,
  Eraser,
  History,
  Menu,
  MessageSquarePlus,
  MoreHorizontal,
  PanelLeftOpen,
  Pencil,
  Pin,
  Plus,
  Trash2,
  UserRound,
  X,
} from 'lucide-react';
import type { ActiveRunInfo, Bot, Room } from '@takt/shared';
import { BotAvatar } from './BotAvatar';
import { MenuDivider, MenuItem, PopoverMenu } from './ui/PopoverMenu';

interface CanvasHeaderProps {
  room: Room | null;
  threadRooms: Room[];
  activeRuns: ActiveRunInfo[];
  botsById: Map<string, Bot>;
  selectedBot: Bot | null;
  inspectorOpen: boolean;
  sidebarCollapsed?: boolean;
  onToggleSidebar?: () => void;
  onOpenMobileMenu: () => void;
  onToggleInspector: () => void;
  onToggleAutoRelay: (room: Room) => void;
  onSelectRoom: (roomId: string) => void;
  onNewConversation: (room: Room) => void;
  onRenameConversation: (roomId: string, title: string) => Promise<void>;
  onDeleteConversation: (roomId: string) => Promise<void>;
  onSetMainConversation: (roomId: string) => Promise<void>;
  onClearConversation: (roomId: string) => Promise<void>;
  onEditBot?: (bot: Bot) => void;
  onOpenKnowledge?: () => void;
}

export function CanvasHeader({
  room,
  threadRooms,
  activeRuns,
  botsById,
  selectedBot,
  sidebarCollapsed = false,
  onToggleSidebar,
  onOpenMobileMenu,
  onToggleInspector,
  onToggleAutoRelay,
  onSelectRoom,
  onNewConversation,
  onRenameConversation,
  onDeleteConversation,
  onSetMainConversation,
  onClearConversation,
  onEditBot,
  onOpenKnowledge,
}: CanvasHeaderProps) {
  const [historyOpen, setHistoryOpen] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const [renaming, setRenaming] = useState(false);
  const [renameDraft, setRenameDraft] = useState('');
  const [savingRename, setSavingRename] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [draftTitle, setDraftTitle] = useState('');
  const [confirmClearId, setConfirmClearId] = useState<string | null>(null);
  const [clearing, setClearing] = useState(false);
  const [confirmDeleteThread, setConfirmDeleteThread] = useState<Room | null>(null);
  const [confirmDeleteGroup, setConfirmDeleteGroup] = useState(false);
  const [deleting, setDeleting] = useState(false);

  useEffect(() => {
    setHistoryOpen(false);
    setMenuOpen(false);
    setRenaming(false);
    setEditingId(null);
    setConfirmClearId(null);
    setConfirmDeleteThread(null);
    setConfirmDeleteGroup(false);
  }, [room?.id]);

  const defaultBot = room?.defaultBotId ? botsById.get(room.defaultBotId) ?? selectedBot : selectedBot;
  const isChiefChat =
    room?.id === 'room_hq' ||
    (room?.type === 'direct' && defaultBot?.id === 'bot_chief');
  const isGroup = room?.type === 'group' && room.id !== 'room_hq';

  const displayTitle =
    room?.id === 'room_hq'
      ? 'Chief of Staff'
      : room?.type === 'direct'
        ? defaultBot?.name ?? room.title
        : room?.title ?? 'Takt';

  const runningRoomIds = new Set(activeRuns.map((r) => r.roomId));
  const isCurrentRunning = Boolean(room && runningRoomIds.has(room.id));
  const totalOtherUnread = threadRooms.reduce(
    (acc, r) => (r.id === room?.id ? acc : acc + (r.unreadCount ?? 0)),
    0
  );

  const threadCountLabel = `${threadRooms.length} ${threadRooms.length === 1 ? 'thread' : 'threads'}`;

  const isDeletableThread = (target: Room) => {
    if (target.id === 'room_hq') return false;
    const isMain = target.isMainThread ?? !target.parentRoomId;
    return !isMain && threadRooms.length > 1;
  };

  const startRename = (target: Room) => {
    setEditingId(target.id);
    setDraftTitle(target.title || (target.parentRoomId ? '' : 'Original'));
  };

  const commitRename = async (roomId: string) => {
    const trimmed = draftTitle.trim();
    setEditingId(null);
    if (!trimmed) return;
    await onRenameConversation(roomId, trimmed);
  };

  const openRenameDialog = () => {
    if (!room) return;
    setMenuOpen(false);
    setRenameDraft(displayTitle.replace(/^#\s*/, ''));
    setRenaming(true);
  };

  const submitRenameDialog = async () => {
    if (!room) return;
    const trimmed = renameDraft.trim();
    if (!trimmed || savingRename) return;
    setSavingRename(true);
    try {
      await onRenameConversation(room.id, trimmed);
      setRenaming(false);
    } finally {
      setSavingRename(false);
    }
  };

  return (
    <header className="relative flex h-[60px] shrink-0 items-center gap-2 bg-[var(--bg-canvas)] px-3 sm:px-5">
      {/* Left: drawer / sidebar controls */}
      <div className="flex shrink-0 items-center gap-1.5">
        <button
          type="button"
          onClick={onOpenMobileMenu}
          aria-label="Open navigation menu"
          className="flex h-9 w-9 items-center justify-center rounded-full border border-[var(--border-hairline)] bg-[var(--bg-panel)] text-[var(--text-secondary)] shadow-[var(--shadow-card)] transition-colors hover:border-[var(--border-strong)] hover:text-[var(--text-primary)] md:hidden"
        >
          <Menu className="h-4 w-4" strokeWidth={1.7} />
        </button>

        {sidebarCollapsed && onToggleSidebar && (
          <button
            type="button"
            onClick={onToggleSidebar}
            title="Expand sidebar (Cmd/Ctrl + B)"
            aria-label="Expand sidebar"
            className="hidden h-9 w-9 items-center justify-center rounded-full border border-[var(--border-hairline)] bg-[var(--bg-panel)] text-[var(--text-secondary)] shadow-[var(--shadow-card)] transition-colors hover:border-[var(--border-strong)] hover:text-[var(--text-primary)] md:flex"
          >
            <PanelLeftOpen className="h-4 w-4" strokeWidth={1.7} />
          </button>
        )}
      </div>

      {/* Center: floating bot pill */}
      <div className="relative flex min-w-0 flex-1 items-center justify-center">
        {room && (
          <div className="flex min-w-0 max-w-full items-center gap-0.5 rounded-full border border-[var(--border-hairline)] bg-[var(--bg-panel)] p-1 shadow-[var(--shadow-float)]">
            <button
              type="button"
              onClick={onToggleInspector}
              title="View profile"
              className="flex min-w-0 items-center gap-2 rounded-full py-1 pr-2.5 pl-1 transition-colors hover:bg-[var(--bg-hover)]"
            >
              <BotAvatar
                id={isGroup ? room.parentRoomId || room.id : defaultBot?.id ?? room.id}
                name={defaultBot?.name ?? room.title}
                color={defaultBot?.color ?? '#0099FF'}
                isChief={isChiefChat}
                isGroup={isGroup}
                size={28}
              />
              <span className="min-w-0 text-left">
                <span className="block max-w-[140px] truncate font-display text-[13.5px] leading-tight font-bold tracking-[-0.01em] text-[var(--text-primary)] sm:max-w-[220px]">
                  {isGroup && !displayTitle.startsWith('#') ? `# ${displayTitle}` : displayTitle}
                </span>
                <span className="hidden items-center gap-1 text-[10.5px] leading-tight text-[var(--text-secondary)] sm:flex">
                  <span
                    className={`h-1.5 w-1.5 shrink-0 rounded-full ${
                      isCurrentRunning
                        ? 'bg-[var(--accent-primary)] animate-takt-pulse'
                        : 'bg-[var(--accent-success)]'
                    }`}
                  />
                  <span className={isCurrentRunning ? 'font-medium text-[var(--accent-primary)]' : ''}>
                    {isCurrentRunning
                      ? 'Running…'
                      : isGroup
                        ? `${room.participantBotIds.length} bots`
                        : defaultBot?.handle || 'Ready'}
                  </span>
                </span>
              </span>
            </button>

            <button
              type="button"
              onClick={() => {
                setMenuOpen(false);
                setHistoryOpen((v) => !v);
              }}
              title={`Switch conversation thread (${threadCountLabel})`}
              aria-label="Conversation threads"
              className="relative flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
            >
              <ChevronDown
                className={`h-3.5 w-3.5 transition-transform ${historyOpen ? 'rotate-180' : ''}`}
                strokeWidth={1.8}
              />
              {totalOtherUnread > 0 && (
                <span className="absolute top-1 right-1 h-1.5 w-1.5 rounded-full bg-[var(--accent-primary)]" />
              )}
            </button>
          </div>
        )}

        {/* Thread history popover */}
        {room && historyOpen && (
          <>
            <div className="fixed inset-0 z-20" onClick={() => setHistoryOpen(false)} />
            <div
              className="absolute top-full left-1/2 z-30 mt-2 w-80 max-w-[calc(100vw-24px)] -translate-x-1/2 overflow-hidden rounded-[16px] border border-[var(--border-strong)] bg-[var(--bg-panel)] p-1.5"
              style={{ boxShadow: 'var(--shadow-modal)' }}
            >
              <div className="flex items-center justify-between gap-2 px-2.5 py-1.5">
                <span className="text-[11.5px] font-semibold text-[var(--text-secondary)]">
                  Threads ({threadRooms.length})
                </span>
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => {
                      setConfirmDeleteThread(null);
                      setConfirmClearId((prev) => (prev === room.id ? null : room.id));
                    }}
                    title="Clear messages and reset session memory in this thread"
                    className={`inline-flex min-h-[34px] items-center gap-1 whitespace-nowrap rounded-full px-2.5 py-1 text-[11.5px] font-medium transition-colors ${
                      confirmClearId === room.id
                        ? 'bg-[var(--accent-danger-soft)] text-[var(--accent-danger)]'
                        : 'bg-[var(--bg-elevated)] text-[var(--text-secondary)] hover:bg-[var(--accent-danger-soft)] hover:text-[var(--accent-danger)]'
                    }`}
                  >
                    <Eraser className="h-3 w-3" strokeWidth={1.7} />
                    <span>Clear</span>
                  </button>

                  {isDeletableThread(room) && (
                    <button
                      type="button"
                      onClick={() => {
                        setConfirmClearId(null);
                        setConfirmDeleteThread((prev) => (prev?.id === room.id ? null : room));
                      }}
                      title="Delete current thread"
                      aria-label="Delete current thread"
                      className={`inline-flex min-h-[34px] items-center gap-1 whitespace-nowrap rounded-full px-2.5 py-1 text-[11.5px] font-medium transition-colors ${
                        confirmDeleteThread?.id === room.id
                          ? 'bg-[var(--accent-danger-soft)] text-[var(--accent-danger)]'
                          : 'bg-[var(--bg-elevated)] text-[var(--text-secondary)] hover:bg-[var(--accent-danger-soft)] hover:text-[var(--accent-danger)]'
                      }`}
                    >
                      <Trash2 className="h-3 w-3" strokeWidth={1.7} />
                      <span>Delete</span>
                    </button>
                  )}

                  <button
                    type="button"
                    onClick={() => {
                      setHistoryOpen(false);
                      onNewConversation(room);
                    }}
                    className="inline-flex items-center gap-1 whitespace-nowrap rounded-full bg-[var(--accent-primary-soft)] px-2.5 py-1 text-[11.5px] font-medium text-[var(--accent-primary)] transition-colors hover:opacity-90"
                  >
                    <MessageSquarePlus className="h-3 w-3" strokeWidth={1.7} />
                    <span>New</span>
                  </button>
                </div>
              </div>

              {confirmClearId === room.id && (
                <div className="mx-1.5 mb-2 rounded-[10px] border border-[var(--accent-danger)]/35 bg-[var(--accent-danger-soft)] p-2.5">
                  <p className="text-[12px] leading-[1.4] text-[var(--text-primary)]">
                    Clear all messages and reset bot session memory in this thread?
                  </p>
                  <div className="mt-2.5 flex items-center justify-end gap-2">
                    <button
                      type="button"
                      disabled={clearing}
                      onClick={() => setConfirmClearId(null)}
                      className="rounded-[8px] border border-[var(--border-strong)] bg-[var(--bg-panel)] px-3 py-1.5 text-[12px] font-medium text-[var(--text-primary)] transition-colors hover:bg-[var(--bg-hover)] disabled:opacity-50"
                    >
                      Cancel
                    </button>
                    <button
                      type="button"
                      disabled={clearing}
                      onClick={async () => {
                        setClearing(true);
                        try {
                          await onClearConversation(room.id);
                          setConfirmClearId(null);
                          setHistoryOpen(false);
                        } finally {
                          setClearing(false);
                        }
                      }}
                      className="rounded-[8px] bg-[var(--accent-danger)] px-3 py-1.5 text-[12px] font-semibold text-white transition-opacity hover:opacity-90 disabled:opacity-50"
                    >
                      {clearing ? 'Clearing…' : 'Clear Thread'}
                    </button>
                  </div>
                </div>
              )}

              {confirmDeleteThread && (
                <div className="mx-1.5 mb-2 rounded-[10px] border border-[var(--accent-danger)]/35 bg-[var(--accent-danger-soft)] p-2.5">
                  <p className="text-[12px] leading-[1.4] text-[var(--text-primary)]">
                    Delete thread{' '}
                    <strong className="font-semibold">
                      &ldquo;{confirmDeleteThread.title}&rdquo;
                    </strong>{' '}
                    and all its messages? This cannot be undone.
                  </p>
                  <div className="mt-2.5 flex items-center justify-end gap-2">
                    <button
                      type="button"
                      disabled={deleting}
                      onClick={() => setConfirmDeleteThread(null)}
                      className="min-h-[44px] rounded-[8px] border border-[var(--border-strong)] bg-[var(--bg-panel)] px-3.5 py-1.5 text-[12px] font-medium text-[var(--text-primary)] transition-colors hover:bg-[var(--bg-hover)] disabled:opacity-50 md:min-h-0"
                    >
                      Cancel
                    </button>
                    <button
                      type="button"
                      disabled={deleting}
                      onClick={async () => {
                        setDeleting(true);
                        try {
                          await onDeleteConversation(confirmDeleteThread.id);
                          setConfirmDeleteThread(null);
                          if (confirmDeleteThread.id === room.id) {
                            setHistoryOpen(false);
                          }
                        } finally {
                          setDeleting(false);
                        }
                      }}
                      className="min-h-[44px] rounded-[8px] bg-[var(--accent-danger)] px-3.5 py-1.5 text-[12px] font-semibold text-white transition-opacity hover:opacity-90 disabled:opacity-50 md:min-h-0"
                    >
                      {deleting ? 'Deleting…' : 'Delete Thread'}
                    </button>
                  </div>
                </div>
              )}

              <div className="max-h-[280px] space-y-0.5 overflow-y-auto">
                {threadRooms.map((t) => {
                  const isActive = t.id === room.id;
                  const isRunning = runningRoomIds.has(t.id);
                  const unread = isActive ? 0 : t.unreadCount ?? 0;
                  const isMain = t.isMainThread ?? !t.parentRoomId;
                  const canDelete = isDeletableThread(t);
                  const canRename = t.id !== 'room_hq' && (Boolean(t.parentRoomId) || !isMain);
                  const label = t.parentRoomId ? t.title : isMain ? 'Original' : t.title || 'Original';

                  if (editingId === t.id) {
                    return (
                      <form
                        key={t.id}
                        onSubmit={(e) => {
                          e.preventDefault();
                          void commitRename(t.id);
                        }}
                        className="flex items-center gap-1 rounded-[9px] bg-[var(--bg-elevated)] px-2 py-1"
                      >
                        <input
                          type="text"
                          value={draftTitle}
                          onChange={(e) => setDraftTitle(e.target.value)}
                          autoFocus
                          onKeyDown={(e) => {
                            if (e.key === 'Escape') setEditingId(null);
                          }}
                          className="min-w-0 flex-1 bg-transparent text-[12.5px] text-[var(--text-primary)] focus:outline-none"
                        />
                        <button
                          type="submit"
                          className="rounded p-1 text-[var(--accent-success)] hover:bg-[var(--bg-hover)]"
                          aria-label="Save"
                        >
                          <Check className="h-3.5 w-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={() => setEditingId(null)}
                          className="rounded p-1 text-[var(--text-muted)] hover:bg-[var(--bg-hover)]"
                          aria-label="Cancel"
                        >
                          <X className="h-3.5 w-3.5" />
                        </button>
                      </form>
                    );
                  }

                  return (
                    <div
                      key={t.id}
                      className={`group flex items-center gap-1.5 rounded-[9px] px-2.5 py-1.5 transition-colors ${
                        isActive ? 'bg-[var(--bg-active)]' : 'hover:bg-[var(--bg-hover)]'
                      }`}
                    >
                      <button
                        type="button"
                        onClick={() => {
                          setHistoryOpen(false);
                          onSelectRoom(t.id);
                        }}
                        className="min-w-0 flex-1 text-left"
                      >
                        <div className="flex items-center gap-1.5">
                          <span
                            className={`truncate text-[12.5px] ${
                              isActive || unread > 0
                                ? 'font-semibold text-[var(--text-primary)]'
                                : 'font-medium text-[var(--text-secondary)]'
                            }`}
                          >
                            {label}
                          </span>
                          {isMain && (
                            <span className="shrink-0 rounded-full border border-[var(--accent-primary-border)] bg-[var(--accent-primary-soft)] px-1.5 py-0.5 font-mono-tabular text-[9px] font-semibold tracking-[0.04em] uppercase leading-none text-[var(--accent-primary)]">
                              Main
                            </span>
                          )}
                          {isRunning && (
                            <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-[var(--accent-primary)] animate-takt-pulse" />
                          )}
                          {unread > 0 && (
                            <span className="rounded-full bg-[var(--accent-primary)] px-1.5 py-0.5 font-mono-tabular text-[9.5px] font-semibold leading-none text-white">
                              {unread}
                            </span>
                          )}
                        </div>
                        {t.lastMessagePreview && (
                          <p className="mt-0.5 truncate text-[11px] text-[var(--text-muted)]">
                            {t.lastMessagePreview}
                          </p>
                        )}
                      </button>

                      <div className="flex shrink-0 items-center gap-0.5 opacity-100 transition-opacity md:opacity-0 md:group-hover:opacity-100 md:group-focus-within:opacity-100">
                        {!isMain && (
                          <button
                            type="button"
                            onClick={() => void onSetMainConversation(t.id)}
                            title="Set as Main thread"
                            aria-label={`Set ${label} as Main thread`}
                            className="flex h-11 w-11 items-center justify-center rounded-lg text-[var(--text-muted)] hover:bg-[var(--bg-elevated)] hover:text-[var(--accent-primary)] md:h-7 md:w-7 md:rounded"
                          >
                            <Pin className="h-3.5 w-3.5 md:h-3 md:w-3" strokeWidth={1.7} />
                          </button>
                        )}
                        {canRename && (
                          <button
                            type="button"
                            onClick={() => startRename(t)}
                            title="Rename thread"
                            aria-label={`Rename ${label}`}
                            className="flex h-11 w-11 items-center justify-center rounded-lg text-[var(--text-muted)] hover:bg-[var(--bg-elevated)] hover:text-[var(--text-primary)] md:h-7 md:w-7 md:rounded"
                          >
                            <Pencil className="h-3.5 w-3.5 md:h-3 md:w-3" strokeWidth={1.6} />
                          </button>
                        )}
                        {canDelete && (
                          <button
                            type="button"
                            onClick={() => {
                              setConfirmClearId(null);
                              setConfirmDeleteThread(t);
                            }}
                            title="Delete thread"
                            aria-label={`Delete ${label}`}
                            className="flex h-11 w-11 items-center justify-center rounded-lg text-[var(--text-muted)] hover:bg-[var(--bg-elevated)] hover:text-[var(--accent-danger)] md:h-7 md:w-7 md:rounded"
                          >
                            <Trash2 className="h-3.5 w-3.5 md:h-3 md:w-3" strokeWidth={1.6} />
                          </button>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          </>
        )}
      </div>

      {/* Right: more menu */}
      <div className="relative flex shrink-0 items-center justify-end">
        <button
          type="button"
          onClick={() => {
            setHistoryOpen(false);
            setMenuOpen((v) => !v);
          }}
          title="Chat options"
          aria-label="Chat options"
          className={`flex h-9 w-9 items-center justify-center rounded-full border shadow-[var(--shadow-card)] transition-colors ${
            menuOpen
              ? 'border-[var(--accent-primary-border)] bg-[var(--accent-primary-soft)] text-[var(--accent-primary)]'
              : 'border-[var(--border-hairline)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:border-[var(--border-strong)] hover:text-[var(--text-primary)]'
          }`}
        >
          <MoreHorizontal className="h-4 w-4" strokeWidth={1.8} />
        </button>

        <PopoverMenu
          open={menuOpen}
          onClose={() => setMenuOpen(false)}
          align="right"
          widthClass="w-60"
        >
          {room ? (
            <>
              <MenuItem
                icon={<UserRound className="h-3.5 w-3.5" strokeWidth={1.7} />}
                label="View profile"
                onClick={() => {
                  setMenuOpen(false);
                  onToggleInspector();
                }}
              />
              {room.type === 'direct' && defaultBot && onEditBot ? (
                <MenuItem
                  icon={<Pencil className="h-3.5 w-3.5" strokeWidth={1.7} />}
                  label="Edit bot"
                  onClick={() => {
                    setMenuOpen(false);
                    onEditBot(defaultBot);
                  }}
                />
              ) : (
                <MenuItem
                  icon={<Pencil className="h-3.5 w-3.5" strokeWidth={1.7} />}
                  label="Rename chat"
                  onClick={openRenameDialog}
                />
              )}
              <MenuItem
                icon={<MessageSquarePlus className="h-3.5 w-3.5" strokeWidth={1.7} />}
                label="New thread"
                onClick={() => {
                  setMenuOpen(false);
                  onNewConversation(room);
                }}
              />
              <MenuItem
                icon={<History className="h-3.5 w-3.5" strokeWidth={1.7} />}
                label={`Threads (${threadRooms.length})`}
                onClick={() => {
                  setMenuOpen(false);
                  setHistoryOpen(true);
                }}
              />
              {onOpenKnowledge && (
                <MenuItem
                  icon={<BookOpen className="h-3.5 w-3.5" strokeWidth={1.7} />}
                  label="Memory & library"
                  onClick={() => {
                    setMenuOpen(false);
                    onOpenKnowledge();
                  }}
                />
              )}
              {isGroup && (
                <MenuItem
                  icon={<ArrowRightLeft className="h-3.5 w-3.5" strokeWidth={1.7} />}
                  label={room.autoRelay ? 'Auto-relay: On' : 'Auto-relay: Off'}
                  active={room.autoRelay}
                  onClick={() => {
                    setMenuOpen(false);
                    onToggleAutoRelay(room);
                  }}
                />
              )}

              <MenuDivider />

              <MenuItem
                icon={<Eraser className="h-3.5 w-3.5" strokeWidth={1.7} />}
                label="Clear thread"
                onClick={() => {
                  setMenuOpen(false);
                  setConfirmDeleteThread(null);
                  setConfirmClearId(room.id);
                  setHistoryOpen(true);
                }}
              />
              {isDeletableThread(room) && (
                <MenuItem
                  icon={<Trash2 className="h-3.5 w-3.5" strokeWidth={1.7} />}
                  label="Delete thread"
                  danger
                  onClick={() => {
                    setMenuOpen(false);
                    setConfirmClearId(null);
                    setConfirmDeleteThread(room);
                    setHistoryOpen(true);
                  }}
                />
              )}
              {isGroup && room.parentRoomId !== 'room_hq' && (
                <MenuItem
                  icon={<Trash2 className="h-3.5 w-3.5" strokeWidth={1.7} />}
                  label="Delete group"
                  danger
                  onClick={() => {
                    setMenuOpen(false);
                    setConfirmDeleteGroup(true);
                  }}
                />
              )}
            </>
          ) : (
            <div className="px-2.5 py-2 text-[12px] text-[var(--text-muted)]">
              Select a conversation first.
            </div>
          )}
        </PopoverMenu>
      </div>

      {/* Rename dialog */}
      {renaming && room && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-[var(--overlay-backdrop)] p-4"
          onClick={() => setRenaming(false)}
        >
          <form
            className="w-full max-w-[360px] rounded-[18px] border border-[var(--border-strong)] bg-[var(--bg-panel)] p-4"
            style={{ boxShadow: 'var(--shadow-modal)' }}
            onClick={(e) => e.stopPropagation()}
            onSubmit={(e) => {
              e.preventDefault();
              void submitRenameDialog();
            }}
          >
            <h2 className="font-display text-[16px] font-bold text-[var(--text-primary)]">
              Rename chat
            </h2>
            <input
              type="text"
              value={renameDraft}
              onChange={(e) => setRenameDraft(e.target.value)}
              autoFocus
              placeholder="Chat name"
              className="mt-3 w-full rounded-[12px] border border-[var(--border-hairline)] bg-[var(--bg-input)] px-3 py-2.5 text-[13.5px] text-[var(--text-primary)] outline-none focus:border-[var(--accent-primary)]"
            />
            <div className="mt-4 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setRenaming(false)}
                className="rounded-full border border-[var(--border-strong)] bg-[var(--bg-panel)] px-4 py-2 text-[12.5px] font-medium text-[var(--text-primary)] transition-colors hover:bg-[var(--bg-hover)]"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={savingRename || !renameDraft.trim()}
                className="rounded-full bg-[var(--accent-primary)] px-4 py-2 text-[12.5px] font-semibold text-white transition-colors hover:bg-[var(--accent-primary-hover)] disabled:opacity-50"
              >
                {savingRename ? 'Saving…' : 'Save'}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Delete group dialog */}
      {confirmDeleteGroup && room && isGroup && room.parentRoomId !== 'room_hq' && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Delete group"
          className="fixed inset-0 z-50 flex items-center justify-center bg-[var(--overlay-backdrop)] p-4"
          onClick={() => !deleting && setConfirmDeleteGroup(false)}
        >
          <div
            className="w-full max-w-[380px] rounded-[18px] border border-[var(--border-strong)] bg-[var(--bg-panel)] p-5"
            style={{ boxShadow: 'var(--shadow-modal)' }}
            onClick={(e) => e.stopPropagation()}
          >
            <h2 className="font-display text-[16px] font-bold text-[var(--text-primary)]">
              Delete group
            </h2>
            <p className="mt-2 text-[13.5px] leading-relaxed text-[var(--text-secondary)]">
              Delete <strong className="font-semibold text-[var(--text-primary)]">{displayTitle}</strong> and all{' '}
              {threadRooms.length} {threadRooms.length === 1 ? 'thread' : 'threads'} inside it? Bots, skills, and Knowledge Base memories are preserved.
            </p>
            <div className="mt-4 flex justify-end gap-2">
              <button
                type="button"
                disabled={deleting}
                onClick={() => setConfirmDeleteGroup(false)}
                className="rounded-full border border-[var(--border-strong)] bg-[var(--bg-elevated)] px-4 py-2 text-[12.5px] font-medium text-[var(--text-primary)] transition-colors hover:bg-[var(--bg-hover)] disabled:opacity-50"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={deleting}
                onClick={async () => {
                  setDeleting(true);
                  try {
                    const groupRootId = room.parentRoomId ?? room.id;
                    await onDeleteConversation(groupRootId);
                    setConfirmDeleteGroup(false);
                  } finally {
                    setDeleting(false);
                  }
                }}
                className="rounded-full bg-[var(--accent-danger)] px-4 py-2 text-[12.5px] font-semibold text-white transition-opacity hover:opacity-90 disabled:opacity-50"
              >
                {deleting ? 'Deleting…' : 'Delete group'}
              </button>
            </div>
          </div>
        </div>
      )}

    </header>
  );
}
