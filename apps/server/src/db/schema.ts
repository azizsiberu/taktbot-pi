import { integer, primaryKey, sqliteTable, text } from 'drizzle-orm/sqlite-core';

export const users = sqliteTable('users', {
  id: text('id').primaryKey(),
  name: text('name').notNull(),
  username: text('username').notNull().unique(),
  passwordHash: text('password_hash').notNull(),
  role: text('role').notNull().default('owner'),
  createdAt: text('created_at').notNull(),
});

export const authSessions = sqliteTable('auth_sessions', {
  id: text('id').primaryKey(),
  userId: text('user_id').notNull(),
  userAgent: text('user_agent').notNull().default(''),
  createdAt: text('created_at').notNull(),
  lastSeenAt: text('last_seen_at').notNull(),
});

export const appMeta = sqliteTable('app_meta', {
  key: text('key').primaryKey(),
  value: text('value').notNull(),
});

export const bots = sqliteTable('bots', {
  id: text('id').primaryKey(),
  handle: text('handle').notNull().unique(),
  name: text('name').notNull(),
  tagline: text('tagline').notNull().default(''),
  color: text('color').notNull().default('#5B8DEF'),
  cwd: text('cwd').notNull(),
  agentName: text('agent_name'),
  model: text('model'),
  providerId: text('provider_id'),
  modelId: text('model_id'),
  permissionMode: text('permission_mode').notNull().default('workspace'),
  systemRules: text('system_rules').notNull().default(''),
  isActive: integer('is_active', { mode: 'boolean' }).notNull().default(true),
  createdAt: text('created_at').notNull(),
  updatedAt: text('updated_at').notNull(),
});

export const composioBotToolkits = sqliteTable(
  'composio_bot_toolkits',
  {
    botId: text('bot_id')
      .notNull()
      .references(() => bots.id, { onDelete: 'cascade' }),
    toolkitSlug: text('toolkit_slug').notNull(),
    createdAt: text('created_at').notNull(),
  },
  (table) => [primaryKey({ columns: [table.botId, table.toolkitSlug] })]
);

export const rooms = sqliteTable('rooms', {
  id: text('id').primaryKey(),
  title: text('title').notNull(),
  type: text('type').notNull().default('direct'), // 'direct' | 'group'
  parentRoomId: text('parent_room_id'),
  defaultBotId: text('default_bot_id').references(() => bots.id, { onDelete: 'set null' }),
  participantBotIdsJson: text('participant_bot_ids_json').notNull().default('[]'),
  autoRelay: integer('auto_relay', { mode: 'boolean' }).notNull().default(true),
  maxRelayHops: integer('max_relay_hops').notNull().default(3),
  createdAt: text('created_at').notNull(),
  updatedAt: text('updated_at').notNull(),
});

export const roomBotSessions = sqliteTable(
  'room_bot_sessions',
  {
    roomId: text('room_id')
      .notNull()
      .references(() => rooms.id, { onDelete: 'cascade' }),
    botId: text('bot_id')
      .notNull()
      .references(() => bots.id, { onDelete: 'cascade' }),
    conversationId: text('conversation_id'),
    agyConversationId: text('agy_conversation_id'),
    lastActiveAt: text('last_active_at'),
  },
  (table) => [primaryKey({ columns: [table.roomId, table.botId] })]
);

export const roomReads = sqliteTable('room_reads', {
  roomId: text('room_id')
    .primaryKey()
    .references(() => rooms.id, { onDelete: 'cascade' }),
  lastReadAt: text('last_read_at').notNull(),
});

export const secrets = sqliteTable('secrets', {
  id: text('id').primaryKey(),
  name: text('name').notNull(),
  ciphertext: text('ciphertext').notNull(),
  iv: text('iv').notNull(),
  hint: text('hint').notNull(),
  scope: text('scope').notNull(), // 'all' | 'bots'
  botIdsJson: text('bot_ids_json').notNull().default('[]'),
  createdAt: text('created_at').notNull(),
  updatedAt: text('updated_at').notNull(),
});

export const roomAttachments = sqliteTable('room_attachments', {
  id: text('id').primaryKey(),
  roomId: text('room_id')
    .notNull()
    .references(() => rooms.id, { onDelete: 'cascade' }),
  name: text('name').notNull(),
  mimeType: text('mime_type').notNull(),
  sizeBytes: integer('size_bytes').notNull(),
  kind: text('kind').notNull(), // 'image' | 'video' | 'audio' | 'pdf' | 'file'
  diskPath: text('disk_path').notNull(),
  createdAt: text('created_at').notNull(),
});

export const routines = sqliteTable('routines', {
  id: text('id').primaryKey(),
  name: text('name').notNull(),
  botId: text('bot_id')
    .notNull()
    .references(() => bots.id, { onDelete: 'cascade' }),
  roomId: text('room_id').references(() => rooms.id, { onDelete: 'set null' }),
  triggerType: text('trigger_type').notNull().default('schedule'), // 'schedule' | 'webhook'
  schedule: text('schedule'),
  timingMode: text('timing_mode').notNull().default('flexible'), // 'flexible' | 'exact'
  reportTarget: text('report_target').notNull().default('room'), // 'room' | 'new_thread' | 'muted'
  prompt: text('prompt').notNull(),
  enabled: integer('enabled', { mode: 'boolean' }).notNull().default(true),
  webhookToken: text('webhook_token').notNull(),
  lastRunAt: text('last_run_at'),
  nextRunAt: text('next_run_at'),
  lastStatus: text('last_status'),
  lastError: text('last_error'),
  runCount: integer('run_count').notNull().default(0),
  createdAt: text('created_at').notNull(),
  updatedAt: text('updated_at').notNull(),
});

export const tasks = sqliteTable('tasks', {
  id: text('id').primaryKey(),
  sourceRoomId: text('source_room_id').notNull(),
  sourceBotId: text('source_bot_id').notNull(),
  targetRoomId: text('target_room_id').notNull(),
  targetBotId: text('target_bot_id').notNull(),
  sourceRunId: text('source_run_id').notNull(),
  requestKey: text('request_key').notNull(),
  prompt: text('prompt').notNull(),
  messageId: text('message_id'),
  sourceReceiptId: text('source_receipt_id'),
  targetReceiptId: text('target_receipt_id'),
  status: text('status').notNull().default('queued'),
  reportMessageId: text('report_message_id'),
  createdAt: text('created_at').notNull(),
  completedAt: text('completed_at'),
});

export const messages = sqliteTable('messages', {
  id: text('id').primaryKey(),
  roomId: text('room_id')
    .notNull()
    .references(() => rooms.id, { onDelete: 'cascade' }),
  senderType: text('sender_type').notNull(), // 'user' | 'bot'
  botId: text('bot_id').references(() => bots.id, { onDelete: 'set null' }),
  runId: text('run_id'),
  triggeredByBotId: text('triggered_by_bot_id').references(() => bots.id, { onDelete: 'set null' }),
  replyToMessageId: text('reply_to_message_id'),
  relayHop: integer('relay_hop').notNull().default(0),
  // Nullable inter-bot handoff marker. NULL on older rows and on ordinary messages.
  delegationKind: text('delegation_kind'), // 'to' | 'from' | null
  delegationSourceBotId: text('delegation_source_bot_id'),
  delegationTargetBotId: text('delegation_target_bot_id'),
  delegationTargetsJson: text('delegation_targets_json'),
  delegationTaskJson: text('delegation_task_json'),
  contentMd: text('content_md').notNull().default(''),
  attachmentsJson: text('attachments_json').notNull().default('[]'),
  memoryMutationsJson: text('memory_mutations_json').notNull().default('[]'),
  thoughts: text('thoughts'),
  tracesJson: text('traces_json').notNull().default('[]'),
  segmentsJson: text('segments_json').notNull().default('[]'),
  usageJson: text('usage_json'),
  durationSeconds: text('duration_seconds'),
  status: text('status').notNull().default('done'), // 'queued' | 'streaming' | 'done' | 'error' | 'canceled'
  errorMessage: text('error_message'),
  createdAt: text('created_at').notNull(),
  completedAt: text('completed_at'),
});

export const backgroundJobs = sqliteTable('background_jobs', {
  id: text('id').primaryKey(),
  roomId: text('room_id')
    .notNull()
    .references(() => rooms.id, { onDelete: 'cascade' }),
  botId: text('bot_id')
    .notNull()
    .references(() => bots.id, { onDelete: 'cascade' }),
  label: text('label').notNull(),
  command: text('command').notNull(),
  cwd: text('cwd').notNull(),
  pid: integer('pid'),
  status: text('status').notNull().default('running'), // 'running' | 'completed' | 'failed' | 'canceled'
  logPath: text('log_path').notNull(),
  exitCode: integer('exit_code'),
  followUpNotesJson: text('follow_up_notes_json').notNull().default('[]'),
  startedAt: text('started_at').notNull(),
  finishedAt: text('finished_at'),
  reportMessageId: text('report_message_id'),
});

export const memoryEntries = sqliteTable('memory_entries', {
  id: text('id').primaryKey(),
  slug: text('slug').notNull(),
  scope: text('scope').notNull().default('global'), // 'global' | 'room' | 'bot'
  scopeKey: text('scope_key').notNull(), // 'global' | 'room:<id>' | 'bot:<id>'
  roomId: text('room_id').references(() => rooms.id, { onDelete: 'cascade' }),
  botId: text('bot_id').references(() => bots.id, { onDelete: 'cascade' }),
  title: text('title').notNull(),
  summary: text('summary').notNull().default(''),
  contentMd: text('content_md').notNull(),
  tagsJson: text('tags_json').notNull().default('[]'),
  pinned: integer('pinned', { mode: 'boolean' }).notNull().default(false),
  sourceMessageId: text('source_message_id'),
  createdByType: text('created_by_type').notNull().default('user'), // 'user' | 'bot'
  createdByBotId: text('created_by_bot_id').references(() => bots.id, { onDelete: 'set null' }),
  updatedByBotId: text('updated_by_bot_id').references(() => bots.id, { onDelete: 'set null' }),
  createdAt: text('created_at').notNull(),
  updatedAt: text('updated_at').notNull(),
});

export type UserRow = typeof users.$inferSelect;
export type BotRow = typeof bots.$inferSelect;
export type RoomRow = typeof rooms.$inferSelect;
export type RoomBotSessionRow = typeof roomBotSessions.$inferSelect;
export type MessageRow = typeof messages.$inferSelect;
export type RoomReadRow = typeof roomReads.$inferSelect;
export type SecretRow = typeof secrets.$inferSelect;
export type RoomAttachmentRow = typeof roomAttachments.$inferSelect;
export type RoutineRow = typeof routines.$inferSelect;
export type BackgroundJobRow = typeof backgroundJobs.$inferSelect;
export type MemoryEntryRow = typeof memoryEntries.$inferSelect;
