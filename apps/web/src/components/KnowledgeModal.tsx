import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { motion } from 'motion/react';
import {
  ArrowLeft,
  BookOpen,
  Bot as BotIcon,
  Download,
  Eye,
  Globe,
  Hash,
  Link2,
  Pencil,
  Pin,
  Plus,
  Search,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import type {
  Bot,
  MemoryEntry,
  MemoryScope,
  MemorySearchResult,
  Room,
} from '@takt/shared';
import { api } from '../lib/api';
import { MarkdownRenderer } from './MarkdownRenderer';

export interface KnowledgeDraftInit {
  title?: string;
  contentMd?: string;
  scope?: MemoryScope;
  roomId?: string | null;
  botId?: string | null;
  tags?: string[];
  pinned?: boolean;
  sourceMessageId?: string | null;
}

interface KnowledgeModalProps {
  bots: Bot[];
  rooms: Room[];
  activeRoom: Room | null;
  activeBot: Bot | null;
  initialEntryId?: string | null;
  initialDraft?: KnowledgeDraftInit | null;
  onChanged?: () => void;
  onClose: () => void;
}

type FilterTab = 'all' | 'global' | 'room' | 'bot';

function resolveDisplayRoomId(room: Room | null, rooms: Room[]): string | null {
  if (!room) return null;
  if (room.parentRoomId) {
    const parent = rooms.find((r) => r.id === room.parentRoomId);
    if (parent && parent.type === 'group') return parent.id;
  }
  return room.id;
}

export function KnowledgeModal({
  bots,
  rooms,
  activeRoom,
  activeBot,
  initialEntryId,
  initialDraft,
  onChanged,
  onClose,
}: KnowledgeModalProps) {
  const effectiveActiveRoomId = useMemo(
    () => resolveDisplayRoomId(activeRoom, rooms),
    [activeRoom, rooms]
  );

  const [filterTab, setFilterTab] = useState<FilterTab>('all');
  const [filterBotId, setFilterBotId] = useState<string>(
    activeBot?.id ?? bots[0]?.id ?? 'bot_chief'
  );
  const [filterRoomId, setFilterRoomId] = useState<string>(
    effectiveActiveRoomId ?? rooms[0]?.id ?? 'room_hq'
  );
  const [searchQuery, setSearchQuery] = useState('');
  const [debouncedQuery, setDebouncedQuery] = useState('');
  const [pinnedOnly, setPinnedOnly] = useState(false);
  const [selectedTag, setSelectedTag] = useState<string | null>(null);

  const [results, setResults] = useState<MemorySearchResult[]>([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  // Editor / Detail state
  const [selectedId, setSelectedId] = useState<string | null>(initialEntryId ?? null);
  const [isCreating, setIsCreating] = useState<boolean>(Boolean(initialDraft));
  const [mobileShowDetail, setMobileShowDetail] = useState<boolean>(
    Boolean(initialEntryId || initialDraft)
  );
  const [editorMode, setEditorMode] = useState<'write' | 'preview'>(
    initialEntryId && !initialDraft ? 'preview' : 'write'
  );

  const [title, setTitle] = useState(initialDraft?.title ?? '');
  const [slug, setSlug] = useState('');
  const [contentMd, setContentMd] = useState(initialDraft?.contentMd ?? '');
  const [scope, setScope] = useState<MemoryScope>(
    initialDraft?.scope ??
      (activeRoom?.type === 'group' ? 'room' : activeBot ? 'bot' : 'global')
  );
  const [targetRoomId, setTargetRoomId] = useState<string>(
    initialDraft?.roomId ?? effectiveActiveRoomId ?? rooms[0]?.id ?? 'room_hq'
  );
  const [targetBotId, setTargetBotId] = useState<string>(
    initialDraft?.botId ?? activeBot?.id ?? bots[0]?.id ?? 'bot_chief'
  );
  const [tagsInput, setTagsInput] = useState((initialDraft?.tags ?? []).join(', '));
  const [pinned, setPinned] = useState<boolean>(initialDraft?.pinned ?? false);
  const [sourceMessageId, setSourceMessageId] = useState<string | null>(
    initialDraft?.sourceMessageId ?? null
  );

  // Import URL bar
  const [importOpen, setImportOpen] = useState(false);
  const [importUrl, setImportUrl] = useState('');
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      setDebouncedQuery(searchQuery);
    }, 180);
    return () => window.clearTimeout(timer);
  }, [searchQuery]);

  const roomsById = useMemo(() => new Map(rooms.map((r) => [r.id, r])), [rooms]);
  const botsById = useMemo(() => new Map(bots.map((b) => [b.id, b])), [bots]);

  const selectableRooms = useMemo(() => {
    // Exclude group child threads since group rooms share memory at the root group room level
    return rooms.filter((r) => {
      if (!r.parentRoomId) return true;
      const parent = roomsById.get(r.parentRoomId);
      return parent?.type !== 'group';
    });
  }, [rooms, roomsById]);

  const formatRoomOptionLabel = useCallback(
    (r: Room): string => {
      if (r.id === 'room_hq') return 'Chief of Staff (Personal)';
      if (r.type === 'group') return `#${r.title}`;
      const bot = r.defaultBotId ? botsById.get(r.defaultBotId) : null;
      if (r.parentRoomId) {
        return `${bot?.handle ?? 'DM'} · ${r.title}`;
      }
      return `${bot?.name ?? r.title} (Personal DM)`;
    },
    [botsById]
  );

  const loadEntries = useCallback(async () => {
    setLoading(true);
    try {
      const res = await api.getMemories({
        q: debouncedQuery || undefined,
        scope: filterTab === 'all' ? undefined : filterTab,
        roomId: filterTab === 'room' ? filterRoomId : undefined,
        botId: filterTab === 'bot' ? filterBotId : undefined,
        tag: selectedTag ?? undefined,
        pinned: pinnedOnly || undefined,
        limit: 150,
      });
      setResults(res.results);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load memories');
    } finally {
      setLoading(false);
    }
  }, [debouncedQuery, filterTab, filterRoomId, filterBotId, selectedTag, pinnedOnly]);

  useEffect(() => {
    void loadEntries();
  }, [loadEntries]);

  const populateFormFromEntry = useCallback((entry: MemoryEntry) => {
    setSelectedId(entry.id);
    setIsCreating(false);
    setTitle(entry.title);
    setSlug(entry.slug);
    setContentMd(entry.contentMd);
    setScope(entry.scope);
    if (entry.roomId) setTargetRoomId(entry.roomId);
    if (entry.botId) setTargetBotId(entry.botId);
    setTagsInput(entry.tags.join(', '));
    setPinned(entry.pinned);
    setSourceMessageId(entry.sourceMessageId);
    setError(null);
  }, []);

  // Load initialEntryId if passed from a MessageBlock chip or CommandPalette
  useEffect(() => {
    if (!initialEntryId) return;
    void api
      .getMemoryEntry(initialEntryId)
      .then(({ entry }) => {
        populateFormFromEntry(entry);
        setEditorMode('preview');
        setMobileShowDetail(true);
      })
      .catch((err: unknown) => {
        setError(err instanceof Error ? err.message : 'Entry was deleted or not found');
      });
  }, [initialEntryId, populateFormFromEntry]);

  const startNewEntry = () => {
    setSelectedId(null);
    setIsCreating(true);
    setEditorMode('write');
    setMobileShowDetail(true);
    setTitle('');
    setSlug('');
    setContentMd('');
    const nextScope: MemoryScope =
      filterTab === 'global' || filterTab === 'room' || filterTab === 'bot'
        ? filterTab
        : activeRoom?.type === 'group'
          ? 'room'
          : 'global';
    setScope(nextScope);
    if (effectiveActiveRoomId) setTargetRoomId(effectiveActiveRoomId);
    if (activeBot?.id) setTargetBotId(activeBot.id);
    setTagsInput('');
    setPinned(false);
    setSourceMessageId(null);
    setError(null);
    setNotice(null);
  };

  const allTags = useMemo(() => {
    const counts = new Map<string, number>();
    for (const r of results) {
      for (const t of r.entry.tags) {
        counts.set(t, (counts.get(t) ?? 0) + 1);
      }
    }
    return Array.from(counts.entries())
      .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
      .slice(0, 14)
      .map(([tag]) => tag);
  }, [results]);

  const parseTagsField = (raw: string): string[] =>
    raw
      .split(/[,\s]+/)
      .map((t) => t.replace(/^#+/, '').trim())
      .filter(Boolean);

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setNotice(null);
    if (!title.trim() || !contentMd.trim()) {
      setError('Both title and Markdown content are required.');
      return;
    }

    setBusy(true);
    try {
      const tags = parseTagsField(tagsInput);
      if (selectedId && !isCreating) {
        const { entry } = await api.updateMemory(selectedId, {
          title: title.trim(),
          slug: slug.trim() || undefined,
          contentMd: contentMd.trim(),
          scope,
          roomId: scope === 'room' ? targetRoomId : null,
          botId: scope === 'bot' ? targetBotId : null,
          tags,
          pinned,
        });
        populateFormFromEntry(entry);
        setNotice('Saved changes.');
      } else {
        const { entry, action } = await api.upsertMemory({
          title: title.trim(),
          slug: slug.trim() || undefined,
          contentMd: contentMd.trim(),
          scope,
          roomId: scope === 'room' ? targetRoomId : null,
          botId: scope === 'bot' ? targetBotId : null,
          tags,
          pinned,
          sourceMessageId,
        });
        populateFormFromEntry(entry);
        setNotice(action === 'created' ? 'Created entry.' : 'Updated existing entry with matching slug.');
      }
      await loadEntries();
      onChanged?.();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save entry');
    } finally {
      setBusy(false);
    }
  };

  const handleQuickTogglePin = async (entry: MemoryEntry, ev: React.MouseEvent) => {
    ev.stopPropagation();
    setError(null);
    try {
      const res = await api.updateMemory(entry.id, { pinned: !entry.pinned });
      setResults((prev) =>
        prev.map((item) => (item.entry.id === entry.id ? { ...item, entry: res.entry } : item))
      );
      if (selectedId === entry.id) {
        setPinned(res.entry.pinned);
      }
      onChanged?.();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to toggle pin');
    }
  };

  const handleDelete = async () => {
    if (!selectedId) return;
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      await api.deleteMemory(selectedId, scope);
      setSelectedId(null);
      setIsCreating(false);
      setMobileShowDetail(false);
      await loadEntries();
      onChanged?.();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to delete entry');
    } finally {
      setBusy(false);
    }
  };

  const handleFileUpload = async (ev: React.ChangeEvent<HTMLInputElement>) => {
    const file = ev.target.files?.[0];
    ev.target.value = '';
    if (!file) return;
    setError(null);
    setNotice(null);
    try {
      const text = await file.text();
      if (!text.trim()) {
        setError('Selected file is empty.');
        return;
      }
      const baseTitle = file.name.replace(/\.(md|markdown|mdx|txt)$/i, '').replace(/[-_]+/g, ' ');
      const h1 = /^#\s+(.+)$/m.exec(text);
      setSelectedId(null);
      setIsCreating(true);
      setEditorMode('write');
      setMobileShowDetail(true);
      setTitle(h1 ? h1[1].trim() : baseTitle);
      setSlug('');
      setContentMd(text.trim());
      setNotice(`Loaded "${file.name}" into editor - review scope and click Save.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to read file');
    }
  };

  const handleImportUrl = async (ev: React.FormEvent) => {
    ev.preventDefault();
    if (!importUrl.trim()) return;
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const { entry } = await api.importMemoryUrl({
        url: importUrl.trim(),
        scope,
        roomId: scope === 'room' ? targetRoomId : null,
        botId: scope === 'bot' ? targetBotId : null,
        tags: parseTagsField(tagsInput),
        pinned,
      });
      setImportUrl('');
      setImportOpen(false);
      populateFormFromEntry(entry);
      setEditorMode('preview');
      setMobileShowDetail(true);
      setNotice(`Imported "${entry.title}".`);
      await loadEntries();
      onChanged?.();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to import URL');
    } finally {
      setBusy(false);
    }
  };

  const scopeBadge = (entry: MemoryEntry) => {
    if (entry.scope === 'global') {
      return (
        <span className="inline-flex items-center gap-1 rounded bg-[var(--accent-primary-soft)] px-1.5 py-0.5 font-mono-tabular text-[10px] text-[var(--accent-primary)]">
          <Globe className="h-2.5 w-2.5" strokeWidth={1.7} />
          Global
        </span>
      );
    }
    if (entry.scope === 'room') {
      const r = entry.roomId ? roomsById.get(entry.roomId) : null;
      const label = r ? (r.type === 'group' ? `#${r.title}` : r.title) : 'Room';
      return (
        <span className="inline-flex max-w-[130px] items-center gap-1 truncate rounded bg-[var(--accent-success-soft)] px-1.5 py-0.5 font-mono-tabular text-[10px] text-[var(--accent-success)]">
          <Hash className="h-2.5 w-2.5 shrink-0" strokeWidth={1.7} />
          <span className="truncate">{label}</span>
        </span>
      );
    }
    const b = entry.botId ? botsById.get(entry.botId) : null;
    return (
      <span className="inline-flex items-center gap-1 rounded bg-[var(--accent-warn-soft)] px-1.5 py-0.5 font-mono-tabular text-[10px] text-[var(--accent-warn)]">
        <BotIcon className="h-2.5 w-2.5" strokeWidth={1.7} />
        {b?.handle ?? 'Bot'}
      </span>
    );
  };

  const exportAllHref = api.exportMemoriesUrl({
    scope: filterTab === 'all' ? undefined : filterTab,
    roomId: filterTab === 'room' ? filterRoomId : undefined,
    botId: filterTab === 'bot' ? filterBotId : undefined,
    q: debouncedQuery || undefined,
    tag: selectedTag ?? undefined,
  });

  const hasOpenEditor = Boolean(selectedId || isCreating);

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-[var(--overlay-backdrop)] p-0 sm:p-4">
      <motion.div
        initial={{ opacity: 0, scale: 0.98, y: 6 }}
        animate={{ opacity: 1, scale: 1, y: 0 }}
        exit={{ opacity: 0, scale: 0.98, y: 6 }}
        transition={{ duration: 0.15 }}
        className="flex h-[100dvh] w-full max-w-5xl flex-col overflow-hidden border border-[var(--border-hairline)] bg-[var(--bg-panel)] shadow-2xl sm:h-[86vh] sm:rounded-[14px]"
      >
        {/* Modal Header */}
        <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-[var(--border-hairline)] bg-[var(--bg-elevated)] px-4 py-3">
          <div className="flex items-center gap-2.5">
            <div className="flex h-8 w-8 items-center justify-center rounded-[14px] border border-[var(--accent-primary-border)] bg-[var(--accent-primary-soft)] text-[var(--accent-primary)]">
              <BookOpen className="h-4 w-4" strokeWidth={1.7} />
            </div>
            <div>
              <div className="flex items-center gap-2">
                <h2 className="text-[14px] font-semibold text-[var(--text-primary)]">
                  Memory & Knowledge Base
                </h2>
                <span className="rounded-full bg-[var(--bg-active)] px-2 py-0.5 font-mono-tabular text-[10.5px] text-[var(--text-secondary)]">
                  {results.length}
                </span>
              </div>
              <p className="hidden text-[11.5px] text-[var(--text-secondary)] sm:block">
                Pinned standing context + BM25 searchable Markdown docs across Global, Room, and Bot scopes
              </p>
            </div>
          </div>

          <div className="flex items-center gap-1.5">
            <input
              ref={fileInputRef}
              type="file"
              accept=".md,.markdown,.mdx,.txt,text/markdown,text/plain"
              onChange={handleFileUpload}
              className="hidden"
            />
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              title="Import local .md or .txt file"
              className="inline-flex items-center gap-1.5 rounded-[12px] border border-[var(--border-hairline)] bg-[var(--bg-hover)] px-2.5 py-1.5 text-[11.5px] text-[var(--text-primary)] transition-colors hover:border-[var(--border-strong)] hover:text-[var(--text-primary)]"
            >
              <Upload className="h-3.5 w-3.5" strokeWidth={1.6} />
              <span className="hidden sm:inline">Upload .md</span>
            </button>

            <button
              type="button"
              onClick={() => setImportOpen((v) => !v)}
              title="Import Markdown from GitHub or URL"
              className={`inline-flex items-center gap-1.5 rounded-[12px] border px-2.5 py-1.5 text-[11.5px] transition-colors ${
                importOpen
                  ? 'border-[var(--accent-primary)] bg-[var(--accent-primary-soft)] text-[var(--accent-primary)]'
                  : 'border-[var(--border-hairline)] bg-[var(--bg-hover)] text-[var(--text-primary)] hover:border-[var(--border-strong)] hover:text-[var(--text-primary)]'
              }`}
            >
              <Link2 className="h-3.5 w-3.5" strokeWidth={1.6} />
              <span className="hidden sm:inline">Import URL</span>
            </button>

            {results.length > 0 && (
              <a
                href={exportAllHref}
                download
                title="Export filtered entries as Markdown"
                className="inline-flex items-center gap-1.5 rounded-[12px] border border-[var(--border-hairline)] bg-[var(--bg-hover)] px-2.5 py-1.5 text-[11.5px] text-[var(--text-primary)] transition-colors hover:border-[var(--border-strong)] hover:text-[var(--text-primary)]"
              >
                <Download className="h-3.5 w-3.5" strokeWidth={1.6} />
                <span className="hidden md:inline">Export</span>
              </a>
            )}

            <button
              type="button"
              onClick={startNewEntry}
              className="inline-flex items-center gap-1.5 rounded-[12px] bg-[var(--accent-primary)] px-3 py-1.5 text-[11.5px] font-medium text-white transition-colors hover:bg-[var(--accent-primary-hover)]"
            >
              <Plus className="h-3.5 w-3.5" strokeWidth={1.8} />
              <span>New Note</span>
            </button>

            <button
              type="button"
              onClick={onClose}
              aria-label="Close modal"
              className="ml-1 rounded-[12px] p-1.5 text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-active)] hover:text-[var(--text-primary)]"
            >
              <X className="h-4 w-4" strokeWidth={1.7} />
            </button>
          </div>
        </div>

        {/* Optional URL Import Bar */}
        {importOpen && (
          <form
            onSubmit={handleImportUrl}
            className="flex flex-wrap items-center gap-2 border-b border-[var(--border-hairline)] bg-[var(--bg-elevated)] px-4 py-2.5"
          >
            <Link2 className="h-3.5 w-3.5 shrink-0 text-[var(--accent-primary)]" strokeWidth={1.7} />
            <input
              type="url"
              value={importUrl}
              onChange={(e) => setImportUrl(e.target.value)}
              placeholder="https://github.com/org/repo/blob/main/docs/ARCHITECTURE.md"
              required
              className="min-w-[220px] flex-1 rounded-[12px] border border-[var(--border-strong)] bg-[var(--bg-panel)] px-2.5 py-1.5 font-mono-tabular text-[12px] text-[var(--text-primary)] placeholder-[var(--text-muted)] focus:border-[var(--accent-primary)] focus:outline-none"
            />
            <span className="text-[11px] text-[var(--text-secondary)]">
              Target scope: <strong className="text-[var(--text-primary)]">{scope}</strong>
            </span>
            <button
              type="submit"
              disabled={busy}
              className="rounded-[12px] bg-[var(--accent-primary)] px-3 py-1.5 text-[11.5px] font-medium text-white hover:bg-[var(--accent-primary-hover)] disabled:opacity-50"
            >
              {busy ? 'Importing…' : 'Fetch & Save'}
            </button>
          </form>
        )}

        {/* Filter & Search Toolbar */}
        <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-[var(--border-hairline)] bg-[var(--bg-elevated)] px-4 py-2.5">
          <div className="flex flex-wrap items-center gap-1">
            {(
              [
                { id: 'all', label: 'All' },
                { id: 'global', label: 'Global' },
                { id: 'room', label: 'Room' },
                { id: 'bot', label: 'Bot Private' },
              ] as const
            ).map((tab) => (
              <button
                key={tab.id}
                type="button"
                onClick={() => setFilterTab(tab.id)}
                className={`rounded-[12px] px-2.5 py-1 text-[11.5px] font-medium transition-colors ${
                  filterTab === tab.id
                    ? 'bg-[var(--bg-active)] text-[var(--text-primary)] shadow-sm'
                    : 'text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]'
                }`}
              >
                {tab.label}
              </button>
            ))}

            {filterTab === 'room' && (
              <select
                value={filterRoomId}
                onChange={(e) => setFilterRoomId(e.target.value)}
                className="ml-1 max-w-[190px] rounded-[24px] border border-[var(--border-hairline)] bg-[var(--bg-panel)] px-2 py-1 text-[11.5px] text-[var(--text-primary)] focus:border-[var(--accent-primary)] focus:outline-none"
              >
                {selectableRooms.map((r) => (
                  <option key={r.id} value={r.id}>
                    {formatRoomOptionLabel(r)}
                  </option>
                ))}
              </select>
            )}

            {filterTab === 'bot' && (
              <select
                value={filterBotId}
                onChange={(e) => setFilterBotId(e.target.value)}
                className="ml-1 max-w-[160px] rounded-[24px] border border-[var(--border-hairline)] bg-[var(--bg-panel)] px-2 py-1 text-[11.5px] text-[var(--text-primary)] focus:border-[var(--accent-primary)] focus:outline-none"
              >
                {bots.map((b) => (
                  <option key={b.id} value={b.id}>
                    {b.handle} ({b.name})
                  </option>
                ))}
              </select>
            )}

            <button
              type="button"
              onClick={() => setPinnedOnly((v) => !v)}
              className={`ml-1 inline-flex items-center gap-1 rounded-[12px] border px-2 py-1 text-[11px] transition-colors ${
                pinnedOnly
                  ? 'border-[var(--accent-primary-border)] bg-[var(--accent-primary-soft)] text-[var(--accent-primary)]'
                  : 'border-[var(--border-hairline)] bg-[var(--bg-elevated)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
              }`}
            >
              <Pin className="h-3 w-3" strokeWidth={1.7} />
              <span>Pinned</span>
            </button>
          </div>

          <div className="relative min-w-[210px] flex-1 sm:max-w-[300px]">
            <Search
              className="pointer-events-none absolute top-1/2 left-2.5 h-3.5 w-3.5 -translate-y-1/2 text-[var(--text-muted)]"
              strokeWidth={1.7}
            />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search notes, specs, tags…"
              className="w-full rounded-[12px] border border-[var(--border-hairline)] bg-[var(--bg-input)] py-1.5 pr-7 pl-8 text-[12px] text-[var(--text-primary)] placeholder-[var(--text-muted)] focus:border-[var(--accent-primary)] focus:outline-none"
            />
            {searchQuery && (
              <button
                type="button"
                onClick={() => setSearchQuery('')}
                className="absolute top-1/2 right-2 -translate-y-1/2 text-[var(--text-muted)] hover:text-[var(--text-primary)]"
              >
                <X className="h-3 w-3" />
              </button>
            )}
          </div>
        </div>

        {/* Tag Filter Strip */}
        {allTags.length > 0 && (
          <div className="flex shrink-0 items-center gap-1.5 overflow-x-auto border-b border-[var(--border-hairline)] bg-[var(--bg-panel)] px-4 py-1.5">
            <span className="font-mono-tabular text-[10px] uppercase tracking-wider text-[var(--text-muted)]">
              Tags:
            </span>
            {allTags.map((tag) => (
              <button
                key={tag}
                type="button"
                onClick={() => setSelectedTag((prev) => (prev === tag ? null : tag))}
                className={`shrink-0 rounded-full px-2 py-0.5 font-mono-tabular text-[10.5px] transition-colors ${
                  selectedTag === tag
                    ? 'bg-[var(--accent-primary)] text-white'
                    : 'bg-[var(--bg-hover)] text-[var(--text-secondary)] hover:bg-[var(--bg-active)] hover:text-[var(--text-primary)]'
                }`}
              >
                #{tag}
              </button>
            ))}
          </div>
        )}

        {/* Error / Notice Banner */}
        {(error || notice) && (
          <div
            className={`flex shrink-0 items-center justify-between gap-2 border-b px-4 py-2 text-[12px] ${
              error
                ? 'border-[var(--accent-danger)]/35 bg-[var(--accent-danger-soft)] text-[var(--accent-danger)]'
                : 'border-[var(--accent-primary-border)] bg-[var(--accent-primary-soft)] text-[var(--accent-primary)]'
            }`}
          >
            <span>{error ?? notice}</span>
            <button
              type="button"
              onClick={() => {
                setError(null);
                setNotice(null);
              }}
              className="text-current opacity-70 hover:opacity-100"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        )}

        {/* Split Body: Left List + Right Editor/Preview */}
        <div className="flex min-h-0 flex-1 overflow-hidden">
          {/* Left Pane: Entry List */}
          <div
            className={`${
              mobileShowDetail ? 'hidden md:flex' : 'flex'
            } w-full flex-col overflow-y-auto border-r border-[var(--border-hairline)] bg-[var(--bg-panel)] md:w-[330px] md:shrink-0`}
          >
            {loading ? (
              <div className="p-5 text-center text-[12.5px] text-[var(--text-muted)]">Loading entries…</div>
            ) : results.length === 0 ? (
              <div className="flex flex-1 flex-col items-center justify-center gap-2 p-6 text-center">
                <BookOpen className="h-7 w-7 text-[#484848]" strokeWidth={1.4} />
                <div className="text-[13px] font-medium text-[var(--text-secondary)]">No entries found</div>
                <p className="max-w-[230px] text-[11.5px] text-[#767676]">
                  Save standing preferences, project specs, or runbooks so your bots share durable context.
                </p>
                <button
                  type="button"
                  onClick={startNewEntry}
                  className="mt-1 inline-flex items-center gap-1.5 rounded-[12px] bg-[var(--bg-hover)] px-3 py-1.5 text-[11.5px] text-[var(--text-primary)] hover:bg-[var(--bg-active)]"
                >
                  <Plus className="h-3.5 w-3.5" />
                  <span>Create first note</span>
                </button>
              </div>
            ) : (
              <div className="divide-y divide-[var(--border-hairline)]">
                {results.map(({ entry, snippet }) => {
                  const active = !isCreating && selectedId === entry.id;
                  return (
                    <div
                      key={entry.id}
                      role="button"
                      tabIndex={0}
                      onClick={() => {
                        populateFormFromEntry(entry);
                        setEditorMode('preview');
                        setMobileShowDetail(true);
                      }}
                      onKeyDown={(ev) => {
                        if (ev.key === 'Enter' || ev.key === ' ') {
                          ev.preventDefault();
                          populateFormFromEntry(entry);
                          setEditorMode('preview');
                          setMobileShowDetail(true);
                        }
                      }}
                      className={`cursor-pointer px-3.5 py-3 transition-colors ${
                        active ? 'bg-[#1B222C]' : 'hover:bg-[var(--bg-elevated)]'
                      }`}
                    >
                      <div className="mb-1 flex items-center justify-between gap-2">
                        <div className="flex min-w-0 items-center gap-1.5">
                          {scopeBadge(entry)}
                          <span className="truncate font-mono-tabular text-[10px] text-[var(--text-muted)]">
                            {entry.slug}
                          </span>
                        </div>
                        <button
                          type="button"
                          onClick={(ev) => handleQuickTogglePin(entry, ev)}
                          title={entry.pinned ? 'Unpin from prompt' : 'Pin to prompt'}
                          className={`rounded p-1 transition-colors ${
                            entry.pinned
                              ? 'text-[var(--accent-primary)] hover:bg-white/10'
                              : 'text-[var(--text-muted)] hover:bg-white/5 hover:text-[var(--text-secondary)]'
                          }`}
                        >
                          <Pin
                            className={`h-3 w-3 ${entry.pinned ? 'fill-current' : ''}`}
                            strokeWidth={1.7}
                          />
                        </button>
                      </div>

                      <div className="truncate text-[13px] font-medium text-[var(--text-primary)]">
                        {entry.title}
                      </div>

                      <div className="mt-1 line-clamp-2 text-[11.5px] leading-relaxed text-[var(--text-secondary)]">
                        {snippet || entry.summary}
                      </div>

                      {entry.tags.length > 0 && (
                        <div className="mt-1.5 flex flex-wrap gap-1">
                          {entry.tags.slice(0, 4).map((t) => (
                            <span
                              key={t}
                              className="rounded bg-[var(--bg-hover)] px-1.5 py-0.5 font-mono-tabular text-[9.5px] text-[var(--text-secondary)]"
                            >
                              #{t}
                            </span>
                          ))}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          {/* Right Pane: Editor / Reader */}
          <div
            className={`${
              mobileShowDetail ? 'flex' : 'hidden md:flex'
            } min-w-0 flex-1 flex-col overflow-y-auto bg-[var(--bg-panel)]`}
          >
            {!hasOpenEditor ? (
              <div className="flex flex-1 flex-col items-center justify-center gap-2 p-8 text-center text-[#767676]">
                <BookOpen className="h-8 w-8 text-[#3E3E3E]" strokeWidth={1.4} />
                <div className="text-[13px] text-[var(--text-secondary)]">
                  Select a note on the left or click <strong>New Note</strong>
                </div>
                <p className="max-w-sm text-[11.5px]">
                  Pinned notes are injected automatically into bot prompts (capped at 3,000 chars), while unpinned docs remain searchable via <code className="text-[var(--text-secondary)]">takt_memory_search</code>.
                </p>
              </div>
            ) : (
              <form onSubmit={handleSave} className="flex min-h-full flex-col">
                {/* Editor Top Bar */}
                <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border-hairline)] bg-[var(--bg-elevated)] px-4 py-2.5">
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => setMobileShowDetail(false)}
                      className="inline-flex items-center gap-1 rounded-[12px] border border-[var(--border-hairline)] bg-[var(--bg-hover)] px-2 py-1 text-[11.5px] text-[var(--text-primary)] md:hidden"
                    >
                      <ArrowLeft className="h-3.5 w-3.5" />
                      <span>List</span>
                    </button>

                    <div className="inline-flex rounded-[12px] bg-[var(--bg-input)] p-0.5">
                      <button
                        type="button"
                        onClick={() => setEditorMode('write')}
                        className={`inline-flex items-center gap-1 rounded-[5px] px-2.5 py-1 text-[11.5px] transition-colors ${
                          editorMode === 'write'
                            ? 'bg-[var(--bg-active)] text-[var(--text-primary)]'
                            : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                        }`}
                      >
                        <Pencil className="h-3 w-3" strokeWidth={1.6} />
                        <span>Edit</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => setEditorMode('preview')}
                        className={`inline-flex items-center gap-1 rounded-[5px] px-2.5 py-1 text-[11.5px] transition-colors ${
                          editorMode === 'preview'
                            ? 'bg-[var(--bg-active)] text-[var(--text-primary)]'
                            : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                        }`}
                      >
                        <Eye className="h-3 w-3" strokeWidth={1.6} />
                        <span>Preview</span>
                      </button>
                    </div>
                  </div>

                  <div className="flex items-center gap-1.5">
                    {selectedId && !isCreating && (
                      <>
                        <a
                          href={api.exportMemoriesUrl({ id: selectedId })}
                          download
                          className="inline-flex items-center gap-1 rounded-[12px] border border-[var(--border-hairline)] bg-[var(--bg-hover)] px-2.5 py-1 text-[11.5px] text-[var(--text-primary)] hover:border-[var(--border-strong)] hover:text-[var(--text-primary)]"
                        >
                          <Download className="h-3 w-3" strokeWidth={1.6} />
                          <span>.md</span>
                        </a>
                        <button
                          type="button"
                          onClick={handleDelete}
                          disabled={busy}
                          className="inline-flex items-center gap-1 rounded-[12px] border border-[var(--accent-danger)]/35 bg-[var(--accent-danger-soft)] px-2.5 py-1 text-[11.5px] text-[#F0A09E] hover:bg-[var(--accent-danger-soft)] disabled:opacity-50"
                        >
                          <Trash2 className="h-3 w-3" strokeWidth={1.6} />
                          <span>Delete</span>
                        </button>
                      </>
                    )}

                    <button
                      type="submit"
                      disabled={busy}
                      className="rounded-[12px] bg-[var(--accent-primary)] px-3.5 py-1 text-[12px] font-medium text-white hover:bg-[var(--accent-primary-hover)] disabled:opacity-50"
                    >
                      {busy ? 'Saving…' : selectedId && !isCreating ? 'Save Changes' : 'Save Note'}
                    </button>
                  </div>
                </div>

                {/* Metadata Controls */}
                <div className="grid grid-cols-1 gap-2.5 border-b border-[var(--border-hairline)] bg-[var(--bg-elevated)] px-4 py-3 sm:grid-cols-12">
                  <div className="sm:col-span-8">
                    <label className="mb-1 block font-mono-tabular text-[10px] uppercase tracking-wider text-[var(--text-muted)]">
                      Title
                    </label>
                    <input
                      type="text"
                      value={title}
                      onChange={(e) => setTitle(e.target.value)}
                      placeholder="e.g. Preferred Tech Stack or Billing Service Spec"
                      required
                      className="w-full rounded-[12px] border border-[var(--border-hairline)] bg-[var(--bg-input)] px-2.5 py-1.5 text-[13px] font-medium text-[var(--text-primary)] placeholder-[var(--text-muted)] focus:border-[var(--accent-primary)] focus:outline-none"
                    />
                  </div>

                  <div className="sm:col-span-4">
                    <label className="mb-1 block font-mono-tabular text-[10px] uppercase tracking-wider text-[var(--text-muted)]">
                      Slug (optional)
                    </label>
                    <input
                      type="text"
                      value={slug}
                      onChange={(e) => setSlug(e.target.value)}
                      placeholder="auto-from-title"
                      className="w-full rounded-[12px] border border-[var(--border-hairline)] bg-[var(--bg-input)] px-2.5 py-1.5 font-mono-tabular text-[12px] text-[var(--text-primary)] placeholder-[var(--text-muted)] focus:border-[var(--accent-primary)] focus:outline-none"
                    />
                  </div>

                  <div className="sm:col-span-4">
                    <label className="mb-1 block font-mono-tabular text-[10px] uppercase tracking-wider text-[var(--text-muted)]">
                      Scope
                    </label>
                    <select
                      value={scope}
                      onChange={(e) => setScope(e.target.value as MemoryScope)}
                      className="w-full rounded-[12px] border border-[var(--border-hairline)] bg-[var(--bg-input)] px-2.5 py-1.5 text-[12px] text-[var(--text-primary)] focus:border-[var(--accent-primary)] focus:outline-none"
                    >
                      <option value="global">Global (All bots)</option>
                      <option value="room">Room / Project</option>
                      <option value="bot">Bot Private</option>
                    </select>
                  </div>

                  {scope === 'room' && (
                    <div className="sm:col-span-4">
                      <label className="mb-1 block font-mono-tabular text-[10px] uppercase tracking-wider text-[var(--text-muted)]">
                        Target Room
                      </label>
                      <select
                        value={targetRoomId}
                        onChange={(e) => setTargetRoomId(e.target.value)}
                        className="w-full rounded-[12px] border border-[var(--border-hairline)] bg-[var(--bg-input)] px-2.5 py-1.5 text-[12px] text-[var(--text-primary)] focus:border-[var(--accent-primary)] focus:outline-none"
                      >
                        {selectableRooms.map((r) => (
                          <option key={r.id} value={r.id}>
                            {formatRoomOptionLabel(r)}
                          </option>
                        ))}
                      </select>
                    </div>
                  )}

                  {scope === 'bot' && (
                    <div className="sm:col-span-4">
                      <label className="mb-1 block font-mono-tabular text-[10px] uppercase tracking-wider text-[var(--text-muted)]">
                        Target Bot
                      </label>
                      <select
                        value={targetBotId}
                        onChange={(e) => setTargetBotId(e.target.value)}
                        className="w-full rounded-[12px] border border-[var(--border-hairline)] bg-[var(--bg-input)] px-2.5 py-1.5 text-[12px] text-[var(--text-primary)] focus:border-[var(--accent-primary)] focus:outline-none"
                      >
                        {bots.map((b) => (
                          <option key={b.id} value={b.id}>
                            {b.handle} ({b.name})
                          </option>
                        ))}
                      </select>
                    </div>
                  )}

                  <div className={scope === 'global' ? 'sm:col-span-5' : 'sm:col-span-4'}>
                    <label className="mb-1 block font-mono-tabular text-[10px] uppercase tracking-wider text-[var(--text-muted)]">
                      Tags (comma separated)
                    </label>
                    <input
                      type="text"
                      value={tagsInput}
                      onChange={(e) => setTagsInput(e.target.value)}
                      placeholder="architecture, conventions"
                      className="w-full rounded-[12px] border border-[var(--border-hairline)] bg-[var(--bg-input)] px-2.5 py-1.5 font-mono-tabular text-[12px] text-[var(--text-primary)] placeholder-[var(--text-muted)] focus:border-[var(--accent-primary)] focus:outline-none"
                    />
                  </div>

                  <div className="flex items-end sm:col-span-3">
                    <label className="flex w-full cursor-pointer items-center gap-2 rounded-[12px] border border-[var(--border-hairline)] bg-[var(--bg-input)] px-2.5 py-1.5 text-[12px] text-[var(--text-primary)] select-none hover:border-[var(--border-strong)]">
                      <input
                        type="checkbox"
                        checked={pinned}
                        onChange={(e) => setPinned(e.target.checked)}
                        className="accent-[var(--accent-primary)]"
                      />
                      <Pin className="h-3.5 w-3.5 text-[var(--accent-primary)]" strokeWidth={1.6} />
                      <span>Pin to prompt</span>
                    </label>
                  </div>
                </div>

                {/* Content Area */}
                <div className="flex flex-1 flex-col p-4">
                  {editorMode === 'write' ? (
                    <textarea
                      value={contentMd}
                      onChange={(e) => setContentMd(e.target.value)}
                      placeholder="Write concise memory facts or full Markdown documentation…"
                      required
                      className="min-h-[260px] w-full flex-1 resize-y rounded-[14px] border border-[var(--border-hairline)] bg-[var(--bg-input)] p-3 font-mono-tabular text-[12.5px] leading-relaxed text-[#EDEDED] placeholder-[var(--text-muted)] focus:border-[var(--accent-primary)] focus:outline-none"
                    />
                  ) : (
                    <div className="min-h-[260px] flex-1 rounded-[14px] border border-[var(--border-hairline)] bg-[var(--bg-input)] p-4 text-[13.5px] text-[var(--text-primary)]">
                      {contentMd.trim() ? (
                        <MarkdownRenderer content={contentMd} />
                      ) : (
                        <span className="text-[var(--text-muted)]">Nothing to preview yet.</span>
                      )}
                    </div>
                  )}
                  <div className="mt-2 flex items-center justify-between font-mono-tabular text-[10.5px] text-[var(--text-muted)]">
                    <span>{contentMd.length.toLocaleString()} chars</span>
                    <span>
                      {pinned
                        ? contentMd.length > 600
                          ? 'Pinned > 600 chars: summary + read pointer injected automatically'
                          : 'Pinned: injected verbatim into matching bot prompts'
                        : 'Unpinned: indexed in prompt & searchable via takt_memory_search'}
                    </span>
                  </div>
                </div>
              </form>
            )}
          </div>
        </div>
      </motion.div>
    </div>
  );
}
