import { Hono } from 'hono';
import type { AgyConnectionResponse, UpdateAgyConnectionInput } from '@takt/shared';
import type { TaktDb } from '../db/index.js';
import type { AgyManagementRunner } from '../runner/runner.js';
import {
  mergeAndValidateConnectionSettings,
  saveConnectionSettings,
} from '../services/connection.js';

export function createConnectionRoutes(deps: {
  db: TaktDb;
  runner: AgyManagementRunner;
  onConnectionChanged?: () => void;
}): Hono {
  const app = new Hono();

  app.get('/', async (c) => {
    const refresh = c.req.query('refresh') === '1';
    const settings = deps.runner.getSettings();
    const status = refresh ? await deps.runner.probeConnection() : deps.runner.detectStatus();
    const payload: AgyConnectionResponse = { settings, status };
    return c.json(payload);
  });

  app.patch('/', async (c) => {
    const body = (await c.req.json().catch(() => ({}))) as UpdateAgyConnectionInput;
    try {
      const current = deps.runner.getSettings();
      const next = mergeAndValidateConnectionSettings(current, body);
      saveConnectionSettings(deps.db, next);
      deps.runner.updateSettings(next);
      deps.onConnectionChanged?.();
      const status = await deps.runner.probeConnection();
      const payload: AgyConnectionResponse = { settings: next, status };
      return c.json(payload);
    } catch (err) {
      return c.json(
        { error: err instanceof Error ? err.message : 'Konfigurasi koneksi tidak valid' },
        400
      );
    }
  });

  app.post('/test', async (c) => {
    const body = (await c.req.json().catch(() => ({}))) as UpdateAgyConnectionInput;
    try {
      const current = deps.runner.getSettings();
      const hasOverrides = Object.keys(body).length > 0;
      const candidate = hasOverrides
        ? mergeAndValidateConnectionSettings(current, body)
        : current;
      const status = await deps.runner.probeConnection(candidate);
      return c.json({ settings: candidate, status });
    } catch (err) {
      return c.json(
        { error: err instanceof Error ? err.message : 'Gagal mengetes koneksi' },
        400
      );
    }
  });

  return app;
}
