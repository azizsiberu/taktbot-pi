import { useState } from 'react';
import { motion } from 'motion/react';
import { Check, Sparkles, Trash2, X } from 'lucide-react';
import {
  EDITORIAL_BOT_COLORS,
  type PiModelOption,
  type Bot,
  type CreateBotInput,
  type PermissionMode,
  type UpdateBotInput,
} from '@takt/shared';
import { BotAvatar } from './BotAvatar';

interface BotModalProps {
  bot?: Bot | null;
  agentRuntime?: 'pi';
  models?: PiModelOption[];
  piModels: PiModelOption[];
  onOpenProviders: () => void;
  onClose: () => void;
  onCreate: (input: CreateBotInput) => Promise<void>;
  onUpdate: (botId: string, input: UpdateBotInput) => Promise<void>;
  onDelete?: (botId: string) => Promise<void>;
}

const BOT_TEMPLATES = [
  {
    id: 'coder',
    name: 'Coder',
    handle: '@coder',
    tagline: 'Writes, reviews, and refactors code',
    color: '#5B8DEF',
    rules:
      'You are a pragmatic software engineer. Write clean, tested code and explain trade-offs briefly.',
  },
  {
    id: 'writer',
    name: 'Writer',
    handle: '@writer',
    tagline: 'Drafts clear docs, posts, and copy',
    color: '#D4A359',
    rules:
      'You are a concise writer. Match the requested tone and keep copy clear and structured.',
  },
  {
    id: 'research',
    name: 'Researcher',
    handle: '@research',
    tagline: 'Finds answers and summarizes sources',
    color: '#6CA0A8',
    rules:
      'You are a careful researcher. Verify facts, cite sources, and summarize clearly.',
  },
  {
    id: 'ops',
    name: 'Ops',
    handle: '@ops',
    tagline: 'Handles servers, Docker, and deployments',
    color: '#5FA777',
    rules:
      'You are a reliable ops engineer. Prefer safe, reversible steps and explain commands before running them.',
  },
];

const PERMISSION_OPTIONS: Array<{ value: PermissionMode; label: string }> = [
  { value: 'read-only', label: 'Read only' },
  { value: 'workspace', label: 'Workspace' },
  { value: 'sandbox', label: 'Sandbox' },
  { value: 'full', label: 'Full access' },
];

function deriveHandle(name: string): string {
  const slug = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 24);
  return slug ? `@${slug}` : '@';
}

export function BotModal({ bot, piModels, onOpenProviders, onClose, onCreate, onUpdate, onDelete }: BotModalProps) {
  const isEdit = Boolean(bot);

  const [handle, setHandle] = useState(bot?.handle ?? '@');
  const [handleTouched, setHandleTouched] = useState(isEdit);
  const [name, setName] = useState(bot?.name ?? '');
  const [tagline, setTagline] = useState(bot?.tagline ?? '');
  const [color, setColor] = useState(bot?.color ?? EDITORIAL_BOT_COLORS[0].hex);

  const [piModel, setPiModel] = useState(bot?.providerId && bot.modelId ? `${bot.providerId}/${bot.modelId}` : '');
  const [modelTouched, setModelTouched] = useState(false);
  const legacyModelNeedsReselect = Boolean(bot?.model && !(bot.providerId && bot.modelId));
  const [permissionMode, setPermissionMode] = useState<PermissionMode>(
    bot?.permissionMode ?? 'workspace'
  );
  const [systemRules, setSystemRules] = useState(bot?.systemRules ?? '');
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const applyTemplate = (template: (typeof BOT_TEMPLATES)[number]) => {
    setName(template.name);
    setHandle(template.handle);
    setHandleTouched(true);
    setTagline(template.tagline);
    setColor(template.color);
    setSystemRules(template.rules);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    if (!name.trim() || (!isEdit && handle.replace(/^@+/, '').trim().length === 0)) {
      setError('Handle and name are required.');
      return;
    }

    setSaving(true);
    try {
      const separator = piModel.indexOf('/');
      const selectedProviderId = separator > 0 ? piModel.slice(0, separator) : null;
      const selectedModelId = separator > 0 ? piModel.slice(separator + 1) : null;
      if (bot) {
        const update: UpdateBotInput = {
          name: name.trim(),
          tagline: tagline.trim(),
          color,
          permissionMode,
          systemRules: systemRules.trim(),
        };
        if (modelTouched) {
          update.model = piModel.trim() || null;
          update.providerId = selectedProviderId;
          update.modelId = selectedModelId;
        }
        await onUpdate(bot.id, update);
      } else {
        await onCreate({
          handle: handle.trim(),
          name: name.trim(),
          tagline: tagline.trim(),
          color,
          model: piModel.trim() || null,
          providerId: selectedProviderId,
          modelId: selectedModelId,
          agentName: null,
          permissionMode,
          systemRules: systemRules.trim(),
        });
      }
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save bot');
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async () => {
    if (!bot || !onDelete || saving) return;
    setSaving(true);
    try {
      await onDelete(bot.id);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to delete bot');
    } finally {
      setSaving(false);
    }
  };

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
        className="max-h-[92dvh] w-full max-w-[520px] overflow-y-auto rounded-[24px] border border-[var(--border-hairline)] bg-[var(--bg-panel)] shadow-2xl"
      >
        <div className="flex items-center justify-between px-5 pt-4 pb-2">
          <h2 className="font-display text-[17px] font-bold text-[var(--text-primary)]">
            {isEdit ? `Edit ${bot?.name || 'bot'}` : 'Create bot'}
          </h2>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close"
            className="flex h-8 w-8 items-center justify-center rounded-full text-[var(--text-muted)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
          >
            <X className="h-4 w-4" strokeWidth={1.7} />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="space-y-4 px-5 pb-5">
          {/* Avatar preview */}
          <div className="flex flex-col items-center gap-2 pt-1">
            <BotAvatar id={bot?.id ?? 'new-bot'} name={name || 'Bot'} color={color} size={72} />
            <div className="w-full">
              <input
                type="text"
                value={name}
                onChange={(e) => {
                  const next = e.target.value;
                  setName(next);
                  if (!isEdit && !handleTouched) setHandle(deriveHandle(next));
                }}
                placeholder="Name your bot"
                aria-label="Bot name"
                className="w-full rounded-[16px] border border-transparent bg-transparent px-3 py-2 text-center font-display text-[17px] font-semibold text-[var(--text-primary)] placeholder-[var(--text-muted)] focus:border-[var(--border-hairline)] focus:bg-[var(--bg-input)] focus:outline-none"
              />
              <input
                type="text"
                value={handle}
                disabled={isEdit}
                onChange={(e) => {
                  setHandleTouched(true);
                  setHandle(e.target.value);
                }}
                placeholder="@handle"
                aria-label="Bot handle"
                className="mt-1 w-full rounded-[12px] border border-transparent bg-transparent px-3 py-1 text-center font-mono-tabular text-[12px] text-[var(--text-secondary)] placeholder-[var(--text-muted)] focus:border-[var(--border-hairline)] focus:bg-[var(--bg-input)] focus:outline-none disabled:opacity-60"
              />
            </div>
          </div>

          {/* Color palette */}
          <div>
            <div className="mb-2 text-center text-[11.5px] font-medium text-[var(--text-muted)]">
              Pick a color
            </div>
            <div className="flex flex-wrap items-center justify-center gap-2">
              {EDITORIAL_BOT_COLORS.map((swatch) => {
                const selected = color === swatch.hex;
                return (
                  <button
                    key={swatch.hex}
                    type="button"
                    title={swatch.name}
                    onClick={() => setColor(swatch.hex)}
                    className={`flex h-8 w-8 items-center justify-center rounded-full transition-transform ${
                      selected ? 'scale-110 ring-2 ring-[var(--text-primary)] ring-offset-2 ring-offset-[var(--bg-panel)]' : 'hover:scale-105'
                    }`}
                    style={{ backgroundColor: swatch.hex }}
                  >
                    {selected && <Check className="h-3.5 w-3.5 text-white" strokeWidth={2.4} />}
                  </button>
                );
              })}
            </div>
          </div>

          {/* Templates */}
          {!isEdit && (
            <div>
              <div className="mb-1.5 flex items-center gap-1.5 text-[11.5px] font-medium text-[var(--text-muted)]">
                <Sparkles className="h-3 w-3" strokeWidth={1.8} />
                <span>Start from a template</span>
              </div>
              <div className="grid grid-cols-2 gap-2">
                {BOT_TEMPLATES.map((template) => (
                  <button
                    key={template.id}
                    type="button"
                    onClick={() => applyTemplate(template)}
                    className="rounded-[14px] border border-[var(--border-hairline)] bg-[var(--bg-elevated)] px-3 py-2.5 text-left transition-colors hover:border-[var(--border-strong)] hover:bg-[var(--bg-hover)]"
                  >
                    <span className="block text-[12.5px] font-semibold text-[var(--text-primary)]">
                      {template.name}
                    </span>
                    <span className="mt-0.5 block truncate text-[11px] text-[var(--text-secondary)]">
                      {template.tagline}
                    </span>
                  </button>
                ))}
              </div>
            </div>
          )}

          {/* Model & access */}
          <div className="overflow-hidden rounded-[18px] border border-[var(--border-hairline)] bg-[var(--bg-panel)]">
            <div className="space-y-3 p-3.5">
              <div>
                <label className="mb-1.5 block text-[12px] font-medium text-[var(--text-secondary)]">
                  Model
                </label>
                <select
                  value={piModel}
                  onChange={(e) => {
                    setPiModel(e.target.value);
                    setModelTouched(true);
                  }}
                  className="w-full rounded-[12px] border border-[var(--border-hairline)] bg-[var(--bg-elevated)] px-3 py-2 text-[12.5px] text-[var(--text-primary)] focus:border-[var(--accent-primary)] focus:outline-none"
                >
                  <option value="">Select a connected provider model</option>
                  {piModels.map((m) => (
                    <option key={`${m.providerId}/${m.id}`} value={`${m.providerId}/${m.id}`}>
                      {m.providerName ?? m.providerId} - {m.name}
                    </option>
                  ))}
                  {piModel &&
                    !piModels.some((m) => `${m.providerId}/${m.id}` === piModel) && (
                      <option value={piModel}>{piModel} (reselect provider/model)</option>
                    )}
                </select>
                {legacyModelNeedsReselect && !modelTouched && (
                  <p role="status" className="mt-1.5 text-[11px] text-[var(--accent-warn)]">
                    This bot has a legacy model selection. Choose a provider model to use it with Pi; saving other settings will keep the legacy value.
                  </p>
                )}
                <button
                  type="button"
                  onClick={onOpenProviders}
                  className="mt-1.5 text-[11.5px] text-[var(--accent-primary)] hover:underline"
                >
                  Connect or manage model providers
                </button>
              </div>
              <div>
                <label className="mb-1.5 block text-[12px] font-medium text-[var(--text-secondary)]">
                  Permissions
                </label>
                <select
                  value={permissionMode}
                  onChange={(e) => setPermissionMode(e.target.value as PermissionMode)}
                  className="w-full rounded-[12px] border border-[var(--border-hairline)] bg-[var(--bg-elevated)] px-3 py-2 text-[12.5px] text-[var(--text-primary)] focus:border-[var(--accent-primary)] focus:outline-none"
                >
                  {PERMISSION_OPTIONS.map((opt) => (
                    <option key={opt.value} value={opt.value}>
                      {opt.label}
                    </option>
                  ))}
                </select>
              </div>
            </div>
          </div>

          {/* About & instructions */}
          <div className="space-y-3 overflow-hidden rounded-[18px] border border-[var(--border-hairline)] bg-[var(--bg-panel)] p-3.5">
            <div>
              <label className="mb-1.5 block text-[12px] font-medium text-[var(--text-secondary)]">
                Tagline
              </label>
              <input
                type="text"
                value={tagline}
                onChange={(e) => setTagline(e.target.value)}
                placeholder="What this bot helps with"
                className="w-full rounded-[12px] border border-[var(--border-hairline)] bg-[var(--bg-elevated)] px-3 py-2 text-[12.5px] text-[var(--text-primary)] placeholder-[var(--text-muted)] focus:border-[var(--accent-primary)] focus:outline-none"
              />
            </div>
            <div>
              <label className="mb-1.5 block text-[12px] font-medium text-[var(--text-secondary)]">
                Instructions
              </label>
              <textarea
                rows={3}
                value={systemRules}
                onChange={(e) => setSystemRules(e.target.value)}
                placeholder="Define tone, constraints, and domain expertise for this bot..."
                className="w-full resize-none rounded-[12px] border border-[var(--border-hairline)] bg-[var(--bg-elevated)] px-3 py-2 text-[12.5px] leading-[1.5] text-[var(--text-primary)] placeholder-[var(--text-muted)] focus:border-[var(--accent-primary)] focus:outline-none"
              />
            </div>
          </div>

          {error && (
            <div className="rounded-[12px] border border-[var(--accent-danger)]/35 bg-[var(--accent-danger-soft)] px-3 py-2 text-[12px] text-[var(--accent-danger)]">
              {error}
            </div>
          )}

          <button
            type="submit"
            disabled={saving}
            className="w-full rounded-full bg-[var(--accent-primary)] py-3 text-[13.5px] font-semibold text-white transition-colors hover:bg-[var(--accent-primary-hover)] disabled:opacity-50"
          >
            {saving ? 'Saving…' : isEdit ? 'Save changes' : 'Create'}
          </button>

          <div className="flex items-center justify-between">
            <button
              type="button"
              onClick={onClose}
              className="rounded-full px-3 py-1.5 text-[12.5px] font-medium text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
            >
              Cancel
            </button>
            {isEdit && onDelete ? (
              <button
                type="button"
                onClick={handleDelete}
                disabled={saving}
                className="inline-flex items-center gap-1.5 rounded-full px-3 py-1.5 text-[12px] font-medium text-[var(--accent-danger)] transition-colors hover:bg-[var(--accent-danger-soft)] disabled:opacity-50"
              >
                <Trash2 className="h-3.5 w-3.5" strokeWidth={1.6} />
                <span>Delete bot</span>
              </button>
            ) : (
              <span />
            )}
          </div>
        </form>
      </motion.div>
    </div>
  );
}
