import { useEffect, useState } from 'react';
import { motion } from 'motion/react';
import { Check, Eye, EyeOff, KeyRound, Trash2, X } from 'lucide-react';
import type { Bot, BotSecret, SecretScope, UpsertSecretInput } from '@takt/shared';
import { api } from '../lib/api';
import { EmptyState } from './ui/EmptyState';

interface SecretsModalProps {
  bots: Bot[];
  onClose: () => void;
}

type VaultFilter = 'all' | 'shared' | 'bot';

export function SecretsModal({ bots, onClose }: SecretsModalProps) {
  const [secrets, setSecrets] = useState<BotSecret[]>([]);
  const [filter, setFilter] = useState<VaultFilter>('all');
  const [editingId, setEditingId] = useState<string | null>(null);
  const [name, setName] = useState('');
  const [value, setValue] = useState('');
  const [showValue, setShowValue] = useState(false);
  const [scope, setScope] = useState<SecretScope>('all');
  const [botIds, setBotIds] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    void api
      .getSecrets()
      .then((res) => setSecrets(res.secrets))
      .catch((err: unknown) => {
        setError(err instanceof Error ? err.message : 'Failed to load secrets');
      });
  }, []);

  const resetForm = () => {
    setEditingId(null);
    setName('');
    setValue('');
    setShowValue(false);
    setScope('all');
    setBotIds([]);
    setError(null);
  };

  const loadIntoForm = (secret: BotSecret) => {
    setEditingId(secret.id);
    setName(secret.name);
    setValue('');
    setShowValue(false);
    setScope(secret.scope);
    setBotIds(secret.botIds);
    setError(null);
  };

  const toggleBot = (botId: string) => {
    setBotIds((prev) => (prev.includes(botId) ? prev.filter((id) => id !== botId) : [...prev, botId]));
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    const input: UpsertSecretInput = {
      name: name.trim(),
      value: value,
      scope,
      botIds: scope === 'bots' ? botIds : [],
    };
    setBusy(true);
    try {
      if (editingId) {
        const res = await api.updateSecret(editingId, input);
        setSecrets((prev) => prev.map((item) => (item.id === editingId ? res.secret : item)));
      } else {
        const res = await api.createSecret(input);
        setSecrets((prev) => [...prev, res.secret].sort((a, b) => a.name.localeCompare(b.name)));
      }
      resetForm();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save secret');
    } finally {
      setBusy(false);
    }
  };

  const handleDelete = async (id: string) => {
    setBusy(true);
    setError(null);
    try {
      await api.deleteSecret(id);
      setSecrets((prev) => prev.filter((item) => item.id !== id));
      if (editingId === id) resetForm();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to delete secret');
    } finally {
      setBusy(false);
    }
  };

  const scopeLabel = (secret: BotSecret) => {
    if (secret.scope === 'all') return 'All bots';
    const names = secret.botIds
      .map((id) => bots.find((bot) => bot.id === id)?.handle ?? id)
      .join(', ');
    return names || 'Specific bots';
  };

  const filteredSecrets = secrets.filter((secret) => {
    if (filter === 'shared') return secret.scope === 'all';
    if (filter === 'bot') return secret.scope === 'bots';
    return true;
  });

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-[var(--overlay-backdrop)] p-3 sm:p-4"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <motion.div
        initial={{ opacity: 0, scale: 0.97, y: 6 }}
        animate={{ opacity: 1, scale: 1, y: 0 }}
        exit={{ opacity: 0, scale: 0.97, y: 6 }}
        transition={{ type: 'spring', stiffness: 450, damping: 36 }}
        className="flex max-h-[92dvh] w-full max-w-[560px] flex-col overflow-hidden rounded-[24px] border border-[var(--border-hairline)] bg-[var(--bg-panel)] shadow-2xl"
      >
        <div className="flex shrink-0 items-center justify-between gap-3 border-b border-[var(--border-hairline)] px-4 py-3.5 sm:px-5">
          <div className="flex min-w-0 items-center gap-2.5">
            <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-[var(--accent-primary-soft)] text-[var(--accent-primary)]">
              <KeyRound className="h-4 w-4" strokeWidth={1.8} />
            </span>
            <div className="min-w-0">
              <h2 className="font-display text-[16px] font-bold text-[var(--text-primary)]">
                Secret vault
              </h2>
              <p className="mt-0.5 truncate text-[11.5px] text-[var(--text-secondary)]">
                Encrypted keys injected into bot runs
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close"
            className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-[var(--text-muted)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
          >
            <X className="h-4 w-4" strokeWidth={1.7} />
          </button>
        </div>

        <div className="flex-1 space-y-4 overflow-y-auto p-4 pb-safe sm:p-5">
          <div className="flex flex-wrap items-center gap-1 rounded-full border border-[var(--border-hairline)] bg-[var(--bg-elevated)] p-1">
            {(
              [
                { id: 'all', label: `All (${secrets.length})` },
                { id: 'shared', label: 'All bots' },
                { id: 'bot', label: 'Specific bots' },
              ] as const
            ).map((tab) => {
              const active = filter === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setFilter(tab.id)}
                  className={`rounded-full px-3 py-1.5 text-[12px] font-medium transition-colors ${
                    active
                      ? 'bg-[var(--bg-panel)] text-[var(--text-primary)] shadow-xs ring-1 ring-[var(--border-hairline)]'
                      : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                  }`}
                >
                  {tab.label}
                </button>
              );
            })}
          </div>

          {filteredSecrets.length === 0 ? (
            <EmptyState
              icon={<KeyRound className="h-4 w-4" strokeWidth={1.7} />}
              title={secrets.length === 0 ? 'No secrets saved yet' : 'Nothing in this view'}
              description={
                secrets.length === 0
                  ? 'Add an API key or token below. Example: OPENAI_API_KEY'
                  : 'Try another filter to see your saved secrets.'
              }
            />
          ) : (
            <div className="flex flex-col gap-2">
              {filteredSecrets.map((secret) => (
                <div
                  key={secret.id}
                  className="flex items-center gap-2 rounded-[16px] border border-[var(--border-hairline)] bg-[var(--bg-elevated)] p-2 pl-3 transition-colors hover:border-[var(--border-strong)]"
                >
                  <button
                    type="button"
                    onClick={() => loadIntoForm(secret)}
                    className="min-w-0 flex-1 py-1 text-left"
                  >
                    <div className="truncate font-mono-tabular text-[12.5px] text-[var(--text-primary)]">
                      {secret.name}{' '}
                      <span className="text-[var(--text-muted)]">
                        {secret.hint === '••••' ? '••••' : `••••${secret.hint}`}
                      </span>
                    </div>
                    <p className="mt-0.5 truncate text-[11.5px] text-[var(--text-secondary)]">
                      {scopeLabel(secret)}
                    </p>
                  </button>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void handleDelete(secret.id)}
                    title="Delete secret"
                    aria-label={`Delete ${secret.name}`}
                    className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-[var(--text-muted)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--accent-danger)] disabled:opacity-40"
                  >
                    <Trash2 className="h-3.5 w-3.5" strokeWidth={1.6} />
                  </button>
                </div>
              ))}
            </div>
          )}

          <form
            onSubmit={(e) => void handleSubmit(e)}
            className="space-y-3 rounded-[18px] border border-[var(--border-hairline)] bg-[var(--bg-panel)] p-4"
          >
            <div className="flex items-center justify-between">
              <span className="text-[13px] font-semibold text-[var(--text-primary)]">
                {editingId ? 'Edit secret' : 'Add a secret'}
              </span>
              {editingId && (
                <button
                  type="button"
                  onClick={resetForm}
                  className="text-[11.5px] text-[var(--text-muted)] hover:text-[var(--text-secondary)]"
                >
                  Cancel edit
                </button>
              )}
            </div>
            <input
              type="text"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="ENV_VAR_NAME"
              spellCheck={false}
              className="w-full rounded-[12px] border border-[var(--border-hairline)] bg-[var(--bg-elevated)] px-3 py-2 font-mono-tabular text-[12.5px] text-[var(--text-primary)] placeholder-[var(--text-muted)] focus:border-[var(--accent-primary)] focus:outline-none"
            />
            <div className="relative">
              <input
                type={showValue ? 'text' : 'password'}
                value={value}
                onChange={(e) => setValue(e.target.value)}
                placeholder={editingId ? 'Leave blank to keep current value' : 'Secret value'}
                autoComplete="off"
                className="w-full rounded-[12px] border border-[var(--border-hairline)] bg-[var(--bg-elevated)] px-3 py-2 pr-10 font-mono-tabular text-[12.5px] text-[var(--text-primary)] placeholder-[var(--text-muted)] focus:border-[var(--accent-primary)] focus:outline-none"
              />
              <button
                type="button"
                onClick={() => setShowValue((v) => !v)}
                className="absolute top-1/2 right-2 flex h-7 w-7 -translate-y-1/2 items-center justify-center rounded-full text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                title={showValue ? 'Hide' : 'Show'}
              >
                {showValue ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
              </button>
            </div>

            <div className="flex gap-1.5">
              {(['all', 'bots'] as const).map((option) => {
                const active = scope === option;
                return (
                  <button
                    key={option}
                    type="button"
                    onClick={() => setScope(option)}
                    className={`inline-flex items-center gap-1.5 rounded-full border px-3 py-1.5 text-[12px] font-medium transition-colors ${
                      active
                        ? 'border-[var(--accent-primary-border)] bg-[var(--accent-primary-soft)] text-[var(--accent-primary)]'
                        : 'border-[var(--border-hairline)] text-[var(--text-secondary)] hover:border-[var(--border-strong)] hover:text-[var(--text-primary)]'
                    }`}
                  >
                    {active && <Check className="h-3 w-3" strokeWidth={2} />}
                    <span>{option === 'all' ? 'All bots' : 'Specific bots'}</span>
                  </button>
                );
              })}
            </div>

            {scope === 'bots' && (
              <div className="flex flex-wrap gap-1.5">
                {bots.map((bot) => {
                  const selected = botIds.includes(bot.id);
                  return (
                    <button
                      key={bot.id}
                      type="button"
                      onClick={() => toggleBot(bot.id)}
                      className={`rounded-full border px-2.5 py-1 text-[12px] transition-colors ${
                        selected
                          ? 'border-[var(--accent-primary-border)] bg-[var(--accent-primary-soft)] text-[var(--accent-primary)]'
                          : 'border-[var(--border-hairline)] text-[var(--text-secondary)] hover:border-[var(--border-strong)]'
                      }`}
                    >
                      {bot.handle}
                    </button>
                  );
                })}
              </div>
            )}

            {error && (
              <p className="rounded-[10px] border border-[var(--accent-danger)]/30 bg-[var(--accent-danger-soft)] px-3 py-2 text-[12px] text-[var(--accent-danger)]">
                {error}
              </p>
            )}

            <div className="flex justify-end">
              <button
                type="submit"
                disabled={busy || !name.trim() || (!editingId && !value)}
                className="whitespace-nowrap rounded-full bg-[var(--accent-primary)] px-4 py-2 text-[12.5px] font-semibold text-white transition-colors hover:bg-[var(--accent-primary-hover)] disabled:opacity-40"
              >
                {editingId ? 'Save changes' : 'Save secret'}
              </button>
            </div>
          </form>
        </div>
      </motion.div>
    </div>
  );
}
