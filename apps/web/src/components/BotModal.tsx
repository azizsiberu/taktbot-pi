import { useState } from 'react';
import { motion } from 'motion/react';
import { Trash2, X } from 'lucide-react';
import {
  EDITORIAL_BOT_COLORS,
  type AgyModelOption,
  type PiModelOption,
  type Bot,
  type CreateBotInput,
  type PermissionMode,
  type UpdateBotInput,
} from '@takt/shared';

interface BotModalProps {
  bot?: Bot | null;
  agentRuntime: 'agy' | 'pi';
  models: AgyModelOption[];
  piModels: PiModelOption[];
  onOpenProviders: () => void;
  onClose: () => void;
  onCreate: (input: CreateBotInput) => Promise<void>;
  onUpdate: (botId: string, input: UpdateBotInput) => Promise<void>;
  onDelete?: (botId: string) => Promise<void>;
}

export function BotModal({ bot, agentRuntime, models, piModels, onOpenProviders, onClose, onCreate, onUpdate, onDelete }: BotModalProps) {
  const isEdit = Boolean(bot);

  const [handle, setHandle] = useState(bot?.handle ?? '@');
  const [name, setName] = useState(bot?.name ?? '');
  const [tagline, setTagline] = useState(bot?.tagline ?? '');
  const [color, setColor] = useState(bot?.color ?? EDITORIAL_BOT_COLORS[0].hex);

  const [piModel, setPiModel] = useState(bot?.providerId && bot.modelId ? `${bot.providerId}/${bot.modelId}` : '');
  const [agyModel, setAgyModel] = useState(bot?.providerId ? '' : bot?.model ?? '');
  const [modelTouched, setModelTouched] = useState(false);
  const [agyModelTouched, setAgyModelTouched] = useState(false);
  const legacyModelNeedsReselect = Boolean(bot?.model && !(bot.providerId && bot.modelId));
  const [agentName, setAgentName] = useState(bot?.agentName ?? '');
  const [permissionMode, setPermissionMode] = useState<PermissionMode>(
    bot?.permissionMode ?? 'workspace'
  );
  const [systemRules, setSystemRules] = useState(bot?.systemRules ?? '');
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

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
          agentName: agentName.trim() || null,
          permissionMode,
          systemRules: systemRules.trim(),
        };
        if (agentRuntime === 'pi' && modelTouched) {
          update.model = piModel.trim() || null;
          update.providerId = selectedProviderId;
          update.modelId = selectedModelId;
        } else if (agentRuntime === 'agy' && agyModelTouched) {
          update.model = agyModel.trim() || null;
          update.providerId = null;
          update.modelId = null;
        }
        await onUpdate(bot.id, update);
      } else {
        await onCreate({
          handle: handle.trim(),
          name: name.trim(),
          tagline: tagline.trim(),
          color,
          model: agentRuntime === 'pi' ? piModel.trim() || null : agyModel.trim() || null,
          providerId: agentRuntime === 'pi' ? selectedProviderId : null,
          modelId: agentRuntime === 'pi' ? selectedModelId : null,
          agentName: agentName.trim() || null,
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
        className="max-h-[90dvh] w-full max-w-[520px] overflow-y-auto rounded-[10px] border border-[var(--border-hairline)] bg-[var(--bg-panel)] shadow-2xl"
      >
        <div className="flex items-center justify-between border-b border-[var(--border-hairline)] px-5 py-3.5">
          <div>
            <h2 className="font-display text-[16px] font-semibold text-[var(--text-primary)]">
              {isEdit ? `Edit ${bot?.handle}` : 'New Bot Workspace'}
            </h2>
            <p className="mt-0.5 text-[12px] text-[var(--text-muted)]">
              {isEdit
                ? 'Updates persona rules in .agents/rules/persona.md and CLI flags.'
                : 'Auto-scaffolds an isolated bot directory under bots/<handle>.'}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded p-1 text-[var(--text-muted)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
          >
            <X className="h-4 w-4" strokeWidth={1.5} />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="space-y-4 p-5">
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="mb-1 block font-mono-tabular text-[11px] uppercase tracking-[0.06em] text-[var(--text-muted)]">
                Handle
              </label>
              <input
                type="text"
                value={handle}
                disabled={isEdit}
                onChange={(e) => setHandle(e.target.value)}
                placeholder="@architect"
                className="w-full rounded-[6px] border border-[var(--border-hairline)] bg-[var(--bg-input)] px-3 py-2 font-mono-tabular text-[13px] text-[var(--text-primary)] placeholder-[#4E4E4E] focus:border-[var(--border-strong)] focus:outline-none disabled:opacity-50"
              />
            </div>
            <div>
              <label className="mb-1 block font-mono-tabular text-[11px] uppercase tracking-[0.06em] text-[var(--text-muted)]">
                Display Name
              </label>
              <input
                type="text"
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="Architect"
                className="w-full rounded-[6px] border border-[var(--border-hairline)] bg-[var(--bg-input)] px-3 py-2 text-[13px] text-[var(--text-primary)] placeholder-[#4E4E4E] focus:border-[var(--border-strong)] focus:outline-none"
              />
            </div>
          </div>

          <div>
            <label className="mb-1 block font-mono-tabular text-[11px] uppercase tracking-[0.06em] text-[var(--text-muted)]">
              Tagline
            </label>
            <input
              type="text"
              value={tagline}
              onChange={(e) => setTagline(e.target.value)}
              placeholder="Systems design, schemas, and API boundaries"
              className="w-full rounded-[6px] border border-[var(--border-hairline)] bg-[var(--bg-input)] px-3 py-2 text-[13px] text-[var(--text-primary)] placeholder-[#4E4E4E] focus:border-[var(--border-strong)] focus:outline-none"
            />
          </div>

          <div>
            <label className="mb-1.5 block font-mono-tabular text-[11px] uppercase tracking-[0.06em] text-[var(--text-muted)]">
              Identity Dot
            </label>
            <div className="flex items-center gap-2">
              {EDITORIAL_BOT_COLORS.map((swatch) => (
                <button
                  key={swatch.hex}
                  type="button"
                  title={swatch.name}
                  onClick={() => setColor(swatch.hex)}
                  className={`flex h-7 w-7 items-center justify-center rounded-[5px] border transition-colors ${
                    color === swatch.hex
                      ? 'border-[#F4F4F4] bg-[var(--bg-hover)]'
                      : 'border-[var(--border-hairline)] bg-[var(--bg-elevated)] hover:border-[var(--border-strong)]'
                  }`}
                >
                  <span
                    className="h-3 w-3 rounded-full"
                    style={{ backgroundColor: swatch.hex }}
                  />
                </button>
              ))}
            </div>
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="mb-1 block font-mono-tabular text-[11px] uppercase tracking-[0.06em] text-[var(--text-muted)]">
                Model
              </label>
              {agentRuntime === 'pi' ? (
                <>
                  <select
                    value={piModel}
                    onChange={(e) => { setPiModel(e.target.value); setModelTouched(true); }}
                    className="w-full rounded-[6px] border border-[var(--border-hairline)] bg-[var(--bg-input)] px-3 py-2 font-mono-tabular text-[12.5px] text-[var(--text-primary)] focus:border-[var(--border-strong)] focus:outline-none"
                  >
                    <option value="">Select a connected provider model</option>
                    {piModels.map((m) => (
                      <option key={`${m.providerId}/${m.id}`} value={`${m.providerId}/${m.id}`}>
                        {m.providerId} — {m.name}
                      </option>
                    ))}
                    {piModel && !piModels.some((m) => `${m.providerId}/${m.id}` === piModel) && <option value={piModel}>{piModel} (reselect provider/model)</option>}
                  </select>
                  {legacyModelNeedsReselect && !modelTouched && (
                    <p role="status" className="mt-1.5 text-[11px] text-amber-300">
                      This bot has a legacy model selection. Choose a provider model to use Pi; saving other settings will keep the legacy value.
                    </p>
                  )}
                  <button type="button" onClick={onOpenProviders} className="mt-1.5 text-[11px] text-[#7CC8FF] hover:underline">
                    Connect or manage model providers
                  </button>
                </>
              ) : (
                <select
                  value={agyModel}
                  onChange={(event) => { setAgyModel(event.target.value); setAgyModelTouched(true); }}
                  className="w-full rounded-[6px] border border-[var(--border-hairline)] bg-[var(--bg-input)] px-3 py-2 font-mono-tabular text-[12.5px] text-[var(--text-primary)] focus:border-[var(--border-strong)] focus:outline-none"
                >
                  <option value="">Default (CLI setting)</option>
                  {models.map((model) => <option key={model.id} value={model.id}>{model.label}</option>)}
                  {agyModel && !models.some((model) => model.id === agyModel) && <option value={agyModel}>{agyModel}</option>}
                </select>
              )}
            </div>
            <div>
              <label className="mb-1 block font-mono-tabular text-[11px] uppercase tracking-[0.06em] text-[var(--text-muted)]">
                Permission Policy
              </label>
              <select
                value={permissionMode}
                onChange={(e) => setPermissionMode(e.target.value as PermissionMode)}
                className="w-full rounded-[6px] border border-[var(--border-hairline)] bg-[var(--bg-input)] px-3 py-2 font-mono-tabular text-[12.5px] text-[var(--text-primary)] focus:border-[var(--border-strong)] focus:outline-none"
              >
                <option value="read-only">read-only</option>
                <option value="workspace">workspace</option>
                <option value="sandbox">sandbox</option>
                <option value="full">full</option>
              </select>
            </div>
          </div>

          {agentRuntime === 'agy' && (
            <div>
              <label className="mb-1 block font-mono-tabular text-[11px] uppercase tracking-[0.06em] text-[var(--text-muted)]">
                Custom agy Agent (Optional)
              </label>
              <input
                type="text"
                value={agentName}
                onChange={(e) => setAgentName(e.target.value)}
                placeholder="Passed as --agent <name>"
                className="w-full rounded-[6px] border border-[var(--border-hairline)] bg-[var(--bg-input)] px-3 py-2 font-mono-tabular text-[12.5px] text-[var(--text-primary)] placeholder-[#4E4E4E] focus:border-[var(--border-strong)] focus:outline-none"
              />
            </div>
          )}

          <div>
            <label className="mb-1 block font-mono-tabular text-[11px] uppercase tracking-[0.06em] text-[var(--text-muted)]">
              Persona Rules (.agents/rules/persona.md)
            </label>
            <textarea
              rows={3}
              value={systemRules}
              onChange={(e) => setSystemRules(e.target.value)}
              placeholder="Define tone, constraints, and domain expertise for this bot…"
              className="w-full resize-none rounded-[6px] border border-[var(--border-hairline)] bg-[var(--bg-input)] px-3 py-2 text-[13px] leading-[1.5] text-[var(--text-primary)] placeholder-[#4E4E4E] focus:border-[var(--border-strong)] focus:outline-none"
            />
          </div>

          {error && (
            <div className="rounded-[6px] border border-[rgba(217,83,79,0.35)] bg-[rgba(217,83,79,0.1)] px-3 py-2 font-mono-tabular text-[12px] text-[#E68A87]">
              {error}
            </div>
          )}

          <div className="flex items-center justify-between pt-2">
            {isEdit && onDelete ? (
              <button
                type="button"
                onClick={handleDelete}
                disabled={saving}
                className="inline-flex items-center gap-1.5 rounded-[6px] border border-[rgba(217,83,79,0.3)] px-3 py-1.5 font-mono-tabular text-[12px] text-[#E68A87] transition-colors hover:bg-[rgba(217,83,79,0.12)]"
              >
                <Trash2 className="h-3.5 w-3.5" strokeWidth={1.5} />
                <span>Delete</span>
              </button>
            ) : (
              <div />
            )}

            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={onClose}
                className="rounded-[6px] border border-[var(--border-hairline)] px-3.5 py-1.5 text-[13px] text-[#A8A8A8] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={saving}
                className="rounded-[6px] bg-[#0099FF] px-4 py-1.5 text-[13px] font-medium text-white transition-colors hover:bg-[#19A3FF] disabled:opacity-50"
              >
                {saving ? 'Saving…' : isEdit ? 'Save Changes' : 'Create Bot'}
              </button>
            </div>
          </div>
        </form>
      </motion.div>
    </div>
  );
}
