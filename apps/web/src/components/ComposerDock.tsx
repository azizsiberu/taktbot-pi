import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowRight,
  AtSign,
  Check,
  ChevronDown,
  File as FileIcon,
  FileText,
  Film,
  Loader2,
  Music,
  Package,
  Paperclip,
  Plus,
  Reply,
  Shield,
  SlidersHorizontal,
  Square,
  X,
} from 'lucide-react';
import type {
  ActiveRunInfo,
  AgyModelOption,
  Bot,
  PiModelOption,
  Message,
  MessageAttachment,
  PermissionMode,
  Room,
} from '@takt/shared';
import { isDesktopPointer, shouldSubmitFromEnter } from '../lib/composer-keys';
import { BotAvatar } from './BotAvatar';

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  const kb = bytes / 1024;
  if (kb < 1024) return `${kb < 10 ? kb.toFixed(1) : Math.round(kb)} KB`;
  const mb = kb / 1024;
  return `${mb.toFixed(1)} MB`;
}

function buildPastedFileName(file: File, index: number): string {
  if (file.name && file.name !== 'image.png' && file.name !== 'blob') {
    return file.name;
  }
  const extByMime: Record<string, string> = {
    'image/png': 'png',
    'image/jpeg': 'jpg',
    'image/webp': 'webp',
    'image/gif': 'gif',
    'image/svg+xml': 'svg',
    'application/pdf': 'pdf',
    'video/mp4': 'mp4',
    'video/webm': 'webm',
    'audio/mpeg': 'mp3',
    'audio/wav': 'wav',
  };
  const ext = extByMime[file.type] || 'bin';
  const stamp = new Date().toISOString().replace(/[-:T.Z]/g, '').slice(0, 14);
  return `paste-${stamp}${index > 0 ? `-${index + 1}` : ''}.${ext}`;
}

interface ComposerDockProps {
  room: Room | null;
  bots: Bot[];
  activeBot: Bot | null;
  agentRuntime: 'agy' | 'pi';
  models: AgyModelOption[];
  piModels: PiModelOption[];
  roomActiveRuns: ActiveRunInfo[];
  sending: boolean;
  replyTo?: { message: Message; bot?: Bot } | null;
  onCancelReply?: () => void;
  focusTrigger?: number;
  disableAutoFocus?: boolean;
  onSend: (content: string, attachmentIds?: string[]) => void;
  onUploadFiles?: (files: File[]) => Promise<MessageAttachment[]>;
  onCancelRun: (runId: string) => void;
  onSelectModel: (botId: string, model: string | null) => Promise<void> | void;
  onSelectPiModel: (botId: string, model: PiModelOption | null) => Promise<void> | void;
  onOpenProviders: () => void;
  onOpenExtensions: () => void;
  onToggleInspector: () => void;
  externalDraft?: string | null;
  onClearExternalDraft?: () => void;
  droppedFiles?: File[] | null;
  onClearDroppedFiles?: () => void;
  onComposerOverlay?: (id: 'mentions' | 'model-menu' | 'actions', open: boolean) => void;
  closeMentionTick?: number;
  openMentionTick?: number;
  closeModelTick?: number;
  openModelTick?: number;
  closeActionsTick?: number;
  openActionsTick?: number;
}

const PERMISSION_LABEL: Record<PermissionMode, string> = {
  'read-only': 'Plan',
  workspace: 'Workspace',
  sandbox: 'Sandbox',
  full: 'Full',
};

export function ComposerDock({
  room,
  bots,
  activeBot,
  agentRuntime,
  models,
  piModels,
  roomActiveRuns,
  sending,
  replyTo = null,
  onCancelReply,
  focusTrigger = 0,
  disableAutoFocus = false,
  onSend,
  onUploadFiles,
  onCancelRun,
  onSelectModel,
  onSelectPiModel,
  onOpenProviders,
  onOpenExtensions,
  onToggleInspector,
  externalDraft,
  onClearExternalDraft,
  droppedFiles,
  onClearDroppedFiles,
  onComposerOverlay,
  closeMentionTick = 0,
  openMentionTick = 0,
  closeModelTick = 0,
  openModelTick = 0,
  closeActionsTick = 0,
  openActionsTick = 0,
}: ComposerDockProps) {
  const [value, setValue] = useState('');
  const [attachments, setAttachments] = useState<MessageAttachment[]>([]);
  const [uploading, setUploading] = useState(false);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const [dragActive, setDragActive] = useState(false);
  const [mentionIdx, setMentionIdx] = useState(0);
  const [mentionSuppressed, setMentionSuppressed] = useState(false);
  const [actionsOpen, setActionsOpen] = useState(false);
  const [modelMenuOpen, setModelMenuOpen] = useState(false);
  const [updatingModel, setUpdatingModel] = useState(false);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  // Reset pending attachments when switching rooms
  useEffect(() => {
    setAttachments([]);
    setUploadError(null);
  }, [room?.id]);

  const handleFilesSelected = useCallback(
    async (rawFiles: File[]) => {
      if (!room || !onUploadFiles || rawFiles.length === 0) return;
      setUploadError(null);
      setUploading(true);
      try {
        const normalized = rawFiles.map((file, idx) => {
          const betterName = buildPastedFileName(file, idx);
          if (betterName !== file.name) {
            return new File([file], betterName, { type: file.type });
          }
          return file;
        });
        const uploaded = await onUploadFiles(normalized);
        setAttachments((prev) => [...prev, ...uploaded].slice(0, 10));
        requestAnimationFrame(() => textareaRef.current?.focus());
      } catch (err) {
        setUploadError(err instanceof Error ? err.message : 'Failed to upload file');
      } finally {
        setUploading(false);
      }
    },
    [room, onUploadFiles]
  );

  useEffect(() => {
    if (droppedFiles && droppedFiles.length > 0) {
      void handleFilesSelected(droppedFiles);
      onClearDroppedFiles?.();
    }
  }, [droppedFiles, handleFilesSelected, onClearDroppedFiles]);

  // Instant autofocus whenever user selects a bot/room or closes a modal
  useEffect(() => {
    if (!room || disableAutoFocus) return;
    const raf = requestAnimationFrame(() => {
      const el = textareaRef.current;
      if (el && !el.disabled) {
        el.focus();
        const len = el.value.length;
        try {
          el.setSelectionRange(len, len);
        } catch {
          // ignore selection error
        }
      }
    });
    return () => cancelAnimationFrame(raf);
  }, [room?.id, activeBot?.id, replyTo?.message.id, focusTrigger, disableAutoFocus]);

  useEffect(() => {
    if (externalDraft) {
      setValue(externalDraft);
      onClearExternalDraft?.();
      textareaRef.current?.focus();
    }
  }, [externalDraft, onClearExternalDraft]);

  // Auto-grow textarea cleanly up to 160px
  useEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight, 160)}px`;
  }, [value]);

  const groupedModels = useMemo(() => {
    const groups = new Map<string, AgyModelOption[]>();
    for (const model of models) {
      const list = groups.get(model.group) ?? [];
      list.push(model);
      groups.set(model.group, list);
    }
    return Array.from(groups.entries());
  }, [models]);

  const groupedPiModels = useMemo(() => {
    const groups = new Map<string, PiModelOption[]>();
    for (const model of piModels) {
      const list = groups.get(model.providerId) ?? [];
      list.push(model);
      groups.set(model.providerId, list);
    }
    return Array.from(groups.entries());
  }, [piModels]);

  const activeModelLabel = useMemo(() => {
    if (agentRuntime === 'pi') {
      if (!activeBot?.providerId || !activeBot.modelId) return 'Select Provider Model';
      const found = piModels.find((model) => model.providerId === activeBot.providerId && model.id === activeBot.modelId);
      return found?.name ?? `${activeBot.providerId}/${activeBot.modelId}`;
    }
    if (!activeBot?.model) return 'Default Model';
    const found = models.find((model) => model.id === activeBot.model);
    return found?.label ?? activeBot.model;
  }, [activeBot?.model, activeBot?.modelId, activeBot?.providerId, agentRuntime, models, piModels]);

  const mentionQuery = useMemo(() => {
    const match = /(?:^|\s)@([a-zA-Z0-9_-]*)$/.exec(value);
    return match ? match[1].toLowerCase() : null;
  }, [value]);

  const mentionCandidates = useMemo(() => {
    if (mentionQuery === null) return [];
    const personalBotId =
      room?.type === 'direct' ? (room.defaultBotId ?? room.participantBotIds[0] ?? null) : null;
    return bots.filter((b) => {
      if (!b.isActive) return false;
      if (personalBotId && b.id !== personalBotId) return false;
      return (
        b.handle.toLowerCase().includes(mentionQuery) ||
        b.name.toLowerCase().includes(mentionQuery)
      );
    });
  }, [bots, mentionQuery, room]);

  const showMentions = mentionCandidates.length > 0 && !mentionSuppressed;

  useEffect(() => {
    setMentionIdx(0);
    setMentionSuppressed(false);
  }, [mentionQuery]);

  useEffect(() => {
    onComposerOverlay?.('mentions', showMentions);
  }, [showMentions, onComposerOverlay]);

  useEffect(() => {
    onComposerOverlay?.('model-menu', modelMenuOpen);
  }, [modelMenuOpen, onComposerOverlay]);

  useEffect(() => {
    onComposerOverlay?.('actions', actionsOpen);
  }, [actionsOpen, onComposerOverlay]);

  useEffect(() => {
    if (!closeMentionTick) return;
    setMentionSuppressed(true);
  }, [closeMentionTick]);

  useEffect(() => {
    if (!openMentionTick) return;
    setMentionSuppressed(false);
  }, [openMentionTick]);

  useEffect(() => {
    if (!closeModelTick) return;
    setModelMenuOpen(false);
  }, [closeModelTick]);

  useEffect(() => {
    if (!openModelTick) return;
    setModelMenuOpen(true);
  }, [openModelTick]);

  useEffect(() => {
    if (!closeActionsTick) return;
    setActionsOpen(false);
  }, [closeActionsTick]);

  useEffect(() => {
    if (!openActionsTick) return;
    setActionsOpen(true);
  }, [openActionsTick]);

  const insertMention = (bot: Bot) => {
    const replaced = value.replace(/(^|\s)@([a-zA-Z0-9_-]*)$/, `$1${bot.handle} `);
    setValue(replaced);
    textareaRef.current?.focus();
  };

  const handleChooseModel = async (modelId: string | null) => {
    if (!activeBot) return;
    setModelMenuOpen(false);
    setUpdatingModel(true);
    try {
      await onSelectModel(activeBot.id, modelId);
    } finally {
      setUpdatingModel(false);
      requestAnimationFrame(() => textareaRef.current?.focus());
    }
  };

  const handleChoosePiModel = async (model: PiModelOption) => {
    if (!activeBot) return;
    setModelMenuOpen(false);
    setUpdatingModel(true);
    try {
      await onSelectPiModel(activeBot.id, model);
    } finally {
      setUpdatingModel(false);
      requestAnimationFrame(() => textareaRef.current?.focus());
    }
  };

  const submit = () => {
    const trimmed = value.trim();
    if ((!trimmed && attachments.length === 0) || !room || sending || uploading) return;
    const ids = attachments.map((a) => a.id);
    onSend(trimmed, ids.length > 0 ? ids : undefined);
    setValue('');
    setAttachments([]);
    setUploadError(null);
    requestAnimationFrame(() => textareaRef.current?.focus());
  };

  const handlePaste = (e: React.ClipboardEvent<HTMLTextAreaElement>) => {
    if (!onUploadFiles || !room) return;
    const items = Array.from(e.clipboardData?.items ?? []);
    const pastedFiles: File[] = [];
    for (const item of items) {
      if (item.kind === 'file') {
        const f = item.getAsFile();
        if (f) pastedFiles.push(f);
      }
    }
    if (pastedFiles.length === 0) return;
    const plainText = e.clipboardData?.getData('text/plain') ?? '';
    if (!plainText.trim()) {
      e.preventDefault();
    }
    void handleFilesSelected(pastedFiles);
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (showMentions) {
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        setMentionIdx((i) => (i + 1) % mentionCandidates.length);
        return;
      }
      if (e.key === 'ArrowUp') {
        e.preventDefault();
        setMentionIdx((i) => (i - 1 + mentionCandidates.length) % mentionCandidates.length);
        return;
      }
      if (
        e.key === 'Tab' ||
        (e.key === 'Enter' && !e.shiftKey && !e.metaKey && !e.ctrlKey && !e.nativeEvent.isComposing)
      ) {
        e.preventDefault();
        insertMention(mentionCandidates[mentionIdx]);
        return;
      }
      if (e.key === 'Escape') {
        e.preventDefault();
        setValue((v) => v + ' ');
        return;
      }
    }

    if (e.key === 'Escape' && replyTo && onCancelReply) {
      e.preventDefault();
      onCancelReply();
      return;
    }

    if (
      shouldSubmitFromEnter({
        key: e.key,
        metaKey: e.metaKey,
        ctrlKey: e.ctrlKey,
        shiftKey: e.shiftKey,
        altKey: e.altKey,
        isComposing: e.nativeEvent.isComposing,
        isDesktop: isDesktopPointer(),
      })
    ) {
      e.preventDefault();
      submit();
    }
  };

  const isDisabled = !room || sending || uploading;
  const canSend = (Boolean(value.trim()) || attachments.length > 0) && !isDisabled;

  const placeholderText =
    room?.id === 'room_hq'
      ? 'Message Chief of Staff…'
      : room?.type === 'group'
        ? `Message ${room.title}…`
        : `Message ${activeBot?.name ?? 'bot'}…`;

  return (
    <div className="bg-[var(--bg-canvas)] px-3 pt-2 pb-safe sm:px-6 sm:pb-4">
      <div className="relative mx-auto w-full max-w-[780px]">
        {/* @mention autocomplete popover */}
        {showMentions && (
          <div
            className="absolute bottom-full left-0 z-20 mb-2 w-72 max-w-[calc(100vw-24px)] overflow-hidden rounded-[14px] border border-[var(--border-strong)] bg-[var(--bg-panel)] p-1"
            style={{ boxShadow: 'var(--shadow-modal)' }}
          >
            <div className="px-2.5 py-1 text-[11px] font-medium text-[var(--text-muted)]">
              Mention Bot
            </div>
            {mentionCandidates.map((bot, idx) => (
              <button
                key={bot.id}
                type="button"
                onMouseDown={(e) => {
                  e.preventDefault();
                  insertMention(bot);
                }}
                className={`flex w-full items-center gap-2.5 rounded-[10px] px-2.5 py-2 text-left transition-colors ${
                  idx === mentionIdx
                    ? 'bg-[var(--bg-active)] text-[var(--text-primary)]'
                    : 'text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]'
                }`}
              >
                <BotAvatar
                  id={bot.id}
                  name={bot.name}
                  color={bot.color}
                  isChief={bot.id === 'bot_chief'}
                  size={24}
                />
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-1.5">
                    <span className="text-[13px] font-medium text-[var(--text-primary)]">{bot.name}</span>
                    <span className="font-mono-tabular text-[11px] text-[var(--text-muted)]">
                      {bot.handle}
                    </span>
                  </div>
                </div>
              </button>
            ))}
          </div>
        )}

        {/* Quick "+" Actions Popover */}
        {actionsOpen && (
          <>
            <div className="fixed inset-0 z-20" onClick={() => setActionsOpen(false)} />
            <div
              className="absolute bottom-full left-0 z-30 mb-2 w-56 overflow-hidden rounded-[14px] border border-[var(--border-strong)] bg-[var(--bg-panel)] p-1"
              style={{ boxShadow: 'var(--shadow-modal)' }}
            >
              {onUploadFiles && (
                <button
                  type="button"
                  onClick={() => {
                    setActionsOpen(false);
                    fileInputRef.current?.click();
                  }}
                  className="flex w-full items-center gap-2.5 rounded-[10px] px-3 py-2 text-left text-[13px] text-[var(--text-primary)] transition-colors hover:bg-[var(--bg-hover)]"
                >
                  <Paperclip className="h-4 w-4 text-[var(--accent-success)]" strokeWidth={1.6} />
                  <span>Attach File / Image</span>
                </button>
              )}
              {room?.type !== 'direct' && (
                <button
                  type="button"
                  onClick={() => {
                    setActionsOpen(false);
                    setValue((v) => (v && !v.endsWith(' ') ? `${v} @` : `${v}@`));
                    textareaRef.current?.focus();
                  }}
                  className="flex w-full items-center gap-2.5 rounded-[10px] px-3 py-2 text-left text-[13px] text-[var(--text-primary)] transition-colors hover:bg-[var(--bg-hover)]"
                >
                  <AtSign className="h-4 w-4 text-[var(--text-secondary)]" strokeWidth={1.6} />
                  <span>Mention Bot (@handle)</span>
                </button>
              )}
              <button
                type="button"
                onClick={() => {
                  setActionsOpen(false);
                  onOpenExtensions();
                }}
                className="flex w-full items-center gap-2.5 rounded-[10px] px-3 py-2 text-left text-[13px] text-[var(--text-primary)] transition-colors hover:bg-[var(--bg-hover)]"
              >
                <Package className="h-4 w-4 text-[var(--accent-primary)]" strokeWidth={1.6} />
                <span>Extensions (Plugins &amp; Skills)</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  setActionsOpen(false);
                  onToggleInspector();
                }}
                className="flex w-full items-center gap-2.5 rounded-[10px] px-3 py-2 text-left text-[13px] text-[var(--text-primary)] transition-colors hover:bg-[var(--bg-hover)]"
              >
                <SlidersHorizontal className="h-4 w-4 text-[var(--text-secondary)]" strokeWidth={1.6} />
                <span>Bot &amp; Session Settings</span>
              </button>
            </div>
          </>
        )}

        {/* Inline Model Picker Popover */}
        {modelMenuOpen && activeBot && (
          <>
            <div className="fixed inset-0 z-20" onClick={() => setModelMenuOpen(false)} />
            <div
              className="absolute bottom-full left-10 z-30 mb-2 max-h-[340px] w-72 max-w-[calc(100vw-32px)] overflow-y-auto rounded-[14px] border border-[var(--border-strong)] bg-[var(--bg-panel)] p-1.5"
              style={{ boxShadow: 'var(--shadow-modal)' }}
            >
              <div className="flex items-center justify-between px-2.5 py-1 text-[11px] font-medium text-[var(--text-muted)]">
                <span>{agentRuntime === 'pi' ? `Connected models for ${activeBot.name}` : `Model for ${activeBot.name}`}</span>
                <span className="font-mono-tabular text-[10px]">{agentRuntime === 'pi' ? piModels.length : models.length}</span>
              </div>

              {agentRuntime === 'pi' ? (
                groupedPiModels.length ? groupedPiModels.map(([providerId, options]) => (
                  <div key={providerId} className="mt-1.5 border-t border-[var(--border-hairline)] pt-1.5">
                    <div className="px-2.5 pb-1 font-mono-tabular text-[10px] uppercase tracking-[0.06em] text-[var(--text-muted)]">
                      {providerId}
                    </div>
                    {options.map((model) => {
                      const selected = activeBot.providerId === model.providerId && activeBot.modelId === model.id;
                      return (
                        <button
                          key={`${model.providerId}/${model.id}`}
                          type="button"
                          onClick={() => void handleChoosePiModel(model)}
                          className={`flex w-full items-center justify-between gap-2 rounded-[9px] px-2.5 py-1.5 text-left text-[12.5px] transition-colors ${
                            selected
                              ? 'bg-[var(--bg-active)] text-[var(--text-primary)] font-medium'
                              : 'text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]'
                          }`}
                        >
                          <span className="truncate">{model.name}</span>
                          {selected && <Check className="h-3.5 w-3.5 shrink-0 text-[var(--accent-primary)]" strokeWidth={2} />}
                        </button>
                      );
                    })}
                  </div>
                )) : (
                  <div className="px-2.5 py-3 text-[11px] leading-relaxed text-[var(--text-muted)]">
                    <p>No connected provider models are available.</p>
                    <button type="button" onClick={() => { setModelMenuOpen(false); onOpenProviders(); }} className="mt-2 text-[var(--accent-primary)] hover:underline">
                      Connect a provider
                    </button>
                  </div>
                )
              ) : (
                <>
                  <button
                    type="button"
                    onClick={() => void handleChooseModel(null)}
                    className={`flex w-full items-center justify-between gap-2 rounded-[9px] px-2.5 py-1.5 text-left text-[12.5px] transition-colors ${
                      !activeBot.model
                        ? 'bg-[var(--bg-active)] text-[var(--text-primary)] font-medium'
                        : 'text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]'
                    }`}
                  >
                    <span className="truncate">Default (CLI setting)</span>
                    {!activeBot.model && <Check className="h-3.5 w-3.5 shrink-0 text-[var(--accent-primary)]" strokeWidth={2} />}
                  </button>
                  {groupedModels.map(([group, options]) => (
                    <div key={group} className="mt-1.5 border-t border-[var(--border-hairline)] pt-1.5">
                      <div className="px-2.5 pb-1 font-mono-tabular text-[10px] uppercase tracking-[0.06em] text-[var(--text-muted)]">{group}</div>
                      {options.map((model) => {
                        const selected = activeBot.model === model.id;
                        return (
                          <button
                            key={model.id}
                            type="button"
                            onClick={() => void handleChooseModel(model.id)}
                            className={`flex w-full items-center justify-between gap-2 rounded-[9px] px-2.5 py-1.5 text-left text-[12.5px] transition-colors ${
                              selected
                                ? 'bg-[var(--bg-active)] text-[var(--text-primary)] font-medium'
                                : 'text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]'
                            }`}
                          >
                            <span className="truncate">{model.label}</span>
                            {selected && <Check className="h-3.5 w-3.5 shrink-0 text-[var(--accent-primary)]" strokeWidth={2} />}
                          </button>
                        );
                      })}
                    </div>
                  ))}
                </>
              )}
            </div>
          </>
        )}

        {/* Hidden Multi-File Picker */}
        <input
          ref={fileInputRef}
          type="file"
          multiple
          className="hidden"
          onChange={(e) => {
            const list = Array.from(e.target.files ?? []);
            e.target.value = '';
            if (list.length > 0) {
              void handleFilesSelected(list);
            }
          }}
        />

        {/* Antigravity-Desktop-Style Two-Row Composer Card */}
        <div
          onDragOver={(e) => {
            if (!onUploadFiles || !room) return;
            if (e.dataTransfer?.types?.includes('Files')) {
              e.preventDefault();
              setDragActive(true);
            }
          }}
          onDragLeave={(e) => {
            if (e.currentTarget === e.target || !e.currentTarget.contains(e.relatedTarget as Node)) {
              setDragActive(false);
            }
          }}
          onDrop={(e) => {
            setDragActive(false);
            if (!onUploadFiles || !room) return;
            const list = Array.from(e.dataTransfer?.files ?? []);
            if (list.length > 0) {
              e.preventDefault();
              e.stopPropagation();
              void handleFilesSelected(list);
            }
          }}
          className={`overflow-hidden rounded-[20px] border bg-[var(--bg-panel)] transition-colors ${
            dragActive
              ? 'border-[var(--accent-primary)] bg-[var(--accent-primary-soft)] ring-1 ring-[var(--accent-primary-border)]'
              : 'border-[var(--border-strong)] focus-within:border-[var(--accent-primary)]'
          }`}
        >
          {/* Quoted Reply Preview Bar */}
          {replyTo && (
            <div className="flex items-center justify-between gap-2.5 border-b border-[var(--border-hairline)] bg-[var(--bg-elevated)] px-3.5 py-2">
              <div
                className="flex min-w-0 flex-1 items-start gap-2 border-l-2 pl-2.5"
                style={{
                  borderLeftColor:
                    replyTo.message.senderType === 'user'
                      ? 'var(--accent-primary)'
                      : replyTo.bot?.color ?? '#8B7EC8',
                }}
              >
                <Reply className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[var(--accent-primary)]" strokeWidth={1.7} />
                <div className="min-w-0 flex-1">
                  <div className="truncate text-[11.5px] font-semibold text-[var(--text-primary)]">
                    Replying to{' '}
                    {replyTo.message.senderType === 'user'
                      ? 'your message'
                      : replyTo.bot?.name ?? 'Bot'}
                  </div>
                  <div className="truncate text-[11.5px] text-[var(--text-secondary)]">
                    {replyTo.message.contentMd
                      .replace(/```[\s\S]*?```/g, ' [code] ')
                      .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
                      .replace(/[*_`>#]/g, '')
                      .replace(/\s+/g, ' ')
                      .trim()
                      .slice(0, 140) || 'Message'}
                  </div>
                </div>
              </div>
              <button
                type="button"
                onClick={onCancelReply}
                title="Cancel reply (Esc)"
                aria-label="Cancel reply"
                className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-[var(--text-muted)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
              >
                <X className="h-3.5 w-3.5" strokeWidth={1.7} />
              </button>
            </div>
          )}

          {/* Attachment Preview Strip */}
          {(attachments.length > 0 || uploading || uploadError) && (
            <div className="border-b border-[var(--border-hairline)] bg-[var(--bg-elevated)] px-3.5 py-2.5">
              <div className="flex flex-wrap items-center gap-2">
                {attachments.map((att) =>
                  att.kind === 'image' ? (
                    <div
                      key={att.id}
                      className="group relative h-14 w-14 shrink-0 overflow-hidden rounded-[10px] border border-[var(--border-hairline)] bg-[var(--bg-canvas)]"
                      title={`${att.name} (${formatBytes(att.sizeBytes)})`}
                    >
                      <img
                        src={att.url}
                        alt={att.name}
                        className="h-full w-full object-cover"
                      />
                      <button
                        type="button"
                        onClick={() =>
                          setAttachments((prev) => prev.filter((item) => item.id !== att.id))
                        }
                        title="Remove attachment"
                        aria-label={`Remove ${att.name}`}
                        className="absolute top-1 right-1 flex h-4.5 w-4.5 items-center justify-center rounded-full bg-black/75 text-white opacity-90 transition-opacity hover:bg-black"
                      >
                        <X className="h-3 w-3" strokeWidth={2} />
                      </button>
                    </div>
                  ) : (
                    <div
                      key={att.id}
                      className="flex max-w-[210px] items-center gap-2 rounded-[10px] border border-[var(--border-hairline)] bg-[var(--bg-panel)] px-2.5 py-1.5"
                    >
                      <span className="shrink-0 text-[var(--accent-primary)]">
                        {att.kind === 'video' ? (
                          <Film className="h-4 w-4" strokeWidth={1.6} />
                        ) : att.kind === 'audio' ? (
                          <Music className="h-4 w-4" strokeWidth={1.6} />
                        ) : att.kind === 'pdf' ? (
                          <FileText className="h-4 w-4 text-[var(--accent-danger)]" strokeWidth={1.6} />
                        ) : (
                          <FileIcon className="h-4 w-4" strokeWidth={1.6} />
                        )}
                      </span>
                      <div className="min-w-0 flex-1">
                        <div className="truncate text-[12px] font-medium text-[var(--text-primary)]">
                          {att.name}
                        </div>
                        <div className="font-mono-tabular text-[10px] text-[var(--text-muted)]">
                          {formatBytes(att.sizeBytes)}
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={() =>
                          setAttachments((prev) => prev.filter((item) => item.id !== att.id))
                        }
                        title="Remove attachment"
                        aria-label={`Remove ${att.name}`}
                        className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full text-[var(--text-muted)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                      >
                        <X className="h-3 w-3" strokeWidth={1.8} />
                      </button>
                    </div>
                  )
                )}

                {uploading && (
                  <div className="inline-flex items-center gap-1.5 rounded-[10px] border border-[var(--border-hairline)] bg-[var(--bg-panel)] px-2.5 py-1.5 text-[12px] text-[var(--text-secondary)]">
                    <Loader2 className="h-3.5 w-3.5 animate-spin text-[var(--accent-primary)]" />
                    <span>Uploading…</span>
                  </div>
                )}
              </div>

              {uploadError && (
                <p className="mt-1.5 text-[11.5px] text-[var(--accent-danger)]">{uploadError}</p>
              )}
            </div>
          )}

          {/* Top Row: Text Input */}
          <div className="px-4 pt-3 pb-1">
            <textarea
              ref={textareaRef}
              rows={1}
              value={value}
              onChange={(e) => setValue(e.target.value)}
              onKeyDown={handleKeyDown}
              onPaste={handlePaste}
              disabled={!room}
              placeholder={
                dragActive
                  ? 'Drop files or images here…'
                  : attachments.length > 0
                    ? 'Add a caption…'
                    : placeholderText
              }
              title={
                isDesktopPointer()
                  ? 'Press Enter to send, Shift+Enter for a new line.'
                  : 'Enter adds a new line. Tap the send button or press Ctrl/Cmd+Enter.'
              }
              className="max-h-[160px] min-h-[28px] w-full resize-none bg-transparent text-[14.5px] leading-[1.5] text-[var(--text-primary)] placeholder-[var(--text-muted)] focus:outline-none"
            />
          </div>

          {/* Bottom Toolbar: + | Attach | Model Picker ... Permission | Stop / Send */}
          <div className="flex items-center justify-between gap-2 px-2.5 pt-1 pb-2.5">
            <div className="flex min-w-0 items-center gap-1.5">
              <button
                type="button"
                onClick={() => {
                  setModelMenuOpen(false);
                  setActionsOpen((v) => !v);
                }}
                title="Quick actions"
                aria-label="Quick actions"
                className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-[var(--bg-elevated)] text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
              >
                <Plus className="h-4 w-4" strokeWidth={1.75} />
              </button>

              {onUploadFiles && (
                <button
                  type="button"
                  disabled={!room || uploading}
                  onClick={() => fileInputRef.current?.click()}
                  title="Attach file or image (or Paste Ctrl+V / Drag & Drop)"
                  aria-label="Attach file or image"
                  className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-[var(--bg-elevated)] text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:opacity-40"
                >
                  <Paperclip className="h-4 w-4" strokeWidth={1.7} />
                </button>
              )}

              {activeBot && (
                <button
                  type="button"
                  disabled={updatingModel}
                  onClick={() => {
                    setActionsOpen(false);
                    setModelMenuOpen((v) => !v);
                  }}
                  title={`Switch model for ${activeBot.name}`}
                  className="inline-flex max-w-[230px] items-center gap-1.5 rounded-full px-2.5 py-1.5 text-[12.5px] font-medium text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:opacity-50 sm:max-w-[300px]"
                >
                  <span className="truncate">{activeModelLabel}</span>
                  <ChevronDown
                    className={`h-3.5 w-3.5 shrink-0 text-[var(--text-muted)] transition-transform ${
                      modelMenuOpen ? 'rotate-180' : ''
                    }`}
                    strokeWidth={1.7}
                  />
                </button>
              )}
            </div>

            <div className="flex shrink-0 items-center gap-1.5">
              {activeBot && (
                <button
                  type="button"
                  onClick={onToggleInspector}
                  title={`Permission policy: ${activeBot.permissionMode} (click to open bot settings)`}
                  className="hidden items-center gap-1 rounded-full px-2.5 py-1 text-[12px] text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] sm:inline-flex"
                >
                  <Shield className="h-3.5 w-3.5" strokeWidth={1.6} />
                  <span>{PERMISSION_LABEL[activeBot.permissionMode]}</span>
                </button>
              )}

              {roomActiveRuns.length > 0 && (
                <button
                  type="button"
                  onClick={() => onCancelRun(roomActiveRuns[0].runId)}
                  title="Stop running process"
                  aria-label="Stop"
                  className="flex h-8 w-8 items-center justify-center rounded-full border border-[var(--accent-danger)]/40 bg-[var(--accent-danger-soft)] text-[var(--accent-danger)] transition-opacity hover:opacity-85"
                >
                  <Square className="h-3 w-3 fill-current" />
                </button>
              )}

              <button
                type="button"
                onClick={submit}
                disabled={!canSend}
                aria-label="Send message"
                className={`flex h-8 w-8 items-center justify-center rounded-full transition-all ${
                  canSend
                    ? 'bg-[var(--accent-primary)] text-white hover:bg-[var(--accent-primary-hover)]'
                    : 'cursor-not-allowed bg-[var(--bg-elevated)] text-[var(--text-muted)]'
                }`}
              >
                <ArrowRight className="h-4 w-4" strokeWidth={2.2} />
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
