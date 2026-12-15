import crypto from 'node:crypto';
import type Database from 'better-sqlite3';
import { and, desc, eq, inArray } from 'drizzle-orm';
import {
  MEMORY_PINNED_INLINE_LIMIT_CHARS,
  MEMORY_PROMPT_BUDGET_CHARS,
  type ImportMemoryUrlInput,
  type MemoryContextPreview,
  type MemoryEntry,
  type MemoryMutationReceipt,
  type MemoryScope,
  type MemorySearchResult,
  type UpdateMemoryInput,
  type UpsertMemoryInput,
} from '@takt/shared';
import { mapMemoryEntryRow, mapMessageRow, type TaktDb } from '../db/index.js';
import {
  bots,
  memoryEntries,
  messages,
  rooms,
  secrets,
  type MemoryEntryRow,
} from '../db/schema.js';
import type { StreamHub } from '../runner/stream-hub.js';
import { decryptSecret } from './secrets.js';
import { normalizeSkillSourceUrl, sanitizeSlug } from './workspace.js';

export type MemoryCaller =
  | { kind: 'owner' }
  | {
      kind: 'bot';
      botId: string;
      roomId: string | null;
      runId?: string | null;
      messageId?: string | null;
    };

function httpError(message: string, statusCode: number): Error {
  return Object.assign(new Error(message), { statusCode });
}

const RAW_SECRET_PATTERNS: RegExp[] = [
  /\bsk-(?:proj-|ant-|live-|test-)?[A-Za-z0-9_-]{20,}\b/,
  /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{30,}\b/,
  /\bgithub_pat_[A-Za-z0-9_]{30,}\b/,
  /\bxox[baprs]-[A-Za-z0-9-]{20,}\b/,
  /\bAIza[0-9A-Za-z_-]{32,}\b/,
  /\bAKIA[0-9A-Z]{16}\b/,
  /-----BEGIN (?:RSA |EC |OPENSSH |DSA |PRIVATE )?PRIVATE KEY-----/,
];

export function assertNoSecretLeak(
  db: TaktDb,
  sessionSecret: string | undefined,
  text: string
): void {
  if (!text) return;

  for (const pattern of RAW_SECRET_PATTERNS) {
    if (pattern.test(text)) {
      throw httpError(
        'Memory content appears to contain a raw API key, token, or private key. Store credentials in Takt Secret Vault (takt_request_secret) instead of Memory.',
        400
      );
    }
  }

  if (sessionSecret) {
    const secretRows = db.select().from(secrets).all();
    for (const row of secretRows) {
      try {
        const plain = decryptSecret(sessionSecret, row.ciphertext, row.iv).trim();
        if (plain.length >= 8 && text.includes(plain)) {
          throw httpError(
            `Memory content contains a secret value already stored in Takt Secret Vault (${row.name}). Never store raw secrets in Memory - reference the variable name ${row.name} instead.`,
            400
          );
        }
      } catch (err) {
        if ((err as { statusCode?: number }).statusCode === 400) {
          throw err;
        }
      }
    }
  }
}

/**
 * Group rooms share Room memory with their child conversation threads (`parentRoomId = groupRoom.id`).
 * Personal bot DMs (`direct`) keep Room memory isolated per thread (cross-thread bot knowledge uses `bot` scope).
 */
export function resolveEffectiveMemoryRoomId(db: TaktDb, roomId: string): string {
  const roomRow = db.select().from(rooms).where(eq(rooms.id, roomId)).get();
  if (!roomRow) {
    throw httpError(`Room "${roomId}" not found`, 404);
  }
  if (roomRow.parentRoomId) {
    const parentRow = db.select().from(rooms).where(eq(rooms.id, roomRow.parentRoomId)).get();
    if (parentRow && parentRow.type === 'group') {
      return parentRow.id;
    }
  }
  return roomRow.id;
}

export function buildMemoryScopeKey(
  scope: MemoryScope,
  effectiveRoomId: string | null,
  botId: string | null
): string {
  if (scope === 'global') return 'global';
  if (scope === 'room') {
    if (!effectiveRoomId) throw httpError('roomId is required for room-scoped memory', 400);
    return `room:${effectiveRoomId}`;
  }
  if (scope === 'bot') {
    if (!botId) throw httpError('botId is required for bot-scoped memory', 400);
    return `bot:${botId}`;
  }
  throw httpError(`Invalid memory scope "${String(scope)}"`, 400);
}

export function normalizeMemoryTags(tags: unknown): string[] {
  if (!Array.isArray(tags)) return [];
  const seen = new Set<string>();
  const normalized: string[] = [];
  for (const raw of tags) {
    if (typeof raw !== 'string') continue;
    const clean = raw
      .trim()
      .toLowerCase()
      .replace(/^#+/, '')
      .replace(/[^a-z0-9_-]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 36);
    if (clean && !seen.has(clean)) {
      seen.add(clean);
      normalized.push(clean);
    }
    if (normalized.length >= 12) break;
  }
  return normalized;
}

export function deriveMemorySummary(contentMd: string, explicitSummary?: string): string {
  if (explicitSummary && explicitSummary.trim().length > 0) {
    return explicitSummary.replace(/\s+/g, ' ').trim().slice(0, 240);
  }
  const stripped = contentMd
    .replace(/```[\s\S]*?```/g, '[code]')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/^\s{0,3}#{1,6}\s+/gm, '')
    .replace(/^\s*[-*+>]\s+/gm, '')
    .replace(/(\*\*|__|\*|_)(.*?)\1/g, '$2')
    .replace(/\s+/g, ' ')
    .trim();
  if (stripped.length <= 220) return stripped;
  return `${stripped.slice(0, 217).trimEnd()}…`;
}

export function visibleScopeKeysForBot(
  db: TaktDb,
  botId: string,
  roomId: string | null
): { scopeKeys: string[]; effectiveRoomId: string | null } {
  const keys = ['global', `bot:${botId}`];
  let effectiveRoomId: string | null = null;
  if (roomId) {
    try {
      effectiveRoomId = resolveEffectiveMemoryRoomId(db, roomId);
      keys.push(`room:${effectiveRoomId}`);
    } catch {
      effectiveRoomId = null;
    }
  }
  return { scopeKeys: keys, effectiveRoomId };
}

function defaultScopeForBotRoom(db: TaktDb, roomId: string | null): MemoryScope {
  if (!roomId) return 'bot';
  const row = db.select().from(rooms).where(eq(rooms.id, roomId)).get();
  if (!row) return 'bot';
  if (row.type === 'group') return 'room';
  return 'bot';
}

function resolveWriteTarget(
  db: TaktDb,
  caller: MemoryCaller,
  input: {
    scope?: MemoryScope;
    roomId?: string | null;
    botId?: string | null;
  }
): { scope: MemoryScope; roomId: string | null; botId: string | null; scopeKey: string } {
  if (caller.kind === 'owner') {
    const scope: MemoryScope = input.scope ?? (input.roomId ? 'room' : input.botId ? 'bot' : 'global');
    if (scope === 'global') {
      return { scope: 'global', roomId: null, botId: null, scopeKey: 'global' };
    }
    if (scope === 'room') {
      if (!input.roomId?.trim()) {
        throw httpError('roomId is required for room memory', 400);
      }
      const effectiveRoomId = resolveEffectiveMemoryRoomId(db, input.roomId.trim());
      return {
        scope: 'room',
        roomId: effectiveRoomId,
        botId: null,
        scopeKey: buildMemoryScopeKey('room', effectiveRoomId, null),
      };
    }
    if (scope === 'bot') {
      const targetBotId = input.botId?.trim() || '';
      if (!targetBotId) throw httpError('botId is required for bot memory', 400);
      const botRow = db.select({ id: bots.id }).from(bots).where(eq(bots.id, targetBotId)).get();
      if (!botRow) throw httpError(`Bot "${targetBotId}" not found`, 404);
      return {
        scope: 'bot',
        roomId: null,
        botId: targetBotId,
        scopeKey: buildMemoryScopeKey('bot', null, targetBotId),
      };
    }
    throw httpError(`Invalid memory scope "${String(scope)}"`, 400);
  }

  // Bot caller: enforce strict privacy boundaries
  const explicitScope = input.scope;
  const scope: MemoryScope = explicitScope ?? defaultScopeForBotRoom(db, caller.roomId);

  if (scope === 'global') {
    // Allowed for @chief or when explicitly requested with scope: 'global'
    if (caller.botId !== 'bot_chief' && explicitScope !== 'global') {
      throw httpError('Specialist bots must explicitly specify scope="global" to write global memory', 403);
    }
    return { scope: 'global', roomId: null, botId: null, scopeKey: 'global' };
  }

  if (scope === 'room') {
    if (!caller.roomId) {
      throw httpError('Cannot write room memory outside an active room context', 403);
    }
    const callerEffectiveRoom = resolveEffectiveMemoryRoomId(db, caller.roomId);
    if (input.roomId && input.roomId.trim() !== caller.roomId && resolveEffectiveMemoryRoomId(db, input.roomId.trim()) !== callerEffectiveRoom) {
      throw httpError('Bots cannot write memory belonging to another room', 403);
    }
    return {
      scope: 'room',
      roomId: callerEffectiveRoom,
      botId: null,
      scopeKey: buildMemoryScopeKey('room', callerEffectiveRoom, null),
    };
  }

  if (scope === 'bot') {
    if (input.botId && input.botId.trim() !== caller.botId) {
      throw httpError('Bots cannot write private memory belonging to another bot', 403);
    }
    return {
      scope: 'bot',
      roomId: null,
      botId: caller.botId,
      scopeKey: buildMemoryScopeKey('bot', null, caller.botId),
    };
  }

  throw httpError(`Invalid memory scope "${String(scope)}"`, 400);
}

function assertCallerCanAccessRow(db: TaktDb, caller: MemoryCaller, row: MemoryEntryRow): void {
  if (caller.kind === 'owner') return;
  const { scopeKeys } = visibleScopeKeysForBot(db, caller.botId, caller.roomId);
  if (!scopeKeys.includes(row.scopeKey)) {
    throw httpError('Memory entry not found or not accessible in this scope', 404);
  }
}

function getUnderlyingSqlite(db: TaktDb): Database.Database {
  // Drizzle better-sqlite3 exposes `$client`
  return (db as unknown as { $client: Database.Database }).$client;
}

export function recordMemoryMutationOnMessage(opts: {
  db: TaktDb;
  streamHub?: StreamHub;
  messageId?: string | null;
  roomId?: string | null;
  receipt: MemoryMutationReceipt;
}): void {
  if (!opts.messageId) return;
  const msgRow = opts.db.select().from(messages).where(eq(messages.id, opts.messageId)).get();
  if (!msgRow) return;

  let existing: MemoryMutationReceipt[] = [];
  try {
    const parsed = JSON.parse(msgRow.memoryMutationsJson ?? '[]');
    if (Array.isArray(parsed)) existing = parsed;
  } catch {
    existing = [];
  }

  const idx = existing.findIndex((item) => item.entryId === opts.receipt.entryId);
  if (idx >= 0) {
    const prev = existing[idx];
    const mergedAction =
      prev.action === 'created' && opts.receipt.action === 'updated'
        ? 'created'
        : opts.receipt.action;
    existing[idx] = { ...opts.receipt, action: mergedAction };
  } else {
    existing.push(opts.receipt);
  }

  opts.db
    .update(messages)
    .set({ memoryMutationsJson: JSON.stringify(existing) })
    .where(eq(messages.id, msgRow.id))
    .run();

  if (opts.streamHub) {
    const updatedRow = opts.db.select().from(messages).where(eq(messages.id, msgRow.id)).get();
    if (updatedRow) {
      opts.streamHub.publishRoom(updatedRow.roomId, {
        type: 'message.updated',
        roomId: updatedRow.roomId,
        message: mapMessageRow(updatedRow),
        timestamp: opts.receipt.timestamp,
      });
    }
  }
}

export function upsertMemory(opts: {
  db: TaktDb;
  sessionSecret?: string;
  streamHub?: StreamHub;
  caller: MemoryCaller;
  input: UpsertMemoryInput;
}): { entry: MemoryEntry; action: 'created' | 'updated' } {
  const title = (opts.input.title ?? '').trim();
  const contentMd = (opts.input.contentMd ?? '').trim();
  if (!title) throw httpError('Memory title is required', 400);
  if (!contentMd) throw httpError('Memory contentMd is required', 400);

  assertNoSecretLeak(opts.db, opts.sessionSecret, `${title}\n${opts.input.summary ?? ''}\n${contentMd}`);

  const slug = sanitizeSlug(opts.input.slug?.trim() || title).slice(0, 80) || 'note';
  const target = resolveWriteTarget(opts.db, opts.caller, opts.input);
  const tags = normalizeMemoryTags(opts.input.tags);
  const summary = deriveMemorySummary(contentMd, opts.input.summary);
  const now = new Date().toISOString();

  const existing = opts.db
    .select()
    .from(memoryEntries)
    .where(and(eq(memoryEntries.scopeKey, target.scopeKey), eq(memoryEntries.slug, slug)))
    .get();

  let entryRow: MemoryEntryRow;
  let action: 'created' | 'updated';

  if (existing) {
    const nextPinned =
      opts.input.pinned !== undefined ? Boolean(opts.input.pinned) : Boolean(existing.pinned);
    const nextTagsJson =
      opts.input.tags !== undefined ? JSON.stringify(tags) : existing.tagsJson;

    opts.db
      .update(memoryEntries)
      .set({
        title,
        summary,
        contentMd,
        tagsJson: nextTagsJson,
        pinned: nextPinned,
        sourceMessageId: opts.input.sourceMessageId ?? existing.sourceMessageId,
        updatedByBotId: opts.caller.kind === 'bot' ? opts.caller.botId : null,
        updatedAt: now,
      })
      .where(eq(memoryEntries.id, existing.id))
      .run();

    entryRow = opts.db.select().from(memoryEntries).where(eq(memoryEntries.id, existing.id)).get()!;
    action = 'updated';
  } else {
    const id = `mem_${crypto.randomUUID()}`;
    const pinned = Boolean(opts.input.pinned);
    opts.db
      .insert(memoryEntries)
      .values({
        id,
        slug,
        scope: target.scope,
        scopeKey: target.scopeKey,
        roomId: target.roomId,
        botId: target.botId,
        title,
        summary,
        contentMd,
        tagsJson: JSON.stringify(tags),
        pinned,
        sourceMessageId: opts.input.sourceMessageId ?? null,
        createdByType: opts.caller.kind === 'bot' ? 'bot' : 'user',
        createdByBotId: opts.caller.kind === 'bot' ? opts.caller.botId : null,
        updatedByBotId: opts.caller.kind === 'bot' ? opts.caller.botId : null,
        createdAt: now,
        updatedAt: now,
      })
      .run();

    entryRow = opts.db.select().from(memoryEntries).where(eq(memoryEntries.id, id)).get()!;
    action = 'created';
  }

  const entry = mapMemoryEntryRow(entryRow);
  if (opts.caller.kind === 'bot' && opts.caller.messageId) {
    recordMemoryMutationOnMessage({
      db: opts.db,
      streamHub: opts.streamHub,
      messageId: opts.caller.messageId,
      roomId: opts.caller.roomId,
      receipt: {
        action,
        entryId: entry.id,
        slug: entry.slug,
        title: entry.title,
        scope: entry.scope,
        roomId: entry.roomId,
        botId: entry.botId,
        pinned: entry.pinned,
        timestamp: now,
      },
    });
  }

  return { entry, action };
}

export function updateMemoryById(opts: {
  db: TaktDb;
  sessionSecret?: string;
  streamHub?: StreamHub;
  caller: MemoryCaller;
  id: string;
  patch: UpdateMemoryInput;
}): MemoryEntry {
  const existing = opts.db.select().from(memoryEntries).where(eq(memoryEntries.id, opts.id)).get();
  if (!existing) throw httpError('Memory entry not found', 404);
  assertCallerCanAccessRow(opts.db, opts.caller, existing);

  const nextTitle = opts.patch.title !== undefined ? opts.patch.title.trim() : existing.title;
  const nextContent =
    opts.patch.contentMd !== undefined ? opts.patch.contentMd.trim() : existing.contentMd;
  if (!nextTitle) throw httpError('Memory title cannot be empty', 400);
  if (!nextContent) throw httpError('Memory content cannot be empty', 400);

  assertNoSecretLeak(
    opts.db,
    opts.sessionSecret,
    `${nextTitle}\n${opts.patch.summary ?? ''}\n${nextContent}`
  );

  const nextScopeTarget =
    opts.patch.scope !== undefined || opts.patch.roomId !== undefined || opts.patch.botId !== undefined
      ? resolveWriteTarget(opts.db, opts.caller, {
          scope: opts.patch.scope ?? (existing.scope as MemoryScope),
          roomId: opts.patch.roomId !== undefined ? opts.patch.roomId : existing.roomId,
          botId: opts.patch.botId !== undefined ? opts.patch.botId : existing.botId,
        })
      : {
          scope: existing.scope as MemoryScope,
          roomId: existing.roomId,
          botId: existing.botId,
          scopeKey: existing.scopeKey,
        };

  const nextSlug =
    opts.patch.slug !== undefined
      ? sanitizeSlug(opts.patch.slug.trim() || nextTitle).slice(0, 80) || existing.slug
      : existing.slug;

  const clash = opts.db
    .select({ id: memoryEntries.id })
    .from(memoryEntries)
    .where(and(eq(memoryEntries.scopeKey, nextScopeTarget.scopeKey), eq(memoryEntries.slug, nextSlug)))
    .get();
  if (clash && clash.id !== existing.id) {
    throw httpError(`Another memory entry with slug "${nextSlug}" already exists in this scope`, 409);
  }

  const nextTagsJson =
    opts.patch.tags !== undefined
      ? JSON.stringify(normalizeMemoryTags(opts.patch.tags))
      : existing.tagsJson;
  const nextSummary =
    opts.patch.summary !== undefined || opts.patch.contentMd !== undefined
      ? deriveMemorySummary(nextContent, opts.patch.summary)
      : existing.summary;
  const nextPinned =
    opts.patch.pinned !== undefined ? Boolean(opts.patch.pinned) : Boolean(existing.pinned);
  const now = new Date().toISOString();

  opts.db
    .update(memoryEntries)
    .set({
      slug: nextSlug,
      scope: nextScopeTarget.scope,
      scopeKey: nextScopeTarget.scopeKey,
      roomId: nextScopeTarget.roomId,
      botId: nextScopeTarget.botId,
      title: nextTitle,
      summary: nextSummary,
      contentMd: nextContent,
      tagsJson: nextTagsJson,
      pinned: nextPinned,
      updatedByBotId: opts.caller.kind === 'bot' ? opts.caller.botId : existing.updatedByBotId,
      updatedAt: now,
    })
    .where(eq(memoryEntries.id, existing.id))
    .run();

  const updatedRow = opts.db.select().from(memoryEntries).where(eq(memoryEntries.id, existing.id)).get()!;
  const entry = mapMemoryEntryRow(updatedRow);

  if (opts.caller.kind === 'bot' && opts.caller.messageId) {
    recordMemoryMutationOnMessage({
      db: opts.db,
      streamHub: opts.streamHub,
      messageId: opts.caller.messageId,
      roomId: opts.caller.roomId,
      receipt: {
        action: 'updated',
        entryId: entry.id,
        slug: entry.slug,
        title: entry.title,
        scope: entry.scope,
        roomId: entry.roomId,
        botId: entry.botId,
        pinned: entry.pinned,
        timestamp: now,
      },
    });
  }

  return entry;
}

export function getMemoryEntry(opts: {
  db: TaktDb;
  caller: MemoryCaller;
  idOrSlug: string;
  scope?: MemoryScope;
  roomId?: string | null;
  botId?: string | null;
}): MemoryEntry {
  const byId = opts.db.select().from(memoryEntries).where(eq(memoryEntries.id, opts.idOrSlug)).get();
  if (byId) {
    assertCallerCanAccessRow(opts.db, opts.caller, byId);
    return mapMemoryEntryRow(byId);
  }

  const slug = sanitizeSlug(opts.idOrSlug);
  let candidates = opts.db.select().from(memoryEntries).where(eq(memoryEntries.slug, slug)).all();

  if (opts.caller.kind === 'bot') {
    const { scopeKeys } = visibleScopeKeysForBot(opts.db, opts.caller.botId, opts.caller.roomId);
    candidates = candidates.filter((row) => scopeKeys.includes(row.scopeKey));
  } else {
    if (opts.roomId) {
      const effRoomId = resolveEffectiveMemoryRoomId(opts.db, opts.roomId);
      candidates = candidates.filter(
        (row) => row.scope !== 'room' || row.scopeKey === `room:${effRoomId}`
      );
    }
    if (opts.botId) {
      candidates = candidates.filter(
        (row) => row.scope !== 'bot' || row.scopeKey === `bot:${opts.botId}`
      );
    }
  }

  if (opts.scope) {
    candidates = candidates.filter((row) => row.scope === opts.scope);
  }

  // Prefer room -> bot -> global when multiple scopes share the same slug
  const rank = (s: string) => (s === 'room' ? 0 : s === 'bot' ? 1 : 2);
  candidates.sort((a, b) => rank(a.scope) - rank(b.scope) || b.updatedAt.localeCompare(a.updatedAt));

  if (candidates.length === 0) {
    throw httpError(`Memory entry "${opts.idOrSlug}" not found`, 404);
  }
  return mapMemoryEntryRow(candidates[0]);
}

export function deleteMemoryEntry(opts: {
  db: TaktDb;
  streamHub?: StreamHub;
  caller: MemoryCaller;
  idOrSlug: string;
  scope?: MemoryScope;
}): MemoryEntry {
  const entry = getMemoryEntry({
    db: opts.db,
    caller: opts.caller,
    idOrSlug: opts.idOrSlug,
    scope: opts.scope,
  });

  if (opts.caller.kind === 'bot' && entry.scope === 'global' && opts.caller.botId !== 'bot_chief' && opts.scope !== 'global') {
    throw httpError('Specify scope="global" explicitly to delete a global memory entry', 403);
  }

  opts.db.delete(memoryEntries).where(eq(memoryEntries.id, entry.id)).run();

  if (opts.caller.kind === 'bot' && opts.caller.messageId) {
    recordMemoryMutationOnMessage({
      db: opts.db,
      streamHub: opts.streamHub,
      messageId: opts.caller.messageId,
      roomId: opts.caller.roomId,
      receipt: {
        action: 'deleted',
        entryId: entry.id,
        slug: entry.slug,
        title: entry.title,
        scope: entry.scope,
        roomId: entry.roomId,
        botId: entry.botId,
        pinned: entry.pinned,
        timestamp: new Date().toISOString(),
      },
    });
  }

  return entry;
}

function buildFtsMatchQuery(rawQuery: string, operator: 'AND' | 'OR'): string | null {
  const tokens = rawQuery.match(/[\p{L}\p{N}_]+/gu);
  if (!tokens || tokens.length === 0) return null;
  const unique = Array.from(new Set(tokens.slice(0, 12).map((t) => t.toLowerCase())));
  return unique.map((tok) => `"${tok.replace(/"/g, '""')}"*`).join(` ${operator} `);
}

export function listAndSearchMemories(opts: {
  db: TaktDb;
  caller: MemoryCaller;
  query?: string;
  scope?: MemoryScope;
  roomId?: string | null;
  botId?: string | null;
  tag?: string;
  pinnedOnly?: boolean;
  limit?: number;
}): { entries: MemoryEntry[]; results: MemorySearchResult[] } {
  const limit = Math.min(Math.max(opts.limit ?? 100, 1), 250);
  const cleanTag = opts.tag?.trim().toLowerCase().replace(/^#+/, '') || null;

  let allowedScopeKeys: string[] | null = null;
  if (opts.caller.kind === 'bot') {
    allowedScopeKeys = visibleScopeKeysForBot(opts.db, opts.caller.botId, opts.caller.roomId).scopeKeys;
  } else if (opts.scope === 'global') {
    allowedScopeKeys = ['global'];
  } else if (opts.scope === 'room' && opts.roomId) {
    allowedScopeKeys = [`room:${resolveEffectiveMemoryRoomId(opts.db, opts.roomId)}`];
  } else if (opts.scope === 'bot' && opts.botId) {
    allowedScopeKeys = [`bot:${opts.botId}`];
  }

  const filterRow = (row: MemoryEntryRow): boolean => {
    if (allowedScopeKeys && !allowedScopeKeys.includes(row.scopeKey)) return false;
    if (opts.scope && row.scope !== opts.scope) return false;
    if (opts.caller.kind === 'owner' && !opts.scope) {
      // When filtering by roomId+botId context in UI without forcing a single scope
      if (opts.roomId && row.scope === 'room') {
        try {
          const eff = resolveEffectiveMemoryRoomId(opts.db, opts.roomId);
          if (row.scopeKey !== `room:${eff}`) return false;
        } catch {
          return false;
        }
      }
      if (opts.botId && row.scope === 'bot' && row.botId !== opts.botId) {
        return false;
      }
    }
    if (opts.pinnedOnly && !row.pinned) return false;
    if (cleanTag) {
      const mapped = mapMemoryEntryRow(row);
      if (!mapped.tags.includes(cleanTag)) return false;
    }
    return true;
  };

  const rawQuery = (opts.query ?? '').trim();
  if (rawQuery.length > 0) {
    const sqlite = getUnderlyingSqlite(opts.db);
    const runFts = (matchExpr: string) => {
      const stmt = sqlite.prepare(`
        SELECT
          m.*,
          snippet(memory_entries_fts, 4, '**', '**', '…', 24) AS fts_snippet,
          bm25(memory_entries_fts, 0.0, 4.0, 5.0, 2.5, 1.0, 2.0) AS fts_score
        FROM memory_entries_fts
        JOIN memory_entries m ON m.id = memory_entries_fts.entry_id
        WHERE memory_entries_fts MATCH ?
        ORDER BY fts_score ASC, m.pinned DESC, m.updated_at DESC
        LIMIT 250
      `);
      return stmt.all(matchExpr) as Array<
        Record<string, unknown> & { fts_snippet: string; fts_score: number }
      >;
    };

    const andExpr = buildFtsMatchQuery(rawQuery, 'AND');
    if (andExpr) {
      let rawHits = runFts(andExpr);
      if (rawHits.length === 0) {
        const orExpr = buildFtsMatchQuery(rawQuery, 'OR');
        if (orExpr && orExpr !== andExpr) {
          rawHits = runFts(orExpr);
        }
      }

      // Map snake_case raw SQLite columns back to Drizzle row shape
      const results: MemorySearchResult[] = [];
      for (const hit of rawHits) {
        const row: MemoryEntryRow = {
          id: String(hit.id),
          slug: String(hit.slug),
          scope: String(hit.scope),
          scopeKey: String(hit.scope_key),
          roomId: (hit.room_id as string | null) ?? null,
          botId: (hit.bot_id as string | null) ?? null,
          title: String(hit.title),
          summary: String(hit.summary ?? ''),
          contentMd: String(hit.content_md ?? ''),
          tagsJson: String(hit.tags_json ?? '[]'),
          pinned: Boolean(hit.pinned),
          sourceMessageId: (hit.source_message_id as string | null) ?? null,
          createdByType: String(hit.created_by_type ?? 'user'),
          createdByBotId: (hit.created_by_bot_id as string | null) ?? null,
          updatedByBotId: (hit.updated_by_bot_id as string | null) ?? null,
          createdAt: String(hit.created_at),
          updatedAt: String(hit.updated_at),
        };
        if (!filterRow(row)) continue;
        const entry = mapMemoryEntryRow(row);
        const snippet = String(hit.fts_snippet || entry.summary).replace(/\s+/g, ' ').trim();
        results.push({
          entry,
          snippet: snippet || entry.summary,
          score: Number(hit.fts_score ?? 0),
        });
        if (results.length >= limit) break;
      }

      return {
        entries: results.map((r) => r.entry),
        results,
      };
    }
  }

  const allRows = allowedScopeKeys
    ? opts.db
        .select()
        .from(memoryEntries)
        .where(inArray(memoryEntries.scopeKey, allowedScopeKeys))
        .orderBy(desc(memoryEntries.pinned), desc(memoryEntries.updatedAt))
        .all()
    : opts.db
        .select()
        .from(memoryEntries)
        .orderBy(desc(memoryEntries.pinned), desc(memoryEntries.updatedAt))
        .all();

  const entries = allRows.filter(filterRow).slice(0, limit).map(mapMemoryEntryRow);
  return {
    entries,
    results: entries.map((entry) => ({ entry, snippet: entry.summary, score: 0 })),
  };
}

export function buildMemoryPromptContext(
  db: TaktDb,
  opts: {
    roomId: string | null;
    botId: string | null;
    budgetChars?: number;
  }
): { promptBlock: string; preview: MemoryContextPreview } {
  const budgetChars = opts.budgetChars ?? MEMORY_PROMPT_BUDGET_CHARS;
  const scopeKeys = ['global'];
  let effectiveRoomId: string | null = null;
  if (opts.roomId) {
    try {
      effectiveRoomId = resolveEffectiveMemoryRoomId(db, opts.roomId);
      scopeKeys.push(`room:${effectiveRoomId}`);
    } catch {
      effectiveRoomId = null;
    }
  }
  if (opts.botId) {
    scopeKeys.push(`bot:${opts.botId}`);
  }

  const rows = db
    .select()
    .from(memoryEntries)
    .where(inArray(memoryEntries.scopeKey, scopeKeys))
    .all()
    .map(mapMemoryEntryRow);

  const scopePriority = (scope: MemoryScope): number =>
    scope === 'room' ? 0 : scope === 'bot' ? 1 : 2;

  const pinned = rows
    .filter((e) => e.pinned)
    .sort(
      (a, b) =>
        scopePriority(a.scope) - scopePriority(b.scope) || b.updatedAt.localeCompare(a.updatedAt)
    );
  const unpinned = rows
    .filter((e) => !e.pinned)
    .sort(
      (a, b) =>
        scopePriority(a.scope) - scopePriority(b.scope) || b.updatedAt.localeCompare(a.updatedAt)
    );

  const pinnedLines: string[] = [];
  const overflowEntries: MemoryEntry[] = [];
  let usedChars = 0;

  for (const entry of pinned) {
    const scopeTag = entry.scope === 'room' ? 'Room' : entry.scope === 'bot' ? 'Bot' : 'Global';
    const bodyText =
      entry.contentMd.length <= MEMORY_PINNED_INLINE_LIMIT_CHARS
        ? entry.contentMd.replace(/\s+/g, ' ').trim()
        : `${entry.summary} (Full doc ${entry.charCount} chars -> call takt_memory_read(slug: "${entry.slug}", scope: "${entry.scope}"))`;
    const line = `- [${scopeTag}] ${entry.title} (\`${entry.slug}\`): ${bodyText}`;

    if (usedChars + line.length > budgetChars && pinnedLines.length > 0) {
      overflowEntries.push(entry);
      continue;
    }
    if (line.length > budgetChars) {
      const clipped = `${line.slice(0, Math.max(120, budgetChars - 40))}… (call takt_memory_read("${entry.slug}"))`;
      pinnedLines.push(clipped);
      usedChars += clipped.length;
    } else {
      pinnedLines.push(line);
      usedChars += line.length;
    }
  }

  const indexCandidates = [...overflowEntries, ...unpinned].slice(0, 25);
  const indexLines = indexCandidates.map((entry) => {
    const tagsPart = entry.tags.length > 0 ? ` [${entry.tags.map((t) => `#${t}`).join(' ')}]` : '';
    return `- \`${entry.slug}\` (${entry.scope})${tagsPart}: ${entry.title}`;
  });

  const blocks: string[] = [];
  if (pinnedLines.length > 0) {
    blocks.push(`[Takt Memory & Pinned Context:\n${pinnedLines.join('\n')}\n]`);
  }
  if (indexLines.length > 0) {
    blocks.push(
      `[Knowledge Base Index (${overflowEntries.length + unpinned.length} searchable docs - call takt_memory_read or takt_memory_search when relevant):\n${indexLines.join('\n')}\n]`
    );
  }

  return {
    promptBlock: blocks.join('\n'),
    preview: {
      effectiveRoomId,
      botId: opts.botId,
      budgetChars,
      usedChars: Math.min(usedChars, budgetChars),
      pinnedEntries: pinned,
      unpinnedCount: unpinned.length,
      totalCount: rows.length,
    },
  };
}

export function resolveDelegatedKnowledgeBlock(opts: {
  db: TaktDb;
  callerBotId: string;
  callerRoomId: string;
  refs: string[];
}): string {
  const uniqueRefs = Array.from(
    new Set(opts.refs.map((r) => r.trim()).filter((r) => r.length > 0))
  ).slice(0, 10);
  if (uniqueRefs.length === 0) return '';

  const caller: MemoryCaller = {
    kind: 'bot',
    botId: opts.callerBotId,
    roomId: opts.callerRoomId,
  };

  const resolved: MemoryEntry[] = [];
  for (const ref of uniqueRefs) {
    // Throws 404 if ref does not exist OR belongs to a room/bot the caller cannot read
    const entry = getMemoryEntry({ db: opts.db, caller, idOrSlug: ref });
    resolved.push(entry);
  }

  const sections = resolved.map((entry) => {
    const body =
      entry.contentMd.length <= 4000
        ? entry.contentMd
        : `${entry.contentMd.slice(0, 4000)}\n\n…[Truncated at 4,000 chars]`;
    return `### ${entry.title} (\`${entry.slug}\`, ${entry.scope})\n${body}`;
  });

  return `[Attached Knowledge Base Context from Delegator:\n\n${sections.join('\n\n---\n\n')}\n]`;
}

function parseMarkdownWithFrontmatter(raw: string): {
  title?: string;
  slug?: string;
  summary?: string;
  tags?: string[];
  pinned?: boolean;
  body: string;
} {
  let body = raw.trim();
  let title: string | undefined;
  let slug: string | undefined;
  let summary: string | undefined;
  let tags: string[] | undefined;
  let pinned: boolean | undefined;

  const fmMatch = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/.exec(raw);
  if (fmMatch) {
    const fm = fmMatch[1];
    body = fmMatch[2].trim();
    const readScalar = (key: string): string | undefined => {
      const m = new RegExp(`^${key}:\\s*(.+)$`, 'm').exec(fm);
      return m ? m[1].trim().replace(/^["']|["']$/g, '') : undefined;
    };
    title = readScalar('title') || readScalar('name');
    slug = readScalar('slug');
    summary = readScalar('summary') || readScalar('description');
    const pinnedRaw = readScalar('pinned');
    if (pinnedRaw === 'true' || pinnedRaw === 'false') {
      pinned = pinnedRaw === 'true';
    }
    const tagsRaw = readScalar('tags');
    if (tagsRaw) {
      tags = tagsRaw
        .replace(/^\[|\]$/g, '')
        .split(/[,\s]+/)
        .map((t) => t.replace(/^["']|["']$/g, '').trim())
        .filter(Boolean);
    }
  }

  if (!title) {
    const h1 = /^#\s+(.+)$/m.exec(body);
    if (h1) {
      title = h1[1].trim();
    }
  }

  return { title, slug, summary, tags, pinned, body: body || raw.trim() };
}

export async function importMemoryFromUrl(opts: {
  db: TaktDb;
  sessionSecret?: string;
  streamHub?: StreamHub;
  caller: MemoryCaller;
  input: ImportMemoryUrlInput;
}): Promise<{ entry: MemoryEntry; action: 'created' | 'updated' }> {
  const fetchUrl = normalizeSkillSourceUrl(opts.input.url);
  const res = await fetch(fetchUrl, {
    headers: { Accept: 'text/markdown, text/plain, */*' },
    signal: AbortSignal.timeout(15_000),
  });
  if (!res.ok) {
    throw httpError(`Failed to fetch Markdown URL (${res.status} ${res.statusText})`, 400);
  }
  const raw = await res.text();
  if (!raw.trim()) {
    throw httpError('Fetched document is empty', 400);
  }

  const parsed = parseMarkdownWithFrontmatter(raw);
  const urlParts = new URL(fetchUrl).pathname.split('/').filter(Boolean);
  const lastSegment = urlParts[urlParts.length - 1]?.replace(/\.(md|markdown|mdx|txt)$/i, '') || 'imported-doc';

  const finalTitle = opts.input.title?.trim() || parsed.title || lastSegment;
  const finalSlug = opts.input.slug?.trim() || parsed.slug || sanitizeSlug(finalTitle);

  return upsertMemory({
    db: opts.db,
    sessionSecret: opts.sessionSecret,
    streamHub: opts.streamHub,
    caller: opts.caller,
    input: {
      slug: finalSlug,
      title: finalTitle,
      summary: parsed.summary,
      contentMd: parsed.body,
      scope: opts.input.scope,
      roomId: opts.input.roomId,
      botId: opts.input.botId,
      tags: opts.input.tags && opts.input.tags.length > 0 ? opts.input.tags : parsed.tags,
      pinned: opts.input.pinned ?? parsed.pinned ?? false,
    },
  });
}

export function formatMemoriesExportMarkdown(entries: MemoryEntry[]): string {
  if (entries.length === 1) {
    const e = entries[0];
    const lines = [
      '---',
      `title: "${e.title.replace(/"/g, '\\"')}"`,
      `slug: ${e.slug}`,
      `scope: ${e.scope}`,
      ...(e.tags.length > 0 ? [`tags: [${e.tags.join(', ')}]`] : []),
      `pinned: ${e.pinned}`,
      `updatedAt: ${e.updatedAt}`,
      '---',
      '',
      e.contentMd.trim(),
      '',
    ];
    return lines.join('\n');
  }

  const header = [
    '# Takt Knowledge Base Export',
    '',
    `_Exported ${entries.length} entries on ${new Date().toISOString()}_`,
    '',
    '---',
    '',
  ];

  const blocks = entries.map((e) => {
    const meta = [
      `**Scope:** \`${e.scope}\``,
      `**Slug:** \`${e.slug}\``,
      e.pinned ? '**Pinned:** Yes' : '',
      e.tags.length > 0 ? `**Tags:** ${e.tags.map((t) => `#${t}`).join(' ')}` : '',
    ]
      .filter(Boolean)
      .join(' · ');

    return [`## ${e.title}`, '', meta, '', e.contentMd.trim(), '', '---', ''].join('\n');
  });

  return [...header, ...blocks].join('\n');
}
