import { Hono } from 'hono';
import { SUGGESTED_MODELS, type AgyModelOption, type ModelsResponse } from '@takt/shared';
import type { AgyManagementRunner } from '../runner/runner.js';

function classifyModelGroup(id: string, label: string): string {
  const lower = `${id} ${label}`.toLowerCase();
  if (lower.includes('orchestrator')) return 'Orchestrator';
  if (lower.includes('gemini-4')) return 'Gemini 4';
  if (lower.includes('gemini')) return 'Gemini Flash';
  if (lower.includes('claude')) return 'Claude';
  if (lower.includes('gpt')) return 'GPT';
  return 'Other';
}

export function parseAgyModelsOutput(stdout: string): AgyModelOption[] {
  const models: AgyModelOption[] = [];
  for (const rawLine of stdout.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.toLowerCase().startsWith('fetching ')) continue;
    const tabParts = line.split('\t').map((p) => p.trim()).filter(Boolean);
    if (tabParts.length >= 2) {
      const [id, label] = tabParts;
      models.push({ id, label, group: classifyModelGroup(id, label) });
      continue;
    }
    const spaceMatch = /^([a-zA-Z0-9._-]+)\s{2,}(.+)$/.exec(line);
    if (spaceMatch) {
      const [, id, label] = spaceMatch;
      models.push({ id, label: label.trim(), group: classifyModelGroup(id, label) });
    }
  }
  return models;
}

function fetchAgyModels(runner: AgyManagementRunner): Promise<AgyModelOption[]> {
  return new Promise((resolve) => {
    let stdout = '';
    const child = runner.spawnAgyCommand(['models']);

    const timer = setTimeout(() => {
      try {
        child.kill('SIGTERM');
      } catch {
        // ignore
      }
      resolve([]);
    }, 10_000);

    child.stdout?.on('data', (chunk: Buffer) => {
      stdout += chunk.toString('utf8');
    });

    child.on('error', () => {
      clearTimeout(timer);
      resolve([]);
    });

    child.on('close', (code) => {
      clearTimeout(timer);
      if (code !== 0) {
        resolve([]);
        return;
      }
      resolve(parseAgyModelsOutput(stdout));
    });
  });
}

export function createModelsRoutes(deps: { runner: AgyManagementRunner }): Hono {
  const app = new Hono();
  let cached: { models: AgyModelOption[]; fetchedAt: number; targetKey: string } | null = null;
  const CACHE_TTL_MS = 5 * 60_000;

  app.get('/', async (c) => {
    const force = c.req.query('refresh') === '1';
    const status = deps.runner.detectStatus();
    const targetKey = `${status.transport}:${status.targetLabel}`;

    const fallback: AgyModelOption[] = SUGGESTED_MODELS.filter((m) => m.id).map((m) => ({
      id: m.id,
      label: m.label,
      group: classifyModelGroup(m.id, m.label),
    }));

    if (!status.available) {
      const payload: ModelsResponse = { agyAvailable: false, models: fallback };
      return c.json(payload);
    }

    if (
      !force &&
      cached &&
      cached.targetKey === targetKey &&
      Date.now() - cached.fetchedAt < CACHE_TTL_MS
    ) {
      return c.json<ModelsResponse>({ agyAvailable: true, models: cached.models });
    }

    const live = await fetchAgyModels(deps.runner);
    const models = live.length > 0 ? live : fallback;
    cached = { models, fetchedAt: Date.now(), targetKey };
    return c.json<ModelsResponse>({ agyAvailable: true, models });
  });

  return app;
}
