import { and, eq } from 'drizzle-orm';
import { Hono } from 'hono';
import type { CreateSecretRequestInput, SecretScope, UpsertSecretInput } from '@takt/shared';
import type { TaktDb } from '../db/index.js';
import { rooms } from '../db/schema.js';
import type { AgentRunner } from '../runner/runner.js';
import type { SecretRequestHub } from '../services/secret-requests.js';
import {
  assertEnvName,
  createSecret,
  deleteSecret,
  listSecrets,
  listSecretsForBot,
  updateSecret,
  upsertSecretFromRequest,
} from '../services/secrets.js';

function statusOf(err: unknown): 400 | 404 | 409 | 500 {
  const code = (err as { statusCode?: number }).statusCode;
  if (code === 404 || code === 409 || code === 400) return code;
  return 500;
}

export function createSecretsRoutes(deps: {
  db: TaktDb;
  sessionSecret: string;
  dataDir: string;
  secretRequestHub: SecretRequestHub;
  runner: AgentRunner;
}): Hono {
  const app = new Hono();

  app.get('/', (c) => {
    const botId = (c.req.query('botId') ?? '').trim();
    if (botId) {
      return c.json({ secrets: listSecretsForBot(deps.db, deps.dataDir, botId) });
    }
    return c.json({ secrets: listSecrets(deps.db, deps.dataDir) });
  });

  app.get('/requests', (c) => {
    const roomId = (c.req.query('roomId') ?? '').trim() || undefined;
    return c.json({ requests: deps.secretRequestHub.listRequests(roomId) });
  });

  app.post('/requests', async (c) => {
    const body = (await c.req.json().catch(() => ({}))) as Partial<CreateSecretRequestInput>;
    try {
      const name = assertEnvName(body.name ?? '');
      const botId = body.botId?.trim() || null;
      const scope: SecretScope = body.scope === 'all' || !botId ? 'all' : 'bots';

      // Check existing secret first so bots do not ask twice unless `force: true`
      if (!body.force) {
        const existingList = botId
          ? listSecretsForBot(deps.db, deps.dataDir, botId)
          : listSecrets(deps.db, deps.dataDir);
        const existing = existingList.find((s) => s.name.toLowerCase() === name.toLowerCase());
        if (existing) {
          return c.json({
            status: 'already_exists',
            name: existing.name,
            hint: existing.hint,
            filePath: existing.filePath ?? null,
          });
        }
      }

      // Resolve target room: explicit roomId -> active run room for botId -> bot's DM room -> #hq
      let roomId = body.roomId?.trim() || '';
      if (!roomId && botId) {
        const activeRun = deps.runner.listActiveRuns().find((r) => r.botId === botId);
        if (activeRun) {
          roomId = activeRun.roomId;
        }
      }
      if (!roomId && botId) {
        const dmRoom = deps.db
          .select({ id: rooms.id })
          .from(rooms)
          .where(and(eq(rooms.type, 'direct'), eq(rooms.defaultBotId, botId)))
          .get();
        if (dmRoom) {
          roomId = dmRoom.id;
        }
      }
      if (!roomId) {
        roomId = 'room_hq';
      }

      const request = deps.secretRequestHub.createRequest({
        roomId,
        botId,
        name,
        title: body.title?.trim() || `Masukkan ${name}`,
        description: body.description?.trim() || null,
        placeholder: body.placeholder?.trim() || null,
        scope,
      });

      if (body.wait) {
        const resolution = await deps.secretRequestHub.waitForResolution(request.id);
        return c.json({
          status: resolution.status,
          name: resolution.name,
          filePath: resolution.filePath ?? null,
          hint: resolution.hint ?? null,
          request: deps.secretRequestHub.getRequest(request.id) ?? request,
        });
      }

      return c.json({ status: 'pending', request }, 201);
    } catch (err) {
      return c.json(
        { error: err instanceof Error ? err.message : 'Gagal membuat permintaan secret' },
        statusOf(err)
      );
    }
  });

  app.post('/requests/:id/submit', async (c) => {
    const id = c.req.param('id');
    const existingReq = deps.secretRequestHub.getRequest(id);
    if (!existingReq) {
      return c.json({ error: 'Permintaan secret tidak ditemukan atau sudah kedaluwarsa' }, 404);
    }
    if (existingReq.status !== 'pending') {
      return c.json({ error: `Permintaan secret sudah ${existingReq.status}` }, 409);
    }

    const body = (await c.req.json().catch(() => ({}))) as {
      value?: string;
      scope?: SecretScope;
    };
    const value = body.value ?? '';
    if (!value.trim()) {
      return c.json({ error: 'Nilai secret wajib diisi' }, 400);
    }

    try {
      const requestedScope: SecretScope =
        body.scope === 'all' || body.scope === 'bots' ? body.scope : existingReq.scope;
      const effectiveScope: SecretScope =
        requestedScope === 'bots' && existingReq.botId ? 'bots' : 'all';
      const botIds = effectiveScope === 'bots' && existingReq.botId ? [existingReq.botId] : [];

      const { secret, filePath } = upsertSecretFromRequest(
        deps.db,
        deps.sessionSecret,
        deps.dataDir,
        {
          name: existingReq.name,
          value,
          scope: effectiveScope,
          botIds,
        }
      );

      const resolved = deps.secretRequestHub.resolveSaved(id, {
        hint: secret.hint,
        filePath,
        scope: effectiveScope,
      });

      return c.json({
        status: 'saved',
        request: resolved,
        secret,
      });
    } catch (err) {
      return c.json(
        { error: err instanceof Error ? err.message : 'Gagal menyimpan secret' },
        statusOf(err)
      );
    }
  });

  app.post('/requests/:id/skip', (c) => {
    const id = c.req.param('id');
    const existingReq = deps.secretRequestHub.getRequest(id);
    if (!existingReq) {
      return c.json({ error: 'Permintaan secret tidak ditemukan atau sudah kedaluwarsa' }, 404);
    }
    const resolved = deps.secretRequestHub.resolveSkipped(id);
    return c.json({ status: 'skipped', request: resolved });
  });

  app.post('/', async (c) => {
    const body = (await c.req.json().catch(() => ({}))) as Partial<UpsertSecretInput>;
    try {
      const secret = createSecret(
        deps.db,
        deps.sessionSecret,
        {
          name: body.name ?? '',
          value: body.value,
          scope: body.scope === 'bots' ? 'bots' : 'all',
          botIds: body.botIds,
        },
        deps.dataDir
      );
      return c.json({ secret }, 201);
    } catch (err) {
      return c.json(
        { error: err instanceof Error ? err.message : 'Gagal menyimpan secret' },
        statusOf(err)
      );
    }
  });

  app.patch('/:id', async (c) => {
    const body = (await c.req.json().catch(() => ({}))) as Partial<UpsertSecretInput>;
    try {
      const secret = updateSecret(
        deps.db,
        deps.sessionSecret,
        c.req.param('id'),
        {
          name: body.name ?? '',
          value: body.value,
          scope: body.scope === 'bots' ? 'bots' : 'all',
          botIds: body.botIds,
        },
        deps.dataDir
      );
      return c.json({ secret });
    } catch (err) {
      return c.json(
        { error: err instanceof Error ? err.message : 'Gagal mengubah secret' },
        statusOf(err)
      );
    }
  });

  app.delete('/:id', (c) => {
    const id = c.req.param('id');
    const deleted = deleteSecret(deps.db, id, deps.dataDir);
    if (!deleted) return c.json({ error: 'Secret tidak ditemukan' }, 404);
    return c.json({ deleted: true, id });
  });

  return app;
}
