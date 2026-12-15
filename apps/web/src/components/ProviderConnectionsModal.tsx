import { useEffect, useMemo, useState } from 'react';
import {
  ArrowLeft,
  Check,
  ChevronDown,
  Cloud,
  ExternalLink,
  Eye,
  EyeOff,
  KeyRound,
  LoaderCircle,
  Pencil,
  Plus,
  Search,
  ShieldCheck,
  Trash2,
  Unplug,
  X,
} from 'lucide-react';
import type { PiAuthMethod, PiCustomApiType, PiProviderOption } from '@takt/shared';
import { api } from '../lib/api';
import {
  authMethodButtonLabel,
  getProviderInitials,
  getProviderVisualMeta,
  providerMatchesQuery,
  sortProvidersForDisplay,
} from '../lib/provider-catalog';

interface ProviderConnectionsModalProps {
  onClose: () => void;
  onProvidersChanged?: () => void;
}

interface AuthPromptView {
  type: 'text' | 'secret' | 'manual_code' | 'select';
  message: string;
  placeholder?: string;
  options?: Array<{ id: string; label: string; description?: string }>;
}

interface AuthEventView {
  type: 'info' | 'auth_url' | 'device_code' | 'progress';
  message?: string;
  url?: string;
  instructions?: string;
  links?: Array<{ url: string; label?: string }>;
  userCode?: string;
  verificationUri?: string;
  intervalSeconds?: number;
  expiresInSeconds?: number;
}

const CUSTOM_API_TYPES: Array<{
  value: PiCustomApiType;
  label: string;
  description: string;
  placeholder: string;
}> = [
  {
    value: 'openai-completions',
    label: 'OpenAI-compatible API',
    description: 'Works with most services that offer an OpenAI-compatible API. This is the best choice if you are unsure.',
    placeholder: 'https://api.example.com/v1',
  },
  {
    value: 'openai-responses',
    label: 'OpenAI Responses API',
    description: 'For services that implement OpenAI\'s newer Responses endpoint.',
    placeholder: 'https://api.example.com/v1',
  },
  {
    value: 'anthropic-messages',
    label: 'Anthropic-compatible API',
    description: 'For Claude or gateways that use the Anthropic Messages API.',
    placeholder: 'https://api.anthropic.com',
  },
  {
    value: 'google-generative-ai',
    label: 'Google Gemini API',
    description: 'For native Gemini API endpoints.',
    placeholder: 'https://generativelanguage.googleapis.com/v1beta',
  },
  {
    value: 'mistral-conversations',
    label: 'Mistral API',
    description: 'For Mistral\'s native Conversations API.',
    placeholder: 'https://api.mistral.ai',
  },
];

function endpointDescription(method: PiAuthMethod): string {
  return method.type === 'oauth' ? 'Sign-in' : 'API key';
}

export function ProviderConnectionsModal({ onClose, onProvidersChanged }: ProviderConnectionsModalProps) {
  const [providers, setProviders] = useState<PiProviderOption[]>([]);
  const [loading, setLoading] = useState(true);
  const [working, setWorking] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  const [showAllProviders, setShowAllProviders] = useState(false);
  const [prompt, setPrompt] = useState<{ flowId: string; id: string; details: AuthPromptView } | null>(null);
  const [authEvent, setAuthEvent] = useState<AuthEventView | null>(null);
  const [response, setResponse] = useState('');
  const [loginFlowId, setLoginFlowId] = useState<string | null>(null);
  const [promptBusy, setPromptBusy] = useState(false);
  const [activeProviderName, setActiveProviderName] = useState<string | null>(null);

  const [customFormOpen, setCustomFormOpen] = useState(false);
  const [editingCustomId, setEditingCustomId] = useState<string | null>(null);
  const [customName, setCustomName] = useState('');
  const [customApiType, setCustomApiType] = useState<PiCustomApiType>('openai-completions');
  const [customBaseUrl, setCustomBaseUrl] = useState('');
  const [customApiKey, setCustomApiKey] = useState('');
  const [showCustomApiKey, setShowCustomApiKey] = useState(false);
  const [customModels, setCustomModels] = useState('');
  const [customFormError, setCustomFormError] = useState<string | null>(null);
  const [customSaving, setCustomSaving] = useState(false);

  const selectedCustomType = CUSTOM_API_TYPES.find((option) => option.value === customApiType) ?? CUSTOM_API_TYPES[0]!;
  const flowBusy = working !== null || prompt !== null || loginFlowId !== null;

  const filteredProviders = useMemo(
    () => providers.filter((provider) => providerMatchesQuery(provider, query)),
    [providers, query]
  );

  const groupedProviders = useMemo(() => {
    const sorted = sortProvidersForDisplay(filteredProviders);
    const connected = sorted.filter((provider) => provider.connected);
    const available = sorted.filter((provider) => !provider.connected && provider.authMethods.length > 0);
    const setupNeeded = sorted.filter((provider) => !provider.connected && provider.authMethods.length === 0);
    return { connected, available, setupNeeded };
  }, [filteredProviders]);

  const POPULAR_PROVIDER_LIMIT = 12;
  const isSearching = query.trim().length > 0;
  const visibleAvailable = isSearching || showAllProviders
    ? groupedProviders.available
    : groupedProviders.available.slice(0, POPULAR_PROVIDER_LIMIT);
  const hiddenAvailableCount = groupedProviders.available.length - visibleAvailable.length;

  const refreshProviders = async () => {
    const result = await api.getPiProviders();
    setProviders(result.providers);
  };

  useEffect(() => {
    let mounted = true;
    void api.getPiProviders().then((result) => {
      if (mounted) setProviders(result.providers);
    }).catch((err) => {
      if (mounted) setError(err instanceof Error ? err.message : 'Could not load providers.');
    }).finally(() => {
      if (mounted) setLoading(false);
    });
    return () => { mounted = false; };
  }, []);

  const resetFlowState = () => {
    setLoginFlowId(null);
    setPrompt(null);
    setResponse('');
    setWorking(null);
    setAuthEvent(null);
    setActiveProviderName(null);
  };

  const startLogin = async (provider: PiProviderOption, method: PiAuthMethod) => {
    setError(null);
    setNotice(null);
    setAuthEvent(null);
    setPrompt(null);
    setActiveProviderName(provider.name);
    setWorking(provider.id);
    try {
      const { flowId } = await api.startPiLogin(provider.id, method.type);
      setLoginFlowId(flowId);
      while (true) {
        const next = await api.getPiLoginNext(flowId);
        if (next.done) {
          if (next.error) throw new Error(next.error);
          break;
        }
        if (next.type === 'prompt' && next.id && next.prompt) {
          setPrompt({ flowId, id: next.id, details: next.prompt });
          setResponse('');
          return;
        }
        if (next.type === 'event' && next.event) {
          setAuthEvent(next.event);
          await new Promise((resolve) => window.setTimeout(resolve, 250));
          continue;
        }
        break;
      }
      await refreshProviders();
      onProvidersChanged?.();
      setNotice(`${provider.name} is connected and ready to use.`);
      setAuthEvent(null);
      setLoginFlowId(null);
      setActiveProviderName(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Provider sign-in failed.');
      setAuthEvent(null);
      setLoginFlowId(null);
      setActiveProviderName(null);
    } finally {
      setWorking(null);
    }
  };

  const submitPrompt = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!prompt || !response.trim()) return;
    const flowId = prompt.flowId;
    const providerName = activeProviderName ?? 'Provider';
    setPromptBusy(true);
    setError(null);
    try {
      await api.respondPiLogin(flowId, prompt.id, response);
      setPrompt(null);
      setResponse('');
      while (true) {
        const next = await api.getPiLoginNext(flowId);
        if (next.done) {
          if (next.error) throw new Error(next.error);
          break;
        }
        if (next.type === 'prompt' && next.id && next.prompt) {
          setPrompt({ flowId, id: next.id, details: next.prompt });
          return;
        }
        if (next.type === 'event' && next.event) {
          setAuthEvent(next.event);
          await new Promise((resolve) => window.setTimeout(resolve, 250));
          continue;
        }
        break;
      }
      await refreshProviders();
      onProvidersChanged?.();
      setNotice(`${providerName} is connected and ready to use.`);
      setAuthEvent(null);
      setLoginFlowId(null);
      setActiveProviderName(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not finish connecting this provider.');
      setAuthEvent(null);
      setLoginFlowId(null);
      setPrompt(null);
      setActiveProviderName(null);
    } finally {
      setPromptBusy(false);
    }
  };

  const disconnect = async (provider: PiProviderOption) => {
    if (provider.custom) {
      const confirmed = window.confirm(`Remove "${provider.name}" from Takt? Its saved API key will also be deleted.`);
      if (!confirmed) return;
    }
    setWorking(provider.id);
    setError(null);
    try {
      await api.disconnectPiProvider(provider.id);
      await refreshProviders();
      onProvidersChanged?.();
      setNotice(provider.custom ? `${provider.name} was removed.` : `${provider.name} was disconnected from Takt.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not disconnect provider.');
    } finally {
      setWorking(null);
    }
  };

  const cancelLogin = async () => {
    if (loginFlowId) await api.cancelPiLogin(loginFlowId).catch(() => undefined);
    resetFlowState();
  };

  const openNewCustomEndpoint = () => {
    setEditingCustomId(null);
    setCustomName('');
    setCustomApiType('openai-completions');
    setCustomBaseUrl('');
    setCustomApiKey('');
    setShowCustomApiKey(false);
    setCustomModels('');
    setCustomFormError(null);
    setError(null);
    setNotice(null);
    setCustomFormOpen(true);
  };

  const openEditCustomEndpoint = (provider: PiProviderOption) => {
    setEditingCustomId(provider.id);
    setCustomName(provider.name);
    setCustomApiType(provider.apiType ?? 'openai-completions');
    setCustomBaseUrl(provider.baseUrl ?? '');
    setCustomApiKey('');
    setShowCustomApiKey(false);
    setCustomModels((provider.models ?? []).join('\n'));
    setCustomFormError(null);
    setError(null);
    setNotice(null);
    setCustomFormOpen(true);
  };

  const closeCustomForm = () => {
    if (customSaving) return;
    setCustomFormOpen(false);
    setEditingCustomId(null);
    setCustomFormError(null);
  };

  const submitCustomEndpoint = async (event: React.FormEvent) => {
    event.preventDefault();
    setCustomFormError(null);
    const modelIds = customModels
      .split(/[\n,]+/)
      .map((model) => model.trim())
      .filter(Boolean);
    if (!customName.trim()) {
      setCustomFormError('Give this connection a name.');
      return;
    }
    if (!customBaseUrl.trim()) {
      setCustomFormError('Enter the endpoint URL from your provider.');
      return;
    }
    if (modelIds.length === 0) {
      setCustomFormError('Add at least one model ID.');
      return;
    }
    setCustomSaving(true);
    try {
      const { provider } = await api.savePiCustomEndpoint(
        {
          name: customName.trim(),
          baseUrl: customBaseUrl.trim(),
          apiType: customApiType,
          ...(customApiKey.trim() ? { apiKey: customApiKey.trim() } : {}),
          models: modelIds,
        },
        editingCustomId ?? undefined
      );
      await refreshProviders();
      onProvidersChanged?.();
      setCustomFormOpen(false);
      setEditingCustomId(null);
      setCustomApiKey('');
      setNotice(editingCustomId ? `${provider.name} was updated.` : `${provider.name} is connected and ready to use.`);
      setQuery('');
    } catch (err) {
      setCustomFormError(err instanceof Error ? err.message : 'Could not save this custom endpoint.');
    } finally {
      setCustomSaving(false);
    }
  };

  const renderProviderCard = (provider: PiProviderOption) => {
    const meta = getProviderVisualMeta(provider);
    const workingHere = working === provider.id;
    const sortedMethods = [...provider.authMethods].sort((a, b) => {
      if (a.type === b.type) return 0;
      return a.type === 'oauth' ? -1 : 1;
    });
    const hasOauth = sortedMethods.some((method) => method.type === 'oauth');
    return (
      <article
        key={provider.id}
        className="flex min-h-[138px] flex-col gap-3 rounded-2xl border border-[var(--border-hairline)] bg-[var(--bg-input)] p-3.5 transition-colors hover:border-[var(--border-strong)] hover:bg-[var(--bg-hover)]"
      >
        <div className="flex items-start gap-3">
          <div
            className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border text-[12px] font-semibold tracking-wide"
            style={{
              backgroundColor: `${meta.color}1F`,
              borderColor: `${meta.color}55`,
              color: meta.color,
            }}
            aria-hidden="true"
          >
            {provider.custom ? <Cloud className="h-[18px] w-[18px]" strokeWidth={1.8} /> : getProviderInitials(provider)}
          </div>
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-1.5">
              <h3 className="truncate text-[13.5px] font-semibold text-[var(--text-primary)]">{provider.name}</h3>
              {provider.custom && (
                <span className="rounded-full border border-[#0099FF]/25 bg-[#0099FF]/10 px-1.5 py-0.5 text-[9.5px] font-medium text-[#8FD3FF]">
                  Custom
                </span>
              )}
              {provider.connected && (
                <span className="inline-flex items-center gap-1 rounded-full bg-emerald-500/10 px-2 py-0.5 text-[10px] font-medium text-emerald-300">
                  <span className="h-1.5 w-1.5 rounded-full bg-emerald-400" />
                  Connected
                </span>
              )}
            </div>
            <p className="mt-1 line-clamp-2 text-[11.5px] leading-relaxed text-[var(--text-muted)]">{meta.description}</p>
          </div>
        </div>

        {provider.connected ? (
          <div className="mt-auto flex flex-wrap items-center gap-2">
            {provider.custom && (
              <button
                type="button"
                onClick={() => openEditCustomEndpoint(provider)}
                disabled={working !== null}
                className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--border-hairline)] px-2.5 py-1.5 text-[11.5px] font-medium text-[var(--text-secondary)] transition-colors hover:border-[var(--border-strong)] hover:text-[var(--text-primary)] disabled:opacity-50"
              >
                <Pencil className="h-3.5 w-3.5" strokeWidth={1.7} />
                Edit
              </button>
            )}
            <button
              type="button"
              onClick={() => void disconnect(provider)}
              disabled={working !== null}
              className="ml-auto inline-flex items-center gap-1.5 rounded-lg border border-[var(--border-hairline)] px-2.5 py-1.5 text-[11.5px] font-medium text-[var(--text-secondary)] transition-colors hover:border-red-400/30 hover:text-red-300 disabled:opacity-50"
            >
              {workingHere ? (
                <LoaderCircle className="h-3.5 w-3.5 animate-spin" />
              ) : provider.custom ? (
                <Trash2 className="h-3.5 w-3.5" strokeWidth={1.7} />
              ) : (
                <Unplug className="h-3.5 w-3.5" strokeWidth={1.7} />
              )}
              {provider.custom ? 'Remove' : 'Disconnect'}
            </button>
          </div>
        ) : sortedMethods.length > 0 ? (
          <div className="mt-auto flex flex-wrap gap-1.5">
            {sortedMethods.map((method) => {
              const primary = method.type === 'oauth' || !hasOauth;
              return (
                <button
                  key={method.type}
                  type="button"
                  onClick={() => void startLogin(provider, method)}
                  disabled={flowBusy}
                  title={endpointDescription(method)}
                  className={`inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-[11.5px] font-medium transition-colors disabled:opacity-50 ${
                    primary
                      ? 'bg-[#0099FF] text-white hover:bg-[#168FE0]'
                      : 'border border-[var(--border-hairline)] text-[var(--text-secondary)] hover:border-[var(--border-strong)] hover:text-[var(--text-primary)]'
                  }`}
                >
                  {workingHere ? (
                    <LoaderCircle className="h-3.5 w-3.5 animate-spin" />
                  ) : method.type === 'oauth' ? (
                    <ExternalLink className="h-3.5 w-3.5" strokeWidth={1.8} />
                  ) : (
                    <KeyRound className="h-3.5 w-3.5" strokeWidth={1.8} />
                  )}
                  {authMethodButtonLabel(provider, method)}
                </button>
              );
            })}
          </div>
        ) : (
          <p className="mt-auto pt-1 text-[11px] leading-relaxed text-[var(--text-muted)]">
            Needs cloud credentials or a compatible custom endpoint.
          </p>
        )}
      </article>
    );
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="provider-connections-title"
      className="fixed inset-0 z-[70] flex items-center justify-center bg-[var(--overlay-backdrop)] p-3 sm:p-4"
      onMouseDown={(event) => { if (event.target === event.currentTarget && !customSaving) onClose(); }}
    >
      <div className="flex max-h-[90dvh] w-full max-w-[720px] flex-col overflow-hidden rounded-[18px] border border-[var(--border-hairline)] bg-[var(--bg-panel)] shadow-2xl">
        <header className="flex items-center justify-between gap-3 border-b border-[var(--border-hairline)] px-4 py-4 sm:px-5">
          <div className="flex min-w-0 items-center gap-3">
            {customFormOpen ? (
              <button
                type="button"
                onClick={closeCustomForm}
                disabled={customSaving}
                aria-label="Back to providers"
                className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-elevated)] text-[var(--text-secondary)] transition-colors hover:border-[var(--border-strong)] hover:text-[var(--text-primary)] disabled:opacity-50"
              >
                <ArrowLeft className="h-4 w-4" />
              </button>
            ) : (
              <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border border-[#0099FF]/25 bg-[#0099FF]/10 text-[#0099FF]">
                <Cloud className="h-4 w-4" strokeWidth={1.9} />
              </div>
            )}
            <div className="min-w-0">
              <h2 id="provider-connections-title" className="text-[16px] font-semibold text-[var(--text-primary)]">
                {customFormOpen
                  ? editingCustomId ? 'Edit custom endpoint' : 'Add a custom endpoint'
                  : 'Connect your AI'}
              </h2>
              <p className="mt-0.5 text-[11.5px] leading-snug text-[var(--text-muted)]">
                {customFormOpen
                  ? 'Use your own API URL and key from any supported service.'
                  : 'Pick a provider or connect any compatible endpoint. Your keys stay encrypted here.'}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            disabled={customSaving}
            aria-label="Close"
            className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-[var(--text-muted)] transition-colors hover:bg-white/5 hover:text-[var(--text-primary)] disabled:opacity-50"
          >
            <X className="h-4 w-4" />
          </button>
        </header>

        <div className="min-h-0 flex-1 overflow-y-auto px-4 py-4 sm:px-5">
          {customFormOpen ? (
            <form onSubmit={(event) => void submitCustomEndpoint(event)} className="space-y-4">
              <div className="flex items-start gap-2.5 rounded-xl border border-[#0099FF]/20 bg-[#0099FF]/5 px-3.5 py-3 text-[12px] leading-relaxed text-[var(--text-secondary)]">
                <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0 text-[#7CC8FF]" strokeWidth={1.8} />
                <p>
                  Works with OpenAI-compatible services and other API formats. Your API key is encrypted and never shown again after saving.
                </p>
              </div>

              <div>
                <label htmlFor="custom-endpoint-name" className="mb-1.5 block text-[12.5px] font-medium text-[var(--text-primary)]">
                  Connection name
                </label>
                <input
                  id="custom-endpoint-name"
                  type="text"
                  value={customName}
                  onChange={(event) => setCustomName(event.target.value)}
                  placeholder="e.g. My OpenRouter or Local AI"
                  autoFocus
                  className="h-10 w-full rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-input)] px-3 text-[13px] text-[var(--text-primary)] outline-none transition-colors placeholder:text-[var(--text-muted)] focus:border-[#0099FF] focus:ring-2 focus:ring-[#0099FF]/15"
                />
              </div>

              <div>
                <label htmlFor="custom-endpoint-format" className="mb-1.5 block text-[12.5px] font-medium text-[var(--text-primary)]">
                  API format
                </label>
                <select
                  id="custom-endpoint-format"
                  value={customApiType}
                  onChange={(event) => setCustomApiType(event.target.value as PiCustomApiType)}
                  className="h-10 w-full rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-input)] px-3 text-[13px] text-[var(--text-primary)] outline-none transition-colors focus:border-[#0099FF] focus:ring-2 focus:ring-[#0099FF]/15"
                >
                  {CUSTOM_API_TYPES.map((option) => (
                    <option key={option.value} value={option.value}>{option.label}</option>
                  ))}
                </select>
                <p className="mt-1.5 text-[11px] leading-relaxed text-[var(--text-muted)]">{selectedCustomType.description}</p>
              </div>

              <div>
                <label htmlFor="custom-endpoint-url" className="mb-1.5 block text-[12.5px] font-medium text-[var(--text-primary)]">
                  Endpoint URL
                </label>
                <input
                  id="custom-endpoint-url"
                  type="url"
                  value={customBaseUrl}
                  onChange={(event) => setCustomBaseUrl(event.target.value)}
                  placeholder={selectedCustomType.placeholder}
                  autoComplete="off"
                  spellCheck={false}
                  className="h-10 w-full rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-input)] px-3 font-mono-tabular text-[12.5px] text-[var(--text-primary)] outline-none transition-colors placeholder:text-[var(--text-muted)] focus:border-[#0099FF] focus:ring-2 focus:ring-[#0099FF]/15"
                />
                <p className="mt-1.5 text-[11px] leading-relaxed text-[var(--text-muted)]">
                  Use the base URL from your provider&apos;s documentation.
                </p>
              </div>

              <div>
                <label htmlFor="custom-endpoint-key" className="mb-1.5 block text-[12.5px] font-medium text-[var(--text-primary)]">
                  API key
                </label>
                <div className="relative">
                  <input
                    id="custom-endpoint-key"
                    type={showCustomApiKey ? 'text' : 'password'}
                    value={customApiKey}
                    onChange={(event) => setCustomApiKey(event.target.value)}
                    placeholder={editingCustomId ? 'Leave blank to keep the saved key' : 'Paste your API key'}
                    autoComplete="new-password"
                    spellCheck={false}
                    className="h-10 w-full rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-input)] px-3 pr-10 font-mono-tabular text-[12.5px] text-[var(--text-primary)] outline-none transition-colors placeholder:font-sans placeholder:text-[var(--text-muted)] focus:border-[#0099FF] focus:ring-2 focus:ring-[#0099FF]/15"
                  />
                  <button
                    type="button"
                    onClick={() => setShowCustomApiKey((visible) => !visible)}
                    aria-label={showCustomApiKey ? 'Hide API key' : 'Show API key'}
                    className="absolute right-2 top-1/2 flex h-7 w-7 -translate-y-1/2 items-center justify-center rounded-lg text-[var(--text-muted)] hover:bg-white/5 hover:text-[var(--text-primary)]"
                  >
                    {showCustomApiKey ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                  </button>
                </div>
                <p className="mt-1.5 text-[11px] leading-relaxed text-[var(--text-muted)]">
                  Stored encrypted on this server. Leave blank for local servers that do not need a key.
                  {editingCustomId ? ' Leave blank while editing to keep the current key.' : ''}
                </p>
              </div>

              <div>
                <label htmlFor="custom-endpoint-models" className="mb-1.5 block text-[12.5px] font-medium text-[var(--text-primary)]">
                  Models
                </label>
                <textarea
                  id="custom-endpoint-models"
                  rows={3}
                  value={customModels}
                  onChange={(event) => setCustomModels(event.target.value)}
                  placeholder="gpt-4o-mini, gpt-4.1"
                  spellCheck={false}
                  className="w-full resize-y rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-input)] px-3 py-2.5 font-mono-tabular text-[12.5px] leading-relaxed text-[var(--text-primary)] outline-none transition-colors placeholder:font-sans placeholder:text-[var(--text-muted)] focus:border-[#0099FF] focus:ring-2 focus:ring-[#0099FF]/15"
                />
                <p className="mt-1.5 text-[11px] leading-relaxed text-[var(--text-muted)]">
                  Enter the exact model IDs your provider expects, separated by commas or new lines.
                </p>
              </div>

              {customFormError && (
                <div role="alert" className="rounded-xl border border-red-500/25 bg-red-500/10 px-3.5 py-2.5 text-[12px] leading-relaxed text-red-300">
                  {customFormError}
                </div>
              )}

              <div className="flex flex-col-reverse gap-2 pt-1 sm:flex-row sm:justify-end">
                <button
                  type="button"
                  onClick={closeCustomForm}
                  disabled={customSaving}
                  className="rounded-xl border border-[var(--border-hairline)] px-4 py-2 text-[12.5px] font-medium text-[var(--text-secondary)] transition-colors hover:border-[var(--border-strong)] hover:text-[var(--text-primary)] disabled:opacity-50"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={customSaving || !customName.trim() || !customBaseUrl.trim() || !customModels.trim()}
                  className="inline-flex items-center justify-center gap-2 rounded-xl bg-[#0099FF] px-4 py-2 text-[12.5px] font-semibold text-white transition-colors hover:bg-[#168FE0] disabled:opacity-50"
                >
                  {customSaving && <LoaderCircle className="h-4 w-4 animate-spin" />}
                  {customSaving ? 'Saving…' : editingCustomId ? 'Save changes' : 'Connect endpoint'}
                </button>
              </div>
            </form>
          ) : (
            <>
              {error && (
                <div role="alert" className="mb-3 rounded-xl border border-red-500/25 bg-red-500/10 px-3.5 py-2.5 text-[12px] leading-relaxed text-red-300">
                  {error}
                </div>
              )}
              {notice && (
                <div role="status" className="mb-3 flex items-center gap-2 rounded-xl border border-emerald-500/25 bg-emerald-500/10 px-3.5 py-2.5 text-[12px] text-emerald-300">
                  <Check className="h-4 w-4 shrink-0" />
                  {notice}
                </div>
              )}

              <div className="flex flex-col gap-2 sm:flex-row">
                <div className="relative flex-1">
                  <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[var(--text-muted)]" strokeWidth={1.8} />
                  <input
                    type="search"
                    value={query}
                    onChange={(event) => setQuery(event.target.value)}
                    placeholder="Search providers (OpenAI, Claude, Gemini…)"
                    aria-label="Search providers"
                    className="h-10 w-full rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-input)] pl-9 pr-9 text-[12.5px] text-[var(--text-primary)] outline-none transition-colors placeholder:text-[var(--text-muted)] focus:border-[#0099FF] focus:ring-2 focus:ring-[#0099FF]/15"
                  />
                  {query && (
                    <button
                      type="button"
                      onClick={() => setQuery('')}
                      aria-label="Clear search"
                      className="absolute right-2 top-1/2 flex h-7 w-7 -translate-y-1/2 items-center justify-center rounded-lg text-[var(--text-muted)] hover:bg-white/5 hover:text-[var(--text-primary)]"
                    >
                      <X className="h-3.5 w-3.5" />
                    </button>
                  )}
                </div>
                <button
                  type="button"
                  onClick={openNewCustomEndpoint}
                  disabled={flowBusy}
                  className="inline-flex h-10 items-center justify-center gap-1.5 rounded-xl border border-[#0099FF]/35 bg-[#0099FF]/10 px-3.5 text-[12.5px] font-medium text-[#8FD3FF] transition-colors hover:bg-[#0099FF]/15 hover:text-white disabled:opacity-50"
                >
                  <Plus className="h-4 w-4" strokeWidth={2} />
                  Custom endpoint
                </button>
              </div>

              {loginFlowId && !prompt && (
                <div className="mt-3 flex items-center justify-between gap-3 rounded-xl border border-[#0099FF]/20 bg-[#0099FF]/5 px-3.5 py-2.5">
                  <div className="flex min-w-0 items-center gap-2 text-[12px] text-[var(--text-secondary)]">
                    <LoaderCircle className="h-4 w-4 shrink-0 animate-spin text-[#7CC8FF]" />
                    <span className="truncate">
                      {authEvent?.message ?? (activeProviderName ? `Connecting ${activeProviderName}…` : 'Waiting for sign-in…')}
                    </span>
                  </div>
                  <button
                    type="button"
                    onClick={() => void cancelLogin()}
                    className="shrink-0 rounded-lg px-2 py-1 text-[11.5px] text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                  >
                    Cancel
                  </button>
                </div>
              )}

              {authEvent && (
                <div role="status" className="mt-3 space-y-2 rounded-xl border border-[#0099FF]/20 bg-[#0099FF]/5 px-3.5 py-3 text-[12px] leading-relaxed text-[var(--text-secondary)]">
                  {authEvent.message && <p>{authEvent.message}</p>}
                  {authEvent.instructions && <p>{authEvent.instructions}</p>}
                  {authEvent.type === 'device_code' && (
                    <div className="flex flex-wrap items-center gap-2">
                      <code className="rounded-lg bg-black/30 px-2.5 py-1 font-mono-tabular text-[14px] tracking-wide text-[var(--text-primary)]">{authEvent.userCode}</code>
                      {authEvent.verificationUri && (
                        <a href={authEvent.verificationUri} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 font-medium text-[#7CC8FF] hover:underline">
                          Open sign-in page <ExternalLink className="h-3 w-3" />
                        </a>
                      )}
                    </div>
                  )}
                  {authEvent.type === 'auth_url' && authEvent.url && (
                    <a href={authEvent.url} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 font-medium text-[#7CC8FF] hover:underline">
                      Continue sign-in <ExternalLink className="h-3 w-3" />
                    </a>
                  )}
                  {authEvent.links?.map((link) => (
                    <a key={link.url} href={link.url} target="_blank" rel="noreferrer" className="mr-3 inline-flex items-center gap-1 font-medium text-[#7CC8FF] hover:underline">
                      {link.label ?? 'Open link'} <ExternalLink className="h-3 w-3" />
                    </a>
                  ))}
                </div>
              )}

              {prompt && (
                <form onSubmit={(event) => void submitPrompt(event)} className="mt-3 rounded-xl border border-[#0099FF]/25 bg-[#0099FF]/5 p-3.5">
                  <div className="flex items-start justify-between gap-3">
                    <div>
                      <h3 className="text-[13px] font-semibold text-[var(--text-primary)]">
                        {activeProviderName ? `Finish connecting ${activeProviderName}` : 'Finish connecting'}
                      </h3>
                      <p className="mt-0.5 text-[11.5px] leading-relaxed text-[var(--text-muted)]">
                        {prompt.details.type === 'secret'
                          ? 'Paste your credential below. It is stored encrypted on this server.'
                          : 'Enter the code or value requested by your provider.'}
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={() => void cancelLogin()}
                      disabled={promptBusy}
                      className="shrink-0 rounded-lg px-2 py-1 text-[11.5px] text-[var(--text-muted)] hover:text-[var(--text-primary)] disabled:opacity-50"
                    >
                      Cancel
                    </button>
                  </div>
                  <label htmlFor="provider-login-prompt" className="mt-3 block text-[12px] font-medium text-[var(--text-primary)]">
                    {prompt.details.message}
                  </label>
                  {prompt.details.type === 'select' ? (
                    <select
                      id="provider-login-prompt"
                      value={response}
                      onChange={(event) => setResponse(event.target.value)}
                      className="mt-1.5 h-10 w-full rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-input)] px-3 text-[12.5px] text-[var(--text-primary)] outline-none focus:border-[#0099FF]"
                    >
                      <option value="">Choose an option</option>
                      {prompt.details.options?.map((option) => (
                        <option key={option.id} value={option.id}>
                          {option.label}{option.description ? ` — ${option.description}` : ''}
                        </option>
                      ))}
                    </select>
                  ) : (
                    <input
                      id="provider-login-prompt"
                      autoFocus
                      type={prompt.details.type === 'secret' ? 'password' : 'text'}
                      value={response}
                      onChange={(event) => setResponse(event.target.value)}
                      placeholder={prompt.details.placeholder}
                      autoComplete="off"
                      className="mt-1.5 h-10 w-full rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-input)] px-3 font-mono-tabular text-[12.5px] text-[var(--text-primary)] outline-none focus:border-[#0099FF] focus:ring-2 focus:ring-[#0099FF]/15"
                    />
                  )}
                  <div className="mt-3 flex justify-end">
                    <button
                      type="submit"
                      disabled={!response.trim() || promptBusy}
                      className="inline-flex items-center gap-2 rounded-xl bg-[#0099FF] px-4 py-2 text-[12px] font-semibold text-white transition-colors hover:bg-[#168FE0] disabled:opacity-50"
                    >
                      {promptBusy && <LoaderCircle className="h-3.5 w-3.5 animate-spin" />}
                      {promptBusy ? 'Connecting…' : 'Continue'}
                    </button>
                  </div>
                </form>
              )}

              {loading ? (
                <div className="flex items-center justify-center gap-2 py-12 text-[12px] text-[var(--text-muted)]">
                  <LoaderCircle className="h-4 w-4 animate-spin" />
                  Loading providers…
                </div>
              ) : filteredProviders.length === 0 ? (
                <div className="mt-6 rounded-2xl border border-dashed border-[var(--border-hairline)] px-4 py-8 text-center">
                  <p className="text-[13px] font-medium text-[var(--text-primary)]">No providers match “{query.trim()}”.</p>
                  <p className="mx-auto mt-1 max-w-sm text-[11.5px] leading-relaxed text-[var(--text-muted)]">
                    Try a different name, or connect the service directly with a custom endpoint.
                  </p>
                  <button
                    type="button"
                    onClick={openNewCustomEndpoint}
                    className="mt-3 inline-flex items-center gap-1.5 rounded-xl bg-[#0099FF] px-3.5 py-2 text-[12px] font-medium text-white hover:bg-[#168FE0]"
                  >
                    <Plus className="h-3.5 w-3.5" />
                    Add custom endpoint
                  </button>
                </div>
              ) : (
                <div className="mt-4 space-y-5">
                  {(groupedProviders.connected.length > 0 || !query.trim()) && (
                    <section>
                      <div className="mb-2 flex items-center justify-between">
                        <h3 className="text-[12px] font-semibold text-[var(--text-secondary)]">Your connections</h3>
                        {groupedProviders.connected.length > 0 && (
                          <span className="text-[11px] text-[var(--text-muted)]">{groupedProviders.connected.length} connected</span>
                        )}
                      </div>
                      {groupedProviders.connected.length > 0 ? (
                        <div className="grid gap-2.5 sm:grid-cols-2">
                          {groupedProviders.connected.map(renderProviderCard)}
                        </div>
                      ) : (
                        <div className="rounded-2xl border border-dashed border-[var(--border-hairline)] px-4 py-4 text-center text-[12px] text-[var(--text-muted)]">
                          Nothing connected yet. Pick a provider below to get started.
                        </div>
                      )}
                    </section>
                  )}

                  {visibleAvailable.length > 0 && (
                    <section>
                      <div className="mb-2 flex items-center justify-between">
                        <h3 className="text-[12px] font-semibold text-[var(--text-secondary)]">
                          {isSearching ? 'Matching providers' : 'Choose a provider'}
                        </h3>
                        <span className="text-[11px] text-[var(--text-muted)]">
                          {isSearching || showAllProviders
                            ? `${groupedProviders.available.length} available`
                            : `Showing ${visibleAvailable.length} of ${groupedProviders.available.length}`}
                        </span>
                      </div>
                      <div className="grid gap-2.5 sm:grid-cols-2">
                        {visibleAvailable.map(renderProviderCard)}
                      </div>
                      {hiddenAvailableCount > 0 && (
                        <button
                          type="button"
                          onClick={() => setShowAllProviders(true)}
                          className="mt-3 flex w-full items-center justify-center gap-1.5 rounded-xl border border-[var(--border-hairline)] px-3 py-2 text-[12px] font-medium text-[var(--text-secondary)] transition-colors hover:border-[var(--border-strong)] hover:text-[var(--text-primary)]"
                        >
                          Show all {groupedProviders.available.length} providers
                          <ChevronDown className="h-3.5 w-3.5" />
                        </button>
                      )}
                    </section>
                  )}

                  {groupedProviders.setupNeeded.length > 0 && (query.trim() ? (
                    <section>
                      <div className="mb-2">
                        <h3 className="text-[12px] font-semibold text-[var(--text-secondary)]">Needs extra setup</h3>
                        <p className="mt-0.5 text-[11px] text-[var(--text-muted)]">
                          These providers need cloud credentials or a compatible custom endpoint.
                        </p>
                      </div>
                      <div className="grid gap-2.5 sm:grid-cols-2">
                        {groupedProviders.setupNeeded.map(renderProviderCard)}
                      </div>
                    </section>
                  ) : (
                    <details className="group rounded-2xl border border-[var(--border-hairline)] bg-[var(--bg-input)] px-3.5 py-3">
                      <summary className="flex cursor-pointer list-none items-center justify-between gap-2 text-[12px] font-medium text-[var(--text-secondary)]">
                        <span>Other providers that need extra setup ({groupedProviders.setupNeeded.length})</span>
                        <ChevronDown className="h-4 w-4 shrink-0 text-[var(--text-muted)] transition-transform group-open:rotate-180" />
                      </summary>
                      <p className="mt-2 text-[11px] leading-relaxed text-[var(--text-muted)]">
                        These providers need cloud credentials or a compatible custom endpoint.
                      </p>
                      <div className="mt-3 grid gap-2.5 sm:grid-cols-2">
                        {groupedProviders.setupNeeded.map(renderProviderCard)}
                      </div>
                    </details>
                  ))}
                </div>
              )}
            </>
          )}
        </div>

        <footer className="border-t border-[var(--border-hairline)] px-4 py-3 text-[11px] leading-relaxed text-[var(--text-muted)] sm:px-5">
          Credentials are encrypted by this Takt instance. Removing a connection deletes its saved key from Takt; you can also revoke the key with your provider at any time.
        </footer>
      </div>
    </div>
  );
}
