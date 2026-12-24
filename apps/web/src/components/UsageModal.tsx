import { useEffect, useState } from 'react';
import { motion } from 'motion/react';
import { Activity, RefreshCw, X } from 'lucide-react';
import type { UsageResponse } from '@takt/shared';
import { api } from '../lib/api';
import { formatTokens, formatTokensExact } from '../lib/format';
import { BotAvatar } from './BotAvatar';

interface UsageModalProps {
  usage: UsageResponse | null;
  onClose: () => void;
  onUsageChange: (next: UsageResponse) => void;
}

function formatReset(iso: string | null): string {
  if (!iso) return '-';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '-';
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
  if (remainingPct >= 50) return 'var(--accent-success)';
  if (remainingPct >= 20) return 'var(--accent-warn)';
  return 'var(--accent-danger)';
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
        className="flex max-h-[92dvh] w-full max-w-[640px] flex-col overflow-hidden rounded-[24px] border border-[var(--border-hairline)] bg-[var(--bg-panel)] shadow-2xl"
      >
        {/* Header */}
        <div className="flex shrink-0 items-center justify-between gap-3 border-b border-[var(--border-hairline)] px-4 py-3.5 sm:px-5">
          <div className="flex min-w-0 items-center gap-2.5">
            <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-[var(--accent-primary-soft)] text-[var(--accent-primary)]">
              <Activity className="h-4 w-4" strokeWidth={1.8} />
            </span>
            <div className="min-w-0">
              <h2 className="truncate font-display text-[16px] font-bold text-[var(--text-primary)]">
                Usage &amp; quota
              </h2>
              <p className="mt-0.5 truncate text-[11.5px] text-[var(--text-secondary)]">
                Token usage across your workspace
              </p>
            </div>
          </div>
          <div className="flex shrink-0 items-center gap-1.5">
            <button
              type="button"
              disabled={loading}
              onClick={() => void refresh(true)}
              title="Refresh usage"
              aria-label="Refresh usage"
              className="flex h-8 w-8 items-center justify-center rounded-full border border-[var(--border-hairline)] bg-[var(--bg-elevated)] text-[var(--text-secondary)] transition-colors hover:border-[var(--border-strong)] hover:text-[var(--text-primary)] disabled:opacity-40"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} strokeWidth={1.7} />
            </button>
            <button
              type="button"
              onClick={onClose}
              aria-label="Close"
              className="flex h-8 w-8 items-center justify-center rounded-full text-[var(--text-muted)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
            >
              <X className="h-4 w-4" strokeWidth={1.7} />
            </button>
          </div>
        </div>

        <div className="flex-1 space-y-5 overflow-y-auto p-4 pb-safe sm:p-5">
          {error && (
            <div className="rounded-[12px] border border-[var(--accent-danger)]/30 bg-[var(--accent-danger-soft)] px-3 py-2 text-[12px] text-[var(--accent-danger)]">
              {error}
            </div>
          )}

          {/* 1. Optional Provider Account Usage */}
          <section>
            <div className="mb-2.5 flex items-center justify-between gap-2">
              <span className="text-[12px] font-medium text-[var(--text-secondary)]">
                Providers
                {usage ? ` · ${usage.providersConnected}/${usage.providersTotal} connected` : ''}
              </span>
              {usage?.remainingCredits !== null && usage?.remainingCredits !== undefined && (
                <span className="rounded-full border border-[var(--border-hairline)] bg-[var(--bg-elevated)] px-2.5 py-0.5 text-[11px] text-[var(--text-secondary)]">
                  Credits: {usage.remainingCredits}
                </span>
              )}
            </div>

            {loading && !usage ? (
              <div className="rounded-[16px] border border-[var(--border-hairline)] bg-[var(--bg-elevated)] p-4 text-[12px] text-[var(--text-muted)]">
                Loading provider usage…
              </div>
            ) : usage && usage.quotas.length > 0 ? (
              <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                {usage.quotas.map((q) => {
                  const pct = Math.max(0, Math.min(100, q.remainingPercent));
                  return (
                    <div
                      key={`${q.family}-${q.window}`}
                      className="rounded-[16px] border border-[var(--border-hairline)] bg-[var(--bg-elevated)] p-3.5"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-[12.5px] font-medium text-[var(--text-primary)]">{q.family}</span>
                        <span className="text-[13px] font-semibold text-[var(--text-primary)]">
                          {pct}%
                        </span>
                      </div>
                      <div className="mt-0.5 flex items-center justify-between text-[10.5px] text-[var(--text-muted)]">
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
              <div className="rounded-[16px] border border-[var(--border-hairline)] bg-[var(--bg-elevated)] p-3.5 text-[12px] leading-[1.5] text-[var(--text-secondary)]">
                {usage?.accountUsageAvailable
                  ? 'Live quota windows are temporarily unavailable from the connected provider. Click refresh to try again.'
                  : 'Usage is tracked from local runs. Connect an OAuth subscription (OpenAI Codex / ChatGPT, Claude Pro/Max, or GitHub Copilot) to view live 5-hour & weekly limits.'}
              </div>
            )}
          </section>

          {/* 2. Workspace Token Summary KPIs */}
          {usage && (
            <section>
              <div className="mb-2.5 text-[12px] font-medium text-[var(--text-secondary)]">
                Workspace usage
              </div>
              <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                <div
                  className="rounded-[16px] border border-[var(--border-hairline)] bg-[var(--bg-elevated)] p-3"
                  title={`${formatTokensExact(usage.totals.totalTokens)} tokens`}
                >
                  <div className="text-[10.5px] text-[var(--text-muted)]">Total tokens</div>
                  <div className="mt-1 font-display text-[19px] font-bold text-[var(--text-primary)]">
                    {formatTokens(usage.totals.totalTokens)}
                  </div>
                </div>
                <div
                  className="rounded-[16px] border border-[var(--border-hairline)] bg-[var(--bg-elevated)] p-3"
                  title={`${formatTokensExact(usage.totals.todayTokens)} tokens`}
                >
                  <div className="text-[10.5px] text-[var(--text-muted)]">Today</div>
                  <div className="mt-1 font-display text-[19px] font-bold text-[var(--accent-primary)]">
                    {formatTokens(usage.totals.todayTokens)}
                  </div>
                </div>
                <div className="rounded-[16px] border border-[var(--border-hairline)] bg-[var(--bg-elevated)] p-3">
                  <div className="text-[10.5px] text-[var(--text-muted)]">Runs</div>
                  <div className="mt-1 font-display text-[19px] font-bold text-[var(--text-primary)]">
                    {usage.totals.runs}
                  </div>
                </div>
                <div
                  className="rounded-[16px] border border-[var(--border-hairline)] bg-[var(--bg-elevated)] p-3"
                  title={`${formatTokensExact(usage.totals.cacheReadTokens)} tokens`}
                >
                  <div className="text-[10.5px] text-[var(--text-muted)]">Cache read</div>
                  <div className="mt-1 font-display text-[19px] font-bold text-[var(--accent-success)]">
                    {formatTokens(usage.totals.cacheReadTokens)}
                  </div>
                </div>
              </div>
            </section>
          )}

          {/* 3. Per-Bot Breakdown */}
          {usage && (
            <section>
              <div className="mb-2.5 text-[12px] font-medium text-[var(--text-secondary)]">
                Usage by bot
              </div>
              <div className="overflow-hidden rounded-[18px] border border-[var(--border-hairline)] bg-[var(--bg-panel)]">
                {usage.byBot.map((b, idx) => {
                  const share = Math.round((b.totalTokens / maxBotTokens) * 100);
                  return (
                    <div key={b.botId}>
                      {idx > 0 && <div className="mx-3.5 h-px bg-[var(--border-hairline)]" />}
                      <div className="p-3.5">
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
                              <div className="text-[10.5px] text-[var(--text-muted)]">
                                {b.model || 'Default model'}
                              </div>
                            </div>
                          </div>

                          <div
                            className="text-right"
                            title={`${formatTokensExact(b.totalTokens)} tokens`}
                          >
                            <div className="text-[13px] font-semibold text-[var(--text-primary)]">
                              {formatTokens(b.totalTokens)} tokens
                            </div>
                            <div className="text-[10.5px] text-[var(--text-muted)]">
                              {b.runs} run{b.runs === 1 ? '' : 's'} · in {formatTokens(b.inputTokens)} / out{' '}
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
