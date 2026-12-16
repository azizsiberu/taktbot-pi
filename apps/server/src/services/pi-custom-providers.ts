import crypto from 'node:crypto';
import { eq } from 'drizzle-orm';
import type { CredentialStore } from '@earendil-works/pi-ai';
import { ModelRuntime } from '@earendil-works/pi-coding-agent';
import {
  DEFAULT_CUSTOM_MODEL_CONTEXT_WINDOW,
  DEFAULT_CUSTOM_MODEL_MAX_TOKENS,
  inferCustomModelCapabilities,
  normalizePiModelModalities,
  parsePiModelModality,
  type PiCustomApiType,
  type PiCustomDiscoverInput,
  type PiCustomDiscoverResponse,
  type PiCustomEndpointInput,
  type PiCustomEndpointModel,
  type PiCustomEndpointModelInput,
  type PiModelCapabilitySource,
  type PiModelInputModality,
} from '@takt/shared';
import type { TaktDb } from '../db/index.js';
import { appMeta } from '../db/schema.js';

const PI_CUSTOM_ENDPOINTS_META_KEY = 'pi_custom_endpoints_v1';
const CUSTOM_ENDPOINT_NO_KEY = 'takt-local-endpoint';
const MAX_MODELS = 50;
const MAX_DISCOVERED_MODELS = 500;
const DISCOVER_TIMEOUT_MS = 8_000;
const OLLAMA_SHOW_TIMEOUT_MS = 1_500;
const OLLAMA_SHOW_MAX_MODELS = 12;
const MIN_CONTEXT_WINDOW = 1_024;
const MAX_CONTEXT_WINDOW = 10_000_000;
const MIN_MAX_TOKENS = 128;
const MAX_MAX_TOKENS = 2_000_000;

export const PI_CUSTOM_API_TYPES: readonly PiCustomApiType[] = [
  'openai-completions',
  'openai-responses',
  'anthropic-messages',
  'google-generative-ai',
  'mistral-conversations',
];

const PI_CUSTOM_API_TYPE_SET = new Set<string>(PI_CUSTOM_API_TYPES);
const DETECTION_SOURCE_SET = new Set<string>(['endpoint', 'catalog', 'heuristic', 'manual']);
const PREFERRED_CATALOG_PROVIDERS = new Set([
  'openai',
  'anthropic',
  'google',
  'google-gemini-cli',
  'mistral',
  'xai',
  'deepseek',
  'openrouter',
  'groq',
]);

export interface StoredCustomModel {
  id: string;
  name: string;
  input: PiModelInputModality[];
  reasoning: boolean;
  contextWindow: number;
  maxTokens: number;
  detectionSource?: PiModelCapabilitySource;
}

export interface StoredPiCustomEndpoint {
  id: string;
  name: string;
  baseUrl: string;
  apiType: PiCustomApiType;
  models: StoredCustomModel[];
  createdAt: string;
  updatedAt: string;
}

export interface CatalogModelMetadata {
  provider: string;
  id: string;
  name?: string;
  input: readonly string[];
  reasoning: boolean;
  contextWindow: number;
  maxTokens: number;
}

interface ValidatedCustomModelInput {
  id: string;
  name: string;
  input?: PiModelInputModality[];
  reasoning?: boolean;
  contextWindow?: number;
  maxTokens?: number;
  detectionSource?: PiModelCapabilitySource;
}

interface EncryptedCustomEndpoints {
  ciphertext: string;
  iv: string;
  tag: string;
}

export class PiCustomEndpointValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'PiCustomEndpointValidationError';
  }
}

export class PiCustomEndpointNotFoundError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'PiCustomEndpointNotFoundError';
  }
}

let cachedBuiltinCatalogPromise: Promise<Map<string, CatalogModelMetadata>> | null = null;

function isPreferredCatalogProvider(provider: string): boolean {
  return PREFERRED_CATALOG_PROVIDERS.has(provider.toLowerCase());
}

export function buildCatalogModelIndex(
  models: readonly CatalogModelMetadata[]
): Map<string, CatalogModelMetadata> {
  const exact = new Map<string, CatalogModelMetadata>();
  const secondary = new Map<string, CatalogModelMetadata>();

  const setWithPreference = (
    target: Map<string, CatalogModelMetadata>,
    key: string,
    candidate: CatalogModelMetadata
  ) => {
    const existing = target.get(key);
    if (!existing) {
      target.set(key, candidate);
      return;
    }
    const existingPreferred = isPreferredCatalogProvider(existing.provider);
    const candidatePreferred = isPreferredCatalogProvider(candidate.provider);
    if (candidatePreferred && !existingPreferred) {
      target.set(key, candidate);
    }
  };

  for (const model of models) {
    if (!model.id || model.provider.startsWith('custom-')) continue;
    const idLower = model.id.trim().toLowerCase();
    const providerLower = model.provider.trim().toLowerCase();
    if (!idLower) continue;

    setWithPreference(exact, idLower, model);
    if (providerLower) {
      setWithPreference(exact, `${providerLower}/${idLower}`, model);
    }
    if (idLower.includes('/')) {
      const tail = idLower.slice(idLower.lastIndexOf('/') + 1);
      if (tail) setWithPreference(secondary, tail, model);
    }
  }

  for (const [key, value] of secondary.entries()) {
    if (!exact.has(key)) exact.set(key, value);
  }
  return exact;
}

async function getBuiltinPiCatalogIndex(): Promise<Map<string, CatalogModelMetadata>> {
  if (!cachedBuiltinCatalogPromise) {
    cachedBuiltinCatalogPromise = ModelRuntime.create({
      modelsPath: null,
      allowModelNetwork: false,
      refreshOnCreate: false,
    })
      .then((runtime) => buildCatalogModelIndex(runtime.getModels()))
      .catch(() => new Map<string, CatalogModelMetadata>());
  }
  return cachedBuiltinCatalogPromise;
}

function stripRoutingSuffix(value: string): string {
  return value
    .replace(/@[0-9a-z._-]+$/i, '')
    .replace(/:(?:free|nitro|extended|online|floor|exacto|thinking)$/i, '');
}

export function lookupCatalogModel(
  index: ReadonlyMap<string, CatalogModelMetadata>,
  modelId: string
): CatalogModelMetadata | undefined {
  const raw = modelId.trim().toLowerCase();
  if (!raw) return undefined;

  const candidates = new Set<string>();
  const addVariants = (value: string) => {
    const trimmed = value.trim();
    if (!trimmed) return;
    candidates.add(trimmed);
    const stripped = stripRoutingSuffix(trimmed);
    if (stripped) candidates.add(stripped);
    const hyphenated = stripped.replace(/(\d)\.(\d)/g, '$1-$2');
    if (hyphenated) candidates.add(hyphenated);
  };

  addVariants(raw);
  if (raw.startsWith('models/')) {
    addVariants(raw.slice('models/'.length));
  }
  if (raw.includes('/')) {
    addVariants(raw.slice(raw.lastIndexOf('/') + 1));
  }

  for (const candidate of candidates) {
    const match = index.get(candidate);
    if (match) return match;
  }
  return undefined;
}

export function resolveCustomModelCapabilities(
  modelId: string,
  apiType: PiCustomApiType,
  catalogIndex?: ReadonlyMap<string, CatalogModelMetadata>
): {
  input: PiModelInputModality[];
  reasoning: boolean;
  contextWindow: number;
  maxTokens: number;
  detectionSource: 'catalog' | 'heuristic';
} {
  const heuristic = inferCustomModelCapabilities(modelId, apiType);
  const catalogMatch = catalogIndex ? lookupCatalogModel(catalogIndex, modelId) : undefined;
  if (!catalogMatch) {
    return {
      ...heuristic,
      detectionSource: 'heuristic',
    };
  }

  const modalities = new Set<PiModelInputModality>(['text']);
  const catalogHasImage = catalogMatch.input.some((entry) => entry.toLowerCase() === 'image');
  if (catalogHasImage) modalities.add('image');
  for (const modality of heuristic.input) {
    if (modality === 'audio' || modality === 'video') {
      modalities.add(modality);
    } else if (modality === 'pdf' && catalogHasImage) {
      modalities.add('pdf');
    }
  }

  return {
    input: normalizePiModelModalities([...modalities]),
    reasoning: Boolean(catalogMatch.reasoning),
    contextWindow:
      Number.isFinite(catalogMatch.contextWindow) && catalogMatch.contextWindow >= MIN_CONTEXT_WINDOW
        ? Math.round(catalogMatch.contextWindow)
        : heuristic.contextWindow,
    maxTokens:
      Number.isFinite(catalogMatch.maxTokens) && catalogMatch.maxTokens >= MIN_MAX_TOKENS
        ? Math.round(catalogMatch.maxTokens)
        : heuristic.maxTokens,
    detectionSource: 'catalog',
  };
}

export function toPublicCustomModel(model: StoredCustomModel): PiCustomEndpointModel {
  return {
    id: model.id,
    name: model.name,
    input: normalizePiModelModalities(model.input),
    reasoning: Boolean(model.reasoning),
    contextWindow: model.contextWindow,
    maxTokens: model.maxTokens,
    ...(model.detectionSource ? { detectionSource: model.detectionSource } : {}),
  };
}

function hydrateStoredCustomModel(
  raw: Partial<StoredCustomModel> & { id: string; name?: string },
  apiType: PiCustomApiType,
  catalogIndex?: ReadonlyMap<string, CatalogModelMetadata>
): StoredCustomModel {
  const id = raw.id;
  const name = raw.name?.trim() || id;
  const hasStoredInput = Array.isArray(raw.input) && raw.input.length > 0;
  if (hasStoredInput) {
    const contextWindow =
      typeof raw.contextWindow === 'number' &&
      Number.isFinite(raw.contextWindow) &&
      raw.contextWindow >= MIN_CONTEXT_WINDOW
        ? Math.round(raw.contextWindow)
        : DEFAULT_CUSTOM_MODEL_CONTEXT_WINDOW;
    const maxTokens =
      typeof raw.maxTokens === 'number' &&
      Number.isFinite(raw.maxTokens) &&
      raw.maxTokens >= MIN_MAX_TOKENS
        ? Math.round(raw.maxTokens)
        : DEFAULT_CUSTOM_MODEL_MAX_TOKENS;
    return {
      id,
      name,
      input: normalizePiModelModalities(raw.input),
      reasoning: Boolean(raw.reasoning),
      contextWindow,
      maxTokens,
      ...(raw.detectionSource && DETECTION_SOURCE_SET.has(raw.detectionSource)
        ? { detectionSource: raw.detectionSource }
        : {}),
    };
  }

  // Legacy stored custom model (saved before capability detection existed):
  // hydrate capabilities automatically so vision/reasoning/limits work seamlessly.
  const resolved = resolveCustomModelCapabilities(id, apiType, catalogIndex);
  const storedContext =
    typeof raw.contextWindow === 'number' &&
    Number.isFinite(raw.contextWindow) &&
    raw.contextWindow >= MIN_CONTEXT_WINDOW &&
    raw.contextWindow !== DEFAULT_CUSTOM_MODEL_CONTEXT_WINDOW
      ? Math.round(raw.contextWindow)
      : resolved.contextWindow;
  const storedMaxTokens =
    typeof raw.maxTokens === 'number' &&
    Number.isFinite(raw.maxTokens) &&
    raw.maxTokens >= MIN_MAX_TOKENS &&
    raw.maxTokens !== DEFAULT_CUSTOM_MODEL_MAX_TOKENS
      ? Math.round(raw.maxTokens)
      : resolved.maxTokens;

  return {
    id,
    name,
    input: resolved.input,
    reasoning: Boolean(raw.reasoning) || resolved.reasoning,
    contextWindow: storedContext,
    maxTokens: storedMaxTokens,
    detectionSource: resolved.detectionSource,
  };
}

function hydrateStoredCustomEndpoint(
  endpoint: StoredPiCustomEndpoint,
  catalogIndex?: ReadonlyMap<string, CatalogModelMetadata>
): StoredPiCustomEndpoint {
  return {
    ...endpoint,
    models: endpoint.models.map((model) =>
      hydrateStoredCustomModel(model, endpoint.apiType, catalogIndex)
    ),
  };
}

function deriveCustomEndpointKey(sessionSecret: string): Buffer {
  return crypto.createHash('sha256').update(`takt:pi-custom-endpoints:${sessionSecret}`).digest();
}

function encryptCustomEndpoints(endpoints: StoredPiCustomEndpoint[], sessionSecret: string): EncryptedCustomEndpoints {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', deriveCustomEndpointKey(sessionSecret), iv);
  const ciphertext = Buffer.concat([cipher.update(JSON.stringify(endpoints), 'utf8'), cipher.final()]);
  return { ciphertext: ciphertext.toString('base64'), iv: iv.toString('base64'), tag: cipher.getAuthTag().toString('base64') };
}

function decryptCustomEndpoints(stored: EncryptedCustomEndpoints, sessionSecret: string): StoredPiCustomEndpoint[] {
  const decipher = crypto.createDecipheriv('aes-256-gcm', deriveCustomEndpointKey(sessionSecret), Buffer.from(stored.iv, 'base64'));
  decipher.setAuthTag(Buffer.from(stored.tag, 'base64'));
  const plain = Buffer.concat([decipher.update(Buffer.from(stored.ciphertext, 'base64')), decipher.final()]).toString('utf8');
  const parsed: unknown = JSON.parse(plain);
  if (!Array.isArray(parsed)) throw new Error('Stored custom endpoints are invalid.');
  return (parsed as StoredPiCustomEndpoint[]).map((endpoint) => hydrateStoredCustomEndpoint(endpoint));
}

export function listStoredCustomPiEndpoints(db: TaktDb, sessionSecret: string): StoredPiCustomEndpoint[] {
  const row = db.select().from(appMeta).where(eq(appMeta.key, PI_CUSTOM_ENDPOINTS_META_KEY)).get();
  if (!row) return [];
  try {
    return decryptCustomEndpoints(JSON.parse(row.value) as EncryptedCustomEndpoints, sessionSecret);
  } catch {
    throw new Error('Stored custom endpoint settings could not be decrypted. Check the Takt session secret.');
  }
}

export function getStoredCustomPiEndpoint(db: TaktDb, sessionSecret: string, providerId: string): StoredPiCustomEndpoint | undefined {
  return listStoredCustomPiEndpoints(db, sessionSecret).find((endpoint) => endpoint.id === providerId);
}

function writeStoredCustomPiEndpoints(db: TaktDb, sessionSecret: string, endpoints: StoredPiCustomEndpoint[]): void {
  const value = JSON.stringify(encryptCustomEndpoints(endpoints, sessionSecret));
  db.insert(appMeta).values({ key: PI_CUSTOM_ENDPOINTS_META_KEY, value }).onConflictDoUpdate({
    target: appMeta.key,
    set: { value },
  }).run();
}

function validateBaseUrl(value: unknown): string {
  if (typeof value !== 'string' || !value.trim()) {
    throw new PiCustomEndpointValidationError('Enter an endpoint URL.');
  }
  const trimmed = value.trim();
  if (trimmed.length > 2048) {
    throw new PiCustomEndpointValidationError('Endpoint URL is too long.');
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new PiCustomEndpointValidationError('Enter a valid endpoint URL, including http:// or https://.');
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new PiCustomEndpointValidationError('Endpoint URL must start with http:// or https://.');
  }
  if (parsed.username || parsed.password) {
    throw new PiCustomEndpointValidationError('Do not put credentials in the endpoint URL. Add the API key in the API key field instead.');
  }
  if (parsed.hash) {
    throw new PiCustomEndpointValidationError('Endpoint URL cannot include a # fragment.');
  }
  return trimmed.replace(/\/+$/, '');
}

function validateOptionalApiKey(value: unknown): string | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== 'string') {
    throw new PiCustomEndpointValidationError('API key must be text.');
  }
  const trimmedKey = value.trim();
  if (trimmedKey.length > 8192 || /[\r\n\t]/.test(trimmedKey)) {
    throw new PiCustomEndpointValidationError('API key is invalid.');
  }
  return trimmedKey || undefined;
}

function parseBoundedInt(value: unknown, min: number, max: number): number | undefined {
  if (typeof value !== 'number' || !Number.isFinite(value)) return undefined;
  const rounded = Math.round(value);
  if (rounded < min || rounded > max) return undefined;
  return rounded;
}

function validateModels(value: unknown): ValidatedCustomModelInput[] {
  const raw = typeof value === 'string'
    ? value.split(/[\n,]+/)
    : Array.isArray(value)
      ? value
      : null;
  if (!raw) {
    throw new PiCustomEndpointValidationError('Add at least one model ID.');
  }
  const models: ValidatedCustomModelInput[] = [];
  const seen = new Set<string>();
  for (const item of raw) {
    let rawId: unknown;
    let rawName: unknown;
    let rawInput: unknown;
    let rawReasoning: unknown;
    let rawContextWindow: unknown;
    let rawMaxTokens: unknown;
    let rawDetectionSource: unknown;

    if (typeof item === 'string') {
      rawId = item;
    } else if (item && typeof item === 'object' && !Array.isArray(item)) {
      const record = item as Record<string, unknown>;
      rawId = record.id;
      rawName = record.name;
      rawInput = record.input;
      rawReasoning = record.reasoning;
      rawContextWindow = record.contextWindow;
      rawMaxTokens = record.maxTokens;
      rawDetectionSource = record.detectionSource;
    } else {
      continue;
    }
    if (typeof rawId !== 'string') continue;
    const id = rawId.trim();
    if (!id) continue;
    if (id.length > 200 || /[\r\n\t]/.test(id)) {
      throw new PiCustomEndpointValidationError('One of the model IDs is invalid.');
    }
    if (seen.has(id)) continue;
    const name = typeof rawName === 'string' ? rawName.trim() : '';
    if (name && (name.length > 120 || /[\r\n\t]/.test(name))) {
      throw new PiCustomEndpointValidationError('One of the model display names is invalid.');
    }

    let input: PiModelInputModality[] | undefined;
    if (rawInput !== undefined) {
      if (!Array.isArray(rawInput)) {
        throw new PiCustomEndpointValidationError('Model input modalities must be a list.');
      }
      const parsed: PiModelInputModality[] = [];
      for (const entry of rawInput) {
        const modality = parsePiModelModality(entry);
        if (!modality) {
          throw new PiCustomEndpointValidationError('One of the model input modalities is not supported.');
        }
        parsed.push(modality);
      }
      input = normalizePiModelModalities(parsed);
    }

    let reasoning: boolean | undefined;
    if (rawReasoning !== undefined) {
      if (typeof rawReasoning !== 'boolean') {
        throw new PiCustomEndpointValidationError('Model reasoning capability must be true or false.');
      }
      reasoning = rawReasoning;
    }

    let contextWindow: number | undefined;
    if (rawContextWindow !== undefined && rawContextWindow !== null) {
      const parsed = parseBoundedInt(rawContextWindow, MIN_CONTEXT_WINDOW, MAX_CONTEXT_WINDOW);
      if (parsed === undefined) {
        throw new PiCustomEndpointValidationError(
          `Model context window must be between ${MIN_CONTEXT_WINDOW} and ${MAX_CONTEXT_WINDOW}.`
        );
      }
      contextWindow = parsed;
    }

    let maxTokens: number | undefined;
    if (rawMaxTokens !== undefined && rawMaxTokens !== null) {
      const parsed = parseBoundedInt(rawMaxTokens, MIN_MAX_TOKENS, MAX_MAX_TOKENS);
      if (parsed === undefined) {
        throw new PiCustomEndpointValidationError(
          `Model max output tokens must be between ${MIN_MAX_TOKENS} and ${MAX_MAX_TOKENS}.`
        );
      }
      maxTokens = parsed;
    }

    let detectionSource: PiModelCapabilitySource | undefined;
    if (rawDetectionSource !== undefined) {
      if (typeof rawDetectionSource !== 'string' || !DETECTION_SOURCE_SET.has(rawDetectionSource)) {
        throw new PiCustomEndpointValidationError('Model capability source is invalid.');
      }
      detectionSource = rawDetectionSource as PiModelCapabilitySource;
    }

    seen.add(id);
    models.push({
      id,
      name: name || id,
      ...(input ? { input } : {}),
      ...(reasoning !== undefined ? { reasoning } : {}),
      ...(contextWindow !== undefined ? { contextWindow } : {}),
      ...(maxTokens !== undefined ? { maxTokens } : {}),
      ...(detectionSource ? { detectionSource } : {}),
    });
  }
  if (models.length === 0) {
    throw new PiCustomEndpointValidationError('Add at least one model ID.');
  }
  if (models.length > MAX_MODELS) {
    throw new PiCustomEndpointValidationError(`Add ${MAX_MODELS} models or fewer for one custom endpoint.`);
  }
  return models;
}

export function validatePiCustomEndpointInput(raw: unknown): Omit<PiCustomEndpointInput, 'models'> & {
  models: ValidatedCustomModelInput[];
} {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new PiCustomEndpointValidationError('Enter the custom endpoint details.');
  }
  const input = raw as Record<string, unknown>;
  const name = typeof input.name === 'string' ? input.name.trim() : '';
  if (!name) {
    throw new PiCustomEndpointValidationError('Give this connection a name.');
  }
  if (name.length > 80 || /[\r\n\t]/.test(name)) {
    throw new PiCustomEndpointValidationError('Connection name must be 80 characters or fewer.');
  }
  const apiType = typeof input.apiType === 'string' ? input.apiType.trim() : '';
  if (!PI_CUSTOM_API_TYPE_SET.has(apiType)) {
    throw new PiCustomEndpointValidationError('Choose a supported API format.');
  }
  return {
    name,
    baseUrl: validateBaseUrl(input.baseUrl),
    apiType: apiType as PiCustomApiType,
    apiKey: validateOptionalApiKey(input.apiKey),
    models: validateModels(input.models),
  };
}

export function validatePiCustomDiscoverInput(raw: unknown): PiCustomDiscoverInput {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new PiCustomEndpointValidationError('Enter an endpoint URL and API format to detect models.');
  }
  const input = raw as Record<string, unknown>;
  const apiType = typeof input.apiType === 'string' ? input.apiType.trim() : '';
  if (!PI_CUSTOM_API_TYPE_SET.has(apiType)) {
    throw new PiCustomEndpointValidationError('Choose a supported API format.');
  }
  const providerId = typeof input.providerId === 'string' ? input.providerId.trim() || undefined : undefined;
  return {
    baseUrl: validateBaseUrl(input.baseUrl),
    apiType: apiType as PiCustomApiType,
    apiKey: validateOptionalApiKey(input.apiKey),
    ...(providerId ? { providerId } : {}),
  };
}

function sanitizeDiscoveryMessage(message: string, apiKey?: string): string {
  let clean = message
    .replace(/\b(?:sk|pk|rk)-[A-Za-z0-9_-]{12,}\b/g, '[REDACTED]')
    .replace(/\bAIza[0-9A-Za-z_-]{20,}\b/g, '[REDACTED]')
    .replace(/\bBearer\s+[A-Za-z0-9._~+/=-]{12,}\b/gi, 'Bearer [REDACTED]')
    .replace(/([?&](?:api_key|key|token|access_token)=)[^&\s]+/gi, '$1[REDACTED]');
  if (apiKey && apiKey.length >= 6) {
    clean = clean.split(apiKey).join('[REDACTED]');
  }
  return clean;
}

interface EndpointModelMetadata {
  id: string;
  name: string;
  input?: PiModelInputModality[];
  reasoning?: boolean;
  contextWindow?: number;
  maxTokens?: number;
  ownedBy?: string;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function pickBoundedInt(values: readonly unknown[], min: number, max: number): number | undefined {
  for (const value of values) {
    const parsed = parseBoundedInt(value, min, max);
    if (parsed !== undefined) return parsed;
  }
  return undefined;
}

function extractExplicitModalitiesFromEntry(raw: Record<string, unknown>): PiModelInputModality[] | undefined {
  const collected: PiModelInputModality[] = [];
  let hasExplicitSignal = false;

  const collectFromList = (list: unknown) => {
    if (!Array.isArray(list) || list.length === 0) return;
    let matched = false;
    for (const item of list) {
      const modality = parsePiModelModality(item);
      if (modality) {
        collected.push(modality);
        matched = true;
      }
    }
    if (matched) hasExplicitSignal = true;
  };

  const architecture = asRecord(raw.architecture);
  if (architecture) {
    collectFromList(architecture.input_modalities);
    if (typeof architecture.modality === 'string' && architecture.modality.trim()) {
      const inputSide = architecture.modality.split('->')[0] ?? architecture.modality;
      const tokens = inputSide.split(/[+,\s/]+/).filter(Boolean);
      collectFromList(tokens);
    }
  }

  const modalitiesObj = asRecord(raw.modalities);
  if (modalitiesObj) {
    collectFromList(modalitiesObj.input);
  }
  collectFromList(raw.input_modalities);
  collectFromList(raw.input);

  const capabilities = raw.capabilities;
  if (Array.isArray(capabilities)) {
    for (const item of capabilities) {
      if (typeof item !== 'string') continue;
      const lower = item.trim().toLowerCase();
      const modality = parsePiModelModality(lower);
      if (modality) {
        collected.push(modality);
        hasExplicitSignal = true;
      } else if (lower === 'completion' || lower === 'chat' || lower === 'tools') {
        hasExplicitSignal = true;
      }
    }
  } else {
    const capObj = asRecord(capabilities);
    if (capObj) {
      const checkBool = (keys: readonly string[], modality: PiModelInputModality) => {
        for (const key of keys) {
          if (typeof capObj[key] === 'boolean') {
            hasExplicitSignal = true;
            if (capObj[key]) collected.push(modality);
          }
        }
      };
      checkBool(['vision', 'image', 'images', 'image_input'], 'image');
      checkBool(['audio', 'audio_input'], 'audio');
      checkBool(['video', 'video_input'], 'video');
      checkBool(['pdf', 'document', 'documents', 'file', 'files'], 'pdf');
    }
  }

  const checkTopBool = (keys: readonly string[], modality: PiModelInputModality) => {
    for (const key of keys) {
      if (typeof raw[key] === 'boolean') {
        hasExplicitSignal = true;
        if (raw[key]) collected.push(modality);
      }
    }
  };
  checkTopBool(['supports_vision', 'vision', 'supports_image_input'], 'image');
  checkTopBool(['supports_audio_input', 'audio_input'], 'audio');
  checkTopBool(['supports_video_input', 'video_input'], 'video');
  checkTopBool(['supports_pdf_input', 'supports_document_input'], 'pdf');

  if (!hasExplicitSignal) return undefined;
  return normalizePiModelModalities(collected);
}

function extractExplicitReasoningFromEntry(raw: Record<string, unknown>): boolean | undefined {
  if (typeof raw.reasoning === 'boolean') return raw.reasoning;
  if (typeof raw.thinking === 'boolean') return raw.thinking;
  if (typeof raw.supports_reasoning === 'boolean') return raw.supports_reasoning;

  const capabilities = raw.capabilities;
  if (Array.isArray(capabilities)) {
    const lower = capabilities
      .filter((entry): entry is string => typeof entry === 'string')
      .map((entry) => entry.trim().toLowerCase());
    if (lower.includes('reasoning') || lower.includes('thinking')) return true;
  } else {
    const capObj = asRecord(capabilities);
    if (capObj) {
      if (typeof capObj.reasoning === 'boolean') return capObj.reasoning;
      if (typeof capObj.thinking === 'boolean') return capObj.thinking;
    }
  }

  if (Array.isArray(raw.supported_parameters)) {
    const params = raw.supported_parameters
      .filter((entry): entry is string => typeof entry === 'string')
      .map((entry) => entry.trim().toLowerCase());
    if (params.includes('reasoning') || params.includes('include_reasoning')) return true;
    if (params.length > 0) return false;
  }

  return undefined;
}

function extractEndpointModelMetadata(
  rawItem: unknown,
  apiType: PiCustomApiType
): EndpointModelMetadata | null {
  const raw = asRecord(rawItem);
  if (!raw) return null;

  let rawId = '';
  let rawName = '';

  if (apiType === 'google-generative-ai') {
    if (Array.isArray(raw.supportedGenerationMethods)) {
      const methods = raw.supportedGenerationMethods.filter((m): m is string => typeof m === 'string');
      if (methods.length > 0 && !methods.includes('generateContent')) {
        return null;
      }
    }
    const baseModelId = typeof raw.baseModelId === 'string' ? raw.baseModelId.trim() : '';
    const fullName = typeof raw.name === 'string' ? raw.name.trim() : '';
    const strippedName = fullName.replace(/^models\//i, '');
    const idField = typeof raw.id === 'string' ? raw.id.trim() : '';
    rawId = strippedName || baseModelId || idField;
    rawName =
      typeof raw.displayName === 'string' && raw.displayName.trim()
        ? raw.displayName.trim()
        : rawId;
  } else {
    const idCandidate =
      typeof raw.id === 'string'
        ? raw.id
        : typeof raw.model === 'string'
          ? raw.model
          : typeof raw.name === 'string'
            ? raw.name
            : '';
    rawId = idCandidate.trim();
    const displayCandidate =
      typeof raw.display_name === 'string'
        ? raw.display_name
        : typeof raw.displayName === 'string'
          ? raw.displayName
          : typeof raw.name === 'string' && raw.name.trim() !== rawId
            ? raw.name
            : '';
    rawName = displayCandidate.trim() || rawId;
  }

  if (!rawId || rawId.length > 200 || /[\r\n\t]/.test(rawId)) return null;
  const name = rawName.length <= 120 && !/[\r\n\t]/.test(rawName) ? rawName : rawId;

  const topProvider = asRecord(raw.top_provider);
  const contextWindow = pickBoundedInt(
    [
      raw.context_length,
      raw.context_window,
      raw.contextWindow,
      raw.max_model_len,
      raw.max_context_length,
      raw.max_input_tokens,
      raw.inputTokenLimit,
      raw.input_token_limit,
      topProvider?.context_length,
    ],
    MIN_CONTEXT_WINDOW,
    MAX_CONTEXT_WINDOW
  );
  const maxTokens = pickBoundedInt(
    [
      topProvider?.max_completion_tokens,
      raw.max_completion_tokens,
      raw.max_output_tokens,
      raw.outputTokenLimit,
      raw.output_token_limit,
      raw.max_tokens,
      raw.maxTokens,
    ],
    MIN_MAX_TOKENS,
    MAX_MAX_TOKENS
  );

  const explicitInput = extractExplicitModalitiesFromEntry(raw);
  const explicitReasoning = extractExplicitReasoningFromEntry(raw);
  const ownedBy = typeof raw.owned_by === 'string' ? raw.owned_by.trim().toLowerCase() : undefined;

  return {
    id: rawId,
    name,
    ...(explicitInput ? { input: explicitInput } : {}),
    ...(explicitReasoning !== undefined ? { reasoning: explicitReasoning } : {}),
    ...(contextWindow !== undefined ? { contextWindow } : {}),
    ...(maxTokens !== undefined ? { maxTokens } : {}),
    ...(ownedBy ? { ownedBy } : {}),
  };
}

async function enrichOllamaModelMetadata(
  baseUrl: string,
  entries: EndpointModelMetadata[],
  fetchImpl: typeof fetch
): Promise<void> {
  let origin: string;
  try {
    origin = new URL(baseUrl).origin;
  } catch {
    return;
  }
  const candidates = entries
    .filter((entry) => entry.input === undefined || entry.contextWindow === undefined)
    .slice(0, OLLAMA_SHOW_MAX_MODELS);
  if (candidates.length === 0) return;

  await Promise.allSettled(
    candidates.map(async (entry) => {
      const response = await fetchImpl(`${origin}/api/show`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({ name: entry.id }),
        signal: AbortSignal.timeout(OLLAMA_SHOW_TIMEOUT_MS),
      });
      if (!response.ok) return;
      const body = asRecord(await response.json().catch(() => null));
      if (!body) return;

      const modalities = extractExplicitModalitiesFromEntry(body);
      const modelInfo = asRecord(body.model_info);
      const foundModalities = new Set<PiModelInputModality>(modalities ?? ['text']);
      let hasVisionKey = false;

      if (modelInfo) {
        for (const [key, val] of Object.entries(modelInfo)) {
          const lowerKey = key.toLowerCase();
          if (lowerKey.includes('vision') || lowerKey.includes('projector')) {
            foundModalities.add('image');
            hasVisionKey = true;
          }
          if (lowerKey.endsWith('.context_length') && entry.contextWindow === undefined) {
            const parsed = parseBoundedInt(val, MIN_CONTEXT_WINDOW, MAX_CONTEXT_WINDOW);
            if (parsed !== undefined) entry.contextWindow = parsed;
          }
        }
      }

      if (modalities || hasVisionKey) {
        entry.input = normalizePiModelModalities([...foundModalities]);
      }

      const explicitReasoning = extractExplicitReasoningFromEntry(body);
      if (explicitReasoning !== undefined && entry.reasoning === undefined) {
        entry.reasoning = explicitReasoning;
      }
    })
  );
}

function buildDiscoveryRequest(
  baseUrl: string,
  apiType: PiCustomApiType,
  apiKey?: string
): { url: string; fallbackUrl?: string; headers: Record<string, string> } {
  const headers: Record<string, string> = { Accept: 'application/json' };
  const parsed = new URL(baseUrl);
  const cleanPath = parsed.pathname.replace(/\/+$/, '');

  if (apiType === 'anthropic-messages') {
    headers['anthropic-version'] = '2023-06-01';
    if (apiKey) headers['x-api-key'] = apiKey;
    const url = /\/v1$/i.test(cleanPath) ? `${baseUrl}/models` : `${baseUrl}/v1/models`;
    return { url, headers };
  }

  if (apiType === 'google-generative-ai') {
    if (apiKey) headers['x-goog-api-key'] = apiKey;
    return { url: `${baseUrl}/models`, headers };
  }

  if (apiKey) headers.Authorization = `Bearer ${apiKey}`;

  if (apiType === 'mistral-conversations' && !/\/v1$/i.test(cleanPath)) {
    return {
      url: `${baseUrl}/v1/models`,
      fallbackUrl: `${baseUrl}/models`,
      headers,
    };
  }

  return { url: `${baseUrl}/models`, headers };
}

export async function discoverCustomPiModels(options: {
  input: unknown;
  credentials?: CredentialStore;
  catalogModels?: readonly CatalogModelMetadata[];
  fetchImpl?: typeof fetch;
}): Promise<PiCustomDiscoverResponse> {
  const input = validatePiCustomDiscoverInput(options.input);
  let effectiveApiKey = input.apiKey;
  if (!effectiveApiKey && input.providerId && options.credentials) {
    const stored = await options.credentials.read(input.providerId).catch(() => undefined);
    if (stored?.type === 'api_key' && stored.key && stored.key !== CUSTOM_ENDPOINT_NO_KEY) {
      effectiveApiKey = stored.key;
    }
  }

  const fetchImpl = options.fetchImpl ?? fetch;
  const req = buildDiscoveryRequest(input.baseUrl, input.apiType, effectiveApiKey);

  let response: Response;
  try {
    response = await fetchImpl(req.url, {
      method: 'GET',
      headers: req.headers,
      signal: AbortSignal.timeout(DISCOVER_TIMEOUT_MS),
    });
    if (response.status === 404 && req.fallbackUrl) {
      response = await fetchImpl(req.fallbackUrl, {
        method: 'GET',
        headers: req.headers,
        signal: AbortSignal.timeout(DISCOVER_TIMEOUT_MS),
      });
    }
  } catch (error) {
    const rawMsg = error instanceof Error ? error.message : 'Network error';
    const isTimeout = error instanceof Error && (error.name === 'TimeoutError' || error.name === 'AbortError');
    return {
      models: [],
      source: 'fallback',
      warning: isTimeout
        ? 'Timed out while contacting the endpoint for model discovery. Add model IDs manually below.'
        : `Could not reach the endpoint to detect models (${sanitizeDiscoveryMessage(rawMsg, effectiveApiKey)}). Add model IDs manually below.`,
    };
  }

  if (!response.ok) {
    const statusHint =
      response.status === 401 || response.status === 403
        ? 'Check your API key and try again.'
        : response.status === 404
          ? 'This endpoint does not expose a /models list.'
          : 'You can still add model IDs manually below.';
    return {
      models: [],
      source: 'fallback',
      warning: `Model discovery returned HTTP ${response.status}. ${statusHint}`,
    };
  }

  let payload: unknown;
  try {
    payload = await response.json();
  } catch {
    return {
      models: [],
      source: 'fallback',
      warning: 'The endpoint did not return valid JSON from /models. Add model IDs manually below.',
    };
  }

  const bodyRecord = asRecord(payload);
  const rawList: unknown[] = Array.isArray(payload)
    ? payload
    : Array.isArray(bodyRecord?.data)
      ? bodyRecord.data
      : Array.isArray(bodyRecord?.models)
        ? bodyRecord.models
        : [];

  const extracted: EndpointModelMetadata[] = [];
  const seen = new Set<string>();
  for (const item of rawList) {
    const parsed = extractEndpointModelMetadata(item, input.apiType);
    if (!parsed || seen.has(parsed.id)) continue;
    seen.add(parsed.id);
    extracted.push(parsed);
    if (extracted.length >= MAX_DISCOVERED_MODELS) break;
  }

  if (extracted.length === 0) {
    return {
      models: [],
      source: 'fallback',
      warning: 'The endpoint responded, but no compatible models were listed. Add model IDs manually below.',
    };
  }

  // Best-effort enrichment for local Ollama servers via /api/show.
  const parsedBase = new URL(input.baseUrl);
  const looksLikeOllama =
    (input.apiType === 'openai-completions' || input.apiType === 'openai-responses') &&
    (parsedBase.port === '11434' || extracted.some((item) => item.ownedBy === 'library'));
  if (looksLikeOllama) {
    await enrichOllamaModelMetadata(input.baseUrl, extracted, fetchImpl);
  }

  const catalogIndex = options.catalogModels
    ? buildCatalogModelIndex(options.catalogModels)
    : await getBuiltinPiCatalogIndex();

  const models: PiCustomEndpointModel[] = extracted.map((entry) => {
    const fallback = resolveCustomModelCapabilities(entry.id, input.apiType, catalogIndex);
    const hasEndpointMetadata =
      entry.input !== undefined ||
      entry.reasoning !== undefined ||
      entry.contextWindow !== undefined ||
      entry.maxTokens !== undefined;

    return {
      id: entry.id,
      name: entry.name,
      input: entry.input ?? fallback.input,
      reasoning: entry.reasoning ?? fallback.reasoning,
      contextWindow: entry.contextWindow ?? fallback.contextWindow,
      maxTokens: entry.maxTokens ?? fallback.maxTokens,
      detectionSource: hasEndpointMetadata ? 'endpoint' : fallback.detectionSource,
    };
  });

  return {
    models,
    source: 'endpoint',
  };
}

function slugifyEndpointName(name: string): string {
  const slug = name
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 24);
  return slug || 'endpoint';
}

function generateCustomProviderId(name: string, existingIds: Set<string>): string {
  for (let attempt = 0; attempt < 10; attempt += 1) {
    const id = `custom-${slugifyEndpointName(name)}-${crypto.randomBytes(3).toString('hex')}`;
    if (!existingIds.has(id)) return id;
  }
  return `custom-${crypto.randomBytes(6).toString('hex')}`;
}

export async function upsertCustomPiEndpoint(options: {
  db: TaktDb;
  sessionSecret: string;
  credentials: CredentialStore;
  input: unknown;
  providerId?: string;
  catalogModels?: readonly CatalogModelMetadata[];
}): Promise<StoredPiCustomEndpoint> {
  const input = validatePiCustomEndpointInput(options.input);
  const endpoints = listStoredCustomPiEndpoints(options.db, options.sessionSecret);
  let existingIndex = -1;
  if (options.providerId) {
    existingIndex = endpoints.findIndex((endpoint) => endpoint.id === options.providerId);
    if (existingIndex < 0) {
      throw new PiCustomEndpointNotFoundError('Custom endpoint was not found.');
    }
  }
  const existing = existingIndex >= 0 ? endpoints[existingIndex] : undefined;
  const id = existing?.id ?? generateCustomProviderId(input.name, new Set(endpoints.map((endpoint) => endpoint.id)));
  const now = new Date().toISOString();
  const catalogIndex = options.catalogModels
    ? buildCatalogModelIndex(options.catalogModels)
    : await getBuiltinPiCatalogIndex();

  const record: StoredPiCustomEndpoint = {
    id,
    name: input.name,
    baseUrl: input.baseUrl,
    apiType: input.apiType,
    models: input.models.map((model) => {
      const detected = resolveCustomModelCapabilities(model.id, input.apiType, catalogIndex);
      const hasManualOverride =
        model.input !== undefined ||
        model.reasoning !== undefined ||
        model.contextWindow !== undefined ||
        model.maxTokens !== undefined;
      return {
        id: model.id,
        name: model.name,
        input: model.input ?? detected.input,
        reasoning: model.reasoning ?? detected.reasoning,
        contextWindow: model.contextWindow ?? detected.contextWindow,
        maxTokens: model.maxTokens ?? detected.maxTokens,
        detectionSource:
          model.detectionSource ?? (hasManualOverride ? 'manual' : detected.detectionSource),
      };
    }),
    createdAt: existing?.createdAt ?? now,
    updatedAt: now,
  };

  if (input.apiKey || !existing) {
    const key = input.apiKey || CUSTOM_ENDPOINT_NO_KEY;
    await options.credentials.modify(id, async () => ({ type: 'api_key', key }));
  }

  if (existing) endpoints[existingIndex] = record;
  else endpoints.push(record);
  writeStoredCustomPiEndpoints(options.db, options.sessionSecret, endpoints);
  return record;
}

export function deleteStoredCustomPiEndpoint(db: TaktDb, sessionSecret: string, providerId: string): boolean {
  const endpoints = listStoredCustomPiEndpoints(db, sessionSecret);
  const next = endpoints.filter((endpoint) => endpoint.id !== providerId);
  if (next.length === endpoints.length) return false;
  writeStoredCustomPiEndpoints(db, sessionSecret, next);
  return true;
}

export function registerCustomPiProviders(runtime: ModelRuntime, endpoints: readonly StoredPiCustomEndpoint[]): void {
  const catalogIndex = buildCatalogModelIndex(runtime.getModels());
  for (const rawEndpoint of endpoints) {
    const endpoint = hydrateStoredCustomEndpoint(rawEndpoint, catalogIndex);
    runtime.registerProvider(endpoint.id, {
      name: endpoint.name,
      baseUrl: endpoint.baseUrl,
      api: endpoint.apiType,
      models: endpoint.models.map((model) => {
        const piInput: ('text' | 'image')[] = model.input.includes('image')
          ? ['text', 'image']
          : ['text'];
        return {
          id: model.id,
          name: model.name,
          api: endpoint.apiType,
          baseUrl: endpoint.baseUrl,
          reasoning: model.reasoning,
          input: piInput,
          cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
          contextWindow: model.contextWindow,
          maxTokens: model.maxTokens,
        };
      }),
    });
  }
}

export type { PiCustomEndpointModelInput };
