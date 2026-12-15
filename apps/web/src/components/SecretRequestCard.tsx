import { useState } from 'react';
import { motion } from 'motion/react';
import { Check, Eye, EyeOff, KeyRound, Lock, X } from 'lucide-react';
import type { Bot, SecretRequest, SecretScope } from '@takt/shared';

interface SecretRequestCardProps {
  request: SecretRequest;
  bot?: Bot;
  onSubmit: (requestId: string, value: string, scope: SecretScope) => Promise<void>;
  onSkip: (requestId: string) => Promise<void>;
}

export function SecretRequestCard({
  request,
  bot,
  onSubmit,
  onSkip,
}: SecretRequestCardProps) {
  const [value, setValue] = useState('');
  const [showValue, setShowValue] = useState(false);
  const [scope, setScope] = useState<SecretScope>(request.scope);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (request.status === 'saved') {
    const hintText = request.hint
      ? request.hint === '••••'
        ? '••••'
        : `••••${request.hint}`
      : null;
    return (
      <motion.div
        initial={{ opacity: 0, y: 4 }}
        animate={{ opacity: 1, y: 0 }}
        className="flex items-center gap-2.5 rounded-[12px] border border-[var(--accent-success)]/30 bg-[var(--accent-success-soft)] px-3.5 py-2.5 text-[12.5px] text-[var(--text-primary)]"
      >
        <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-[var(--accent-success)]/20 text-[var(--accent-success)]">
          <Check className="h-3 w-3" strokeWidth={2.4} />
        </span>
        <div className="min-w-0 flex-1">
          <span className="font-mono-tabular font-semibold text-[var(--accent-success)]">{request.name}</span>{' '}
          {hintText && <span className="font-mono-tabular text-[var(--text-secondary)]">({hintText})</span>}{' '}
          <span>saved securely to Vault - the bot never sees the value.</span>
        </div>
      </motion.div>
    );
  }

  if (request.status === 'skipped' || request.status === 'expired') {
    return (
      <motion.div
        initial={{ opacity: 0, y: 4 }}
        animate={{ opacity: 1, y: 0 }}
        className="flex items-center gap-2.5 rounded-[12px] border border-[var(--border-hairline)] bg-[var(--bg-panel)] px-3.5 py-2.5 text-[12.5px] text-[var(--text-secondary)]"
      >
        <X className="h-3.5 w-3.5 shrink-0 text-[var(--text-muted)]" strokeWidth={1.8} />
        <span>
          <span className="font-mono-tabular font-medium text-[var(--text-primary)]">{request.name}</span>{' '}
          {request.status === 'expired' ? 'expired.' : 'skipped.'}
        </span>
      </motion.div>
    );
  }

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!value.trim() || busy) return;
    setError(null);
    setBusy(true);
    try {
      await onSubmit(request.id, value, scope);
      setValue('');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save secret');
    } finally {
      setBusy(false);
    }
  };

  const handleSkip = async () => {
    if (busy) return;
    setError(null);
    setBusy(true);
    try {
      await onSkip(request.id);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to cancel request');
    } finally {
      setBusy(false);
    }
  };

  return (
    <motion.div
      initial={{ opacity: 0, y: 6, scale: 0.99 }}
      animate={{ opacity: 1, y: 0, scale: 1 }}
      transition={{ type: 'spring', stiffness: 420, damping: 32 }}
      className="rounded-[14px] border border-[var(--accent-primary-border)] bg-[var(--bg-panel)] p-4"
      style={{ boxShadow: 'var(--shadow-card)' }}
    >
      <div className="flex items-start justify-between gap-3">
        <div className="flex min-w-0 items-center gap-2">
          <KeyRound className="h-4 w-4 shrink-0 text-[var(--accent-primary)]" strokeWidth={1.9} />
          <span className="truncate font-mono-tabular text-[13px] font-bold text-[var(--text-primary)]">
            {request.name}
          </span>
          <span className="rounded-full bg-[var(--accent-primary-soft)] px-2 py-0.5 text-[10.5px] font-medium text-[var(--accent-primary)]">
            {scope === 'all' ? 'Global Scope' : 'Bot Scope'}
          </span>
        </div>
        <span className="shrink-0 text-[11px] font-medium text-[var(--text-muted)]">
          Approval needed
        </span>
      </div>

      <p className="mt-1.5 text-[12.5px] leading-[1.5] text-[var(--text-secondary)]">
        {request.description ||
          `${bot ? `${bot.name} (${bot.handle})` : 'Bot'} requested ${request.title}. Stored encrypted in takt-vault - bots never read raw values.`}
      </p>

      <form onSubmit={(e) => void handleSubmit(e)} className="mt-3 space-y-2.5">
        <div className="relative">
          <input
            type={showValue ? 'text' : 'password'}
            value={value}
            onChange={(e) => setValue(e.target.value)}
            placeholder={request.placeholder || `Enter value for ${request.name}…`}
            autoComplete="off"
            spellCheck={false}
            autoFocus
            disabled={busy}
            className="w-full rounded-[10px] border border-[var(--border-strong)] bg-[var(--bg-input)] px-3 py-2.5 pr-10 font-mono-tabular text-[13px] text-[var(--text-primary)] placeholder-[var(--text-muted)] transition-colors focus:border-[var(--accent-primary)] focus:outline-none disabled:opacity-50"
          />
          <button
            type="button"
            onClick={() => setShowValue((v) => !v)}
            title={showValue ? 'Hide' : 'Show'}
            aria-label={showValue ? 'Hide value' : 'Show value'}
            className="absolute top-1/2 right-2.5 -translate-y-1/2 rounded p-1 text-[var(--text-muted)] transition-colors hover:text-[var(--text-primary)]"
          >
            {showValue ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
          </button>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2 pt-0.5">
          <div className="flex items-center gap-2">
            <button
              type="submit"
              disabled={busy || !value.trim()}
              className="whitespace-nowrap rounded-full bg-[var(--accent-primary)] px-4 py-1.5 text-[12.5px] font-semibold text-white transition-colors hover:bg-[var(--accent-primary-hover)] disabled:opacity-40"
            >
              {busy ? 'Saving…' : 'Save to Vault'}
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={() => void handleSkip()}
              className="rounded-full border border-[var(--border-hairline)] bg-[var(--bg-elevated)] px-3.5 py-1.5 text-[12.5px] font-medium text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:opacity-40"
            >
              Skip
            </button>
          </div>

          <div className="flex items-center gap-2">
            {request.botId && (
              <div className="flex items-center gap-0.5 rounded-full border border-[var(--border-hairline)] bg-[var(--bg-elevated)] p-0.5 text-[11px]">
                <button
                  type="button"
                  onClick={() => setScope('bots')}
                  className={`rounded-full px-2 py-0.5 transition-colors ${
                    scope === 'bots'
                      ? 'bg-[var(--bg-panel)] font-medium text-[var(--text-primary)]'
                      : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                  }`}
                >
                  {bot?.handle ?? 'This bot'}
                </button>
                <button
                  type="button"
                  onClick={() => setScope('all')}
                  className={`rounded-full px-2 py-0.5 transition-colors ${
                    scope === 'all'
                      ? 'bg-[var(--bg-panel)] font-medium text-[var(--text-primary)]'
                      : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                  }`}
                >
                  All bots
                </button>
              </div>
            )}
            <span className="hidden items-center gap-1 text-[11px] text-[var(--text-muted)] sm:inline-flex">
              <Lock className="h-3 w-3 text-[var(--accent-success)]" strokeWidth={1.8} />
              <span>Encrypted</span>
            </span>
          </div>
        </div>

        {error && <p className="text-[12px] text-[var(--accent-danger)]">{error}</p>}
      </form>
    </motion.div>
  );
}
