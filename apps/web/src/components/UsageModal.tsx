import { useEffect, useState } from 'react';
import { motion } from 'motion/react';
import { Activity, RefreshCw, X } from 'lucide-react';
import type { UsageResponse } from '@takt/shared';
import { api } from '../lib/api';
import { formatTokens } from '../lib/format';
import { BotAvatar } from './BotAvatar';

interface UsageModalProps {
  usage: UsageResponse | null;
  onClose: () => void;
  onUsageChange: (next: UsageResponse) => void;
}

function formatReset(iso: string | null): string {
  if (!iso) return 'â€”';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return 'â€”';
  const diffMs = d.getTime() - Date.now();
  if (diffMs <= 0) return 'Resetting soon';
  const mins = Math.round(diffMs / 60_000);
  if (mins < 60) return `Resets in ${mins}m`;
  const hours = Math.floor(mins / 60);
  const remMins = mins % 60;
  if (hours < 24) return `Resets in ${hours}h ${remMins}m`;
  const days = Math.floor(hours / 24);
  return `Resets in ${days}d ${hours % 24}h`;
}

function barColor(remainingPct: number): string {
  if (remainingPct >= 50) return '#34A853';
  if (remainingPct >= 20) return '#FBBC04';
  return '#EA4335';
}

export function UsageModal({ usage, onClose, onUsageChange }: UsageModalProps) {
  const [loading, setLoading] = useState(!usage);
  const [error, setError] = useState<string | null>(null);

  const refresh = async (force = false) => {
    setLoading(true);
    setError(null);
    try {
      const next = await api.getUsage(force);
      onUsageChange(next);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load usage');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (!usage) {
      void refresh(false);
    }
  }, []);

  const maxBotTokens = Math.max(1, ...(usage?.byBot.map((b) => b.totalTokens) ?? [1]));

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Usage and Quota"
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
        className="flex max-h-[90dvh] w-full max-w-[680px] flex-col overflow-hidden rounded-[12px] border border-[var(--border-hairline)] bg-[var(--bg-panel)] shadow-2xl"
      >
        {/* Header */}
        <div className="flex items-center justify-between border-b border-[var(--border-hairline)] px-4 py-3.5 sm:px-5">
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <Activity className="h-4 w-4 text-[#4285F4]" strokeWidth={1.6} />
              <h2 className="font-display truncate text-[16px] font-semibold text-[var(--text-primary)]">
                Usage &amp; Quota
              </h2>
            </div>
            <p className="mt-0.5 truncate font-mono-tabular text-[11px] text-[var(--text-muted)]">
              Pi runtime provider status + local token telemetry
            </p>
          </div>
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              disabled={loading}
              onClick={() => void refresh(true)}
              className="inline-flex items-center gap-1.5 rounded-[6px] border border-[var(--border-hairline)] bg-[var(--bg-elevated)] px-2.5 py-1 font-mono-tabular text-[11px] text-[var(--text-primary)] transition-colors hover:border-[var(--border-strong)] hover:text-white disabled:opacity-40"
            >
              <RefreshCw className={`h-3 w-3 ${loading ? 'animate-spin' : ''}`} strokeWidth={1.6} />
              <span>Refresh</span>
            </button>
            <button
              type="button"
              onClick={onClose}
              className="rounded p-1 text-[var(--text-muted)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
            >
              <X className="h-4 w-4" strokeWidth={1.5} />
            </button>
          </div>
        </div>

        <div className="flex-1 space-y-5 overflow-y-auto p-4 sm:p-5">
          {error && (
            <div className="rounded-[6px] border border-[rgba(217,83,79,0.35)] bg-[rgba(217,83,79,0.1)] px-3 py-2 font-mono-tabular text-[12px] text-[#E68A87]">
              {error}
            </div>
          )}

          {/* 1. Optional Provider Account Usage */}
          <section>
            <div className="mb-2.5 flex items-center justify-between">
              <span className="font-mono-tabular text-[10.5px] uppercase tracking-[0.08em] text-[var(--text-muted)]">
                Pi runtime providers{usage ? ` (${usage.providersConnected}/${usage.providersTotal} connected)` : ''}
              </span>
              {usage?.remainingCredits !== null && usage?.remainingCredits !== undefined && (
                <span className="rounded-full border border-[var(--border-hairline)] bg-[var(--bg-elevated)] px-2.5 py-0.5 font-mono-tabular text-[11px] text-[var(--text-secondary)]">
                  Remaining credits: {usage.remainingCredits}
                </span>
              )}
            </div>

            {loading && !usage ? (
              <div className="rounded-[8px] border border-[var(--border-hairline)] bg-[var(--bg-input)] p-4 font-mono-tabular text-[12px] text-[var(--text-muted)]">
                Loading provider account usageâ€¦
              </div>
            ) : usage && usage.quotas.length > 0 ? (
              <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                {usage.quotas.map((q) => {
                  const pct = Math.max(0, Math.min(100, q.remainingPercent));
                  return (
                    <div
                      key={`${q.family}-${q.window}`}
                      className="rounded-[8px] border border-[var(--border-hairline)] bg-[var(--bg-input)] p-3.5"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-[12.5px] font-medium text-[var(--text-primary)]">{q.family}</span>
                        <span className="font-mono-tabular text-[13px] font-semibold text-[var(--text-primary)]">
                          {pct}%
                        </span>
                      </div>
                      <div className="mt-0.5 flex items-center justify-between font-mono-tabular text-[10.5px] text-[var(--text-muted)]">
                        <span>{q.window}</span>
                        <span>{formatReset(q.resetsAt)}</span>
                      </div>
                      <div className="mt-2.5 h-1.5 w-full overflow-hidden rounded-full bg-[var(--bg-hover)]">
                        <div
                          className="h-full rounded-full transition-all duration-300"
                          style={{ width: `${pct}%`, backgroundColor: barColor(pct) }}
                        />
                      </div>
                    </div>
                  );
                })}
              </div>
            ) : (
              <div className="rounded-[8px] border border-[var(--border-hairline)] bg-[var(--bg-input)] p-3.5 font-mono-tabular text-[12px] text-[var(--text-muted)]">
                {usage?.accountUsageAvailable
                  ? 'The connected provider did not return quota details.'
                  : 'The Pi Agent runtime reports token usage from local session telemetry. Provider account quotas are not exposed.'}
              </div>
            )}
          </section>

          {/* 2. Workspace Token Summary KPIs */}
          {usage && (
            <section>
              <div className="mb-2.5 font-mono-tabular text-[10.5px] uppercase tracking-[0.08em] text-[var(--text-muted)]">
                Takt Workspace Telemetry
              </div>
              <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                <div className="rounded-[8px] border border-[var(--border-hairline)] bg-[var(--bg-input)] p-3">
                  <div className="font-mono-tabular text-[10.5px] text-[var(--text-muted)]">Total Tokens</div>
                  <div className="mt-1 font-mono-tabular text-[18px] font-semibold text-[var(--text-primary)]">
                    {formatTokens(usage.totals.totalTokens)}
                  </div>
                </div>
                <div className="rounded-[8px] border border-[var(--border-hairline)] bg-[var(--bg-input)] p-3">
                  <div className="font-mono-tabular text-[10.5px] text-[var(--text-muted)]">Today</div>
                  <div className="mt-1 font-mono-tabular text-[18px] font-semibold text-[#4285F4]">
                    {formatTokens(usage.totals.todayTokens)}
                  </div>
                </div>
                <div className="rounded-[8px] border border-[var(--border-hairline)] bg-[var(--bg-input)] p-3">
                  <div className="font-mono-tabular text-[10.5px] text-[var(--text-muted)]">Total Runs</div>
                  <div className="mt-1 font-mono-tabular text-[18px] font-semibold text-[var(--text-primary)]">
                    {usage.totals.runs}
                  </div>
                </div>
                <div className="rounded-[8px] border border-[var(--border-hairline)] bg-[var(--bg-input)] p-3">
                  <div className="font-mono-tabular text-[10.5px] text-[var(--text-muted)]">Cache Read</div>
                  <div className="mt-1 font-mono-tabular text-[18px] font-semibold text-[#34A853]">
                    {formatTokens(usage.totals.cacheReadTokens)}
                  </div>
                </div>
              </div>
            </section>
          )}

          {/* 3. Per-Bot Breakdown */}
          {usage && (
            <section>
              <div className="mb-2.5 font-mono-tabular text-[10.5px] uppercase tracking-[0.08em] text-[var(--text-muted)]">
                Usage by Bot &amp; Active Model
              </div>
              <div className="divide-y divide-[var(--border-hairline)] rounded-[8px] border border-[var(--border-hairline)] bg-[var(--bg-input)]">
                {usage.byBot.map((b) => {
                  const share = Math.round((b.totalTokens / maxBotTokens) * 100);
                  return (
                    <div key={b.botId} className="p-3.5">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex items-center gap-2.5">
                          <BotAvatar
                            id={b.botId}
                            name={b.name}
                            color={b.color}
                            isChief={b.botId === 'bot_chief'}
                            size={28}
                          />
                          <div>
                            <div className="flex items-center gap-2">
                              <span className="text-[13px] font-semibold text-[var(--text-primary)]">
                                {b.name}
                              </span>
                              <span className="font-mono-tabular text-[11px] text-[var(--text-muted)]">
                                {b.handle}
                              </span>
                            </div>
                            <div className="font-mono-tabular text-[10.5px] text-[var(--text-muted)]">
                              Model: <span className="text-[var(--text-secondary)]">{b.model || 'Default (CLI)'}</span>
                            </div>
                          </div>
                        </div>

                        <div className="text-right font-mono-tabular">
                          <div className="text-[13px] font-medium text-[var(--text-primary)]">
                            {formatTokens(b.totalTokens)} tok
                          </div>
                          <div className="text-[10.5px] text-[var(--text-muted)]">
                            {b.runs} run{b.runs === 1 ? '' : 's'} Â· in {formatTokens(b.inputTokens)} / out{' '}
                            {formatTokens(b.outputTokens)}
                          </div>
                        </div>
                      </div>

                      <div className="mt-2 h-1 w-full overflow-hidden rounded-full bg-[var(--bg-hover)]">
                        <div
                          className="h-full rounded-full"
                          style={{
                            width: `${b.totalTokens > 0 ? Math.max(4, share) : 0}%`,
                            backgroundColor: b.color,
                          }}
                        />
                      </div>
                    </div>
                  );
                })}
              </div>
            </section>
          )}
        </div>
      </motion.div>
    </div>
  );
}
