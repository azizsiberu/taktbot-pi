import { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  ArrowLeft,
  Check,
  ChevronDown,
  Cloud,
  Copy,
  ExternalLink,
  Eye,
  EyeOff,
  KeyRound,
  LoaderCircle,
  Pencil,
  Plus,
  RotateCcw,
  Search,
  ShieldCheck,
  Sparkles,
  Trash2,
  Unplug,
  X,
} from 'lucide-react';
import {
  inferCustomModelCapabilities,
  normalizePiModelModalities,
  type PiAuthMethod,
  type PiCustomApiType,
  type PiCustomEndpointModel,
  type PiModelCapabilitySource,
  type PiModelInputModality,
  type PiProviderOption,
} from '@takt/shared';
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

interface CustomModelDraft {
  id: string;
  name: string;
  input: PiModelInputModality[];
  reasoning: boolean;
  contextWindow?: number;
  maxTokens?: number;
  detectionSource?: PiModelCapabilitySource;
  manualCapabilities: boolean;
}

const TOGGLEABLE_MODALITIES: Array<{ id: Exclude<PiModelInputModality, 'text'>; label: string }> = [
  { id: 'image', label: 'Image' },
  { id: 'audio', label: 'Audio' },
  { id: 'video', label: 'Video' },
  { id: 'pdf', label: 'PDF' },
];

const MAX_CUSTOM_MODELS = 50;

function emptyCustomModel(): CustomModelDraft {
  return {
    id: '',
    name: '',
    input: ['text'],
    reasoning: false,
    manualCapabilities: false,
  };
}

function draftFromEndpointModel(model: PiCustomEndpointModel): CustomModelDraft {
  return {
    id: model.id,
    name: model.name === model.id ? '' : model.name,
    input: normalizePiModelModalities(model.input),
    reasoning: Boolean(model.reasoning),
    contextWindow: model.contextWindow,
    maxTokens: model.maxTokens,
    detectionSource: model.detectionSource,
    manualCapabilities: model.detectionSource === 'manual',
  };
}

function formatContextWindowShort(tokens?: number): string | null {
  if (!tokens || !Number.isFinite(tokens) || tokens <= 0) return null;
  if (tokens >= 1_000_000) {
    const millions = tokens / 1_000_000;
    return `${millions >= 10 || Number.isInteger(millions) ? Math.round(millions) : millions.toFixed(1)}M ctx`;
  }
  return `${Math.round(tokens / 1_000)}K ctx`;
}

function capabilitySourceLabel(source?: PiModelCapabilitySource): string | null {
  if (source === 'endpoint') return 'Detected from endpoint';
  if (source === 'catalog') return 'Catalog match';
  if (source === 'heuristic') return 'Auto-detected';
  if (source === 'manual') return 'Manual';
  return null;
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

const PRIMARY_BUTTON =
  'inline-flex h-9 items-center justify-center gap-1.5 whitespace-nowrap rounded-full bg-[#0099FF] px-4 text-[13px] font-medium text-white transition-colors hover:bg-[#1AA6FF] disabled:opacity-50';
const SECONDARY_BUTTON =
  'inline-flex h-9 items-center justify-center gap-1.5 whitespace-nowrap rounded-full border border-[var(--border-strong)] bg-transparent px-4 text-[13px] font-medium text-[var(--text-primary)] transition-colors hover:bg-[var(--bg-hover)] disabled:opacity-50';
const QUIET_BUTTON =
  'inline-flex h-9 items-center justify-center gap-1.5 whitespace-nowrap rounded-full px-3.5 text-[13px] font-medium text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:opacity-50';
const FIELD_CLASS =
  'h-11 w-full rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-input)] px-3.5 text-[14px] text-[var(--text-primary)] outline-none transition-colors placeholder:text-[var(--text-muted)] focus:border-[#0099FF] focus:ring-4 focus:ring-[#0099FF]/15';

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
  const [copiedDeviceCode, setCopiedDeviceCode] = useState(false);
  const canceledFlowIdRef = useRef<string | null>(null);

  const [customFormOpen, setCustomFormOpen] = useState(false);
  const [editingCustomId, setEditingCustomId] = useState<string | null>(null);
  const [customName, setCustomName] = useState('');
  const [customApiType, setCustomApiType] = useState<PiCustomApiType>('openai-completions');
  const [customBaseUrl, setCustomBaseUrl] = useState('');
  const [customApiKey, setCustomApiKey] = useState('');
  const [showCustomApiKey, setShowCustomApiKey] = useState(false);
  const [customModels, setCustomModels] = useState<CustomModelDraft[]>(() => [emptyCustomModel()]);
  const [customFormError, setCustomFormError] = useState<string | null>(null);
  const [customSaving, setCustomSaving] = useState(false);
  const [discoveringModels, setDiscoveringModels] = useState(false);
  const [discoveredModels, setDiscoveredModels] = useState<PiCustomEndpointModel[] | null>(null);
  const [discoverSearch, setDiscoverSearch] = useState('');
  const [discoverNotice, setDiscoverNotice] = useState<string | null>(null);
  const [discoverWarning, setDiscoverWarning] = useState<string | null>(null);

  const selectedCustomType = CUSTOM_API_TYPES.find((option) => option.value === customApiType) ?? CUSTOM_API_TYPES[0]!;
  const hasCustomModel = customModels.some((model) => model.id.trim().length > 0);
  const flowBusy = working !== null || prompt !== null || loginFlowId !== null;
  const allowsEmptyPrompt = (details: AuthPromptView) =>
    details.type === 'text' && /\b(blank|optional|press enter|leave empty)\b/i.test(details.message);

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

  useEffect(() => {
    if (!loginFlowId || !prompt || prompt.details.type !== 'manual_code') return;
    let active = true;
    const timer = window.setInterval(() => {
      void api.getPiLoginEvents(loginFlowId).then(async (status) => {
        if (!active || !status.done) return;
        window.clearInterval(timer);
        if (status.error) {
          if (canceledFlowIdRef.current !== loginFlowId) setError(status.error);
        } else {
          await refreshProviders();
          onProvidersChanged?.();
          setNotice(`${activeProviderName ?? 'Provider'} is connected and ready to use.`);
        }
        setAuthEvent(null);
        setLoginFlowId(null);
        setPrompt(null);
        setResponse('');
        setActiveProviderName(null);
      }).catch(() => undefined);
    }, 1500);
    return () => {
      active = false;
      window.clearInterval(timer);
    };
  }, [loginFlowId, prompt, activeProviderName, onProvidersChanged]);

  const resetFlowState = () => {
    setLoginFlowId(null);
    setPrompt(null);
    setResponse('');
    setWorking(null);
    setAuthEvent(null);
    setActiveProviderName(null);
    setCopiedDeviceCode(false);
  };

  const mergeAuthEvent = (prev: AuthEventView | null, next: AuthEventView): AuthEventView => {
    if ((next.type === 'progress' || next.type === 'info') && prev && (prev.type === 'auth_url' || prev.type === 'device_code')) {
      return {
        ...prev,
        message: next.message ?? prev.message,
        instructions: next.instructions ?? prev.instructions,
        links: next.links && next.links.length > 0 ? next.links : prev.links,
      };
    }
    return next;
  };

  const handleIncomingAuthEvent = (nextEvent: AuthEventView) => {
    setAuthEvent((prev) => mergeAuthEvent(prev, nextEvent));
    if (nextEvent.type === 'auth_url' && nextEvent.url) {
      window.open(nextEvent.url, '_blank', 'noopener,noreferrer');
    } else if (nextEvent.type === 'device_code' && nextEvent.verificationUri) {
      setCopiedDeviceCode(false);
      window.open(nextEvent.verificationUri, '_blank', 'noopener,noreferrer');
    }
  };

  const startLogin = async (provider: PiProviderOption, method: PiAuthMethod) => {
    setError(null);
    setNotice(null);
    setAuthEvent(null);
    setPrompt(null);
    setCopiedDeviceCode(false);
    setActiveProviderName(provider.name);
    setWorking(provider.id);
    let currentFlowId: string | null = null;
    try {
      const { flowId } = await api.startPiLogin(provider.id, method.type);
      currentFlowId = flowId;
      canceledFlowIdRef.current = null;
      setLoginFlowId(flowId);
      while (true) {
        const next = await api.getPiLoginNext(flowId);
        if (next.pending) {
          continue;
        }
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
          handleIncomingAuthEvent(next.event);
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
      if (!currentFlowId || canceledFlowIdRef.current !== currentFlowId) {
        setError(err instanceof Error ? err.message : 'Provider sign-in failed.');
      }
      setAuthEvent(null);
      setLoginFlowId(null);
      setActiveProviderName(null);
    } finally {
      setWorking(null);
    }
  };

  const submitPrompt = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!prompt) return;
    const canSubmitEmpty = allowsEmptyPrompt(prompt.details);
    if (!canSubmitEmpty && !response.trim()) return;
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
        if (next.pending) {
          continue;
        }
        if (next.done) {
          if (next.error) throw new Error(next.error);
          break;
        }
        if (next.type === 'prompt' && next.id && next.prompt) {
          setPrompt({ flowId, id: next.id, details: next.prompt });
          return;
        }
        if (next.type === 'event' && next.event) {
          handleIncomingAuthEvent(next.event);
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
      if (canceledFlowIdRef.current !== flowId) {
        setError(err instanceof Error ? err.message : 'Could not finish connecting this provider.');
      }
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
    if (loginFlowId) {
      canceledFlowIdRef.current = loginFlowId;
      await api.cancelPiLogin(loginFlowId).catch(() => undefined);
    }
    resetFlowState();
  };

  const updateCustomModel = (index: number, field: 'id' | 'name', value: string) => {
    setCustomModels((current) => current.map((model, modelIndex) => {
      if (modelIndex !== index) return model;
      if (field === 'name') {
        return { ...model, name: value };
      }
      if (model.manualCapabilities) {
        return { ...model, id: value };
      }
      const trimmed = value.trim();
      if (!trimmed) {
        return {
          ...model,
          id: value,
          input: ['text'],
          reasoning: false,
          contextWindow: undefined,
          maxTokens: undefined,
          detectionSource: undefined,
        };
      }
      const inferred = inferCustomModelCapabilities(trimmed, customApiType);
      return {
        ...model,
        id: value,
        input: inferred.input,
        reasoning: inferred.reasoning,
        contextWindow: inferred.contextWindow,
        maxTokens: inferred.maxTokens,
        detectionSource: 'heuristic',
      };
    }));
  };

  const toggleCustomModelModality = (index: number, modality: Exclude<PiModelInputModality, 'text'>) => {
    setCustomModels((current) => current.map((model, modelIndex) => {
      if (modelIndex !== index) return model;
      const hasModality = model.input.includes(modality);
      const nextInput = hasModality
        ? model.input.filter((item) => item !== modality)
        : [...model.input, modality];
      return {
        ...model,
        input: normalizePiModelModalities(nextInput),
        detectionSource: 'manual',
        manualCapabilities: true,
      };
    }));
  };

  const toggleCustomModelReasoning = (index: number) => {
    setCustomModels((current) => current.map((model, modelIndex) => {
      if (modelIndex !== index) return model;
      return {
        ...model,
        reasoning: !model.reasoning,
        detectionSource: 'manual',
        manualCapabilities: true,
      };
    }));
  };

  const resetCustomModelCapabilities = (index: number) => {
    setCustomModels((current) => current.map((model, modelIndex) => {
      if (modelIndex !== index) return model;
      const trimmed = model.id.trim();
      if (!trimmed) {
        return {
          ...model,
          input: ['text'],
          reasoning: false,
          contextWindow: undefined,
          maxTokens: undefined,
          detectionSource: undefined,
          manualCapabilities: false,
        };
      }
      const inferred = inferCustomModelCapabilities(trimmed, customApiType);
      return {
        ...model,
        input: inferred.input,
        reasoning: inferred.reasoning,
        contextWindow: inferred.contextWindow,
        maxTokens: inferred.maxTokens,
        detectionSource: 'heuristic',
        manualCapabilities: false,
      };
    }));
  };

  const handleCustomApiTypeChange = (nextApiType: PiCustomApiType) => {
    setCustomApiType(nextApiType);
    setDiscoverWarning(null);
    setDiscoverNotice(null);
    setCustomModels((current) => current.map((model) => {
      const trimmed = model.id.trim();
      if (!trimmed || model.manualCapabilities || model.detectionSource === 'endpoint') {
        return model;
      }
      const inferred = inferCustomModelCapabilities(trimmed, nextApiType);
      return {
        ...model,
        input: inferred.input,
        reasoning: inferred.reasoning,
        contextWindow: inferred.contextWindow,
        maxTokens: inferred.maxTokens,
        detectionSource: 'heuristic',
      };
    }));
  };

  const customModelIdsSet = useMemo(
    () => new Set(customModels.map((model) => model.id.trim()).filter(Boolean)),
    [customModels]
  );

  const filteredDiscoveredModels = useMemo(() => {
    if (!discoveredModels) return [];
    const term = discoverSearch.trim().toLowerCase();
    if (!term) return discoveredModels;
    return discoveredModels.filter(
      (model) =>
        model.id.toLowerCase().includes(term) ||
        model.name.toLowerCase().includes(term) ||
        model.input.some((cap) => cap.includes(term)) ||
        (model.reasoning && 'reasoning'.includes(term))
    );
  }, [discoveredModels, discoverSearch]);

  const toggleDiscoveredModel = (discovered: PiCustomEndpointModel) => {
    setCustomFormError(null);
    setCustomModels((current) => {
      const existingIndex = current.findIndex((item) => item.id.trim() === discovered.id);
      if (existingIndex >= 0) {
        const next = current.filter((_, idx) => idx !== existingIndex);
        return next.length > 0 ? next : [emptyCustomModel()];
      }
      const nonEmpty = current.filter((item) => item.id.trim().length > 0);
      if (nonEmpty.length >= MAX_CUSTOM_MODELS) {
        setCustomFormError(`Add ${MAX_CUSTOM_MODELS} models or fewer for one custom endpoint.`);
        return current;
      }
      return [...nonEmpty, draftFromEndpointModel(discovered)];
    });
  };

  const importDiscoveredModels = (modelsToImport: PiCustomEndpointModel[]) => {
    setCustomFormError(null);
    setCustomModels((current) => {
      const nonEmpty = current.filter((item) => item.id.trim().length > 0);
      const next = [...nonEmpty];
      const existingMap = new Map(next.map((item, idx) => [item.id.trim(), idx]));
      for (const discovered of modelsToImport) {
        const existingIndex = existingMap.get(discovered.id);
        if (existingIndex !== undefined) {
          if (!next[existingIndex]!.manualCapabilities) {
            next[existingIndex] = {
              ...draftFromEndpointModel(discovered),
              name: next[existingIndex]!.name || (discovered.name === discovered.id ? '' : discovered.name),
            };
          }
          continue;
        }
        if (next.length >= MAX_CUSTOM_MODELS) break;
        existingMap.set(discovered.id, next.length);
        next.push(draftFromEndpointModel(discovered));
      }
      return next.length > 0 ? next : [emptyCustomModel()];
    });
  };

  const detectCustomModels = async () => {
    if (!customBaseUrl.trim()) {
      setCustomFormError('Enter the endpoint URL before detecting models.');
      return;
    }
    setCustomFormError(null);
    setDiscoverWarning(null);
    setDiscoverNotice(null);
    setDiscoveringModels(true);
    try {
      const result = await api.discoverPiCustomModels({
        baseUrl: customBaseUrl.trim(),
        apiType: customApiType,
        ...(customApiKey.trim() ? { apiKey: customApiKey.trim() } : {}),
        ...(editingCustomId ? { providerId: editingCustomId } : {}),
      });
      if (result.models.length === 0) {
        setDiscoveredModels(null);
        setDiscoverWarning(
          result.warning ?? 'No models were returned by this endpoint. Add model IDs manually below.'
        );
        return;
      }
      const hasExistingModels = customModels.some((item) => item.id.trim().length > 0);
      if (!hasExistingModels && result.models.length <= 6) {
        setCustomModels(result.models.map((item) => draftFromEndpointModel(item)));
        setDiscoveredModels(null);
        setDiscoverNotice(
          `Detected ${result.models.length} ${result.models.length === 1 ? 'model' : 'models'} and filled capabilities automatically.`
        );
      } else {
        // Refresh capabilities on any already-entered matching models unless manually overridden.
        const byId = new Map(result.models.map((item) => [item.id, item]));
        setCustomModels((current) =>
          current.map((draft) => {
            const match = byId.get(draft.id.trim());
            if (!match || draft.manualCapabilities) return draft;
            return {
              ...draftFromEndpointModel(match),
              name: draft.name || (match.name === match.id ? '' : match.name),
            };
          })
        );
        setDiscoveredModels(result.models);
        setDiscoverSearch('');
        setDiscoverNotice(
          `Found ${result.models.length} ${result.models.length === 1 ? 'model' : 'models'}. Pick the ones you want to add below.`
        );
      }
    } catch (err) {
      setDiscoveredModels(null);
      setDiscoverWarning(
        err instanceof Error ? err.message : 'Could not detect models from this endpoint.'
      );
    } finally {
      setDiscoveringModels(false);
    }
  };

  const addCustomModel = () => {
    setCustomModels((current) => [...current, emptyCustomModel()]);
  };

  const removeCustomModel = (index: number) => {
    setCustomModels((current) => {
      const next = current.filter((_, modelIndex) => modelIndex !== index);
      return next.length > 0 ? next : [emptyCustomModel()];
    });
  };

  const openNewCustomEndpoint = () => {
    setEditingCustomId(null);
    setCustomName('');
    setCustomApiType('openai-completions');
    setCustomBaseUrl('');
    setCustomApiKey('');
    setShowCustomApiKey(false);
    setCustomModels([emptyCustomModel()]);
    setCustomFormError(null);
    setDiscoveredModels(null);
    setDiscoverSearch('');
    setDiscoverNotice(null);
    setDiscoverWarning(null);
    setError(null);
    setNotice(null);
    setCustomFormOpen(true);
  };

  const openEditCustomEndpoint = (provider: PiProviderOption) => {
    setEditingCustomId(provider.id);
    setCustomName(provider.name);
    const providerApiType = provider.apiType ?? 'openai-completions';
    setCustomApiType(providerApiType);
    setCustomBaseUrl(provider.baseUrl ?? '');
    setCustomApiKey('');
    setShowCustomApiKey(false);
    const existingModels: CustomModelDraft[] = provider.modelOptions?.length
      ? provider.modelOptions.map((model) => draftFromEndpointModel(model))
      : (provider.models ?? []).map((id) => {
        const inferred = inferCustomModelCapabilities(id, providerApiType);
        return {
          id,
          name: '',
          input: inferred.input,
          reasoning: inferred.reasoning,
          contextWindow: inferred.contextWindow,
          maxTokens: inferred.maxTokens,
          detectionSource: 'heuristic',
          manualCapabilities: false,
        };
      });
    setCustomModels(existingModels.length > 0 ? existingModels : [emptyCustomModel()]);
    setCustomFormError(null);
    setDiscoveredModels(null);
    setDiscoverSearch('');
    setDiscoverNotice(null);
    setDiscoverWarning(null);
    setError(null);
    setNotice(null);
    setCustomFormOpen(true);
  };

  const closeCustomForm = () => {
    if (customSaving) return;
    setCustomFormOpen(false);
    setEditingCustomId(null);
    setCustomFormError(null);
    setDiscoveredModels(null);
    setDiscoverSearch('');
    setDiscoverNotice(null);
    setDiscoverWarning(null);
  };

  const submitCustomEndpoint = async (event: React.FormEvent) => {
    event.preventDefault();
    setCustomFormError(null);
    const models = customModels
      .map((model) => ({
        ...model,
        id: model.id.trim(),
        name: model.name.trim(),
      }))
      .filter((model) => model.id.length > 0)
      .map((model) => ({
        id: model.id,
        ...(model.name ? { name: model.name } : {}),
        input: normalizePiModelModalities(model.input),
        reasoning: model.reasoning,
        ...(model.contextWindow ? { contextWindow: model.contextWindow } : {}),
        ...(model.maxTokens ? { maxTokens: model.maxTokens } : {}),
        ...(model.detectionSource ? { detectionSource: model.detectionSource } : {}),
      }));
    if (!customName.trim()) {
      setCustomFormError('Give this connection a name.');
      return;
    }
    if (!customBaseUrl.trim()) {
      setCustomFormError('Enter the endpoint URL from your provider.');
      return;
    }
    if (models.length === 0) {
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
          models,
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

  const renderProviderRow = (provider: PiProviderOption) => {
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
        className="flex flex-col gap-3.5 px-4 py-4 transition-colors hover:bg-[var(--bg-hover)] sm:flex-row sm:items-center sm:gap-4 sm:px-5 sm:py-4"
      >
        <div className="flex min-w-0 flex-1 items-start gap-3.5">
          <div
            className="flex h-11 w-11 shrink-0 items-center justify-center rounded-2xl border text-[14px] font-semibold tracking-wide"
            style={{
              backgroundColor: `${meta.color}1F`,
              borderColor: `${meta.color}55`,
              color: meta.color,
            }}
            aria-hidden="true"
          >
            {provider.custom ? <Cloud className="h-5 w-5" strokeWidth={1.8} /> : getProviderInitials(provider)}
          </div>
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2">
              <h3 className="truncate text-[15px] font-semibold leading-6 text-[var(--text-primary)]">{provider.name}</h3>
              {provider.custom && (
                <span className="rounded-full border border-[#0099FF]/25 bg-[#0099FF]/10 px-2 py-0.5 text-[11.5px] font-medium text-[#8FD3FF]">
                  Custom
                </span>
              )}
              {provider.connected && (
                <span className="inline-flex items-center gap-1.5 rounded-full bg-emerald-500/12 px-2.5 py-0.5 text-[11.5px] font-medium text-emerald-300">
                  <span className="h-1.5 w-1.5 rounded-full bg-emerald-400" />
                  Connected
                </span>
              )}
            </div>
            <p className="mt-1 text-[13.5px] leading-relaxed text-[var(--text-secondary)]">{meta.description}</p>
          </div>
        </div>

        <div className="flex shrink-0 flex-wrap items-center gap-2 pl-[58px] sm:justify-end sm:pl-0">
          {provider.connected ? (
            <>
              {provider.custom && (
                <button
                  type="button"
                  onClick={() => openEditCustomEndpoint(provider)}
                  disabled={working !== null}
                  className={SECONDARY_BUTTON}
                >
                  <Pencil className="h-3.5 w-3.5" strokeWidth={1.8} />
                  Edit
                </button>
              )}
              <button
                type="button"
                onClick={() => void disconnect(provider)}
                disabled={working !== null}
                className={`${SECONDARY_BUTTON} hover:border-red-400/30 hover:text-red-300`}
              >
                {workingHere ? (
                  <LoaderCircle className="h-4 w-4 animate-spin" />
                ) : provider.custom ? (
                  <Trash2 className="h-3.5 w-3.5" strokeWidth={1.8} />
                ) : (
                  <Unplug className="h-3.5 w-3.5" strokeWidth={1.8} />
                )}
                {provider.custom ? 'Remove' : 'Disconnect'}
              </button>
            </>
          ) : sortedMethods.length > 0 ? (
            sortedMethods.map((method) => (
              <button
                key={method.type}
                type="button"
                onClick={() => void startLogin(provider, method)}
                disabled={flowBusy}
                title={method.type === 'oauth' ? 'Sign in with your account' : 'Connect with an API key'}
                className={method.type === 'oauth' || !hasOauth ? PRIMARY_BUTTON : SECONDARY_BUTTON}
              >
                {workingHere ? (
                  <LoaderCircle className="h-4 w-4 animate-spin" />
                ) : method.type === 'oauth' ? (
                  <ExternalLink className="h-3.5 w-3.5" strokeWidth={1.9} />
                ) : (
                  <KeyRound className="h-3.5 w-3.5" strokeWidth={1.9} />
                )}
                {authMethodButtonLabel(provider, method)}
              </button>
            ))
          ) : (
            <span className="text-[13px] leading-relaxed text-[var(--text-muted)]">
              Needs cloud credentials or a custom endpoint.
            </span>
          )}
        </div>
      </article>
    );
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="provider-connections-title"
      className="fixed inset-0 z-[70] flex items-center justify-center bg-[var(--overlay-backdrop)] p-3 sm:p-5"
      onMouseDown={(event) => { if (event.target === event.currentTarget && !customSaving) onClose(); }}
    >
      <div className="flex max-h-[90dvh] w-full max-w-[780px] flex-col overflow-hidden rounded-[24px] border border-[var(--border-hairline)] bg-[var(--bg-panel)] shadow-2xl">
        <header className="flex items-start justify-between gap-4 px-5 py-5 sm:px-7 sm:py-6">
          <div className="flex min-w-0 items-center gap-3">
            {customFormOpen && (
              <button
                type="button"
                onClick={closeCustomForm}
                disabled={customSaving}
                aria-label="Back to providers"
                className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:opacity-50"
              >
                <ArrowLeft className="h-[18px] w-[18px]" />
              </button>
            )}
            <div className="min-w-0">
              <h2 id="provider-connections-title" className="text-[21px] font-semibold leading-tight tracking-[-0.02em] text-[var(--text-primary)]">
                {customFormOpen
                  ? editingCustomId ? 'Edit custom endpoint' : 'Add a custom endpoint'
                  : 'Connect your AI'}
              </h2>
              <p className="mt-1.5 max-w-[560px] text-[13.5px] leading-relaxed text-[var(--text-secondary)]">
                {customFormOpen
                  ? 'Use your own API URL and key from any supported service.'
                  : 'Pick a provider or connect any compatible endpoint. Your keys stay encrypted on this server.'}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            disabled={customSaving}
            aria-label="Close"
            className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:opacity-50"
          >
            <X className="h-[18px] w-[18px]" />
          </button>
        </header>

        <div className="min-h-0 flex-1 overflow-y-auto border-t border-[var(--border-hairline)] px-5 py-5 sm:px-7 sm:py-6">
          {customFormOpen ? (
            <form onSubmit={(event) => void submitCustomEndpoint(event)} className="mx-auto max-w-[640px] space-y-5">
              <div className="flex items-start gap-3 rounded-2xl border border-[#0099FF]/20 bg-[#0099FF]/5 px-4 py-3.5 text-[13.5px] leading-relaxed text-[var(--text-secondary)]">
                <ShieldCheck className="mt-0.5 h-[18px] w-[18px] shrink-0 text-[#7CC8FF]" strokeWidth={1.8} />
                <p>
                  Works with OpenAI-compatible services and other API formats. Your API key is encrypted and never shown again after saving.
                </p>
              </div>

              <div>
                <label htmlFor="custom-endpoint-name" className="mb-2 block text-[14px] font-medium text-[var(--text-primary)]">
                  Connection name
                </label>
                <input
                  id="custom-endpoint-name"
                  type="text"
                  value={customName}
                  onChange={(event) => setCustomName(event.target.value)}
                  placeholder="e.g. My OpenRouter or Local AI"
                  autoFocus
                  className={FIELD_CLASS}
                />
              </div>

              <div>
                <label htmlFor="custom-endpoint-format" className="mb-2 block text-[14px] font-medium text-[var(--text-primary)]">
                  API format
                </label>
                <select
                  id="custom-endpoint-format"
                  value={customApiType}
                  onChange={(event) => handleCustomApiTypeChange(event.target.value as PiCustomApiType)}
                  className={FIELD_CLASS}
                >
                  {CUSTOM_API_TYPES.map((option) => (
                    <option key={option.value} value={option.value}>{option.label}</option>
                  ))}
                </select>
                <p className="mt-2 text-[13px] leading-relaxed text-[var(--text-secondary)]">{selectedCustomType.description}</p>
              </div>

              <div>
                <label htmlFor="custom-endpoint-url" className="mb-2 block text-[14px] font-medium text-[var(--text-primary)]">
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
                  className={FIELD_CLASS}
                />
                <p className="mt-2 text-[13px] leading-relaxed text-[var(--text-secondary)]">
                  Use the base URL from your provider&apos;s documentation.
                </p>
              </div>

              <div>
                <label htmlFor="custom-endpoint-key" className="mb-2 block text-[14px] font-medium text-[var(--text-primary)]">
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
                    className={`${FIELD_CLASS} pr-11`}
                  />
                  <button
                    type="button"
                    onClick={() => setShowCustomApiKey((visible) => !visible)}
                    aria-label={showCustomApiKey ? 'Hide API key' : 'Show API key'}
                    className="absolute right-1.5 top-1/2 flex h-8 w-8 -translate-y-1/2 items-center justify-center rounded-full text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                  >
                    {showCustomApiKey ? <EyeOff className="h-[18px] w-[18px]" /> : <Eye className="h-[18px] w-[18px]" />}
                  </button>
                </div>
                <p className="mt-2 text-[13px] leading-relaxed text-[var(--text-secondary)]">
                  Stored encrypted on this server. Leave blank for local servers that do not need a key.
                  {editingCustomId ? ' Leave blank while editing to keep the current key.' : ''}
                </p>
              </div>

              <div>
                <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
                  <label id="custom-endpoint-models-label" className="block text-[14px] font-medium text-[var(--text-primary)]">
                    Models
                  </label>
                  <button
                    type="button"
                    onClick={() => void detectCustomModels()}
                    disabled={discoveringModels || customSaving || !customBaseUrl.trim()}
                    className="inline-flex h-8 items-center gap-1.5 rounded-full border border-[#0099FF]/35 bg-[#0099FF]/10 px-3 text-[12.5px] font-medium text-[#8FD3FF] transition-colors hover:bg-[#0099FF]/15 hover:text-white disabled:opacity-45"
                  >
                    {discoveringModels ? (
                      <LoaderCircle className="h-3.5 w-3.5 animate-spin" />
                    ) : (
                      <Sparkles className="h-3.5 w-3.5" strokeWidth={1.8} />
                    )}
                    {discoveringModels ? 'Detecting…' : 'Detect models'}
                  </button>
                </div>

                {discoverWarning && (
                  <div
                    role="status"
                    className="mb-3 flex items-start gap-2.5 rounded-2xl border border-amber-500/25 bg-amber-500/10 px-3.5 py-2.5 text-[12.5px] leading-relaxed text-amber-200"
                  >
                    <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-amber-300" strokeWidth={1.8} />
                    <span>{discoverWarning}</span>
                  </div>
                )}

                {discoverNotice && !discoverWarning && (
                  <div
                    role="status"
                    className="mb-3 flex items-center justify-between gap-2 rounded-2xl border border-emerald-500/25 bg-emerald-500/10 px-3.5 py-2.5 text-[12.5px] text-emerald-300"
                  >
                    <span className="flex items-center gap-2">
                      <Check className="h-4 w-4 shrink-0" />
                      {discoverNotice}
                    </span>
                    {!discoveredModels && (
                      <button
                        type="button"
                        onClick={() => setDiscoverNotice(null)}
                        aria-label="Dismiss notice"
                        className="rounded-full p-0.5 text-emerald-300/75 hover:bg-emerald-500/15 hover:text-emerald-200"
                      >
                        <X className="h-3.5 w-3.5" />
                      </button>
                    )}
                  </div>
                )}

                {discoveredModels && discoveredModels.length > 0 && (
                  <div className="mb-3 overflow-hidden rounded-2xl border border-[#0099FF]/25 bg-[var(--bg-elevated)]">
                    <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border-hairline)] px-3.5 py-2.5">
                      <span className="text-[12.5px] font-medium text-[var(--text-primary)]">
                        Detected models ({filteredDiscoveredModels.length}
                        {filteredDiscoveredModels.length !== discoveredModels.length
                          ? ` of ${discoveredModels.length}`
                          : ''}
                        )
                      </span>
                      <div className="flex items-center gap-1.5">
                        {filteredDiscoveredModels.length > 0 && (
                          <button
                            type="button"
                            onClick={() => importDiscoveredModels(filteredDiscoveredModels.slice(0, MAX_CUSTOM_MODELS))}
                            className="inline-flex h-7 items-center rounded-full border border-[#0099FF]/35 bg-[#0099FF]/10 px-2.5 text-[11.5px] font-medium text-[#8FD3FF] transition-colors hover:bg-[#0099FF]/20 hover:text-white"
                          >
                            {filteredDiscoveredModels.length > MAX_CUSTOM_MODELS
                              ? `Import top ${MAX_CUSTOM_MODELS}`
                              : 'Import all'}
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => setDiscoveredModels(null)}
                          className="inline-flex h-7 items-center rounded-full px-2.5 text-[11.5px] font-medium text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                        >
                          Done
                        </button>
                      </div>
                    </div>

                    {discoveredModels.length > 6 && (
                      <div className="border-b border-[var(--border-hairline)] px-3 py-2">
                        <div className="relative">
                          <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[var(--text-muted)]" />
                          <input
                            type="search"
                            value={discoverSearch}
                            onChange={(event) => setDiscoverSearch(event.target.value)}
                            placeholder={`Filter ${discoveredModels.length} detected models…`}
                            aria-label="Filter detected models"
                            className="h-9 w-full rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-input)] pl-8 pr-3 text-[13px] text-[var(--text-primary)] outline-none placeholder:text-[var(--text-muted)] focus:border-[#0099FF]"
                          />
                        </div>
                      </div>
                    )}

                    <div className="max-h-56 divide-y divide-[var(--border-hairline)] overflow-y-auto">
                      {filteredDiscoveredModels.length === 0 ? (
                        <div className="px-3.5 py-4 text-center text-[12.5px] text-[var(--text-muted)]">
                          No detected models match “{discoverSearch.trim()}”.
                        </div>
                      ) : (
                        filteredDiscoveredModels.slice(0, 120).map((model) => {
                          const alreadyAdded = customModelIdsSet.has(model.id);
                          const ctxLabel = formatContextWindowShort(model.contextWindow);
                          return (
                            <div
                              key={model.id}
                              className="flex items-center justify-between gap-2.5 px-3.5 py-2.5 hover:bg-[var(--bg-hover)]"
                            >
                              <div className="min-w-0 flex-1">
                                <div className="truncate text-[13px] font-medium text-[var(--text-primary)]">
                                  {model.name}
                                </div>
                                {model.name !== model.id && (
                                  <div className="truncate font-mono-tabular text-[11px] text-[var(--text-muted)]">
                                    {model.id}
                                  </div>
                                )}
                                <div className="mt-1 flex flex-wrap items-center gap-1">
                                  {model.input
                                    .filter((cap) => cap !== 'text')
                                    .map((cap) => (
                                      <span
                                        key={cap}
                                        className="rounded-full border border-[#0099FF]/25 bg-[#0099FF]/10 px-1.5 py-0.5 text-[10px] font-medium uppercase tracking-wide text-[#8FD3FF]"
                                      >
                                        {cap}
                                      </span>
                                    ))}
                                  {model.reasoning && (
                                    <span className="rounded-full border border-violet-400/30 bg-violet-500/12 px-1.5 py-0.5 text-[10px] font-medium text-violet-300">
                                      Reasoning
                                    </span>
                                  )}
                                  {ctxLabel && (
                                    <span className="font-mono-tabular text-[10.5px] text-[var(--text-muted)]">
                                      {ctxLabel}
                                    </span>
                                  )}
                                </div>
                              </div>
                              <button
                                type="button"
                                onClick={() => toggleDiscoveredModel(model)}
                                className={
                                  alreadyAdded
                                    ? 'inline-flex h-7 shrink-0 items-center gap-1 rounded-full border border-emerald-500/35 bg-emerald-500/12 px-2.5 text-[11.5px] font-medium text-emerald-300 transition-colors hover:border-red-400/35 hover:bg-red-500/10 hover:text-red-300'
                                    : 'inline-flex h-7 shrink-0 items-center gap-1 rounded-full border border-[var(--border-strong)] px-2.5 text-[11.5px] font-medium text-[var(--text-primary)] transition-colors hover:border-[#0099FF]/50 hover:bg-[#0099FF]/10 hover:text-[#8FD3FF]'
                                }
                              >
                                {alreadyAdded ? (
                                  <>
                                    <Check className="h-3 w-3" />
                                    Added
                                  </>
                                ) : (
                                  <>
                                    <Plus className="h-3 w-3" />
                                    Add
                                  </>
                                )}
                              </button>
                            </div>
                          );
                        })
                      )}
                    </div>
                  </div>
                )}

                <div className="space-y-3" role="group" aria-labelledby="custom-endpoint-models-label">
                  {customModels.map((model, index) => {
                    const ctxLabel = formatContextWindowShort(model.contextWindow);
                    const sourceLabel = capabilitySourceLabel(model.detectionSource);
                    const hasModelId = model.id.trim().length > 0;
                    return (
                      <div
                        key={index}
                        className="rounded-2xl border border-[var(--border-hairline)] bg-[var(--bg-elevated)]/55 p-3"
                      >
                        <div className="flex items-start gap-2">
                          <div className="grid min-w-0 flex-1 grid-cols-1 gap-2 sm:grid-cols-2">
                            <input
                              type="text"
                              value={model.id}
                              onChange={(event) => updateCustomModel(index, 'id', event.target.value)}
                              placeholder="model-id"
                              aria-label={`Model ID ${index + 1}`}
                              spellCheck={false}
                              autoComplete="off"
                              className={FIELD_CLASS}
                            />
                            <input
                              type="text"
                              value={model.name}
                              onChange={(event) => updateCustomModel(index, 'name', event.target.value)}
                              placeholder="Display Name"
                              aria-label={`Display Name ${index + 1}`}
                              spellCheck={false}
                              autoComplete="off"
                              className={FIELD_CLASS}
                            />
                          </div>
                          <button
                            type="button"
                            onClick={() => removeCustomModel(index)}
                            aria-label={`Remove model ${index + 1}`}
                            title="Remove model"
                            className="flex h-11 w-10 shrink-0 items-center justify-center rounded-xl text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-red-300"
                          >
                            <Trash2 className="h-[18px] w-[18px]" strokeWidth={1.8} />
                          </button>
                        </div>

                        <div className="mt-2.5 flex flex-wrap items-center justify-between gap-2">
                          <div
                            className="flex flex-wrap items-center gap-1.5"
                            role="group"
                            aria-label={`Capabilities for model ${index + 1}`}
                          >
                            <button
                              type="button"
                              disabled
                              title="Text input is always enabled"
                              className="inline-flex h-6 cursor-default items-center rounded-full border border-emerald-500/25 bg-emerald-500/10 px-2.5 text-[11px] font-medium text-emerald-300/90"
                            >
                              Text
                            </button>
                            {TOGGLEABLE_MODALITIES.map((modality) => {
                              const active = model.input.includes(modality.id);
                              return (
                                <button
                                  key={modality.id}
                                  type="button"
                                  aria-pressed={active}
                                  onClick={() => toggleCustomModelModality(index, modality.id)}
                                  title={`${active ? 'Disable' : 'Enable'} ${modality.label.toLowerCase()} input`}
                                  className={
                                    active
                                      ? 'inline-flex h-6 items-center rounded-full border border-[#0099FF]/45 bg-[#0099FF]/15 px-2.5 text-[11px] font-medium text-[#8FD3FF] transition-colors hover:bg-[#0099FF]/20'
                                      : 'inline-flex h-6 items-center rounded-full border border-[var(--border-hairline)] bg-transparent px-2.5 text-[11px] font-medium text-[var(--text-muted)] transition-colors hover:border-[var(--border-strong)] hover:text-[var(--text-primary)]'
                                  }
                                >
                                  {modality.label}
                                </button>
                              );
                            })}
                            <button
                              type="button"
                              aria-pressed={model.reasoning}
                              onClick={() => toggleCustomModelReasoning(index)}
                              title={`${model.reasoning ? 'Disable' : 'Enable'} reasoning support`}
                              className={
                                model.reasoning
                                  ? 'inline-flex h-6 items-center rounded-full border border-violet-400/45 bg-violet-500/15 px-2.5 text-[11px] font-medium text-violet-300 transition-colors hover:bg-violet-500/20'
                                  : 'inline-flex h-6 items-center rounded-full border border-[var(--border-hairline)] bg-transparent px-2.5 text-[11px] font-medium text-[var(--text-muted)] transition-colors hover:border-[var(--border-strong)] hover:text-[var(--text-primary)]'
                              }
                            >
                              Reasoning
                            </button>
                          </div>

                          {hasModelId && (
                            <div className="flex items-center gap-2 font-mono-tabular text-[11px] text-[var(--text-muted)]">
                              {ctxLabel && <span>{ctxLabel}</span>}
                              {sourceLabel && <span>{sourceLabel}</span>}
                              {model.manualCapabilities && (
                                <button
                                  type="button"
                                  onClick={() => resetCustomModelCapabilities(index)}
                                  title="Reset to auto-detected capabilities"
                                  className="inline-flex items-center gap-1 rounded-full px-1.5 py-0.5 text-[11px] text-[#8FD3FF] transition-colors hover:bg-[#0099FF]/10"
                                >
                                  <RotateCcw className="h-3 w-3" />
                                  Reset
                                </button>
                              )}
                            </div>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
                <button
                  type="button"
                  onClick={addCustomModel}
                  className="mt-2 inline-flex h-10 items-center gap-2 rounded-full px-3 text-[13.5px] font-medium text-[var(--text-primary)] transition-colors hover:bg-[var(--bg-hover)]"
                >
                  <Plus className="h-4 w-4" strokeWidth={2} />
                  Add model
                </button>
                <p className="mt-2 text-[13px] leading-relaxed text-[var(--text-secondary)]">
                  Use Detect models to pull models and capabilities from your endpoint, or type a model ID manually and adjust any capability pill.
                </p>
              </div>

              {customFormError && (
                <div role="alert" className="rounded-2xl border border-red-500/25 bg-red-500/10 px-4 py-3 text-[13.5px] leading-relaxed text-red-300">
                  {customFormError}
                </div>
              )}

              <div className="flex flex-col-reverse gap-2.5 pt-2 sm:flex-row sm:justify-end">
                <button type="button" onClick={closeCustomForm} disabled={customSaving} className={SECONDARY_BUTTON}>
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={customSaving || !customName.trim() || !customBaseUrl.trim() || !hasCustomModel}
                  className="inline-flex h-9 items-center justify-center gap-2 rounded-full bg-[#0099FF] px-5 text-[13.5px] font-semibold text-white transition-colors hover:bg-[#1AA6FF] disabled:opacity-50"
                >
                  {customSaving && <LoaderCircle className="h-4 w-4 animate-spin" />}
                  {customSaving ? 'Saving…' : editingCustomId ? 'Save changes' : 'Connect endpoint'}
                </button>
              </div>
            </form>
          ) : (
            <>
              {error && (
                <div role="alert" className="mb-4 rounded-2xl border border-red-500/25 bg-red-500/10 px-4 py-3 text-[13.5px] leading-relaxed text-red-300">
                  {error}
                </div>
              )}
              {notice && (
                <div role="status" className="mb-4 flex items-center gap-2.5 rounded-2xl border border-emerald-500/25 bg-emerald-500/10 px-4 py-3 text-[13.5px] text-emerald-300">
                  <Check className="h-[18px] w-[18px] shrink-0" />
                  {notice}
                </div>
              )}

              <div className="flex flex-col gap-2.5 sm:flex-row">
                <div className="relative flex-1">
                  <Search className="pointer-events-none absolute left-4 top-1/2 h-[18px] w-[18px] -translate-y-1/2 text-[var(--text-secondary)]" strokeWidth={1.8} />
                  <input
                    type="search"
                    value={query}
                    onChange={(event) => setQuery(event.target.value)}
                    placeholder="Search providers (OpenAI, Claude, Gemini…)"
                    aria-label="Search providers"
                    className="h-11 w-full rounded-full border border-[var(--border-hairline)] bg-[var(--bg-elevated)] pl-11 pr-11 text-[14px] text-[var(--text-primary)] outline-none transition-colors placeholder:text-[var(--text-muted)] focus:border-[#0099FF] focus:ring-4 focus:ring-[#0099FF]/15"
                  />
                  {query && (
                    <button
                      type="button"
                      onClick={() => setQuery('')}
                      aria-label="Clear search"
                      className="absolute right-1.5 top-1/2 flex h-8 w-8 -translate-y-1/2 items-center justify-center rounded-full text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                    >
                      <X className="h-4 w-4" />
                    </button>
                  )}
                </div>
                <button
                  type="button"
                  onClick={openNewCustomEndpoint}
                  disabled={flowBusy}
                  className="inline-flex h-11 items-center justify-center gap-1.5 rounded-full border border-[#0099FF]/35 bg-[#0099FF]/10 px-5 text-[13.5px] font-medium text-[#8FD3FF] transition-colors hover:bg-[#0099FF]/15 hover:text-white disabled:opacity-50"
                >
                  <Plus className="h-4 w-4" strokeWidth={2} />
                  Custom endpoint
                </button>
              </div>

              {loginFlowId && !prompt && (
                <div className="mt-4 flex items-center justify-between gap-3 rounded-2xl border border-[#0099FF]/20 bg-[#0099FF]/5 px-4 py-3">
                  <div className="flex min-w-0 items-center gap-2.5 text-[13.5px] text-[var(--text-secondary)]">
                    <LoaderCircle className="h-4 w-4 shrink-0 animate-spin text-[#7CC8FF]" />
                    <span className="truncate">
                      {authEvent?.message ?? (activeProviderName ? `Connecting ${activeProviderName}…` : 'Waiting for sign-in…')}
                    </span>
                  </div>
                  <button type="button" onClick={() => void cancelLogin()} className={`${QUIET_BUTTON} h-8 px-3`}>
                    Cancel
                  </button>
                </div>
              )}

              {authEvent && (
                <div role="status" className="mt-4 space-y-2.5 rounded-2xl border border-[#0099FF]/20 bg-[#0099FF]/5 px-4 py-3.5 text-[13.5px] leading-relaxed text-[var(--text-secondary)]">
                  {authEvent.message && <p>{authEvent.message}</p>}
                  {authEvent.instructions && <p>{authEvent.instructions}</p>}
                  {authEvent.type === 'device_code' && (
                    <div className="flex flex-wrap items-center gap-2.5">
                      <code className="rounded-lg bg-black/25 px-3 py-1 font-mono-tabular text-[15px] tracking-wide text-[var(--text-primary)]">{authEvent.userCode}</code>
                      {authEvent.userCode && (
                        <button
                          type="button"
                          onClick={() => {
                            void navigator.clipboard?.writeText(authEvent.userCode ?? '').then(() => {
                              setCopiedDeviceCode(true);
                              window.setTimeout(() => setCopiedDeviceCode(false), 2000);
                            }).catch(() => undefined);
                          }}
                          className="inline-flex h-9 items-center gap-1.5 rounded-full border border-[var(--border-hairline)] bg-[var(--bg-elevated)] px-3 text-[12.5px] font-medium text-[var(--text-primary)] transition-colors hover:bg-[var(--bg-hover)]"
                        >
                          {copiedDeviceCode ? <Check className="h-3.5 w-3.5 text-emerald-400" /> : <Copy className="h-3.5 w-3.5" />}
                          {copiedDeviceCode ? 'Copied' : 'Copy code'}
                        </button>
                      )}
                      {authEvent.verificationUri && (
                        <a href={authEvent.verificationUri} target="_blank" rel="noreferrer" className="inline-flex h-9 items-center gap-1.5 rounded-full bg-[#0099FF] px-4 text-[13px] font-semibold text-white transition-colors hover:bg-[#1AA6FF]">
                          Open sign-in page <ExternalLink className="h-3.5 w-3.5" />
                        </a>
                      )}
                    </div>
                  )}
                  {authEvent.type === 'auth_url' && authEvent.url && (
                    <a href={authEvent.url} target="_blank" rel="noreferrer" className="inline-flex h-9 items-center gap-1.5 rounded-full bg-[#0099FF] px-4 text-[13px] font-semibold text-white transition-colors hover:bg-[#1AA6FF]">
                      Continue sign-in in browser <ExternalLink className="h-3.5 w-3.5" />
                    </a>
                  )}
                  {authEvent.links?.map((link) => (
                    <a key={link.url} href={link.url} target="_blank" rel="noreferrer" className="mr-4 inline-flex items-center gap-1.5 text-[13.5px] font-medium text-[#7CC8FF] hover:underline">
                      {link.label ?? 'Open link'} <ExternalLink className="h-3.5 w-3.5" />
                    </a>
                  ))}
                </div>
              )}

              {prompt && (
                <form onSubmit={(event) => void submitPrompt(event)} className="mt-4 rounded-2xl border border-[#0099FF]/25 bg-[#0099FF]/5 p-4 sm:p-5">
                  <div className="flex items-start justify-between gap-3">
                    <div>
                      <h3 className="text-[15px] font-semibold text-[var(--text-primary)]">
                        {activeProviderName ? `Finish connecting ${activeProviderName}` : 'Finish connecting'}
                      </h3>
                      <p className="mt-1 text-[13px] leading-relaxed text-[var(--text-secondary)]">
                        {prompt.details.type === 'secret'
                          ? 'Paste your credential below. It is stored encrypted on this server.'
                          : prompt.details.type === 'manual_code'
                            ? 'Open the sign-in button above. If your browser lands on a localhost page that cannot load, copy the full URL from its address bar and paste it below.'
                            : allowsEmptyPrompt(prompt.details)
                              ? 'Leave the field blank to use the default option, then press Continue.'
                              : 'Enter the code or value requested by your provider.'}
                      </p>
                    </div>
                    <button type="button" onClick={() => void cancelLogin()} disabled={promptBusy} className={`${QUIET_BUTTON} h-8 px-3`}>
                      Cancel
                    </button>
                  </div>
                  <label htmlFor="provider-login-prompt" className="mt-4 block text-[14px] font-medium text-[var(--text-primary)]">
                    {prompt.details.message}
                  </label>
                  {prompt.details.type === 'select' ? (
                    <select
                      id="provider-login-prompt"
                      value={response}
                      onChange={(event) => setResponse(event.target.value)}
                      className={`${FIELD_CLASS} mt-2`}
                    >
                      <option value="">Choose an option</option>
                      {prompt.details.options?.map((option) => (
                        <option key={option.id} value={option.id}>
                          {option.label}{option.description ? ` - ${option.description}` : ''}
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
                      className={`${FIELD_CLASS} mt-2`}
                    />
                  )}
                  <div className="mt-4 flex justify-end">
                    <button
                      type="submit"
                      disabled={(!allowsEmptyPrompt(prompt.details) && !response.trim()) || promptBusy}
                      className="inline-flex h-9 items-center gap-2 rounded-full bg-[#0099FF] px-5 text-[13.5px] font-semibold text-white transition-colors hover:bg-[#1AA6FF] disabled:opacity-50"
                    >
                      {promptBusy && <LoaderCircle className="h-4 w-4 animate-spin" />}
                      {promptBusy ? 'Connecting…' : 'Continue'}
                    </button>
                  </div>
                </form>
              )}

              {loading ? (
                <div className="flex items-center justify-center gap-2.5 py-16 text-[14px] text-[var(--text-secondary)]">
                  <LoaderCircle className="h-[18px] w-[18px] animate-spin" />
                  Loading providers…
                </div>
              ) : filteredProviders.length === 0 ? (
                <div className="mt-6 rounded-2xl border border-dashed border-[var(--border-strong)] px-5 py-10 text-center">
                  <p className="text-[15px] font-semibold text-[var(--text-primary)]">No providers match “{query.trim()}”.</p>
                  <p className="mx-auto mt-2 max-w-md text-[13.5px] leading-relaxed text-[var(--text-secondary)]">
                    Try a different name, or connect the service directly with a custom endpoint.
                  </p>
                  <button type="button" onClick={openNewCustomEndpoint} className={`${PRIMARY_BUTTON} mt-4`}>
                    <Plus className="h-4 w-4" />
                    Add custom endpoint
                  </button>
                </div>
              ) : (
                <div className="mt-5 space-y-6">
                  {(groupedProviders.connected.length > 0 || !isSearching) && (
                    <section>
                      <div className="mb-2.5 flex items-center justify-between gap-3">
                        <h3 className="text-[14px] font-semibold text-[var(--text-primary)]">Your connections</h3>
                        {groupedProviders.connected.length > 0 && (
                          <span className="text-[13px] text-[var(--text-secondary)]">{groupedProviders.connected.length} connected</span>
                        )}
                      </div>
                      {groupedProviders.connected.length > 0 ? (
                        <div className="divide-y divide-[var(--border-hairline)] overflow-hidden rounded-2xl border border-[var(--border-hairline)] bg-[var(--bg-input)]">
                          {groupedProviders.connected.map(renderProviderRow)}
                        </div>
                      ) : (
                        <div className="rounded-2xl border border-dashed border-[var(--border-strong)] px-5 py-5 text-center text-[13.5px] leading-relaxed text-[var(--text-secondary)]">
                          Nothing connected yet. Pick a provider below to get started.
                        </div>
                      )}
                    </section>
                  )}

                  {visibleAvailable.length > 0 && (
                    <section>
                      <div className="mb-2.5 flex items-center justify-between gap-3">
                        <h3 className="text-[14px] font-semibold text-[var(--text-primary)]">
                          {isSearching ? 'Matching providers' : 'Choose a provider'}
                        </h3>
                        <span className="text-[13px] text-[var(--text-secondary)]">
                          {isSearching || showAllProviders
                            ? `${groupedProviders.available.length} available`
                            : `Showing ${visibleAvailable.length} of ${groupedProviders.available.length}`}
                        </span>
                      </div>
                      <div className="divide-y divide-[var(--border-hairline)] overflow-hidden rounded-2xl border border-[var(--border-hairline)] bg-[var(--bg-input)]">
                        {visibleAvailable.map(renderProviderRow)}
                      </div>
                      {hiddenAvailableCount > 0 && (
                        <button
                          type="button"
                          onClick={() => setShowAllProviders(true)}
                          className="mt-3 flex h-10 w-full items-center justify-center gap-1.5 rounded-full border border-[var(--border-hairline)] px-4 text-[13px] font-medium text-[var(--text-primary)] transition-colors hover:bg-[var(--bg-hover)]"
                        >
                          Show all {groupedProviders.available.length} providers
                          <ChevronDown className="h-4 w-4" />
                        </button>
                      )}
                    </section>
                  )}

                  {groupedProviders.setupNeeded.length > 0 && (isSearching ? (
                    <section>
                      <div className="mb-2.5">
                        <h3 className="text-[14px] font-semibold text-[var(--text-primary)]">Needs extra setup</h3>
                        <p className="mt-1 text-[13px] leading-relaxed text-[var(--text-secondary)]">
                          These providers need cloud credentials or a compatible custom endpoint.
                        </p>
                      </div>
                      <div className="divide-y divide-[var(--border-hairline)] overflow-hidden rounded-2xl border border-[var(--border-hairline)] bg-[var(--bg-input)]">
                        {groupedProviders.setupNeeded.map(renderProviderRow)}
                      </div>
                    </section>
                  ) : (
                    <details className="group rounded-2xl border border-[var(--border-hairline)] bg-[var(--bg-input)] px-4 py-3.5">
                      <summary className="flex cursor-pointer list-none items-center justify-between gap-2 text-[13.5px] font-medium text-[var(--text-primary)]">
                        <span>Other providers that need extra setup ({groupedProviders.setupNeeded.length})</span>
                        <ChevronDown className="h-4 w-4 shrink-0 text-[var(--text-secondary)] transition-transform group-open:rotate-180" />
                      </summary>
                      <p className="mt-2 text-[13px] leading-relaxed text-[var(--text-secondary)]">
                        These providers need cloud credentials or a compatible custom endpoint.
                      </p>
                      <div className="mt-3 divide-y divide-[var(--border-hairline)] overflow-hidden rounded-2xl border border-[var(--border-hairline)] bg-[var(--bg-panel)]">
                        {groupedProviders.setupNeeded.map(renderProviderRow)}
                      </div>
                    </details>
                  ))}
                </div>
              )}
            </>
          )}
        </div>
      </div>
    </div>
  );
}
