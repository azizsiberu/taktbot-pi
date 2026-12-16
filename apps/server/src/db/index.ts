import fs from 'node:fs';
import path from 'node:path';
import Database from 'better-sqlite3';
import { drizzle, type BetterSQLite3Database } from 'drizzle-orm/better-sqlite3';
import * as schema from './schema.js';
import type {
  BackgroundJob,
  BackgroundJobStatus,
  Bot,
  DelegationKind,
  MemoryEntry,
  MemoryMutationReceipt,
  MemoryScope,
  Message,
  MessageAttachment,
  MessageDelegation,
  MessageSegment,
  PermissionMode,
  Room,
  RoomType,
  Routine,
  RoutineReportTarget,
  RoutineTimingMode,
  RoutineTriggerType,
  TokenUsage,
  ToolTraceItem,
} from '@takt/shared';

export type TaktDb = BetterSQLite3Database<typeof schema>;

function ensureColumn(sqlite: Database.Database, table: string, column: string, definition: string): void {
  const cols = sqlite.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>;
  if (!cols.some((c) => c.name === column)) {
    sqlite.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
  }
}

export function createDatabase(dbPath: string): { db: TaktDb; sqlite: Database.Database } {
  fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  const sqlite = new Database(dbPath);
  sqlite.pragma('journal_mode = WAL');
  sqlite.pragma('foreign_keys = ON');

  sqlite.exec(`
    CREATE TABLE IF NOT EXISTS tasks (
      id TEXT PRIMARY KEY, source_room_id TEXT NOT NULL, source_bot_id TEXT NOT NULL,
      target_room_id TEXT NOT NULL, target_bot_id TEXT NOT NULL,
      source_run_id TEXT NOT NULL, request_key TEXT NOT NULL, prompt TEXT NOT NULL,
      message_id TEXT, source_receipt_id TEXT, target_receipt_id TEXT,
      status TEXT NOT NULL DEFAULT 'queued', report_message_id TEXT,
      created_at TEXT NOT NULL, completed_at TEXT,
      UNIQUE(source_run_id, request_key)
    );
    CREATE INDEX IF NOT EXISTS idx_tasks_message ON tasks(message_id);
    CREATE TABLE IF NOT EXISTS users (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      username TEXT NOT NULL UNIQUE,
      password_hash TEXT NOT NULL,
      role TEXT NOT NULL DEFAULT 'owner',
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS app_meta (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS auth_sessions (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      user_agent TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL,
      last_seen_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_auth_sessions_user ON auth_sessions(user_id);

    CREATE TABLE IF NOT EXISTS bots (
      id TEXT PRIMARY KEY,
      handle TEXT NOT NULL UNIQUE,
      name TEXT NOT NULL,
      tagline TEXT NOT NULL DEFAULT '',
      color TEXT NOT NULL DEFAULT '#5B8DEF',
      cwd TEXT NOT NULL,
      agent_name TEXT,
      model TEXT,
      provider_id TEXT,
      model_id TEXT,
      permission_mode TEXT NOT NULL DEFAULT 'workspace',
      system_rules TEXT NOT NULL DEFAULT '',
      is_active INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS composio_bot_toolkits (
      bot_id TEXT NOT NULL REFERENCES bots(id) ON DELETE CASCADE,
      toolkit_slug TEXT NOT NULL,
      created_at TEXT NOT NULL,
      PRIMARY KEY (bot_id, toolkit_slug)
    );

    CREATE TABLE IF NOT EXISTS rooms (
      id TEXT PRIMARY KEY,
      title TEXT NOT NULL,
      type TEXT NOT NULL DEFAULT 'direct',
      parent_room_id TEXT,
      default_bot_id TEXT REFERENCES bots(id) ON DELETE SET NULL,
      participant_bot_ids_json TEXT NOT NULL DEFAULT '[]',
      auto_relay INTEGER NOT NULL DEFAULT 1,
      max_relay_hops INTEGER NOT NULL DEFAULT 3,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS room_bot_sessions (
      room_id TEXT NOT NULL REFERENCES rooms(id) ON DELETE CASCADE,
      bot_id TEXT NOT NULL REFERENCES bots(id) ON DELETE CASCADE,
      conversation_id TEXT,
      agy_conversation_id TEXT,
      last_active_at TEXT,
      PRIMARY KEY (room_id, bot_id)
    );

    CREATE TABLE IF NOT EXISTS messages (
      id TEXT PRIMARY KEY,
      room_id TEXT NOT NULL REFERENCES rooms(id) ON DELETE CASCADE,
      sender_type TEXT NOT NULL,
      bot_id TEXT REFERENCES bots(id) ON DELETE SET NULL,
      run_id TEXT,
      triggered_by_bot_id TEXT REFERENCES bots(id) ON DELETE SET NULL,
      reply_to_message_id TEXT,
      relay_hop INTEGER NOT NULL DEFAULT 0,
      delegation_kind TEXT,
      delegation_source_bot_id TEXT,
      delegation_target_bot_id TEXT,
      delegation_targets_json TEXT,
      content_md TEXT NOT NULL DEFAULT '',
      attachments_json TEXT NOT NULL DEFAULT '[]',
      thoughts TEXT,
      traces_json TEXT NOT NULL DEFAULT '[]',
      segments_json TEXT NOT NULL DEFAULT '[]',
      usage_json TEXT,
      duration_seconds TEXT,
      status TEXT NOT NULL DEFAULT 'done',
      error_message TEXT,
      created_at TEXT NOT NULL,
      completed_at TEXT
    );

    CREATE INDEX IF NOT EXISTS idx_messages_room_created
      ON messages(room_id, created_at);

    CREATE TABLE IF NOT EXISTS secrets (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      ciphertext TEXT NOT NULL,
      iv TEXT NOT NULL,
      hint TEXT NOT NULL,
      scope TEXT NOT NULL,
      bot_ids_json TEXT NOT NULL DEFAULT '[]',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS room_reads (
      room_id TEXT PRIMARY KEY REFERENCES rooms(id) ON DELETE CASCADE,
      last_read_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS room_attachments (
      id TEXT PRIMARY KEY,
      room_id TEXT NOT NULL REFERENCES rooms(id) ON DELETE CASCADE,
      name TEXT NOT NULL,
      mime_type TEXT NOT NULL,
      size_bytes INTEGER NOT NULL,
      kind TEXT NOT NULL,
      disk_path TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS routines (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      bot_id TEXT NOT NULL REFERENCES bots(id) ON DELETE CASCADE,
      room_id TEXT REFERENCES rooms(id) ON DELETE SET NULL,
      trigger_type TEXT NOT NULL DEFAULT 'schedule',
      schedule TEXT,
      timing_mode TEXT NOT NULL DEFAULT 'flexible',
      report_target TEXT NOT NULL DEFAULT 'room',
      prompt TEXT NOT NULL,
      enabled INTEGER NOT NULL DEFAULT 1,
      webhook_token TEXT NOT NULL,
      last_run_at TEXT,
      next_run_at TEXT,
      last_status TEXT,
      last_error TEXT,
      run_count INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS background_jobs (
      id TEXT PRIMARY KEY,
      room_id TEXT NOT NULL REFERENCES rooms(id) ON DELETE CASCADE,
      bot_id TEXT NOT NULL REFERENCES bots(id) ON DELETE CASCADE,
      label TEXT NOT NULL,
      command TEXT NOT NULL,
      cwd TEXT NOT NULL,
      pid INTEGER,
      status TEXT NOT NULL DEFAULT 'running',
      log_path TEXT NOT NULL,
      exit_code INTEGER,
      follow_up_notes_json TEXT NOT NULL DEFAULT '[]',
      started_at TEXT NOT NULL,
      finished_at TEXT,
      report_message_id TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_background_jobs_room
      ON background_jobs(room_id, started_at);

    CREATE TABLE IF NOT EXISTS memory_entries (
      id TEXT PRIMARY KEY,
      slug TEXT NOT NULL,
      scope TEXT NOT NULL DEFAULT 'global',
      scope_key TEXT NOT NULL,
      room_id TEXT REFERENCES rooms(id) ON DELETE CASCADE,
      bot_id TEXT REFERENCES bots(id) ON DELETE CASCADE,
      title TEXT NOT NULL,
      summary TEXT NOT NULL DEFAULT '',
      content_md TEXT NOT NULL,
      tags_json TEXT NOT NULL DEFAULT '[]',
      pinned INTEGER NOT NULL DEFAULT 0,
      source_message_id TEXT,
      created_by_type TEXT NOT NULL DEFAULT 'user',
      created_by_bot_id TEXT REFERENCES bots(id) ON DELETE SET NULL,
      updated_by_bot_id TEXT REFERENCES bots(id) ON DELETE SET NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      UNIQUE(scope_key, slug)
    );
    CREATE INDEX IF NOT EXISTS idx_memory_entries_scope_key
      ON memory_entries(scope_key, pinned, updated_at);
    CREATE INDEX IF NOT EXISTS idx_memory_entries_room
      ON memory_entries(room_id);
    CREATE INDEX IF NOT EXISTS idx_memory_entries_bot
      ON memory_entries(bot_id);

    CREATE VIRTUAL TABLE IF NOT EXISTS memory_entries_fts USING fts5(
      entry_id UNINDEXED,
      slug,
      title,
      summary,
      content_md,
      tags_json,
      tokenize = 'porter unicode61'
    );

    CREATE TRIGGER IF NOT EXISTS memory_entries_ai AFTER INSERT ON memory_entries BEGIN
      INSERT INTO memory_entries_fts(entry_id, slug, title, summary, content_md, tags_json)
      VALUES (new.id, new.slug, new.title, new.summary, new.content_md, new.tags_json);
    END;

    CREATE TRIGGER IF NOT EXISTS memory_entries_ad AFTER DELETE ON memory_entries BEGIN
      DELETE FROM memory_entries_fts WHERE entry_id = old.id;
    END;

    CREATE TRIGGER IF NOT EXISTS memory_entries_au AFTER UPDATE ON memory_entries BEGIN
      DELETE FROM memory_entries_fts WHERE entry_id = old.id;
      INSERT INTO memory_entries_fts(entry_id, slug, title, summary, content_md, tags_json)
      VALUES (new.id, new.slug, new.title, new.summary, new.content_md, new.tags_json);
    END;
  `);

  const readCursor = new Date().toISOString();
  sqlite
    .prepare(
      `INSERT INTO room_reads (room_id, last_read_at)
       SELECT id, ? FROM rooms
       WHERE id NOT IN (SELECT room_id FROM room_reads)`
    )
    .run(readCursor);

  // Safe migrations for existing SQLite databases created before bot-to-bot relay
  ensureColumn(sqlite, 'rooms', 'auto_relay', 'INTEGER NOT NULL DEFAULT 1');
  ensureColumn(sqlite, 'rooms', 'max_relay_hops', 'INTEGER NOT NULL DEFAULT 3');
  ensureColumn(sqlite, 'rooms', 'parent_room_id', 'TEXT');
  ensureColumn(
    sqlite,
    'messages',
    'triggered_by_bot_id',
    'TEXT REFERENCES bots(id) ON DELETE SET NULL'
  );
  ensureColumn(sqlite, 'messages', 'relay_hop', 'INTEGER NOT NULL DEFAULT 0');
  ensureColumn(sqlite, 'messages', 'segments_json', "TEXT NOT NULL DEFAULT '[]'");
  ensureColumn(sqlite, 'messages', 'reply_to_message_id', 'TEXT');
  ensureColumn(sqlite, 'messages', 'completed_at', 'TEXT');
  ensureColumn(sqlite, 'messages', 'attachments_json', "TEXT NOT NULL DEFAULT '[]'");
  // Additive only. Existing rows stay NULL and keep rendering as normal messages.
  // Do not backfill or rewrite historical message content.
  ensureColumn(sqlite, 'messages', 'delegation_kind', 'TEXT');
  ensureColumn(sqlite, 'messages', 'delegation_task_json', 'TEXT');
  ensureColumn(sqlite, 'messages', 'delegation_source_bot_id', 'TEXT');
  ensureColumn(sqlite, 'messages', 'delegation_target_bot_id', 'TEXT');
  ensureColumn(sqlite, 'messages', 'delegation_targets_json', 'TEXT');
  ensureColumn(sqlite, 'messages', 'memory_mutations_json', "TEXT NOT NULL DEFAULT '[]'");

  ensureColumn(sqlite, 'bots', 'provider_id', 'TEXT');
  ensureColumn(sqlite, 'bots', 'model_id', 'TEXT');
  ensureColumn(sqlite, 'room_bot_sessions', 'conversation_id', 'TEXT');
  sqlite.exec('UPDATE room_bot_sessions SET conversation_id = agy_conversation_id WHERE conversation_id IS NULL AND agy_conversation_id IS NOT NULL');

  const db = drizzle(sqlite, { schema });
  return { db, sqlite };
}

export function mapBotRow(row: schema.BotRow): Bot {
  return {
    id: row.id,
    handle: row.handle,
    name: row.name,
    tagline: row.tagline,
    color: row.color,
    cwd: row.cwd,
    agentName: row.agentName,
    model: row.model,
    providerId: row.providerId ?? null,
    modelId: row.modelId ?? null,
    permissionMode: (row.permissionMode as PermissionMode) || 'workspace',
    systemRules: row.systemRules,
    isActive: Boolean(row.isActive),
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

export function mapRoomRow(row: schema.RoomRow): Room {
  let participantBotIds: string[] = [];
  try {
    const parsed = JSON.parse(row.participantBotIdsJson);
    if (Array.isArray(parsed)) participantBotIds = parsed;
  } catch {
    participantBotIds = [];
  }

  return {
    id: row.id,
    title: row.title,
    type: (row.type as RoomType) || 'direct',
    parentRoomId: row.parentRoomId ?? null,
    defaultBotId: row.defaultBotId,
    participantBotIds,
    autoRelay: Boolean(row.autoRelay),
    maxRelayHops: Number(row.maxRelayHops ?? 3),
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

function parseIdList(raw: string | null | undefined): string[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((item): item is string => typeof item === 'string' && item.length > 0);
  } catch {
    return [];
  }
}

export function mapMessageDelegation(row: {
  delegationKind?: string | null;
  delegationSourceBotId?: string | null;
  delegationTargetBotId?: string | null;
  delegationTargetsJson?: string | null;
  delegationTaskJson?: string | null;
}): MessageDelegation | null {
  const kind = row.delegationKind;
  if (kind !== 'to' && kind !== 'from' && kind !== 'task' && kind !== 'report' && kind !== 'sent') return null;
  const sourceBotId = row.delegationSourceBotId ?? null;
  if (!sourceBotId) return null;
  const listed = parseIdList(row.delegationTargetsJson);
  const targetBotId = row.delegationTargetBotId || listed[0] || null;
  if (!targetBotId) return null;
  const targetBotIds = listed.includes(targetBotId) ? listed : [targetBotId, ...listed];
  let task: Partial<MessageDelegation> = {};
  try {
    const meta = JSON.parse(row.delegationTaskJson || '{}');
    if (typeof meta.taskId === 'string' && typeof meta.taskRoomId === 'string' &&
        ['queued', 'in_progress', 'completed', 'failed', 'canceled'].includes(meta.taskStatus)) {
      task = { taskId: meta.taskId, taskRoomId: meta.taskRoomId, taskStatus: meta.taskStatus };
    }
  } catch { /* Legacy messages have no task metadata. */ }
  return {
    kind: kind as DelegationKind,
    sourceBotId,
    targetBotId,
    targetBotIds,
    ...task,
  };
}

export function mapMessageRow(row: schema.MessageRow): Message {
  let traces: ToolTraceItem[] = [];
  try {
    const parsed = JSON.parse(row.tracesJson);
    if (Array.isArray(parsed)) traces = parsed;
  } catch {
    traces = [];
  }

  let segments: MessageSegment[] = [];
  try {
    const parsed = JSON.parse(row.segmentsJson);
    if (Array.isArray(parsed)) segments = parsed;
  } catch {
    segments = [];
  }

  let attachments: MessageAttachment[] = [];
  try {
    const parsed = JSON.parse(row.attachmentsJson ?? '[]');
    if (Array.isArray(parsed)) attachments = parsed;
  } catch {
    attachments = [];
  }

  let memoryMutations: MemoryMutationReceipt[] = [];
  try {
    const parsed = JSON.parse(row.memoryMutationsJson ?? '[]');
    if (Array.isArray(parsed)) memoryMutations = parsed;
  } catch {
    memoryMutations = [];
  }

  let usage: TokenUsage | null = null;
  if (row.usageJson) {
    try {
      usage = JSON.parse(row.usageJson) as TokenUsage;
    } catch {
      usage = null;
    }
  }

  const duration =
    row.durationSeconds !== null && row.durationSeconds !== undefined
      ? Number(row.durationSeconds)
      : null;

  return {
    id: row.id,
    roomId: row.roomId,
    senderType: row.senderType as 'user' | 'bot',
    botId: row.botId,
    runId: row.runId,
    triggeredByBotId: row.triggeredByBotId ?? null,
    replyToMessageId: row.replyToMessageId ?? null,
    relayHop: Number(row.relayHop ?? 0),
    delegation: mapMessageDelegation(row),
    contentMd: row.contentMd,
    attachments,
    ...(memoryMutations.length > 0 ? { memoryMutations } : {}),
    thoughts: row.thoughts,
    traces,
    segments,
    usage,
    durationSeconds: Number.isFinite(duration) ? duration : null,
    status: row.status as Message['status'],
    errorMessage: row.errorMessage,
    createdAt: row.createdAt,
    completedAt: row.completedAt ?? null,
  };
}

export function mapRoutineRow(row: schema.RoutineRow): Routine {
  return {
    id: row.id,
    name: row.name,
    botId: row.botId,
    roomId: row.roomId ?? null,
    triggerType: (row.triggerType as RoutineTriggerType) || 'schedule',
    schedule: row.schedule ?? null,
    timingMode: (row.timingMode as RoutineTimingMode) || 'flexible',
    reportTarget: (row.reportTarget as RoutineReportTarget) || 'room',
    prompt: row.prompt,
    enabled: Boolean(row.enabled),
    webhookToken: row.webhookToken,
    lastRunAt: row.lastRunAt ?? null,
    nextRunAt: row.nextRunAt ?? null,
    lastStatus: (row.lastStatus as Routine['lastStatus']) ?? null,
    lastError: row.lastError ?? null,
    runCount: Number(row.runCount ?? 0),
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

export function mapBackgroundJobRow(row: schema.BackgroundJobRow): BackgroundJob {
  let followUpNotes: string[] = [];
  try {
    const parsed = JSON.parse(row.followUpNotesJson);
    if (Array.isArray(parsed)) {
      followUpNotes = parsed.filter((item): item is string => typeof item === 'string');
    }
  } catch {
    followUpNotes = [];
  }

  return {
    id: row.id,
    roomId: row.roomId,
    botId: row.botId,
    label: row.label,
    command: row.command,
    cwd: row.cwd,
    pid: row.pid ?? null,
    status: (row.status as BackgroundJobStatus) || 'running',
    logPath: row.logPath,
    exitCode: row.exitCode ?? null,
    followUpNotes,
    startedAt: row.startedAt,
    finishedAt: row.finishedAt ?? null,
    reportMessageId: row.reportMessageId ?? null,
  };
}

export function mapMemoryEntryRow(row: schema.MemoryEntryRow): MemoryEntry {
  let tags: string[] = [];
  try {
    const parsed = JSON.parse(row.tagsJson ?? '[]');
    if (Array.isArray(parsed)) {
      tags = parsed.filter((item): item is string => typeof item === 'string' && item.trim().length > 0);
    }
  } catch {
    tags = [];
  }

  return {
    id: row.id,
    slug: row.slug,
    title: row.title,
    summary: row.summary,
    contentMd: row.contentMd,
    scope: (row.scope as MemoryScope) || 'global',
    roomId: row.roomId ?? null,
    botId: row.botId ?? null,
    tags,
    pinned: Boolean(row.pinned),
    sourceMessageId: row.sourceMessageId ?? null,
    createdByType: row.createdByType === 'bot' ? 'bot' : 'user',
    createdByBotId: row.createdByBotId ?? null,
    updatedByBotId: row.updatedByBotId ?? null,
    charCount: row.contentMd.length,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}
