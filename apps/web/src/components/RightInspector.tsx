import { useEffect, useMemo, useState } from 'react';
import { motion } from 'motion/react';
import {
  Activity,
  BookOpen,
  Download,
  FileText,
  Pin,
  Plug,
  Plus,
  RotateCcw,
  Settings,
  Square,
  X,
} from 'lucide-react';
import type {
  ActiveRunInfo,
  AgyModelOption,
  AgyPlugin,
  Bot,
  BotWorkspaceMeta,
  MemoryContextPreview,
  PermissionMode,
  PiModelOption,
  Room,
  UpdateBotInput,
  UsageResponse,
} from '@takt/shared';
import { api } from '../lib/api';
import { formatTokens, shortenPath } from '../lib/format';
import { BotAvatar } from './BotAvatar';

interface RightInspectorProps {
  bot: Bot | null;
  room: Room | null;
  workspaceMeta: BotWorkspaceMeta | null;
  globalPlugins: AgyPlugin[];
  agentRuntime: 'agy' | 'pi';
  models: AgyModelOption[];
  piModels: PiModelOption[];
  usage: UsageResponse | null;
  activeRuns: ActiveRunInfo[];
  memoryRefreshTick?: number;
  onCloseMobile: () => void;
  onEditBot: (bot: Bot) => void;
  onOpenExtensions: (tab: 'plugins-mcp' | 'skills') => void;
  onOpenProviders: () => void;
  onOpenKnowledge: (opts?: { entryId?: string; createNew?: boolean }) => void;
  onOpenUsage: () => void;
  onOpenFile: (botId: string, fileRef: string, label?: string) => void;
  onQuickUpdateBot: (botId: string, patch: UpdateBotInput) => Promise<void>;
  onResetSession: (roomId: string, botId: string) => Promise<void>;
  onCancelRun: (runId: string) => void;
}

const PERMISSION_OPTIONS: Array<{ value: PermissionMode; label: string }> = [
  { value: 'read-only', label: 'read-only (--mode plan)' },
  { value: 'workspace', label: 'workspace (accept-edits)' },
  { value: 'sandbox', label: 'sandbox (--sandbox)' },
  { value: 'full', label: 'full (skip-permissions)' },
];

type InspectorTab = 'overview' | 'memory' | 'files' | 'extensions';

function InspectorBody({
  bot,
  room,
  workspaceMeta,
  globalPlugins,
  agentRuntime,
  models,
  piModels,
  usage,
  activeRuns,
  memoryRefreshTick = 0,
  onCloseMobile,
  onEditBot,
  onOpenExtensions,
  onOpenProviders,
  onOpenKnowledge,
  onOpenUsage,
  onOpenFile,
  onQuickUpdateBot,
  onResetSession,
  onCancelRun,
}: RightInspectorProps) {
  const [tab, setTab] = useState<InspectorTab>('overview');
  const [resetting, setResetting] = useState(false);
  const [memoryCtx, setMemoryCtx] = useState<MemoryContextPreview | null>(null);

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

  const botUsage = useMemo(
    () => (bot && usage ? usage.byBot.find((b) => b.botId === bot.id) ?? null : null),
    [bot, usage]
  );

  const botSession =
    room && bot ? room.sessions?.find((s) => s.botId === bot.id) ?? null : null;

  const activeRun = bot
    ? activeRuns.find((r) => r.botId === bot.id && (!room || r.roomId === room.id)) ??
      activeRuns.find((r) => r.botId === bot.id) ??
      null
    : null;

  const workspaceFiles = workspaceMeta?.workspaceFiles.filter((f) => !f.endsWith('/')) ?? [];

  const handleReset = async () => {
    if (!room || !bot || resetting) return;
    setResetting(true);
    try {
      await onResetSession(room.id, bot.id);
    } finally {
      setResetting(false);
    }
  };

  return (
    <div className="flex h-full w-full flex-col bg-[var(--bg-panel)]">
      {/* Header */}
      <div className="flex h-[60px] shrink-0 items-center justify-between border-b border-[var(--border-hairline)] px-4">
        <span className="font-display text-[15px] font-bold text-[var(--text-primary)]">
          Bot info
        </span>
        <div className="flex items-center gap-1.5">
          {bot && (
            <button
              type="button"
              onClick={() => onEditBot(bot)}
              title="Edit bot configuration"
              aria-label="Edit bot"
              className="flex h-8 w-8 items-center justify-center rounded-full border border-[var(--border-hairline)] bg-[var(--bg-elevated)] text-[var(--text-secondary)] transition-colors hover:border-[var(--border-strong)] hover:text-[var(--text-primary)]"
            >
              <Settings className="h-3.5 w-3.5" strokeWidth={1.7} />
            </button>
          )}
          <button
            type="button"
            onClick={onCloseMobile}
            aria-label="Close inspector"
            className="flex h-8 w-8 items-center justify-center rounded-full border border-[var(--border-hairline)] bg-[var(--bg-elevated)] text-[var(--text-secondary)] transition-colors hover:border-[var(--border-strong)] hover:text-[var(--text-primary)]"
          >
            <X className="h-3.5 w-3.5" strokeWidth={1.8} />
          </button>
        </div>
      </div>

      {/* Sub-Tabs */}
      <div className="flex shrink-0 items-center gap-1 border-b border-[var(--border-hairline)] px-3 pt-2">
        {(
          [
            { id: 'overview', label: 'Overview' },
            { id: 'memory', label: 'Memory' },
            { id: 'files', label: 'Files' },
            { id: 'extensions', label: 'Studio' },
          ] as const
        ).map((item) => {
          const active = tab === item.id;
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => setTab(item.id)}
              className={`relative px-2.5 pb-2.5 text-[12.5px] font-medium transition-colors ${
                active
                  ? 'text-[var(--text-primary)]'
                  : 'text-[var(--text-muted)] hover:text-[var(--text-secondary)]'
              }`}
            >
              {item.label}
              {active && (
                <span className="absolute right-2 bottom-0 left-2 h-[2px] rounded-full bg-[var(--accent-primary)]" />
              )}
            </button>
          );
        })}
      </div>

      {!bot ? (
        <div className="p-4 text-[13px] text-[var(--text-muted)]">
          Select a bot to inspect its runtime.
        </div>
      ) : (
        <div className="flex flex-1 flex-col gap-4 overflow-y-auto p-4 pb-safe">
          {/* Bot Identity Card */}
          <div className="flex items-center justify-between gap-3">
            <div className="flex min-w-0 items-center gap-3">
              <BotAvatar
                id={bot.id}
                name={bot.name}
                color={bot.color}
                isChief={bot.id === 'bot_chief'}
                size={40}
              />
              <div className="min-w-0">
                <div className="truncate font-display text-[15px] font-bold text-[var(--text-primary)]">
                  {bot.name}
                </div>
                <div className="truncate font-mono-tabular text-[11.5px] text-[var(--text-secondary)]">
                  {bot.handle}
                  {bot.agentName ? ` · ${bot.agentName}` : ''}
                </div>
              </div>
            </div>

            <button
              type="button"
              onClick={() => onEditBot(bot)}
              className="shrink-0 rounded-full border border-[var(--border-hairline)] bg-[var(--bg-elevated)] px-3 py-1 text-[12px] font-medium text-[var(--text-primary)] transition-colors hover:border-[var(--border-strong)] hover:bg-[var(--bg-hover)]"
            >
              Edit
            </button>
          </div>

          {tab === 'overview' && (
            <>
              {/* Active Run / Process Status Card */}
              <div
                className={`rounded-[12px] border p-3 font-mono-tabular text-[11.5px] ${
                  activeRun
                    ? 'border-[var(--accent-primary-border)] bg-[var(--accent-primary-soft)]'
                    : 'border-[var(--border-hairline)] bg-[var(--bg-elevated)]'
                }`}
              >
                <div className="flex items-center justify-between">
                  <span
                    className={`text-[10.5px] font-semibold uppercase tracking-[0.06em] ${
                      activeRun ? 'text-[var(--accent-primary)]' : 'text-[var(--text-muted)]'
                    }`}
                  >
                    {activeRun ? 'Active Run' : 'Runtime Status'}
                  </span>
                  {activeRun ? (
                    <button
                      type="button"
                      onClick={() => onCancelRun(activeRun.runId)}
                      className="inline-flex items-center gap-1 font-sans text-[11.5px] font-semibold text-[var(--accent-danger)] hover:underline"
                    >
                      <Square className="h-2.5 w-2.5 fill-current" />
                      <span>Cancel</span>
                    </button>
                  ) : (
                    <span className="inline-flex items-center gap-1.5 text-[11px] text-[var(--accent-success)]">
                      <span className="h-1.5 w-1.5 rounded-full bg-[var(--accent-success)]" />
                      Idle
                    </span>
                  )}
                </div>

                <div className="mt-2.5 space-y-1.5">
                  <div className="flex items-center justify-between">
                    <span className="text-[var(--text-secondary)]">Tokens Used</span>
                    <span className="font-semibold text-[var(--text-primary)]">
                      {formatTokens(botUsage?.totalTokens ?? 0)} ({botUsage?.runs ?? 0} runs)
                    </span>
                  </div>
                  {usage?.quotas[0] && (
                    <div className="flex items-center justify-between">
                      <span className="text-[var(--text-secondary)]">Gemini Weekly</span>
                      <button
                        type="button"
                        onClick={onOpenUsage}
                        className="font-semibold text-[var(--accent-success)] hover:underline"
                      >
                        {usage.quotas[0].remainingPercent}% left
                      </button>
                    </div>
                  )}
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[var(--text-secondary)]">CWD</span>
                    <span
                      className="truncate text-[var(--text-primary)]"
                      title={bot.cwd}
                    >
                      {shortenPath(bot.cwd)}
                    </span>
                  </div>
                </div>
              </div>

              {/* Runtime & Permissions */}
              <section className="space-y-2.5">
                <div className="font-mono-tabular text-[10.5px] font-medium uppercase tracking-[0.06em] text-[var(--text-muted)]">
                  Runtime &amp; Permissions
                </div>

                <div>
                  <label className="mb-1 block text-[11.5px] font-medium text-[var(--text-secondary)]">
                    {agentRuntime === 'pi' ? `Connected model (${piModels.length} available)` : `Model (${models.length} available)`}
                  </label>
                  {agentRuntime === 'pi' ? (
                    <>
                      <select
                        value={bot.providerId && bot.modelId ? `${bot.providerId}/${bot.modelId}` : ''}
                        onChange={(event) => {
                          const selected = piModels.find((model) => `${model.providerId}/${model.id}` === event.target.value);
                          if (selected) void onQuickUpdateBot(bot.id, {
                            model: `${selected.providerId}/${selected.id}`,
                            providerId: selected.providerId,
                            modelId: selected.id,
                          });
                        }}
                        className="w-full rounded-[10px] border border-[var(--border-hairline)] bg-[var(--bg-elevated)] px-3 py-2 font-mono-tabular text-[12px] text-[var(--text-primary)] focus:border-[var(--accent-primary)] focus:outline-none"
                      >
                        <option value="">Select a connected provider model</option>
                        {groupedPiModels.map(([providerId, options]) => (
                          <optgroup key={providerId} label={providerId}>
                            {options.map((model) => (
                              <option key={`${model.providerId}/${model.id}`} value={`${model.providerId}/${model.id}`}>
                                {model.name}
                              </option>
                            ))}
                          </optgroup>
                        ))}
                        {bot.providerId && bot.modelId && !piModels.some((model) => model.providerId === bot.providerId && model.id === bot.modelId) && (
                          <option value={`${bot.providerId}/${bot.modelId}`}>{bot.providerId}/{bot.modelId} (reselect)</option>
                        )}
                      </select>
                      {piModels.length === 0 && (
                        <button type="button" onClick={onOpenProviders} className="mt-1.5 text-[11px] text-[var(--accent-primary)] hover:underline">
                          Connect a model provider
                        </button>
                      )}
                    </>
                  ) : (
                    <select
                      value={bot.providerId ? '' : bot.model ?? ''}
                      onChange={(event) => void onQuickUpdateBot(bot.id, { model: event.target.value || null })}
                      className="w-full rounded-[10px] border border-[var(--border-hairline)] bg-[var(--bg-elevated)] px-3 py-2 font-mono-tabular text-[12px] text-[var(--text-primary)] focus:border-[var(--accent-primary)] focus:outline-none"
                    >
                      <option value="">Default (CLI setting)</option>
                      {groupedModels.map(([group, options]) => (
                        <optgroup key={group} label={group}>
                          {options.map((model) => <option key={model.id} value={model.id}>{model.label}</option>)}
                        </optgroup>
                      ))}
                      {bot.model && !bot.providerId && !models.some((model) => model.id === bot.model) && <option value={bot.model}>{bot.model}</option>}
                    </select>
                  )}
                </div>

                <div>
                  <label className="mb-1 block text-[11.5px] font-medium text-[var(--text-secondary)]">
                    Permission Mode
                  </label>
                  <select
                    value={bot.permissionMode}
                    onChange={(e) =>
                      void onQuickUpdateBot(bot.id, {
                        permissionMode: e.target.value as PermissionMode,
                      })
                    }
                    className="w-full rounded-[10px] border border-[var(--border-hairline)] bg-[var(--bg-elevated)] px-3 py-2 font-mono-tabular text-[12px] text-[var(--text-primary)] focus:border-[var(--accent-primary)] focus:outline-none"
                  >
                    {PERMISSION_OPTIONS.map((opt) => (
                      <option key={opt.value} value={opt.value}>
                        {opt.label}
                      </option>
                    ))}
                  </select>
                </div>
              </section>

              {/* Pinned Memory Summary */}
              <section className="rounded-[12px] border border-[var(--border-hairline)] bg-[var(--bg-elevated)] p-3">
                <div className="flex items-center justify-between font-mono-tabular text-[10.5px]">
                  <span className="font-medium uppercase tracking-[0.06em] text-[var(--text-muted)]">
                    Pinned Memory
                  </span>
                  <span className="font-semibold text-[var(--accent-primary)]">
                    {memoryCtx ? `${memoryCtx.usedChars} / ${memoryCtx.budgetChars} ch` : '—'}
                  </span>
                </div>
                <div className="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-[var(--bg-active)]">
                  <div
                    className="h-full rounded-full bg-[var(--accent-primary)] transition-all"
                    style={{
                      width: `${
                        memoryCtx && memoryCtx.budgetChars > 0
                          ? Math.min(100, Math.round((memoryCtx.usedChars / memoryCtx.budgetChars) * 100))
                          : 0
                      }%`,
                    }}
                  />
                </div>

                {memoryCtx && memoryCtx.pinnedEntries.length > 0 ? (
                  <div className="mt-2.5 space-y-1">
                    {memoryCtx.pinnedEntries.slice(0, 4).map((entry) => (
                      <button
                        key={entry.id}
                        type="button"
                        onClick={() => onOpenKnowledge({ entryId: entry.id })}
                        className="flex w-full items-center gap-2 rounded-[8px] bg-[var(--bg-panel)] px-2.5 py-1.5 text-left text-[11.5px] transition-colors hover:bg-[var(--bg-hover)]"
                      >
                        <span className="shrink-0 rounded bg-[var(--accent-primary-soft)] px-1.5 py-0.5 font-mono-tabular text-[9.5px] font-semibold uppercase text-[var(--accent-primary)]">
                          {entry.scope}
                        </span>
                        <span className="truncate font-medium text-[var(--text-primary)]">
                          {entry.title}
                        </span>
                      </button>
                    ))}
                  </div>
                ) : (
                  <div className="mt-2 text-[11.5px] text-[var(--text-muted)]">
                    No pinned context yet.
                  </div>
                )}

                <div className="mt-2.5 flex items-center justify-between gap-2">
                  <button
                    type="button"
                    onClick={() => onOpenKnowledge({ createNew: true })}
                    className="inline-flex items-center gap-1 rounded-full border border-[var(--border-hairline)] bg-[var(--bg-panel)] px-2.5 py-1 text-[11px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                  >
                    <Plus className="h-3 w-3" strokeWidth={2} />
                    <span>Add Note</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => onOpenKnowledge()}
                    className="inline-flex items-center gap-1 text-[11px] font-medium text-[var(--accent-primary)] hover:underline"
                  >
                    <BookOpen className="h-3 w-3" strokeWidth={1.7} />
                    <span>Browse all</span>
                  </button>
                </div>
              </section>

              {/* Workspace Files Pills */}
              {workspaceFiles.length > 0 && (
                <section>
                  <div className="mb-2 flex items-center justify-between">
                    <span className="font-mono-tabular text-[10.5px] font-medium uppercase tracking-[0.06em] text-[var(--text-muted)]">
                      Workspace Files
                    </span>
                    <span className="font-mono-tabular text-[10.5px] text-[var(--text-muted)]">
                      {workspaceFiles.length}
                    </span>
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    {workspaceFiles.slice(0, 8).map((fileName) => (
                      <button
                        key={fileName}
                        type="button"
                        onClick={() => onOpenFile(bot.id, `workspace/${fileName}`, fileName)}
                        title={`Open ${fileName}`}
                        className="inline-flex max-w-full items-center gap-1.5 rounded-[8px] border border-[var(--border-hairline)] bg-[var(--bg-elevated)] px-2.5 py-1 font-mono-tabular text-[11.5px] font-medium text-[var(--text-primary)] transition-colors hover:border-[var(--accent-primary-border)] hover:text-[var(--accent-primary)]"
                      >
                        <FileText className="h-3 w-3 shrink-0 text-[var(--accent-primary)]" strokeWidth={1.7} />
                        <span className="truncate">{fileName}</span>
                      </button>
                    ))}
                  </div>
                </section>
              )}

              {/* Session Controls */}
              <section className="space-y-2 border-t border-[var(--border-hairline)] pt-3">
                <div className="flex items-center justify-between font-mono-tabular text-[11px] text-[var(--text-secondary)]">
                  <span>Session ID</span>
                  <span className="text-[var(--text-primary)]">
                    {botSession?.conversationId
                      ? `${botSession.conversationId.slice(0, 12)}…`
                      : 'new on next prompt'}
                  </span>
                </div>
                <div className="grid grid-cols-2 gap-2">
                  <button
                    type="button"
                    onClick={handleReset}
                    disabled={!room || resetting}
                    className="inline-flex items-center justify-center gap-1.5 rounded-[9px] border border-[var(--border-hairline)] bg-[var(--bg-elevated)] px-2.5 py-1.5 font-mono-tabular text-[11.5px] font-medium text-[var(--text-primary)] transition-colors hover:border-[var(--border-strong)] hover:bg-[var(--bg-hover)] disabled:opacity-40"
                  >
                    <RotateCcw className="h-3 w-3" strokeWidth={1.6} />
                    <span>Reset</span>
                  </button>
                  {room && (
                    <a
                      href={api.exportRoomUrl(room.id)}
                      download
                      className="inline-flex items-center justify-center gap-1.5 rounded-[9px] border border-[var(--border-hairline)] bg-[var(--bg-elevated)] px-2.5 py-1.5 font-mono-tabular text-[11.5px] font-medium text-[var(--text-primary)] transition-colors hover:border-[var(--border-strong)] hover:bg-[var(--bg-hover)]"
                    >
                      <Download className="h-3 w-3" strokeWidth={1.6} />
                      <span>Export MD</span>
                    </a>
                  )}
                </div>
              </section>
            </>
          )}

          {tab === 'memory' && (
            <section className="space-y-3">
              <div className="flex items-center justify-between">
                <span className="font-mono-tabular text-[10.5px] font-medium uppercase tracking-[0.06em] text-[var(--text-muted)]">
                  Pinned Context ({memoryCtx?.pinnedEntries.length ?? 0})
                </span>
                <button
                  type="button"
                  onClick={() => onOpenKnowledge({ createNew: true })}
                  className="inline-flex items-center gap-1 rounded-full bg-[var(--accent-primary)] px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-[var(--accent-primary-hover)]"
                >
                  <Plus className="h-3 w-3" />
                  <span>New</span>
                </button>
              </div>
              {memoryCtx && memoryCtx.pinnedEntries.length > 0 ? (
                <div className="space-y-1.5">
                  {memoryCtx.pinnedEntries.map((entry) => (
                    <button
                      key={entry.id}
                      type="button"
                      onClick={() => onOpenKnowledge({ entryId: entry.id })}
                      className="flex w-full items-center justify-between gap-2 rounded-[10px] border border-[var(--border-hairline)] bg-[var(--bg-elevated)] px-3 py-2 text-left text-[12px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                    >
                      <span className="inline-flex min-w-0 items-center gap-1.5 truncate">
                        <Pin className="h-3 w-3 shrink-0 fill-current text-[var(--accent-primary)]" />
                        <span className="truncate font-medium">{entry.title}</span>
                      </span>
                      <span className="shrink-0 font-mono-tabular text-[10px] uppercase text-[var(--text-muted)]">
                        {entry.scope}
                      </span>
                    </button>
                  ))}
                </div>
              ) : (
                <p className="text-[12.5px] text-[var(--text-muted)]">
                  No pinned memory entries for this room/bot.
                </p>
              )}
              <button
                type="button"
                onClick={() => onOpenKnowledge()}
                className="w-full rounded-[10px] border border-[var(--border-hairline)] bg-[var(--bg-elevated)] py-2 text-[12px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
              >
                Open Full Memory &amp; Knowledge Base
              </button>
            </section>
          )}

          {tab === 'files' && (
            <section className="space-y-2">
              <div className="font-mono-tabular text-[10.5px] font-medium uppercase tracking-[0.06em] text-[var(--text-muted)]">
                Workspace Files ({workspaceFiles.length})
              </div>
              {workspaceFiles.length > 0 ? (
                <div className="space-y-1.5">
                  {workspaceFiles.map((fileName) => (
                    <button
                      key={fileName}
                      type="button"
                      onClick={() => onOpenFile(bot.id, `workspace/${fileName}`, fileName)}
                      className="flex w-full items-center gap-2 rounded-[10px] border border-[var(--border-hairline)] bg-[var(--bg-elevated)] px-3 py-2 text-left font-mono-tabular text-[12px] text-[var(--text-primary)] transition-colors hover:border-[var(--accent-primary-border)] hover:bg-[var(--bg-hover)]"
                    >
                      <FileText className="h-3.5 w-3.5 shrink-0 text-[var(--accent-primary)]" strokeWidth={1.7} />
                      <span className="truncate">{fileName}</span>
                    </button>
                  ))}
                </div>
              ) : (
                <p className="text-[12.5px] text-[var(--text-muted)]">
                  No files in this bot workspace yet.
                </p>
              )}
            </section>
          )}

          {tab === 'extensions' && (
            <section className="space-y-2.5">
              <div className="flex items-center justify-between">
                <span className="font-mono-tabular text-[10.5px] font-medium uppercase tracking-[0.06em] text-[var(--text-muted)]">
                  Skills, Plugins &amp; MCP
                </span>
                <button
                  type="button"
                  onClick={() => onOpenExtensions('skills')}
                  className="inline-flex items-center gap-1 rounded-full border border-[var(--border-hairline)] bg-[var(--bg-elevated)] px-2.5 py-1 font-mono-tabular text-[11px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                >
                  <Plug className="h-3 w-3" strokeWidth={1.6} />
                  <span>Manage</span>
                </button>
              </div>

              {(workspaceMeta &&
                (workspaceMeta.skills.length > 0 || workspaceMeta.mcpServers.length > 0)) ||
              globalPlugins.some((p) => p.enabled) ? (
                <div className="space-y-1.5 font-mono-tabular text-[12px]">
                  {workspaceMeta?.skills.map((skill) => (
                    <button
                      key={`skill-${skill.slug}`}
                      type="button"
                      onClick={() => onOpenExtensions('skills')}
                      className="flex w-full items-center justify-between rounded-[10px] border border-[var(--border-hairline)] bg-[var(--bg-elevated)] px-3 py-2 text-left transition-colors hover:bg-[var(--bg-hover)]"
                    >
                      <span className="truncate text-[var(--text-primary)]">{skill.name}</span>
                      <span className="ml-2 shrink-0 text-[10px] text-[var(--text-muted)]">skill</span>
                    </button>
                  ))}
                  {workspaceMeta?.mcpServers.map((mcp) => (
                    <button
                      key={`mcp-${mcp.name}`}
                      type="button"
                      onClick={() => onOpenExtensions('plugins-mcp')}
                      className="flex w-full items-center justify-between rounded-[10px] border border-[var(--border-hairline)] bg-[var(--bg-elevated)] px-3 py-2 text-left transition-colors hover:bg-[var(--bg-hover)]"
                    >
                      <span className="flex min-w-0 items-center gap-2">
                        <span
                          className={`h-1.5 w-1.5 shrink-0 rounded-full ${
                            mcp.disabled ? 'bg-[var(--text-muted)]' : 'bg-[var(--accent-success)]'
                          }`}
                        />
                        <span className="truncate text-[var(--text-primary)]">{mcp.name}</span>
                      </span>
                      <span className="ml-2 shrink-0 text-[10px] text-[var(--text-muted)]">mcp</span>
                    </button>
                  ))}
                  {globalPlugins
                    .filter((p) => p.enabled)
                    .map((plugin) => (
                      <button
                        key={`plugin-${plugin.name}`}
                        type="button"
                        onClick={() => onOpenExtensions('plugins-mcp')}
                        className="flex w-full items-center justify-between rounded-[10px] border border-[var(--accent-primary-border)] bg-[var(--accent-primary-soft)] px-3 py-2 text-left transition-opacity hover:opacity-85"
                      >
                        <span className="flex min-w-0 items-center gap-2">
                          <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-[var(--accent-primary)]" />
                          <span className="truncate font-medium text-[var(--text-primary)]">{plugin.name}</span>
                        </span>
                        <span className="ml-2 shrink-0 text-[10px] text-[var(--accent-primary)]">plugin</span>
                      </button>
                    ))}
                </div>
              ) : (
                <button
                  type="button"
                  onClick={() => onOpenExtensions('skills')}
                  className="w-full rounded-[10px] border border-dashed border-[var(--border-strong)] bg-[var(--bg-elevated)] px-3 py-2.5 text-left font-mono-tabular text-[11.5px] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                >
                  + Add Skill or Plugin/MCP
                </button>
              )}

              <button
                type="button"
                onClick={onOpenUsage}
                className="inline-flex w-full items-center justify-center gap-1.5 rounded-[10px] border border-[var(--border-hairline)] bg-[var(--bg-elevated)] py-2 text-[12px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
              >
                <Activity className="h-3.5 w-3.5 text-[var(--accent-primary)]" strokeWidth={1.7} />
                <span>View Usage &amp; Quota</span>
              </button>
            </section>
          )}
        </div>
      )}
    </div>
  );
}

export function RightInspector(props: RightInspectorProps) {
  const [isDesktop, setIsDesktop] = useState(
    typeof window !== 'undefined' ? window.innerWidth >= 1024 : true
  );

  useEffect(() => {
    const mq = window.matchMedia('(min-width: 1024px)');
    const update = () => setIsDesktop(mq.matches);
    update();
    mq.addEventListener('change', update);
    return () => mq.removeEventListener('change', update);
  }, []);

  if (isDesktop) {
    return (
      <motion.aside
        initial={{ width: 0, opacity: 0 }}
        animate={{ width: 320, opacity: 1 }}
        exit={{ width: 0, opacity: 0 }}
        transition={{ type: 'spring', stiffness: 450, damping: 36 }}
        className="h-full shrink-0 overflow-hidden border-l border-[var(--border-hairline)]"
      >
        <div className="h-full w-[320px]">
          <InspectorBody {...props} />
        </div>
      </motion.aside>
    );
  }

  // Mobile / Tablet Slide-Over Sheet
  return (
    <div className="fixed inset-0 z-40 flex justify-end lg:hidden">
      <motion.div
        initial={{ opacity: 0 }}
        animate={{ opacity: 1 }}
        exit={{ opacity: 0 }}
        transition={{ duration: 0.16 }}
        onClick={props.onCloseMobile}
        className="fixed inset-0 bg-[var(--overlay-backdrop)]"
      />
      <motion.aside
        initial={{ x: 320 }}
        animate={{ x: 0 }}
        exit={{ x: 320 }}
        transition={{ type: 'spring', stiffness: 450, damping: 36 }}
        className="relative z-10 h-full w-[320px] max-w-[90vw] border-l border-[var(--border-strong)] shadow-2xl"
      >
        <InspectorBody {...props} />
      </motion.aside>
    </div>
  );
}
