import { useEffect, useState } from 'react';
import { motion } from 'motion/react';
import {
  Check,
  Clock,
  Copy,
  Pause,
  Pencil,
  Play,
  Plus,
  Trash2,
  Webhook,
  X,
  Zap,
} from 'lucide-react';
import type {
  Bot,
  Room,
  Routine,
  RoutineReportTarget,
  RoutineTimingMode,
  RoutineTriggerType,
} from '@takt/shared';
import { api } from '../lib/api';

interface RoutinesModalProps {
  bots: Bot[];
  rooms: Room[];
  onFailedCountChange?: (count: number) => void;
  onClose: () => void;
}

const SCHEDULE_PRESETS = [
  { label: 'Every 15m', value: '@every 15m' },
  { label: 'Every 1h', value: '@every 1h' },
  { label: 'Daily 08:00', value: '0 8 * * *' },
  { label: 'Mondays 09:00', value: '0 9 * * 1' },
];

export function RoutinesModal({ bots, onFailedCountChange, onClose }: RoutinesModalProps) {
  const [routines, setRoutines] = useState<Routine[]>([]);
  const [loading, setLoading] = useState(true);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [filterBotId, setFilterBotId] = useState<string>('all');

  const [editingId, setEditingId] = useState<string | null>(null);
  const [formOpen, setFormOpen] = useState(false);
  const [name, setName] = useState('');
  const [botId, setBotId] = useState(bots[0]?.id ?? '');
  const [triggerType, setTriggerType] = useState<RoutineTriggerType>('schedule');
  const [schedule, setSchedule] = useState('0 8 * * *');
  const [timingMode, setTimingMode] = useState<RoutineTimingMode>('flexible');
  const [reportTarget, setReportTarget] = useState<RoutineReportTarget>('room');
  const [prompt, setPrompt] = useState('');

  useEffect(() => {
    void api
      .getRoutines()
      .then((res) => setRoutines(res.routines))
      .catch((err: unknown) =>
        setError(err instanceof Error ? err.message : 'Failed to load routines')
      )
      .finally(() => setLoading(false));
  }, []);

  useEffect(() => {
    if (!loading && onFailedCountChange) {
      onFailedCountChange(routines.filter((r) => r.lastStatus === 'error').length);
    }
  }, [routines, loading, onFailedCountChange]);

  const resetForm = (preferredBotId?: string) => {
    setEditingId(null);
    setName('');
    setBotId(
      preferredBotId && preferredBotId !== 'all'
        ? preferredBotId
        : filterBotId !== 'all'
          ? filterBotId
          : (bots[0]?.id ?? '')
    );
    setTriggerType('schedule');
    setSchedule('0 8 * * *');
    setTimingMode('flexible');
    setReportTarget('room');
    setPrompt('');
    setError(null);
  };

  const openEdit = (r: Routine) => {
    setEditingId(r.id);
    setName(r.name);
    setBotId(r.botId);
    setTriggerType(r.triggerType);
    setSchedule(r.schedule ?? '0 8 * * *');
    setTimingMode(r.timingMode);
    setReportTarget(r.reportTarget);
    setPrompt(r.prompt);
    setFormOpen(true);
    setError(null);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setBusyId('form');
    try {
      const payload = {
        name: name.trim(),
        botId,
        roomId: null,
        triggerType,
        schedule: triggerType === 'schedule' ? schedule.trim() : null,
        timingMode,
        reportTarget,
        prompt: prompt.trim(),
      };
      if (editingId) {
        const res = await api.updateRoutine(editingId, payload);
        setRoutines((prev) => prev.map((item) => (item.id === editingId ? res.routine : item)));
      } else {
        const res = await api.createRoutine(payload);
        setRoutines((prev) => [res.routine, ...prev]);
      }
      resetForm();
      setFormOpen(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save routine');
    } finally {
      setBusyId(null);
    }
  };

  const handleToggle = async (r: Routine) => {
    setBusyId(r.id);
    setError(null);
    try {
      const res = await api.updateRoutine(r.id, { enabled: !r.enabled });
      setRoutines((prev) => prev.map((item) => (item.id === r.id ? res.routine : item)));
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to update status');
    } finally {
      setBusyId(null);
    }
  };

  const handleRunNow = async (r: Routine) => {
    setBusyId(r.id);
    setError(null);
    try {
      const res = await api.runRoutineNow(r.id);
      if (res.routine) {
        setRoutines((prev) => prev.map((item) => (item.id === r.id ? res.routine! : item)));
      }
      if (res.status === 'error' && res.error) {
        setError(res.error);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to run routine');
    } finally {
      setBusyId(null);
    }
  };

  const handleDelete = async (id: string) => {
    setBusyId(id);
    setError(null);
    try {
      await api.deleteRoutine(id);
      setRoutines((prev) => prev.filter((item) => item.id !== id));
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to delete routine');
    } finally {
      setBusyId(null);
    }
  };

  const copyWebhookUrl = async (r: Routine) => {
    const url = `${window.location.origin}/api/webhooks/routines/${encodeURIComponent(r.id)}?token=${encodeURIComponent(r.webhookToken)}`;
    try {
      await navigator.clipboard.writeText(url);
      setCopiedId(r.id);
      setTimeout(() => setCopiedId(null), 1600);
    } catch {
      // ignore clipboard errors
    }
  };

  const botsById = new Map(bots.map((b) => [b.id, b]));
  const selectedPicBot = botsById.get(botId) ?? bots[0] ?? null;
  const visibleRoutines =
    filterBotId === 'all' ? routines : routines.filter((r) => r.botId === filterBotId);

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-[var(--overlay-backdrop)] p-4"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <motion.div
        initial={{ opacity: 0, scale: 0.97, y: 6 }}
        animate={{ opacity: 1, scale: 1, y: 0 }}
        exit={{ opacity: 0, scale: 0.97, y: 6 }}
        transition={{ type: 'spring', stiffness: 450, damping: 36 }}
        className="flex max-h-[90dvh] w-full max-w-[640px] flex-col overflow-hidden rounded-[12px] border border-[var(--border-hairline)] bg-[var(--bg-panel)] shadow-2xl"
      >
        <div className="flex items-start justify-between gap-4 border-b border-[var(--border-hairline)] px-5 py-4">
          <div className="min-w-0 flex-1">
            <h2 className="font-display text-[16px] font-semibold text-[var(--text-primary)]">Routines</h2>
            <p className="mt-1 text-[12px] leading-[1.45] text-[var(--text-secondary)]">
              Each bot has its own routines - always run in the bot&apos;s personal chat (DM), never in groups.
            </p>
          </div>
          <div className="flex shrink-0 items-center gap-2 pt-0.5">
            {!formOpen && routines.length > 0 && (
              <button
                type="button"
                onClick={() => {
                  resetForm();
                  setFormOpen(true);
                }}
                className="inline-flex h-8 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full bg-[#0099FF] px-3.5 text-[12px] font-medium text-white transition-colors hover:bg-[#19A3FF]"
              >
                <Plus className="h-3.5 w-3.5 shrink-0" strokeWidth={2} />
                <span>New Routine</span>
              </button>
            )}
            <button
              type="button"
              onClick={onClose}
              aria-label="Close"
              className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-[var(--text-muted)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
            >
              <X className="h-4 w-4" strokeWidth={1.6} />
            </button>
          </div>
        </div>

        <div className="flex-1 space-y-4 overflow-y-auto p-5">
          {/* Per-bot filter pills */}
          {bots.length > 0 && (
            <div className="flex flex-wrap items-center gap-1.5">
              <button
                type="button"
                onClick={() => setFilterBotId('all')}
                className={`rounded-full border px-2.5 py-1 font-mono-tabular text-[11px] transition-colors ${
                  filterBotId === 'all'
                    ? 'border-[rgba(0,153,255,0.45)] bg-[rgba(0,153,255,0.14)] text-[#8AD0FF]'
                    : 'border-[var(--border-hairline)] bg-[var(--bg-elevated)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                }`}
              >
                All Bots ({routines.length})
              </button>
              {bots.map((b) => {
                const count = routines.filter((r) => r.botId === b.id).length;
                const active = filterBotId === b.id;
                return (
                  <button
                    key={b.id}
                    type="button"
                    onClick={() => setFilterBotId(b.id)}
                    className={`rounded-full border px-2.5 py-1 font-mono-tabular text-[11px] transition-colors ${
                      active
                        ? 'border-[rgba(0,153,255,0.45)] bg-[rgba(0,153,255,0.14)] text-[#8AD0FF]'
                        : 'border-[var(--border-hairline)] bg-[var(--bg-elevated)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                    }`}
                  >
                    {b.handle} ({count})
                  </button>
                );
              })}
            </div>
          )}

          {error && (
            <div className="rounded-[8px] border border-[rgba(230,138,135,0.3)] bg-[rgba(230,138,135,0.08)] px-3 py-2 text-[12.5px] text-[#E68A87]">
              {error}
            </div>
          )}

          {formOpen && (
            <form
              onSubmit={(e) => void handleSubmit(e)}
              className="space-y-3 rounded-[10px] border border-[var(--border-hairline)] bg-[var(--bg-input)] p-4"
            >
              <div className="flex items-center justify-between">
                <span className="font-mono-tabular text-[11px] uppercase tracking-[0.06em] text-[var(--text-secondary)]">
                  {editingId ? 'Edit Routine' : 'New Routine'}
                </span>
                <button
                  type="button"
                  onClick={() => {
                    resetForm();
                    setFormOpen(false);
                  }}
                  className="text-[12px] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                >
                  Close
                </button>
              </div>

              <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                <input
                  type="text"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder="Routine name (e.g. Morning Digest)"
                  required
                  className="rounded-[7px] border border-[var(--border-hairline)] bg-[var(--bg-elevated)] px-3 py-2 text-[13px] text-[var(--text-primary)] placeholder-[#555555] focus:border-[#0099FF] focus:outline-none"
                />
                <select
                  value={botId}
                  onChange={(e) => setBotId(e.target.value)}
                  className="rounded-[7px] border border-[var(--border-hairline)] bg-[var(--bg-elevated)] px-3 py-2 text-[13px] text-[var(--text-primary)] focus:border-[#0099FF] focus:outline-none"
                >
                  {bots.map((b) => (
                    <option key={b.id} value={b.id}>
                      {b.name} ({b.handle})
                    </option>
                  ))}
                </select>
              </div>

              {/* Trigger Type */}
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={() => setTriggerType('schedule')}
                  className={`inline-flex items-center gap-1.5 rounded-full px-3 py-1 text-[12px] ${
                    triggerType === 'schedule'
                      ? 'bg-[var(--bg-active)] font-medium text-[var(--text-primary)]'
                      : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                  }`}
                >
                  <Clock className="h-3.5 w-3.5" />
                  <span>Schedule (Cron / Interval)</span>
                </button>
                <button
                  type="button"
                  onClick={() => setTriggerType('webhook')}
                  className={`inline-flex items-center gap-1.5 rounded-full px-3 py-1 text-[12px] ${
                    triggerType === 'webhook'
                      ? 'bg-[var(--bg-active)] font-medium text-[var(--text-primary)]'
                      : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                  }`}
                >
                  <Webhook className="h-3.5 w-3.5" />
                  <span>External Event / Webhook</span>
                </button>
              </div>

              {triggerType === 'schedule' && (
                <div className="space-y-2">
                  <div className="flex flex-wrap gap-1.5">
                    {SCHEDULE_PRESETS.map((p) => (
                      <button
                        key={p.value}
                        type="button"
                        onClick={() => setSchedule(p.value)}
                        className={`rounded-full border px-2.5 py-0.5 text-[11px] transition-colors ${
                          schedule === p.value
                            ? 'border-[rgba(0,153,255,0.45)] bg-[rgba(0,153,255,0.14)] text-[#9FD4FF]'
                            : 'border-[var(--border-hairline)] text-[#9E9E9E] hover:border-[var(--border-strong)]'
                        }`}
                      >
                        {p.label}
                      </button>
                    ))}
                  </div>

                  <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                    <input
                      type="text"
                      value={schedule}
                      onChange={(e) => setSchedule(e.target.value)}
                      placeholder="0 8 * * * or @every 2h (min 5m)"
                      spellCheck={false}
                      className="rounded-[7px] border border-[var(--border-hairline)] bg-[var(--bg-elevated)] px-3 py-2 font-mono-tabular text-[12.5px] text-[var(--text-primary)] placeholder-[#555555] focus:border-[#0099FF] focus:outline-none"
                    />
                    <select
                      value={timingMode}
                      onChange={(e) => setTimingMode(e.target.value as RoutineTimingMode)}
                      className="rounded-[7px] border border-[var(--border-hairline)] bg-[var(--bg-elevated)] px-3 py-2 text-[12.5px] text-[var(--text-primary)] focus:border-[#0099FF] focus:outline-none"
                    >
                      <option value="flexible">Flexible timing (±2m jitter)</option>
                      <option value="exact">Exact timing (on the minute)</option>
                    </select>
                  </div>
                </div>
              )}

              <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                <select
                  value={reportTarget}
                  onChange={(e) => setReportTarget(e.target.value as RoutineReportTarget)}
                  className="rounded-[7px] border border-[var(--border-hairline)] bg-[var(--bg-elevated)] px-3 py-2 text-[12.5px] text-[var(--text-primary)] focus:border-[#0099FF] focus:outline-none"
                >
                  <option value="room">Post to bot&apos;s personal chat</option>
                  <option value="new_thread">New thread in bot&apos;s personal chat</option>
                  <option value="muted">Muted (silent run)</option>
                </select>

                <div className="flex items-center rounded-[7px] border border-[var(--border-hairline)] bg-[var(--bg-panel)] px-3 py-2 font-mono-tabular text-[12px] text-[var(--text-secondary)]">
                  {reportTarget === 'muted'
                    ? 'Silent - no message sent'
                    : `Target: DM ${selectedPicBot?.handle ?? 'bot'}`}
                </div>
              </div>

              <textarea
                rows={3}
                value={prompt}
                onChange={(e) => setPrompt(e.target.value)}
                placeholder="Full routine instructions… (Tip: add 'reply [SILENT] if there are no changes')"
                required
                className="w-full rounded-[7px] border border-[var(--border-hairline)] bg-[var(--bg-elevated)] px-3 py-2 text-[13px] leading-[1.5] text-[var(--text-primary)] placeholder-[#555555] focus:border-[#0099FF] focus:outline-none"
              />

              <div className="flex justify-end gap-2 pt-1">
                <button
                  type="button"
                  onClick={() => {
                    resetForm();
                    setFormOpen(false);
                  }}
                  className="rounded-[7px] px-3 py-1.5 text-[12.5px] text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={busyId === 'form' || !name.trim() || !prompt.trim()}
                  className="whitespace-nowrap rounded-[7px] bg-[#0099FF] px-4 py-1.5 text-[12.5px] font-medium text-white transition-colors hover:bg-[#19A3FF] disabled:opacity-40"
                >
                  {busyId === 'form' ? 'Saving…' : editingId ? 'Save Changes' : 'Create Routine'}
                </button>
              </div>
            </form>
          )}

          {loading ? (
            <p className="py-8 text-center text-[12.5px] text-[var(--text-muted)]">Loading routines…</p>
          ) : visibleRoutines.length === 0 && !formOpen ? (
            <div className="flex flex-col items-center rounded-[12px] border border-dashed border-[var(--border-hairline)] bg-[var(--bg-input)] px-5 py-8 text-center">
              <div className="flex h-10 w-10 items-center justify-center rounded-full bg-[#191919] text-[#7CC8FF]">
                <Clock className="h-4.5 w-4.5" strokeWidth={1.6} />
              </div>
              <p className="mt-3 text-[13.5px] font-semibold text-[var(--text-primary)]">
                {filterBotId === 'all'
                  ? 'No routines yet'
                  : `No routines yet for ${botsById.get(filterBotId)?.handle ?? 'this bot'}`}
              </p>
              <p className="mt-1 max-w-[360px] text-[12px] leading-[1.5] text-[var(--text-secondary)]">
                Each routine runs directly and privately in the assigned bot&apos;s personal chat (DM).
              </p>
              <button
                type="button"
                onClick={() => {
                  resetForm(filterBotId);
                  setFormOpen(true);
                }}
                className="mt-4 inline-flex h-8.5 items-center gap-1.5 whitespace-nowrap rounded-full bg-[#0099FF] px-4 text-[12.5px] font-medium text-white transition-colors hover:bg-[#19A3FF]"
              >
                <Plus className="h-3.5 w-3.5 shrink-0" strokeWidth={2} />
                <span>
                  {filterBotId === 'all'
                    ? 'Create First Routine'
                    : `Create Routine for ${botsById.get(filterBotId)?.handle ?? 'Bot'}`}
                </span>
              </button>
            </div>
          ) : (
            <div className="space-y-2">
              {visibleRoutines.map((r) => {
                const bot = botsById.get(r.botId);
                const isBusy = busyId === r.id;
                const isFailed = r.lastStatus === 'error';
                return (
                  <div
                    key={r.id}
                    className={`rounded-[10px] border p-3.5 transition-colors ${
                      isFailed
                        ? 'border-[rgba(217,83,79,0.45)] bg-[rgba(217,83,79,0.06)]'
                        : r.enabled
                          ? 'border-[var(--border-hairline)] bg-[var(--bg-elevated)]'
                          : 'border-[var(--border-hairline)] bg-[var(--bg-panel)] opacity-75'
                    }`}
                  >
                    <div className="flex items-start justify-between gap-3">
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="text-[13.5px] font-semibold text-[var(--text-primary)]">
                            {r.name}
                          </span>
                          <span className="rounded-full bg-[var(--bg-active)] px-2 py-0.5 font-mono-tabular text-[10.5px] text-[var(--text-secondary)]">
                            {bot?.handle ?? r.botId}
                          </span>
                          <span
                            className={`rounded-full px-2 py-0.5 font-mono-tabular text-[10px] font-medium ${
                              r.enabled
                                ? 'bg-[rgba(52,168,83,0.16)] text-[#7CE09A]'
                                : 'bg-[rgba(255,255,255,0.08)] text-[var(--text-secondary)]'
                            }`}
                          >
                            {r.enabled ? 'Active' : 'Paused'}
                          </span>
                          {isFailed && (
                            <span className="inline-flex items-center gap-1 rounded-full border border-[rgba(217,83,79,0.45)] bg-[rgba(217,83,79,0.16)] px-2 py-0.5 font-mono-tabular text-[10px] font-semibold text-[#F09A97]">
                              <span className="h-1.5 w-1.5 rounded-full bg-[#D9534F]" />
                              <span>Failed</span>
                            </span>
                          )}
                        </div>

                        <p className="mt-1 line-clamp-2 text-[12px] text-[var(--text-secondary)]">{r.prompt}</p>

                        {isFailed && r.lastError && (
                          <div className="mt-2 rounded-[6px] border border-[rgba(217,83,79,0.3)] bg-[rgba(217,83,79,0.1)] px-2.5 py-1.5 font-mono-tabular text-[11px] leading-[1.45] text-[#F09A97] break-words">
                            {r.lastError}
                          </div>
                        )}

                        <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 font-mono-tabular text-[11px] text-[var(--text-muted)]">
                          <span>
                            {r.triggerType === 'webhook'
                              ? 'Webhook'
                              : `${r.schedule} (${r.timingMode})`}
                          </span>
                          {r.nextRunAt && r.enabled && (
                            <span>
                              Next:{' '}
                              {new Date(r.nextRunAt).toLocaleString('en-US', {
                                month: 'short',
                                day: '2-digit',
                                hour: '2-digit',
                                minute: '2-digit',
                                hour12: false,
                              })}
                            </span>
                          )}
                          {r.lastRunAt && (
                            <span>
                              Last: {r.lastStatus ?? 'ok'} (
                              {new Date(r.lastRunAt).toLocaleTimeString('en-US', {
                                hour: '2-digit',
                                minute: '2-digit',
                                hour12: false,
                              })}
                              )
                            </span>
                          )}
                        </div>
                      </div>

                      <div className="flex shrink-0 items-center gap-1">
                        {r.triggerType === 'webhook' && (
                          <button
                            type="button"
                            onClick={() => void copyWebhookUrl(r)}
                            title="Copy Webhook URL"
                            className="rounded p-1.5 text-[var(--text-secondary)] hover:bg-[var(--bg-active)] hover:text-[#7CC8FF]"
                          >
                            {copiedId === r.id ? (
                              <Check className="h-3.5 w-3.5 text-[#8BE0A4]" />
                            ) : (
                              <Copy className="h-3.5 w-3.5" />
                            )}
                          </button>
                        )}
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() => void handleRunNow(r)}
                          title="Run now"
                          className="rounded p-1.5 text-[var(--text-secondary)] hover:bg-[var(--bg-active)] hover:text-[#7CC8FF] disabled:opacity-40"
                        >
                          <Zap className="h-3.5 w-3.5" />
                        </button>
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() => void handleToggle(r)}
                          title={r.enabled ? 'Pause' : 'Resume'}
                          className="rounded p-1.5 text-[var(--text-secondary)] hover:bg-[var(--bg-active)] hover:text-[var(--text-primary)] disabled:opacity-40"
                        >
                          {r.enabled ? (
                            <Pause className="h-3.5 w-3.5" />
                          ) : (
                            <Play className="h-3.5 w-3.5" />
                          )}
                        </button>
                        <button
                          type="button"
                          onClick={() => openEdit(r)}
                          title="Edit"
                          className="rounded p-1.5 text-[var(--text-secondary)] hover:bg-[var(--bg-active)] hover:text-[var(--text-primary)]"
                        >
                          <Pencil className="h-3.5 w-3.5" />
                        </button>
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() => void handleDelete(r.id)}
                          title="Delete"
                          className="rounded p-1.5 text-[var(--text-secondary)] hover:bg-[var(--bg-active)] hover:text-[#E68A87] disabled:opacity-40"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </motion.div>
    </div>
  );
}
