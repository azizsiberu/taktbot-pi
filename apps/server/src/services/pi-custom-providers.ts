import crypto from 'node:crypto';
import { eq } from 'drizzle-orm';
import type { CredentialStore } from '@earendil-works/pi-ai';
import type { ModelRuntime } from '@earendil-works/pi-coding-agent';
import type { PiCustomApiType, PiCustomEndpointInput, PiCustomEndpointModel } from '@takt/shared';
import type { TaktDb } from '../db/index.js';
import { appMeta } from '../db/schema.js';

const PI_CUSTOM_ENDPOINTS_META_KEY = 'pi_custom_endpoints_v1';
const CUSTOM_ENDPOINT_NO_KEY = 'takt-local-endpoint';
const DEFAULT_CONTEXT_WINDOW = 128_000;
const DEFAULT_MAX_TOKENS = 16_384;
const MAX_MODELS = 50;

export const PI_CUSTOM_API_TYPES: readonly PiCustomApiType[] = [
  'openai-completions',
  'openai-responses',
  'anthropic-messages',
  'google-generative-ai',
  'mistral-conversations',
];

const PI_CUSTOM_API_TYPE_SET = new Set<string>(PI_CUSTOM_API_TYPES);

interface StoredCustomModel {
  id: string;
  name: string;
  reasoning: boolean;
  contextWindow: number;
  maxTokens: number;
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
  return parsed as StoredPiCustomEndpoint[];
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

function validateModels(value: unknown): PiCustomEndpointModel[] {
  const raw = typeof value === 'string'
    ? value.split(/[\n,]+/)
    : Array.isArray(value)
      ? value
      : null;
  if (!raw) {
    throw new PiCustomEndpointValidationError('Add at least one model ID.');
  }
  const models: PiCustomEndpointModel[] = [];
  const seen = new Set<string>();
  for (const item of raw) {
    let rawId: unknown;
    let rawName: unknown;
    if (typeof item === 'string') {
      rawId = item;
    } else if (item && typeof item === 'object' && !Array.isArray(item)) {
      const record = item as Record<string, unknown>;
      rawId = record.id;
      rawName = record.name;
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
    seen.add(id);
    models.push({ id, name: name || id });
  }
  if (models.length === 0) {
    throw new PiCustomEndpointValidationError('Add at least one model ID.');
  }
  if (models.length > MAX_MODELS) {
    throw new PiCustomEndpointValidationError(`Add ${MAX_MODELS} models or fewer for one custom endpoint.`);
  }
  return models;
}

export function validatePiCustomEndpointInput(raw: unknown): Omit<PiCustomEndpointInput, 'models'> & { models: PiCustomEndpointModel[] } {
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
  let apiKey: string | undefined;
  if (input.apiKey !== undefined && input.apiKey !== null) {
    if (typeof input.apiKey !== 'string') {
      throw new PiCustomEndpointValidationError('API key must be text.');
    }
    const trimmedKey = input.apiKey.trim();
    if (trimmedKey.length > 8192 || /[\r\n\t]/.test(trimmedKey)) {
      throw new PiCustomEndpointValidationError('API key is invalid.');
    }
    apiKey = trimmedKey || undefined;
  }
  return {
    name,
    baseUrl: validateBaseUrl(input.baseUrl),
    apiType: apiType as PiCustomApiType,
    apiKey,
    models: validateModels(input.models),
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
  const record: StoredPiCustomEndpoint = {
    id,
    name: input.name,
    baseUrl: input.baseUrl,
    apiType: input.apiType,
    models: input.models.map((model) => ({
      id: model.id,
      name: model.name,
      reasoning: false,
      contextWindow: DEFAULT_CONTEXT_WINDOW,
      maxTokens: DEFAULT_MAX_TOKENS,
    })),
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
  for (const endpoint of endpoints) {
    runtime.registerProvider(endpoint.id, {
      name: endpoint.name,
      baseUrl: endpoint.baseUrl,
      api: endpoint.apiType,
      models: endpoint.models.map((model) => ({
        id: model.id,
        name: model.name,
        api: endpoint.apiType,
        baseUrl: endpoint.baseUrl,
        reasoning: model.reasoning,
        input: ['text'],
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
        contextWindow: model.contextWindow,
        maxTokens: model.maxTokens,
      })),
    });
  }
}
