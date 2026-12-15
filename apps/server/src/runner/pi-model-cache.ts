import crypto from 'node:crypto';
import type { Credential } from '@earendil-works/pi-ai';

export interface CachedPiModel {
  providerId: string;
  providerName: string;
  id: string;
  name: string;
  contextWindow: number;
  reasoning: boolean;
  input: string[];
}

interface CacheEntry {
  providerId: string;
  models: CachedPiModel[];
  fetchedAt: number;
}

export class PiModelDiscoveryCache {
  private readonly entries = new Map<string, CacheEntry>();
  private readonly ttlMs: number;
  private readonly maxEntries: number;

  constructor(options: { ttlMs?: number; maxEntries?: number } = {}) {
    this.ttlMs = options.ttlMs ?? 5 * 60_000;
    this.maxEntries = options.maxEntries ?? 100;
  }

  async get(
    providerId: string,
    credential: Credential,
    load: () => Promise<CachedPiModel[]>,
    options: { force?: boolean } = {}
  ): Promise<CachedPiModel[]> {
    const fingerprint = crypto.createHash('sha256').update(JSON.stringify(credential)).digest('hex');
    const key = `${providerId}:${fingerprint}`;
    const cached = this.entries.get(key);
    if (!options.force && cached && Date.now() - cached.fetchedAt < this.ttlMs) {
      return cached.models.map((model) => ({ ...model, input: [...model.input] }));
    }

    const models = await load();
    this.entries.set(key, { providerId, models, fetchedAt: Date.now() });
    while (this.entries.size > this.maxEntries) {
      const oldestKey = this.entries.keys().next().value;
      if (oldestKey === undefined) break;
      this.entries.delete(oldestKey);
    }
    return models.map((model) => ({ ...model, input: [...model.input] }));
  }

  invalidateProvider(providerId: string): void {
    for (const [key, entry] of this.entries) {
      if (entry.providerId === providerId) this.entries.delete(key);
    }
  }
}
