import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { asc, desc, eq, inArray } from 'drizzle-orm';
import { Hono } from 'hono';
import type {
  BotLibraryItem,
  CreateBotInput,
  McpServerConfig,
  PermissionMode,
  UpdateBotInput,
  UpsertSkillInput,
} from '@takt/shared';
import type { TaktDb } from '../db/index.js';
import { mapBotRow } from '../db/index.js';
import { bots, messages, roomAttachments, rooms } from '../db/schema.js';
import type { StreamHub } from '../runner/stream-hub.js';
import { ensureRoomRead } from '../services/room-reads.js';
import { serveFileWithRange } from '../services/attachments.js';
import {
  deleteBotMcpServer,
  deleteBotSkill,
  getMimeTypeForFile,
  importSkillFromUrl,
  inspectBotWorkspace,
  normalizeHandle,
  readWorkspaceFilePreview,
  resolveWorkspaceFile,
  scaffoldBotWorkspace,
  upsertBotMcpServer,
  upsertBotSkill,
  wireBotVaultMcp,
} from '../services/workspace.js';

const VALID_MODES = new Set<PermissionMode>(['read-only', 'workspace', 'sandbox', 'full']);

type BotModelSelection = { ok: true; model: string | null; providerId: string | null; modelId: string | null } | { ok: false };

function parseBotModelSelection(input: {
  model?: string | null;
  providerId?: string | null;
  modelId?: string | null;
}): BotModelSelection {
  const providerId = typeof input.providerId === 'string' ? input.providerId.trim() : null;
  const modelId = typeof input.modelId === 'string' ? input.modelId.trim() : null;
  if (!providerId && !modelId) {
    const rawModel = input.model?.trim() || null;
    if (rawModel && rawModel.includes('/')) {
      const slash = rawModel.indexOf('/');
      const parsedProvider = rawModel.slice(0, slash).trim();
      const parsedModel = rawModel.slice(slash + 1).trim();
      if (parsedProvider && parsedModel) {
        return {
          ok: true,
          model: `${parsedProvider}/${parsedModel}`,
          providerId: parsedProvider,
          modelId: parsedModel,
        };
      }
    }
    return { ok: true, model: rawModel, providerId: null, modelId: null };
  }
  if (!providerId || !modelId) return { ok: false };
  return { ok: true, model: `${providerId}/${modelId}`, providerId, modelId };
}

export function createBotsRoutes(deps: {
  db: TaktDb;
  botsDir: string;
  control?: { port?: number; internalToken?: string };
  streamHub?: StreamHub;
}): Hono {
  const app = new Hono();

  app.get('/', (c) => {
    const rows = deps.db.select().from(bots).orderBy(asc(bots.createdAt)).all();
    return c.json({ bots: rows.map(mapBotRow) });
  });

  app.get('/:id/workspace', (c) => {
    const id = c.req.param('id');
    const row = deps.db.select().from(bots).where(eq(bots.id, id)).get();
    if (!row) {
      return c.json({ error: 'Bot not found' }, 404);
    }
    return c.json(inspectBotWorkspace(row.id, row.cwd));
  });

  // Aggregated library for a bot: attachments and links shared in its rooms.
  app.get('/:id/library', (c) => {
    const id = c.req.param('id');
    const row = deps.db.select().from(bots).where(eq(bots.id, id)).get();
    if (!row) {
      return c.json({ error: 'Bot not found' }, 404);
    }

    const botRooms = deps.db
      .select()
      .from(rooms)
      .all()
      .filter(
        (r) => r.defaultBotId === id || r.participantBotIdsJson.includes(`"${id}"`)
      );
    const roomById = new Map(botRooms.map((r) => [r.id, r]));
    const roomIds = botRooms.map((r) => r.id);
    const items: BotLibraryItem[] = [];

    if (roomIds.length > 0) {
      const attachments = deps.db
        .select()
        .from(roomAttachments)
        .where(inArray(roomAttachments.roomId, roomIds))
        .all();
      for (const att of attachments) {
        const room = roomById.get(att.roomId);
        const isMedia = att.kind === 'image' || att.kind === 'video' || att.kind === 'audio';
        items.push({
          id: `att:${att.id}`,
          kind: isMedia ? 'media' : 'file',
          name: att.name,
          url: `/api/rooms/${encodeURIComponent(att.roomId)}/attachments/${encodeURIComponent(att.id)}`,
          subtitle: att.kind,
          roomId: att.roomId,
          roomTitle: room?.title ?? null,
          createdAt: att.createdAt,
        });
      }

      const msgRows = deps.db
        .select()
        .from(messages)
        .where(inArray(messages.roomId, roomIds))
        .orderBy(desc(messages.createdAt))
        .all();
      const urlPattern = /https?:\/\/[^\s<>()"'\]]+/g;
      const seenLinks = new Set<string>();
      for (const msg of msgRows) {
        const room = roomById.get(msg.roomId);
        const matches = msg.contentMd.match(urlPattern) ?? [];
        matches.forEach((raw, idx) => {
          const url = raw.replace(/[.,!?;:]+$/, '');
          if (!url) return;
          const dedupeKey = `${msg.roomId}|${url}`;
          if (seenLinks.has(dedupeKey)) return;
          seenLinks.add(dedupeKey);
          let host = url;
          try {
            host = new URL(url).hostname.replace(/^www\./, '');
          } catch {
            // keep raw url as name
          }
          items.push({
            id: `link:${msg.id}:${idx}`,
            kind: 'link',
            name: host,
            url,
            subtitle: url,
            roomId: msg.roomId,
            roomTitle: room?.title ?? null,
            createdAt: msg.createdAt,
          });
        });
      }
    }

    items.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    return c.json({ items });
  });

  // Safe workspace document preview & raw download (strictly confined inside botsDir)
  app.get('/:id/files/content', (c) => {
    const id = c.req.param('id');
    const requestedPath = (c.req.query('path') ?? '').trim();
    if (!requestedPath) {
      return c.json({ error: 'Query parameter "path" is required' }, 400);
    }

    const row = id === '_any' ? null : deps.db.select().from(bots).where(eq(bots.id, id)).get();
    if (id !== '_any' && !row) {
      return c.json({ error: 'Bot not found' }, 404);
    }

    const botCwd = row ? row.cwd : deps.botsDir;
    const resolved = resolveWorkspaceFile({
      botCwd,
      botsRoot: deps.botsDir,
      requestedRef: requestedPath,
    });

    if (!resolved) {
      return c.json(
        { error: `File "${requestedPath}" tidak ditemukan di workspace bot.` },
        404
      );
    }

    const preview = readWorkspaceFilePreview({
      botId: row?.id ?? '_any',
      absolutePath: resolved.absolutePath,
      relativePath: resolved.relativePath,
    });
    return c.json(preview);
  });

  app.get('/:id/files/raw', (c) => {
    const id = c.req.param('id');
    const requestedPath = (c.req.query('path') ?? '').trim();
    const forceDownload = c.req.query('download') === '1';
    if (!requestedPath) {
      return c.json({ error: 'Query parameter "path" is required' }, 400);
    }

    const row = id === '_any' ? null : deps.db.select().from(bots).where(eq(bots.id, id)).get();
    if (id !== '_any' && !row) {
      return c.json({ error: 'Bot not found' }, 404);
    }

    const botCwd = row ? row.cwd : deps.botsDir;
    const resolved = resolveWorkspaceFile({
      botCwd,
      botsRoot: deps.botsDir,
      requestedRef: requestedPath,
    });

    if (!resolved) {
      return c.json({ error: 'File tidak ditemukan di workspace.' }, 404);
    }

    const fileName = path.basename(resolved.absolutePath).replace(/["\r\n]/g, '_');
    const mime = getMimeTypeForFile(resolved.absolutePath);
    return serveFileWithRange({
      filePath: resolved.absolutePath,
      fileName,
      mimeType: mime,
      rangeHeader: c.req.header('range'),
      forceDownload,
    });
  });

  // Skills CRUD (.gemini/skills/<slug>/SKILL.md)
  app.post('/:id/skills', async (c) => {
    const id = c.req.param('id');
    const row = deps.db.select().from(bots).where(eq(bots.id, id)).get();
    if (!row) {
      return c.json({ error: 'Bot not found' }, 404);
    }

    const body = (await c.req.json()) as Partial<UpsertSkillInput>;
    if (!body.name?.trim() || !body.content?.trim()) {
      return c.json({ error: 'Skill name and markdown content are required' }, 400);
    }

    try {
      const skill = upsertBotSkill(row.cwd, {
        slug: body.slug,
        name: body.name,
        description: body.description ?? '',
        content: body.content,
      });
      return c.json({ skill, workspace: inspectBotWorkspace(row.id, row.cwd) }, 201);
    } catch (err) {
      return c.json({ error: err instanceof Error ? err.message : 'Failed to save skill' }, 400);
    }
  });

  app.post('/:id/skills/import-url', async (c) => {
    const id = c.req.param('id');
    const row = deps.db.select().from(bots).where(eq(bots.id, id)).get();
    if (!row) {
      return c.json({ error: 'Bot not found' }, 404);
    }

    const body = (await c.req.json().catch(() => ({}))) as { url?: string; name?: string };
    if (!body.url?.trim()) {
      return c.json({ error: 'Skill URL is required' }, 400);
    }

    try {
      const skill = await importSkillFromUrl(row.cwd, body.url, body.name);
      return c.json({ skill, workspace: inspectBotWorkspace(row.id, row.cwd) }, 201);
    } catch (err) {
      return c.json(
        { error: err instanceof Error ? err.message : 'Failed to import skill from URL' },
        400
      );
    }
  });

  app.delete('/:id/skills/:slug', (c) => {
    const id = c.req.param('id');
    const slug = c.req.param('slug');
    const row = deps.db.select().from(bots).where(eq(bots.id, id)).get();
    if (!row) {
      return c.json({ error: 'Bot not found' }, 404);
    }

    const deleted = deleteBotSkill(row.cwd, slug);
    return c.json({ deleted, workspace: inspectBotWorkspace(row.id, row.cwd) });
  });

  // MCP Servers CRUD (.gemini/mcp_config.json)
  app.post('/:id/mcp', async (c) => {
    const id = c.req.param('id');
    const row = deps.db.select().from(bots).where(eq(bots.id, id)).get();
    if (!row) {
      return c.json({ error: 'Bot not found' }, 404);
    }

    const body = (await c.req.json()) as Partial<McpServerConfig>;
    if (!body.name?.trim()) {
      return c.json({ error: 'MCP server name is required' }, 400);
    }

    try {
      const server = upsertBotMcpServer(row.cwd, {
        name: body.name,
        transport: body.transport === 'http' ? 'http' : 'stdio',
        command: body.command,
        args: body.args,
        url: body.url,
        headers: body.headers,
        env: body.env,
        disabled: Boolean(body.disabled),
      });
      return c.json({ server, workspace: inspectBotWorkspace(row.id, row.cwd) }, 201);
    } catch (err) {
      return c.json(
        { error: err instanceof Error ? err.message : 'Failed to save MCP server' },
        400
      );
    }
  });

  app.delete('/:id/mcp/:name', (c) => {
    const id = c.req.param('id');
    const name = c.req.param('name');
    const row = deps.db.select().from(bots).where(eq(bots.id, id)).get();
    if (!row) {
      return c.json({ error: 'Bot not found' }, 404);
    }

    const deleted = deleteBotMcpServer(row.cwd, name);
    return c.json({ deleted, workspace: inspectBotWorkspace(row.id, row.cwd) });
  });

  app.post('/', async (c) => {
    const body = (await c.req.json()) as Partial<CreateBotInput>;
    if (!body.handle?.trim() || !body.name?.trim()) {
      return c.json({ error: 'Both handle and name are required' }, 400);
    }

    const handle = normalizeHandle(body.handle);
    const existing = deps.db.select().from(bots).where(eq(bots.handle, handle)).get();
    if (existing) {
      return c.json({ error: `Bot with handle ${handle} already exists` }, 409);
    }

    const modelSelection = parseBotModelSelection(body);
    if (!modelSelection.ok) {
      return c.json({ error: 'Choose both a provider and model, or clear both selections.' }, 400);
    }

    const permissionMode: PermissionMode =
      body.permissionMode && VALID_MODES.has(body.permissionMode)
        ? body.permissionMode
        : 'workspace';

    const name = body.name.trim();
    const tagline = (body.tagline ?? '').trim();
    const color = (body.color ?? '#5B8DEF').trim();
    const systemRules = (body.systemRules ?? '').trim();

    const cwd = scaffoldBotWorkspace({
      botsRoot: deps.botsDir,
      handle,
      name,
      tagline,
      permissionMode,
      systemRules,
    });

    const id = `bot_${crypto.randomUUID().slice(0, 8)}`;
    const now = new Date().toISOString();
    wireBotVaultMcp(cwd, id, deps.control);

    deps.db
      .insert(bots)
      .values({
        id,
        handle,
        name,
        tagline,
        color,
        cwd,
        agentName: body.agentName?.trim() || null,
        model: modelSelection.model,
        providerId: modelSelection.providerId,
        modelId: modelSelection.modelId,
        permissionMode,
        systemRules,
        isActive: true,
        createdAt: now,
        updatedAt: now,
      })
      .run();

    deps.db
      .insert(rooms)
      .values({
        id: `room_dm_${id}`,
        title: handle,
        type: 'direct',
        defaultBotId: id,
        participantBotIdsJson: JSON.stringify([id]),
        autoRelay: false,
        maxRelayHops: 0,
        createdAt: now,
        updatedAt: now,
      })
      .run();

    ensureRoomRead(deps.db, `room_dm_${id}`, now);

    const created = deps.db.select().from(bots).where(eq(bots.id, id)).get();
    return c.json({ bot: created ? mapBotRow(created) : null }, 201);
  });

  app.patch('/:id', async (c) => {
    const id = c.req.param('id');
    const existing = deps.db.select().from(bots).where(eq(bots.id, id)).get();
    if (!existing) {
      return c.json({ error: 'Bot not found' }, 404);
    }

    const body = (await c.req.json()) as UpdateBotInput;
    const nextName = body.name !== undefined ? body.name.trim() || existing.name : existing.name;
    const nextTagline = body.tagline !== undefined ? body.tagline.trim() : existing.tagline;
    const nextColor = body.color !== undefined ? body.color.trim() : existing.color;
    const nextAgentName =
      body.agentName !== undefined ? body.agentName?.trim() || null : existing.agentName;
    let nextModel = existing.model;
    let nextProviderId = existing.providerId ?? null;
    let nextModelId = existing.modelId ?? null;
    if (body.providerId !== undefined || body.modelId !== undefined) {
      const selection = parseBotModelSelection(body);
      if (!selection.ok) {
        return c.json({ error: 'Choose both a provider and model, or clear both selections.' }, 400);
      }
      ({ model: nextModel, providerId: nextProviderId, modelId: nextModelId } = selection);
    } else if (body.model !== undefined) {
      const selection = parseBotModelSelection({ model: body.model });
      if (!selection.ok) {
        return c.json({ error: 'Choose both a provider and model, or clear both selections.' }, 400);
      }
      ({ model: nextModel, providerId: nextProviderId, modelId: nextModelId } = selection);
    }
    const nextMode: PermissionMode =
      body.permissionMode && VALID_MODES.has(body.permissionMode)
        ? body.permissionMode
        : (existing.permissionMode as PermissionMode);
    const nextRules =
      body.systemRules !== undefined ? body.systemRules.trim() : existing.systemRules;
    const nextActive = body.isActive !== undefined ? Boolean(body.isActive) : existing.isActive;

    scaffoldBotWorkspace({
      botsRoot: deps.botsDir,
      handle: existing.handle,
      name: nextName,
      tagline: nextTagline,
      permissionMode: nextMode,
      systemRules: nextRules,
    });

    const now = new Date().toISOString();
    deps.db
      .update(bots)
      .set({
        name: nextName,
        tagline: nextTagline,
        color: nextColor,
        agentName: nextAgentName,
        model: nextModel,
        providerId: nextProviderId,
        modelId: nextModelId,
        permissionMode: nextMode,
        systemRules: nextRules,
        isActive: nextActive,
        updatedAt: now,
      })
      .where(eq(bots.id, id))
      .run();

    const updated = deps.db.select().from(bots).where(eq(bots.id, id)).get();
    return c.json({ bot: updated ? mapBotRow(updated) : null });
  });

  app.delete('/:id', (c) => {
    const id = c.req.param('id');
    if (id === 'bot_chief') {
      return c.json({ error: 'Cannot delete @chief (Chief of Staff).' }, 400);
    }
    const existing = deps.db.select().from(bots).where(eq(bots.id, id)).get();
    if (!existing) {
      return c.json({ error: 'Bot not found' }, 404);
    }

    const deleteWorkspace = c.req.query('deleteWorkspace') === '1';
    const now = new Date().toISOString();

    // Clean up direct DM rooms owned by this bot and remove bot from group room participants
    const allRooms = deps.db.select().from(rooms).all();
    const deletedRoomIds: string[] = [];
    for (const room of allRooms) {
      if (room.type === 'direct' && room.defaultBotId === id) {
        deps.db.delete(rooms).where(eq(rooms.id, room.id)).run();
        deletedRoomIds.push(room.id);
        continue;
      }
      try {
        const parsed = JSON.parse(room.participantBotIdsJson) as unknown;
        if (Array.isArray(parsed) && parsed.includes(id)) {
          const filtered = parsed.filter((x): x is string => typeof x === 'string' && x !== id);
          deps.db
            .update(rooms)
            .set({ participantBotIdsJson: JSON.stringify(filtered) })
            .where(eq(rooms.id, room.id))
            .run();
        }
      } catch {
        // ignore malformed participantBotIdsJson
      }
    }

    deps.db.delete(bots).where(eq(bots.id, id)).run();

    if (deleteWorkspace && existing.cwd) {
      try {
        const resolvedRoot = path.resolve(deps.botsDir);
        const resolvedCwd = path.resolve(existing.cwd);
        if (resolvedCwd.startsWith(resolvedRoot + path.sep) && fs.existsSync(resolvedCwd)) {
          fs.rmSync(resolvedCwd, { recursive: true, force: true });
        }
      } catch {
        // ignore filesystem cleanup errors
      }
    }

    for (const deletedRoomId of deletedRoomIds) {
      deps.streamHub?.publishRoom(deletedRoomId, {
        type: 'room.deleted',
        roomId: deletedRoomId,
        timestamp: now,
      });
    }
    deps.streamHub?.publishGlobal({
      type: 'bot.deleted',
      botId: id,
      timestamp: now,
    });

    return c.json({ deleted: true, id, handle: existing.handle, deletedRoomIds });
  });

  return app;
}
