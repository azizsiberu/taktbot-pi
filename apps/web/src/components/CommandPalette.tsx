import { useEffect, useMemo, useRef, useState } from 'react';
import { motion } from 'motion/react';
import { Hash, PanelRight, Plus, Search, Square } from 'lucide-react';
import type { ActiveRunInfo, Bot, MemorySearchResult, Room } from '@takt/shared';
import { api } from '../lib/api';
import { setThemeMode } from '../lib/theme';

interface CommandItem {
  id: string;
  group: string;
  label: string;
  hint?: string;
  dotColor?: string;
  onSelect: () => void;
}

interface CommandPaletteProps {
  bots: Bot[];
  rooms: Room[];
  activeRuns: ActiveRunInfo[];
  onClose: () => void;
  onSelectRoom: (roomId: string) => void;
  onOpenBotDm: (bot: Bot) => void;
  onOpenNewBot: () => void;
  onOpenNewRoom: () => void;
  onOpenPlugins: () => void;
  onOpenKnowledge: (entryId?: string) => void;
  onOpenSecrets: () => void;
  onOpenUsage: () => void;
  onOpenConnection: () => void;
  onOpenBranding: () => void;
  onToggleInspector: () => void;
  onCancelRun: (runId: string) => void;
}

export function CommandPalette({
  bots,
  rooms,
  activeRuns,
  onClose,
  onSelectRoom,
  onOpenBotDm,
  onOpenNewBot,
  onOpenNewRoom,
  onOpenPlugins,
  onOpenKnowledge,
  onOpenSecrets,
  onOpenUsage,
  onOpenConnection,
  onOpenBranding,
  onToggleInspector,
  onCancelRun,
}: CommandPaletteProps) {
  const [query, setQuery] = useState('');
  const [activeIndex, setActiveIndex] = useState(0);
  const [kbHits, setKbHits] = useState<MemorySearchResult[]>([]);
  const inputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    inputRef.current?.focus();
  }, []);

  useEffect(() => {
    const trimmed = query.trim();
    if (trimmed.length < 2) {
      setKbHits([]);
      return;
    }
    let active = true;
    const timer = window.setTimeout(() => {
      void api
        .getMemories({ q: trimmed, limit: 6 })
        .then((res) => {
          if (active) setKbHits(res.results);
        })
        .catch(() => {});
    }, 150);
    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [query]);

  const items = useMemo<CommandItem[]>(() => {
    const list: CommandItem[] = [];

    for (const run of activeRuns) {
      const bot = bots.find((b) => b.id === run.botId);
      list.push({
        id: `kill-${run.runId}`,
        group: 'Active Runs',
        label: `Kill ${bot?.handle ?? 'bot'} process${run.pid ? ` (PID ${run.pid})` : ''}`,
        hint: 'SIGTERM',
        onSelect: () => {
          onCancelRun(run.runId);
          onClose();
        },
      });
    }

    for (const room of rooms) {
      list.push({
        id: `room-${room.id}`,
        group: 'Rooms',
        label: room.type === 'group' ? `#${room.title}` : room.title,
        hint: room.type === 'group' ? 'group' : 'dm',
        onSelect: () => {
          onSelectRoom(room.id);
          onClose();
        },
      });
    }

    for (const bot of bots) {
      list.push({
        id: `bot-${bot.id}`,
        group: 'Bots',
        label: `${bot.handle} â€” ${bot.name}`,
        hint: bot.permissionMode,
        dotColor: bot.color,
        onSelect: () => {
          onOpenBotDm(bot);
          onClose();
        },
      });
    }

    list.push(
      {
        id: 'action-new-bot',
        group: 'Actions',
        label: 'Create new bot workspace',
        hint: 'Bot Studio',
        onSelect: () => {
          onClose();
          onOpenNewBot();
        },
      },
      {
        id: 'action-new-room',
        group: 'Actions',
        label: 'Create new room',
        hint: 'Room',
        onSelect: () => {
          onClose();
          onOpenNewRoom();
        },
      },
      {
        id: 'action-knowledge',
        group: 'Actions',
        label: 'Open Shared Memory & Knowledge Base',
        hint: 'Memory / Docs',
        onSelect: () => {
          onClose();
          onOpenKnowledge();
        },
      },
      {
        id: 'action-plugins',
        group: 'Actions',
        label: 'Open Extensions Studio (Plugins, MCP & Skills)',
        hint: 'Extensions',
        onSelect: () => {
          onClose();
          onOpenPlugins();
        },
      },
      {
        id: 'action-secrets',
        group: 'Actions',
        label: 'Secret Vault (API keys per bot or all bots)',
        hint: 'Secrets',
        onSelect: () => {
          onClose();
          onOpenSecrets();
        },
      },
      {
        id: 'action-usage',
        group: 'Actions',
        label: 'View Usage & Provider Status',
        hint: 'Usage',
        onSelect: () => {
          onClose();
          onOpenUsage();
        },
      },
      {
        id: 'action-connection',
        group: 'Actions',
        label: 'Provider Connections',
        hint: 'SSH / Local',
        onSelect: () => {
          onClose();
          onOpenConnection();
        },
      },
      {
        id: 'action-branding',
        group: 'Actions',
        label: 'Workspace Branding (Custom App Name & Favicon)',
        hint: 'Branding',
        onSelect: () => {
          onClose();
          onOpenBranding();
        },
      },
      {
        id: 'action-toggle-inspector',
        group: 'Actions',
        label: 'Toggle right inspector',
        hint: 'âŒ˜I',
        onSelect: () => {
          onToggleInspector();
          onClose();
        },
      },
      {
        id: 'theme-system',
        group: 'Appearance',
        label: 'Theme: System (Default)',
        hint: 'Auto',
        onSelect: () => {
          setThemeMode('system');
          onClose();
        },
      },
      {
        id: 'theme-light',
        group: 'Appearance',
        label: 'Theme: Light',
        hint: 'Light',
        onSelect: () => {
          setThemeMode('light');
          onClose();
        },
      },
      {
        id: 'theme-dark',
        group: 'Appearance',
        label: 'Theme: Dark',
        hint: 'Dark',
        onSelect: () => {
          setThemeMode('dark');
          onClose();
        },
      }
    );

    const q = query.trim().toLowerCase();
    const filtered = q
      ? list.filter(
          (item) =>
            item.label.toLowerCase().includes(q) ||
            item.group.toLowerCase().includes(q) ||
            (item.hint?.toLowerCase().includes(q) ?? false)
        )
      : list;

    const kbItems: CommandItem[] = kbHits.map(({ entry }) => ({
      id: `kb-${entry.id}`,
      group: 'Knowledge Base',
      label: entry.title,
      hint: `${entry.scope}${entry.pinned ? ' Â· pinned' : ''}`,
      onSelect: () => {
        onClose();
        onOpenKnowledge(entry.id);
      },
    }));

    return [...kbItems, ...filtered];
  }, [
    activeRuns,
    bots,
    rooms,
    query,
    kbHits,
    onCancelRun,
    onClose,
    onOpenBotDm,
    onOpenNewBot,
    onOpenNewRoom,
    onOpenPlugins,
    onOpenKnowledge,
    onOpenSecrets,
    onOpenUsage,
    onOpenConnection,
    onOpenBranding,
    onSelectRoom,
    onToggleInspector,
  ]);

  useEffect(() => {
    setActiveIndex(0);
  }, [query]);

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      onClose();
    } else if (e.key === 'ArrowDown') {
      e.preventDefault();
      setActiveIndex((i) => (items.length ? (i + 1) % items.length : 0));
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setActiveIndex((i) => (items.length ? (i - 1 + items.length) % items.length : 0));
    } else if (e.key === 'Enter' && items[activeIndex]) {
      e.preventDefault();
      items[activeIndex].onSelect();
    }
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Command Palette"
      className="fixed inset-0 z-50 flex items-start justify-center bg-[var(--overlay-backdrop)] pt-[12vh] px-3 sm:px-4"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <motion.div
        initial={{ opacity: 0, scale: 0.97, y: -6 }}
        animate={{ opacity: 1, scale: 1, y: 0 }}
        exit={{ opacity: 0, scale: 0.97, y: -6 }}
        transition={{ type: 'spring', stiffness: 450, damping: 36 }}
        onKeyDown={handleKeyDown}
        className="w-full max-w-[540px] overflow-hidden rounded-[10px] border border-[var(--border-strong)] bg-[var(--bg-elevated)] shadow-2xl"
      >
        <div className="flex items-center gap-2.5 border-b border-[var(--border-hairline)] px-3.5 py-3">
          <Search className="h-4 w-4 text-[var(--text-muted)]" strokeWidth={1.5} />
          <input
            ref={inputRef}
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Jump to bot, room, or actionâ€¦"
            className="w-full bg-transparent text-[14px] text-[var(--text-primary)] placeholder-[var(--text-muted)] focus:outline-none"
          />
          <kbd className="rounded border border-[var(--border-hairline)] bg-[var(--bg-hover)] px-1.5 py-0.5 font-mono-tabular text-[10.5px] text-[var(--text-muted)]">
            ESC
          </kbd>
        </div>

        <div className="max-h-[420px] overflow-y-auto py-1.5">
          {items.length === 0 ? (
            <div className="px-4 py-8 text-center font-mono-tabular text-[12px] text-[var(--text-muted)]">
              No matching commands
            </div>
          ) : (
            items.map((item, idx) => (
              <button
                key={item.id}
                type="button"
                onClick={item.onSelect}
                onMouseEnter={() => setActiveIndex(idx)}
                className={`flex w-full items-center justify-between px-3.5 py-2 text-left text-[13px] transition-colors ${
                  idx === activeIndex
                    ? 'bg-[var(--bg-active)] text-[var(--text-primary)]'
                    : 'text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]'
                }`}
              >
                <div className="flex min-w-0 items-center gap-2.5">
                  {item.dotColor ? (
                    <span
                      className="h-2 w-2 shrink-0 rounded-full"
                      style={{ backgroundColor: item.dotColor }}
                    />
                  ) : item.group === 'Active Runs' ? (
                    <Square className="h-3 w-3 shrink-0 text-[#D9534F]" strokeWidth={1.75} />
                  ) : item.group === 'Rooms' ? (
                    <Hash className="h-3.5 w-3.5 shrink-0 text-[var(--text-muted)]" strokeWidth={1.5} />
                  ) : item.id === 'action-toggle-inspector' ? (
                    <PanelRight className="h-3.5 w-3.5 shrink-0 text-[var(--text-muted)]" strokeWidth={1.5} />
                  ) : (
                    <Plus className="h-3.5 w-3.5 shrink-0 text-[var(--text-muted)]" strokeWidth={1.5} />
                  )}
                  <span className="truncate">{item.label}</span>
                </div>
                {item.hint && (
                  <span className="ml-3 shrink-0 font-mono-tabular text-[11px] text-[var(--text-muted)]">
                    {item.hint}
                  </span>
                )}
              </button>
            ))
          )}
        </div>
      </motion.div>
    </div>
  );
}
