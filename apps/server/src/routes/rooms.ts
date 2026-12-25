import fs from 'node:fs';
import crypto from 'node:crypto';
import { and, asc, desc, eq, lt, ne, or, sql } from 'drizzle-orm';
import { Hono } from 'hono';
import { streamSSE } from 'hono/streaming';
import type { CreateRoomInput, MessageAttachment, Room, SendMessageInput, UpdateRoomInput } from '@takt/shared';
import { formatDelegationLabel } from '@takt/shared';
import type { TaktDb } from '../db/index.js';
import { mapBotRow, mapMessageRow, mapRoomRow } from '../db/index.js';
import { appMeta, bots, messages, roomAttachments, roomBotSessions, rooms } from '../db/schema.js';
import { clampDirectRoomFields } from '../services/room-policy.js';
import type { StreamHub } from '../runner/stream-hub.js';
import type { MessageDispatcher } from '../services/dispatcher.js';
import { DelegationLimitError, PersonalRoomIsolationError } from '../services/dispatcher.js';
import { countRoomUnread, ensureRoomRead, markRoomRead, unreadCountsByRoom } from '../services/room-reads.js';
import {
  getRoomAttachment,
  MAX_ATTACHMENTS_PER_MESSAGE,
  saveRoomAttachment,
  serveFileWithRange,
} from '../services/attachments.js';

export function createRoomsRoutes(deps: {
  db: TaktDb;
  dispatcher: MessageDispatcher;
  streamHub: StreamHub;
  dataDir: string;
  /** Bearer token handed only to bot MCP servers. Requests carrying it are bot-originated. */
  internalToken?: string;
}): Hono {
  const app = new Hono();

  const isBotRequest = (authHeader: string | undefined): boolean => {
    if (!deps.internalToken || !authHeader?.startsWith('Bearer ')) return false;
    const token = Buffer.from(authHeader.slice('Bearer '.length).trim());
    const expected = Buffer.from(deps.internalToken);
    return token.length === expected.length && crypto.timingSafeEqual(token, expected);
  };

  const MAIN_THREAD_META_PREFIX = 'room.mainThread.';
  const getRoomFamilyKey = (row: {
    id: string;
    type: string;
    parentRoomId?: string | null;
    defaultBotId?: string | null;
  }): string => {
    if (row.type === 'direct' && row.defaultBotId) {
      return `direct:${row.defaultBotId}`;
    }
    return row.parentRoomId ?? row.id;
  };

  app.get('/', (c) => {
    const roomRows = deps.db.select().from(rooms).orderBy(desc(rooms.updatedAt)).all();
    const sessionRows = deps.db.select().from(roomBotSessions).all();
    const roomIds = new Set(roomRows.map((r) => r.id));

    const mainThreadOverrides = new Map<string, string>();
    const projectByRoom = new Map<string, string>();
    const metaRows = deps.db.select().from(appMeta).all();
    for (const m of metaRows) {
      if (m.key.startsWith(MAIN_THREAD_META_PREFIX) && roomIds.has(m.value)) {
        mainThreadOverrides.set(m.key.slice(MAIN_THREAD_META_PREFIX.length), m.value);
      }
      if (m.key.startsWith('thread.project.')) {
        projectByRoom.set(m.key.slice('thread.project.'.length), m.value);
      }
    }

    // Deterministic fallback root room per family if no override is set:
    // always pick the earliest-created root room (or earliest-created thread if no root exists),
    // never based on updatedAt so Main never flips when new messages arrive.
    const fallbackRootByFamily = new Map<
      string,
      { id: string; isRoot: boolean; createdAt: string }
    >();
    for (const r of roomRows) {
      const fk = getRoomFamilyKey(r);
      const isRoot = !r.parentRoomId;
      const current = fallbackRootByFamily.get(fk);
      if (!current) {
        fallbackRootByFamily.set(fk, { id: r.id, isRoot, createdAt: r.createdAt });
        continue;
      }
      if (isRoot && !current.isRoot) {
        fallbackRootByFamily.set(fk, { id: r.id, isRoot, createdAt: r.createdAt });
      } else if (isRoot === current.isRoot) {
        if (
          r.createdAt < current.createdAt ||
          (r.createdAt === current.createdAt && r.id < current.id)
        ) {
          fallbackRootByFamily.set(fk, { id: r.id, isRoot, createdAt: r.createdAt });
        }
      }
    }

    const sessionsByRoom = new Map<string, Room['sessions']>();
    for (const s of sessionRows) {
      const list = sessionsByRoom.get(s.roomId) ?? [];
      list.push({
        roomId: s.roomId,
        botId: s.botId,
        conversationId: s.conversationId ?? s.agyConversationId,
        lastActiveAt: s.lastActiveAt,
      });
      sessionsByRoom.set(s.roomId, list);
    }

    const unreadByRoom = unreadCountsByRoom(deps.db);
    const enriched: Room[] = roomRows.map((row) => {
      const mapped = mapRoomRow(row);
      const lastMsg = deps.db
        .select()
        .from(messages)
        .where(eq(messages.roomId, row.id))
        .orderBy(desc(sql`COALESCE(${messages.completedAt}, ${messages.createdAt})`))
        .limit(1)
        .get();

      const lastVisibleMsg =
        lastMsg && lastMsg.contentMd.trim().length > 0
          ? lastMsg
          : deps.db
              .select()
              .from(messages)
              .where(and(eq(messages.roomId, row.id), sql`length(trim(${messages.contentMd})) > 0`))
              .orderBy(desc(sql`COALESCE(${messages.completedAt}, ${messages.createdAt})`))
              .limit(1)
              .get();

      let preview: string | null = lastVisibleMsg ? lastVisibleMsg.contentMd.slice(0, 120) : null;
      if (!preview && lastMsg?.attachmentsJson) {
        try {
          const parsed = JSON.parse(lastMsg.attachmentsJson) as MessageAttachment[];
          if (Array.isArray(parsed) && parsed.length > 0) {
            preview =
              parsed.length === 1
                ? `[Lampiran] ${parsed[0].name}`
                : `[${parsed.length} lampiran] ${parsed[0].name}`;
          }
        } catch {
          // ignore malformed attachmentsJson
        }
      }

      const fk = getRoomFamilyKey(row);
      const effectiveMainId =
        mainThreadOverrides.get(fk) ?? fallbackRootByFamily.get(fk)?.id ?? row.id;

      return {
        ...mapped,
        isMainThread: row.id === effectiveMainId,
        lastMessagePreview: preview,
        lastMessageAt: lastMsg ? (lastMsg.completedAt ?? lastMsg.createdAt) : null,
        unreadCount: unreadByRoom.get(row.id) ?? 0,
        sessions: sessionsByRoom.get(row.id) ?? [],
        projectKey: projectByRoom.get(row.id) ?? null,
      };
    });

    return c.json({ rooms: enriched });
  });

  app.post('/', async (c) => {
    const body = (await c.req.json()) as Partial<CreateRoomInput>;
    const parentRoomId = body.parentRoomId?.trim() || null;
    const parentRow = parentRoomId
      ? deps.db.select().from(rooms).where(eq(rooms.id, parentRoomId)).get()
      : null;
    if (parentRoomId && !parentRow) {
      return c.json({ error: 'Parent room not found' }, 404);
    }

    const parent = parentRow ? mapRoomRow(parentRow) : null;
    const canonicalParentId = parent ? (parent.parentRoomId ?? parent.id) : null;

    const title = body.title?.trim() || (parent ? 'New conversation' : '');
    if (!title) {
      return c.json({ error: 'Room title is required' }, 400);
    }

    const type = body.type === 'group' ? 'group' : body.type === 'direct' ? 'direct' : parent?.type ?? 'direct';
    let participantBotIds = Array.isArray(body.participantBotIds)
      ? Array.from(new Set(body.participantBotIds.filter(Boolean)))
      : parent
        ? [...parent.participantBotIds]
        : [];

    let defaultBotId = body.defaultBotId ?? parent?.defaultBotId ?? participantBotIds[0] ?? null;
    if (defaultBotId && !participantBotIds.includes(defaultBotId)) {
      participantBotIds.unshift(defaultBotId);
    }

    let autoRelay =
      body.autoRelay !== undefined
        ? Boolean(body.autoRelay)
        : parent
          ? parent.autoRelay
          : type === 'group';
    let maxRelayHops =
      typeof body.maxRelayHops === 'number'
        ? Math.max(0, Math.min(6, Math.round(body.maxRelayHops)))
        : parent
          ? parent.maxRelayHops
          : type === 'group'
            ? 3
            : 0;

    const clamped = clampDirectRoomFields({
      type,
      defaultBotId,
      participantBotIds,
      autoRelay,
      maxRelayHops,
    });
    defaultBotId = clamped.defaultBotId;
    participantBotIds = clamped.participantBotIds;
    autoRelay = clamped.autoRelay;
    maxRelayHops = clamped.maxRelayHops;

    const id = `room_${crypto.randomUUID().slice(0, 8)}`;
    const now = new Date().toISOString();

    deps.db
      .insert(rooms)
      .values({
        id,
        title,
        type,
        parentRoomId: canonicalParentId,
        defaultBotId,
        participantBotIdsJson: JSON.stringify(participantBotIds),
        autoRelay,
        maxRelayHops,
        createdAt: now,
        updatedAt: now,
      })
      .run();

    ensureRoomRead(deps.db, id, now);

    const created = deps.db.select().from(rooms).where(eq(rooms.id, id)).get();
    return c.json(
      { room: created ? { ...mapRoomRow(created), unreadCount: 0, sessions: [] } : null },
      201
    );
  });

  app.patch('/:id', async (c) => {
    const id = c.req.param('id');
    const existing = deps.db.select().from(rooms).where(eq(rooms.id, id)).get();
    if (!existing) {
      return c.json({ error: 'Room not found' }, 404);
    }

    const body = (await c.req.json()) as UpdateRoomInput;
    const existingRoom = mapRoomRow(existing);
    const nextTitle = body.title !== undefined ? body.title.trim() || existing.title : existing.title;
    let nextAutoRelay =
      body.autoRelay !== undefined ? Boolean(body.autoRelay) : Boolean(existing.autoRelay);
    let nextMaxHops =
      typeof body.maxRelayHops === 'number'
        ? Math.max(0, Math.min(6, Math.round(body.maxRelayHops)))
        : Number(existing.maxRelayHops ?? 3);
    let nextParticipantIds = Array.isArray(body.participantBotIds)
      ? Array.from(new Set(body.participantBotIds.filter(Boolean)))
      : existingRoom.participantBotIds;
    const clamped = clampDirectRoomFields({
      type: existingRoom.type,
      defaultBotId: existingRoom.defaultBotId,
      participantBotIds: nextParticipantIds,
      autoRelay: nextAutoRelay,
      maxRelayHops: nextMaxHops,
    });
    nextAutoRelay = clamped.autoRelay;
    nextMaxHops = clamped.maxRelayHops;
    nextParticipantIds = clamped.participantBotIds;
    const nextParticipants = JSON.stringify(nextParticipantIds);

    deps.db
      .update(rooms)
      .set({
        title: nextTitle,
        autoRelay: nextAutoRelay,
        maxRelayHops: nextMaxHops,
        participantBotIdsJson: nextParticipants,
        updatedAt: new Date().toISOString(),
      })
      .where(eq(rooms.id, id))
      .run();

    const updated = deps.db.select().from(rooms).where(eq(rooms.id, id)).get();
    const sessionRows = deps.db
      .select()
      .from(roomBotSessions)
      .where(eq(roomBotSessions.roomId, id))
      .all();

    return c.json({
      room: updated
        ? {
            ...mapRoomRow(updated),
            unreadCount: countRoomUnread(deps.db, id),
            sessions: sessionRows.map((s) => ({
              roomId: s.roomId,
              botId: s.botId,
              conversationId: s.conversationId ?? s.agyConversationId,
              lastActiveAt: s.lastActiveAt,
            })),
          }
        : null,
    });
  });

  const cleanupRoomAttachmentsFromDisk = (roomId: string): number => {
    const attachments = deps.db
      .select()
      .from(roomAttachments)
      .where(eq(roomAttachments.roomId, roomId))
      .all();
    for (const att of attachments) {
      try {
        if (att.diskPath && fs.existsSync(att.diskPath)) {
          fs.unlinkSync(att.diskPath);
        }
      } catch {
        // ignore file cleanup errors
      }
    }
    return attachments.length;
  };

  const clearRoomHistory = (
    roomId: string,
    opts?: { preserveRunId?: string | null }
  ): { deletedMessages: number; deletedAttachments: number; preservedMessageId: string | null } => {
    const now = new Date().toISOString();
    const preserveRunId = opts?.preserveRunId?.trim() || null;
    const preservedRow = preserveRunId
      ? deps.db
          .select({ id: messages.id })
          .from(messages)
          .where(and(eq(messages.roomId, roomId), eq(messages.runId, preserveRunId)))
          .get()
      : null;
    const preservedMessageId = preservedRow?.id ?? null;

    const deletedAttachments = cleanupRoomAttachmentsFromDisk(roomId);
    deps.db.delete(roomAttachments).where(eq(roomAttachments.roomId, roomId)).run();

    const deletedMsgResult = preservedMessageId
      ? deps.db
          .delete(messages)
          .where(and(eq(messages.roomId, roomId), ne(messages.id, preservedMessageId)))
          .run()
      : deps.db.delete(messages).where(eq(messages.roomId, roomId)).run();

    deps.db.delete(roomBotSessions).where(eq(roomBotSessions.roomId, roomId)).run();
    deps.dispatcher.markRoomCleared(roomId);

    deps.db.update(rooms).set({ updatedAt: now }).where(eq(rooms.id, roomId)).run();

    deps.streamHub.publishRoom(roomId, {
      type: 'room.cleared',
      roomId,
      preserveMessageId: preservedMessageId,
      timestamp: now,
    });

    return {
      deletedMessages: deletedMsgResult.changes ?? 0,
      deletedAttachments,
      preservedMessageId,
    };
  };

  app.post('/clear-all', async (c) => {
    let body: { preserveRunId?: string; deleteThreads?: boolean } = {};
    try {
      body = (await c.req.json()) as { preserveRunId?: string; deleteThreads?: boolean };
    } catch {
      body = {};
    }

    const preserveRunId = typeof body.preserveRunId === 'string' ? body.preserveRunId.trim() : '';
    const deleteThreads = body.deleteThreads === true;
    const allRooms = deps.db.select().from(rooms).all();

    let clearedRooms = 0;
    let deletedThreads = 0;
    let deletedMessages = 0;
    let deletedAttachments = 0;

    for (const room of allRooms) {
      if (deleteThreads && room.parentRoomId) {
        deletedAttachments += cleanupRoomAttachmentsFromDisk(room.id);
        const metaKey = `${MAIN_THREAD_META_PREFIX}${getRoomFamilyKey(room)}`;
        const metaRow = deps.db.select().from(appMeta).where(eq(appMeta.key, metaKey)).get();
        if (metaRow?.value === room.id) {
          deps.db.delete(appMeta).where(eq(appMeta.key, metaKey)).run();
        }
        deps.db.delete(rooms).where(eq(rooms.id, room.id)).run();
        deps.streamHub.publishRoom(room.id, {
          type: 'room.deleted',
          roomId: room.id,
          timestamp: new Date().toISOString(),
        });
        deletedThreads++;
      } else {
        const result = clearRoomHistory(room.id, { preserveRunId: preserveRunId || null });
        clearedRooms++;
        deletedMessages += result.deletedMessages;
        deletedAttachments += result.deletedAttachments;
      }
    }

    return c.json({
      cleared: true,
      clearedRooms,
      deletedThreads,
      deletedMessages,
      deletedAttachments,
    });
  });

  app.delete('/:id', (c) => {
    const id = c.req.param('id');
    const existing = deps.db.select().from(rooms).where(eq(rooms.id, id)).get();
    if (!existing) {
      return c.json({ error: 'Room not found' }, 404);
    }
    if (existing.id === 'room_hq') {
      return c.json({ error: 'Core room #hq cannot be deleted.' }, 400);
    }

    const childThreads = deps.db.select().from(rooms).where(eq(rooms.parentRoomId, id)).all();
    const toDelete = [...childThreads, existing];
    const deletedRoomIds: string[] = [];
    const now = new Date().toISOString();

    const familyKey = getRoomFamilyKey(existing);
    const metaKey = `${MAIN_THREAD_META_PREFIX}${familyKey}`;
    const metaRow = deps.db.select().from(appMeta).where(eq(appMeta.key, metaKey)).get();
    const deletingRoot = !existing.parentRoomId;
    if (deletingRoot || (metaRow && toDelete.some((r) => r.id === metaRow.value))) {
      deps.db.delete(appMeta).where(eq(appMeta.key, metaKey)).run();
    }

    for (const target of toDelete) {
      cleanupRoomAttachmentsFromDisk(target.id);
      deps.db.delete(rooms).where(eq(rooms.id, target.id)).run();
      deletedRoomIds.push(target.id);
      deps.streamHub.publishRoom(target.id, {
        type: 'room.deleted',
        roomId: target.id,
        timestamp: now,
      });
    }

    return c.json({ deleted: true, id, deletedRoomIds });
  });

  app.post('/:id/set-main', (c) => {
    const id = c.req.param('id');
    const existing = deps.db.select().from(rooms).where(eq(rooms.id, id)).get();
    if (!existing) {
      return c.json({ error: 'Room not found' }, 404);
    }
    const familyKey = getRoomFamilyKey(existing);
    const metaKey = `${MAIN_THREAD_META_PREFIX}${familyKey}`;
    deps.db
      .insert(appMeta)
      .values({ key: metaKey, value: id })
      .onConflictDoUpdate({
        target: appMeta.key,
        set: { value: id },
      })
      .run();
    return c.json({ roomId: id, familyKey, isMainThread: true });
  });

  app.post('/:id/clear', async (c) => {
    const id = c.req.param('id');
    const existing = deps.db.select().from(rooms).where(eq(rooms.id, id)).get();
    if (!existing) {
      return c.json({ error: 'Room not found' }, 404);
    }

    let preserveRunId: string | null = null;
    try {
      const body = (await c.req.json()) as { preserveRunId?: string };
      if (typeof body?.preserveRunId === 'string' && body.preserveRunId.trim()) {
        preserveRunId = body.preserveRunId.trim();
      }
    } catch {
      // optional body
    }

    const result = clearRoomHistory(id, { preserveRunId });
    return c.json({ cleared: true, roomId: id, ...result });
  });

  /** Room-wide SSE stream for live bot-to-bot handoffs & streaming deltas */
  app.get('/:id/events', (c) => {
    const id = c.req.param('id');
    const existing = deps.db.select().from(rooms).where(eq(rooms.id, id)).get();
    if (!existing) {
      return c.json({ error: 'Room not found' }, 404);
    }

    return streamSSE(c, async (stream) => {
      let aborted = false;
      let resolveAbort!: () => void;
      const abortPromise = new Promise<void>((resolve) => {
        resolveAbort = resolve;
      });

      const writeQueue: Array<() => Promise<void>> = [];
      let flushing = false;

      const flush = async () => {
        if (flushing) return;
        flushing = true;
        while (writeQueue.length > 0 && !aborted) {
          const job = writeQueue.shift();
          if (job) {
            try {
              await job();
            } catch {
              aborted = true;
              resolveAbort();
              break;
            }
          }
        }
        flushing = false;
      };

      const unsubscribe = deps.streamHub.subscribeRoom(id, (event) => {
        if (aborted) return;
        writeQueue.push(async () => {
          await stream.writeSSE({
            event: event.type,
            data: JSON.stringify(event),
          });
        });
        void flush();
      });

      const heartbeat = setInterval(() => {
        if (aborted) return;
        writeQueue.push(async () => {
          await stream.writeSSE({ event: 'ping', data: '{}' });
        });
        void flush();
      }, 15_000);

      stream.onAbort(() => {
        aborted = true;
        resolveAbort();
      });

      await abortPromise;
      clearInterval(heartbeat);
      unsubscribe();
    });
  });

  app.post('/:id/read', (c) => {
    const id = c.req.param('id');
    const existing = deps.db.select().from(rooms).where(eq(rooms.id, id)).get();
    if (!existing) {
      return c.json({ error: 'Room not found' }, 404);
    }
    const lastReadAt = markRoomRead(deps.db, id);
    return c.json({ roomId: id, lastReadAt, unreadCount: 0 });
  });

  app.get('/:id/messages', (c) => {
    const id = c.req.param('id');
    const existing = deps.db.select().from(rooms).where(eq(rooms.id, id)).get();
    if (!existing) {
      return c.json({ error: 'Room not found' }, 404);
    }

    const beforeId = (c.req.query('before') ?? '').trim() || null;
    const rawLimit = Number(c.req.query('limit') ?? 50);
    const limit = Number.isFinite(rawLimit) ? Math.min(Math.max(Math.trunc(rawLimit), 1), 200) : 50;

    // Self-heal any orphaned streaming/queued rows only when loading the latest page
    if (!beforeId) {
      deps.dispatcher.reconcileStaleMessages(id);
    }

    let beforeCursor: { id: string; createdAt: string } | null = null;
    if (beforeId) {
      const cursorRow = deps.db
        .select({ id: messages.id, createdAt: messages.createdAt })
        .from(messages)
        .where(and(eq(messages.roomId, id), eq(messages.id, beforeId)))
        .get();
      if (!cursorRow) {
        return c.json({
          room: {
            ...mapRoomRow(existing),
            unreadCount: countRoomUnread(deps.db, id),
            sessions: [],
          },
          messages: [],
          hasMore: false,
          nextCursor: null,
        });
      }
      beforeCursor = cursorRow;
    }

    const whereClause = beforeCursor
      ? and(
          eq(messages.roomId, id),
          or(
            lt(messages.createdAt, beforeCursor.createdAt),
            and(eq(messages.createdAt, beforeCursor.createdAt), lt(messages.id, beforeCursor.id))
          )
        )
      : eq(messages.roomId, id);

    const fetchedDesc = deps.db
      .select()
      .from(messages)
      .where(whereClause)
      .orderBy(desc(messages.createdAt), desc(messages.id))
      .limit(limit + 1)
      .all();

    const hasMore = fetchedDesc.length > limit;
    const pageRows = (hasMore ? fetchedDesc.slice(0, limit) : fetchedDesc).reverse();
    const nextCursor = hasMore && pageRows.length > 0 ? pageRows[0].id : null;

    const sessionRows = beforeId
      ? []
      : deps.db
          .select()
          .from(roomBotSessions)
          .where(eq(roomBotSessions.roomId, id))
          .all();

    return c.json({
      room: {
        ...mapRoomRow(existing),
        unreadCount: countRoomUnread(deps.db, id),
        sessions: sessionRows.map((s) => ({
          roomId: s.roomId,
          botId: s.botId,
          conversationId: s.conversationId ?? s.agyConversationId,
          lastActiveAt: s.lastActiveAt,
        })),
      },
      messages: pageRows.map(mapMessageRow),
      hasMore,
      nextCursor,
    });
  });

  app.post('/:id/attachments', async (c) => {
    const id = c.req.param('id');
    const existing = deps.db.select().from(rooms).where(eq(rooms.id, id)).get();
    if (!existing) {
      return c.json({ error: 'Room not found' }, 404);
    }

    try {
      const formData = await c.req.parseBody({ all: true });
      const rawFiles: File[] = [];
      for (const value of Object.values(formData)) {
        if (Array.isArray(value)) {
          for (const item of value) {
            if (item instanceof File) rawFiles.push(item);
          }
        } else if (value instanceof File) {
          rawFiles.push(value);
        }
      }

      if (rawFiles.length === 0) {
        return c.json({ error: 'Tidak ada file yang diunggah' }, 400);
      }
      if (rawFiles.length > MAX_ATTACHMENTS_PER_MESSAGE) {
        return c.json(
          { error: `Maksimal ${MAX_ATTACHMENTS_PER_MESSAGE} lampiran per upload` },
          400
        );
      }

      const saved: MessageAttachment[] = [];
      for (const file of rawFiles) {
        const buffer = Buffer.from(await file.arrayBuffer());
        const att = saveRoomAttachment(deps.db, deps.dataDir, id, {
          name: file.name || 'attachment',
          mimeType: file.type || undefined,
          buffer,
        });
        saved.push(att);
      }

      return c.json({ attachments: saved }, 201);
    } catch (err) {
      return c.json(
        { error: err instanceof Error ? err.message : 'Gagal mengunggah lampiran' },
        400
      );
    }
  });

  app.get('/:id/attachments/:attachmentId', (c) => {
    const roomId = c.req.param('id');
    const attachmentId = c.req.param('attachmentId');
    const forceDownload = c.req.query('download') === '1';

    const row = getRoomAttachment(deps.db, roomId, attachmentId);
    if (!row || !fs.existsSync(row.diskPath)) {
      return c.json({ error: 'Lampiran tidak ditemukan' }, 404);
    }

    return serveFileWithRange({
      filePath: row.diskPath,
      fileName: row.name,
      mimeType: row.mimeType,
      rangeHeader: c.req.header('range'),
      forceDownload,
    });
  });

  app.post('/:id/tasks', async (c) => {
    try {
      const body = await c.req.json();
      if (typeof body.runId !== 'string' || typeof body.token !== 'string' ||
          typeof body.targetBotId !== 'string' || typeof body.prompt !== 'string' || typeof body.requestKey !== 'string') {
        return c.json({ error: 'runId, token, targetBotId, prompt and requestKey are required' }, 400);
      }
      const task = deps.dispatcher.createTask(body.runId, body.token, {
        targetBotId: body.targetBotId,
        prompt: body.prompt,
        requestKey: body.requestKey,
        threadId: typeof body.threadId === 'string' ? body.threadId : null,
        project: typeof body.project === 'string' ? body.project : null,
        newThread: body.newThread === true,
        knowledgeRefs: Array.isArray(body.knowledgeRefs)
          ? body.knowledgeRefs.filter((item: unknown): item is string => typeof item === 'string')
          : undefined,
      }, c.req.param('id'));
      return c.json({ task }, 201);
    } catch (err) {
      const error = err instanceof Error ? err.message : 'Failed to delegate task';
      return c.json({ error }, error.includes('credential') ? 403 : err instanceof DelegationLimitError ? 429 : 400);
    }
  });

  app.post('/:id/tasks/:taskId/status', async (c) => {
    try {
      const body = await c.req.json();
      if (typeof body.runId !== 'string' || typeof body.token !== 'string') return c.json({ error: 'Task credential is required' }, 403);
      return c.json({ task: deps.dispatcher.getTask(body.runId, body.token, c.req.param('taskId'), c.req.param('id')) });
    } catch (err) {
      return c.json({ error: err instanceof Error ? err.message : 'Task was not found' }, 403);
    }
  });

  app.post('/:id/tasks/:taskId/steer', async (c) => {
    try {
      const body = await c.req.json();
      if (typeof body.runId !== 'string' || typeof body.token !== 'string' || typeof body.instruction !== 'string') {
        return c.json({ error: 'runId, token, and instruction are required' }, 400);
      }
      const task = deps.dispatcher.steerTask(
        body.runId,
        body.token,
        c.req.param('taskId'),
        c.req.param('id'),
        body.instruction
      );
      return c.json({ task });
    } catch (err) {
      const error = err instanceof Error ? err.message : 'Failed to steer task';
      return c.json({ error }, error.includes('credential') ? 403 : 400);
    }
  });

  app.post('/:id/tasks/:taskId/cancel', async (c) => {
    try {
      const body = await c.req.json();
      if (typeof body.runId !== 'string' || typeof body.token !== 'string') {
        return c.json({ error: 'Task credential is required' }, 403);
      }
      const task = deps.dispatcher.cancelTask(
        body.runId,
        body.token,
        c.req.param('taskId'),
        c.req.param('id')
      );
      return c.json({ task });
    } catch (err) {
      const error = err instanceof Error ? err.message : 'Failed to cancel task';
      return c.json({ error }, error.includes('credential') ? 403 : 400);
    }
  });

  app.post('/:id/messages', async (c) => {
    const id = c.req.param('id');
    const body = (await c.req.json()) as Partial<SendMessageInput>;
    const attachmentIds = Array.isArray(body.attachmentIds)
      ? body.attachmentIds.filter((x): x is string => typeof x === 'string' && x.trim().length > 0)
      : [];
    if (!body.content?.trim() && attachmentIds.length === 0) {
      return c.json({ error: 'Message content or attachment is required' }, 400);
    }

    try {
      const result = deps.dispatcher.dispatch(
        id,
        body.content ?? '',
        body.targetBotIds,
        body.replyToMessageId,
        attachmentIds,
        body.delegationSourceBotId,
        { botOrigin: isBotRequest(c.req.header('authorization')) }
      );
      return c.json(result, 201);
    } catch (err) {
      if (err instanceof PersonalRoomIsolationError || err instanceof DelegationLimitError) {
        return c.json({ error: err.message }, err.status);
      }
      const msg = err instanceof Error ? err.message : 'Failed to dispatch message';
      const status = msg.includes('not found') ? 404 : 400;
      return c.json({ error: msg }, status);
    }
  });

  app.post('/:id/reset', async (c) => {
    const id = c.req.param('id');
    const existing = deps.db.select().from(rooms).where(eq(rooms.id, id)).get();
    if (!existing) {
      return c.json({ error: 'Room not found' }, 404);
    }

    let botId: string | undefined;
    try {
      const body = (await c.req.json()) as { botId?: string };
      botId = body.botId;
    } catch {
      botId = undefined;
    }

    if (botId) {
      deps.db
        .delete(roomBotSessions)
        .where(and(eq(roomBotSessions.roomId, id), eq(roomBotSessions.botId, botId)))
        .run();
    } else {
      deps.db.delete(roomBotSessions).where(eq(roomBotSessions.roomId, id)).run();
    }

    return c.json({ reset: true, roomId: id, botId: botId ?? null });
  });

  app.get('/:id/export', (c) => {
    const id = c.req.param('id');
    const roomRow = deps.db.select().from(rooms).where(eq(rooms.id, id)).get();
    if (!roomRow) {
      return c.json({ error: 'Room not found' }, 404);
    }

    const msgRows = deps.db
      .select()
      .from(messages)
      .where(eq(messages.roomId, id))
      .orderBy(asc(messages.createdAt))
      .all()
      .map(mapMessageRow);

    const botRows = deps.db.select().from(bots).all().map(mapBotRow);
    const botById = new Map(botRows.map((b) => [b.id, b]));

    const prefix = roomRow.type === 'group' ? '#' : '';
    const lines: string[] = [
      `# ${prefix}${roomRow.title}`,
      '',
      `_Exported from Takt on ${new Date().toISOString()}_`,
      '',
      '---',
      '',
    ];

    for (const msg of msgRows) {
      const author =
        msg.senderType === 'user'
          ? 'You'
          : botById.get(msg.botId ?? '')?.handle ?? 'Bot';
      const delegationLabel = msg.delegation
        ? ` (${formatDelegationLabel(msg.delegation, (botId) => {
            const bot = botById.get(botId);
            return bot?.name || bot?.handle || 'bot';
          })})`
        : '';
      const via =
        !msg.delegation && msg.triggeredByBotId
          ? ` (relay from ${botById.get(msg.triggeredByBotId)?.handle ?? 'bot'})`
          : '';
      const time = msg.createdAt.slice(11, 16);
      const dur = msg.durationSeconds ? ` · ${msg.durationSeconds}s` : '';
      lines.push(`### ${author}${delegationLabel}${via} · ${time}${dur}`);
      lines.push('');
      if (msg.traces.length > 0) {
        lines.push(
          `> Executed ${msg.traces.length} tool(s): ${msg.traces.map((t) => `\`${t.toolName}\``).join(', ')}`
        );
        lines.push('');
      }
      lines.push(
        msg.contentMd || (msg.errorMessage ? `Error: ${msg.errorMessage}` : '_No content_')
      );
      lines.push('');
      lines.push('---');
      lines.push('');
    }

    const markdown = lines.join('\n');
    const safeFilename = roomRow.title.replace(/[^a-zA-Z0-9_-]+/g, '-').toLowerCase() || 'room';
    return new Response(markdown, {
      headers: {
        'Content-Type': 'text/markdown; charset=utf-8',
        'Content-Disposition': `attachment; filename="takt-${safeFilename}.md"`,
      },
    });
  });

  return app;
}
