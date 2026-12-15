import type { PiAuthMethod, PiProviderOption } from '@takt/shared';

export interface ProviderVisualMeta {
  description: string;
  color: string;
  priority: number;
  keywords: string[];
}

interface CatalogEntry {
  description: string;
  color: string;
  priority: number;
  keywords?: string[];
}

const PROVIDER_CATALOG: Record<string, CatalogEntry> = {
  openai: {
    description: 'GPT models, with an API key or ChatGPT sign-in.',
    color: '#10A37F',
    priority: 1,
    keywords: ['gpt', 'chatgpt', 'codex'],
  },
  'openai-codex': {
    description: 'Use your ChatGPT Plus or Pro plan.',
    color: '#10A37F',
    priority: 2,
    keywords: ['gpt', 'chatgpt', 'codex', 'subscription'],
  },
  anthropic: {
    description: 'Claude models, with an API key or Claude Pro/Max sign-in.',
    color: '#D97757',
    priority: 3,
    keywords: ['claude', 'sonnet', 'opus', 'haiku'],
  },
  google: {
    description: 'Gemini models with a Google AI Studio key.',
    color: '#4285F4',
    priority: 4,
    keywords: ['gemini', 'google', 'ai studio'],
  },
  openrouter: {
    description: 'One key for hundreds of models from many providers.',
    color: '#8B5CF6',
    priority: 5,
    keywords: ['router', 'many models', 'aggregator'],
  },
  groq: {
    description: 'Fast hosted open models with a Groq key.',
    color: '#F55036',
    priority: 6,
    keywords: ['llama', 'fast', 'inference'],
  },
  deepseek: {
    description: 'DeepSeek models for coding and reasoning.',
    color: '#4D6BFE',
    priority: 7,
    keywords: ['deepseek', 'reasoner'],
  },
  mistral: {
    description: 'Mistral and Codestral models.',
    color: '#FF7000',
    priority: 8,
    keywords: ['codestral', 'magistral'],
  },
  xai: {
    description: 'xAI models with an API key or X subscription.',
    color: '#9CA3AF',
    priority: 9,
    keywords: ['grok', 'subscription'],
  },
  cerebras: {
    description: 'Very fast inference for popular open models.',
    color: '#F59E0B',
    priority: 10,
    keywords: ['fast', 'llama'],
  },
  together: {
    description: 'Open models hosted by Together AI.',
    color: '#0EA5E9',
    priority: 11,
    keywords: ['llama', 'open source'],
  },
  fireworks: {
    description: 'Fast hosting for open models.',
    color: '#EF4444',
    priority: 12,
    keywords: ['llama', 'open source'],
  },
  huggingface: {
    description: 'Use a Hugging Face token to access hosted models.',
    color: '#FFD21E',
    priority: 13,
    keywords: ['hf', 'inference', 'token'],
  },
  'github-copilot': {
    description: 'Use your GitHub Copilot subscription.',
    color: '#A78BFA',
    priority: 14,
    keywords: ['github', 'copilot', 'subscription'],
  },
  moonshotai: {
    description: 'Kimi models from Moonshot AI.',
    color: '#38BDF8',
    priority: 15,
    keywords: ['kimi', 'moonshot'],
  },
  minimax: {
    description: 'MiniMax models with an API key.',
    color: '#F472B6',
    priority: 16,
    keywords: ['minimax'],
  },
  nvidia: {
    description: 'NVIDIA-hosted open models.',
    color: '#76B900',
    priority: 17,
    keywords: ['nim', 'llama'],
  },
  zai: {
    description: 'Z.AI models with an API key.',
    color: '#22D3EE',
    priority: 18,
    keywords: ['glm'],
  },
  'amazon-bedrock': {
    description: 'Amazon Bedrock models using AWS credentials or a bearer token.',
    color: '#FF9900',
    priority: 19,
    keywords: ['aws', 'bedrock', 'claude', 'llama'],
  },
  azure: {
    description: 'Azure OpenAI deployments with an Azure key.',
    color: '#0078D4',
    priority: 20,
    keywords: ['microsoft', 'azure', 'openai'],
  },
  'google-vertex': {
    description: 'Gemini models through Google Cloud Vertex AI.',
    color: '#4285F4',
    priority: 21,
    keywords: ['gcp', 'vertex', 'gemini'],
  },
  'vercel-ai-gateway': {
    description: 'One gateway for models across providers.',
    color: '#A1A1AA',
    priority: 22,
    keywords: ['vercel', 'gateway'],
  },
  baseten: {
    description: 'Hosted open models from Baseten.',
    color: '#34D399',
    priority: 23,
    keywords: ['open models'],
  },
};

const FALLBACK_COLORS = ['#0099FF', '#8B5CF6', '#10B981', '#F59E0B', '#EC4899', '#38BDF8', '#F97316'];

function hashString(value: string): number {
  let hash = 0;
  for (let index = 0; index < value.length; index += 1) {
    hash = ((hash << 5) - hash + value.charCodeAt(index)) | 0;
  }
  return Math.abs(hash);
}

function endpointHost(baseUrl: string | undefined): string {
  if (!baseUrl) return 'Custom endpoint';
  try {
    return new URL(baseUrl).host;
  } catch {
    return baseUrl;
  }
}

export function getProviderVisualMeta(provider: PiProviderOption): ProviderVisualMeta {
  if (provider.custom) {
    const host = endpointHost(provider.baseUrl);
    const modelCount = provider.models?.length ?? 0;
    const modelLabel = modelCount === 1 ? '1 model' : `${modelCount} models`;
    return {
      description: modelCount > 0 ? `${host} · ${modelLabel}` : host,
      color: '#0099FF',
      priority: 0,
      keywords: [
        'custom',
        'endpoint',
        'openai compatible',
        'local',
        provider.baseUrl ?? '',
        ...(provider.models ?? []),
        ...(provider.modelOptions ?? []).flatMap((model) => [model.id, model.name]),
      ],
    };
  }
  const entry = PROVIDER_CATALOG[provider.id];
  if (entry) {
    return {
      description: entry.description,
      color: entry.color,
      priority: entry.priority,
      keywords: entry.keywords ?? [],
    };
  }
  const hasOauth = provider.authMethods.some((method) => method.type === 'oauth');
  const hasApiKey = provider.authMethods.some((method) => method.type === 'api_key');
  const description = hasOauth && hasApiKey
    ? `Connect with an API key or sign in to ${provider.name}.`
    : hasOauth
      ? `Sign in to use ${provider.name}.`
      : hasApiKey
        ? `Connect with your ${provider.name} API key.`
        : `${provider.name} needs additional cloud setup or a custom endpoint.`;
  return {
    description,
    color: FALLBACK_COLORS[hashString(provider.id) % FALLBACK_COLORS.length] ?? '#0099FF',
    priority: 100,
    keywords: provider.authMethods.map((method) => method.label),
  };
}

export function getProviderInitials(provider: PiProviderOption): string {
  const words = provider.name.replace(/[()]/g, ' ').split(/\s+/).filter(Boolean);
  if (words.length >= 2) {
    return `${words[0]?.[0] ?? ''}${words[1]?.[0] ?? ''}`.toUpperCase();
  }
  return provider.name.slice(0, 2).toUpperCase();
}

export function providerMatchesQuery(provider: PiProviderOption, query: string): boolean {
  const tokens = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  if (tokens.length === 0) return true;
  const meta = getProviderVisualMeta(provider);
  const haystack = [
    provider.name,
    provider.id,
    provider.baseUrl,
    provider.apiType,
    ...(provider.models ?? []),
    ...(provider.modelOptions ?? []).flatMap((model) => [model.id, model.name]),
    ...provider.authMethods.flatMap((method) => [method.label, method.type === 'oauth' ? 'oauth sign in subscription' : 'api key']),
    meta.description,
    ...meta.keywords,
  ]
    .filter(Boolean)
    .join(' ')
    .toLowerCase();
  return tokens.every((token) => haystack.includes(token));
}

export function compareProvidersForDisplay(a: PiProviderOption, b: PiProviderOption): number {
  const priorityDiff = getProviderVisualMeta(a).priority - getProviderVisualMeta(b).priority;
  if (priorityDiff !== 0) return priorityDiff;
  return a.name.localeCompare(b.name);
}

export function sortProvidersForDisplay(providers: PiProviderOption[]): PiProviderOption[] {
  return [...providers].sort(compareProvidersForDisplay);
}

export function authMethodButtonLabel(provider: PiProviderOption, method: PiAuthMethod): string {
  if (method.type === 'api_key') return 'Connect with API key';
  const cleaned = method.label.replace(/\s*\([^)]*\)\s*/g, ' ').replace(/\s+OAuth$/i, '').trim();
  return `Sign in with ${cleaned || provider.name}`;
}
