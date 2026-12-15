export type PermissionMode = 'read-only' | 'workspace' | 'sandbox' | 'full';

export type RoomType = 'direct' | 'group';

export type MessageSenderType = 'user' | 'bot';

export type MessageStatus = 'queued' | 'streaming' | 'done' | 'error' | 'canceled';

export interface TokenUsage {
  inputTokens: number;
  outputTokens: number;
  thinkingTokens: number;
  cacheReadTokens: number;
  totalTokens: number;
}

export interface ToolTraceItem {
  id: string;
  stepIndex: number;
  toolName: string;
  state: 'running' | 'done' | 'error';
  parameters?: Record<string, unknown>;
  output?: string;
  error?: {
    type?: string;
    message: string;
  };
  durationSeconds?: number;
  startedAt: string;
  finishedAt?: string;
}

export type MessageSegment =
  | {
      id: string;
      kind: 'text';
      stepIndex: number;
      contentMd: string;
    }
  | {
      id: string;
      kind: 'tool';
      traceId: string;
    };

export interface BotSkill {
  slug: string;
  name: string;
  description: string;
  content: string;
}

export interface McpServerConfig {
  name: string;
  transport: 'stdio' | 'http';
  command?: string;
  args?: string[];
  url?: string;
  headers?: Record<string, string>;
  env?: Record<string, string>;
  disabled?: boolean;
}

export type PluginConnectionStatus = 'connected' | 'needs_auth' | 'cli_auth' | 'ready';

export type PluginAuthMethod = 'oauth' | 'bearer' | 'stdio_token' | 'variables';

export interface PluginVariableDef {
  name: string;
  title?: string;
  description?: string;
  link?: string;
}

export interface PluginConnectionInfo {
  status: PluginConnectionStatus;
  authMethod: PluginAuthMethod | null;
  supportedMethods: PluginAuthMethod[];
  serverUrl?: string;
  mcpKey?: string;
  connectedAt?: string;
  expiresAt?: string | null;
  hasRefreshToken?: boolean;
  accountLabel?: string | null;
  tokenHint?: string | null;
  toolCount?: number | null;
  lastError?: string | null;
  variables?: PluginVariableDef[];
  tokenLabel?: string;
  tokenPlaceholder?: string;
  tokenHelpUrl?: string;
  tokenHelpHint?: string;
  cliHint?: string;
}

export interface AgyPlugin {
  name: string;
  enabled: boolean;
  version?: string;
  source?: string;
  path?: string;
  skills: string[];
  mcpServers: string[];
  connection?: PluginConnectionInfo;
}

export interface PluginCatalogItem {
  name: string;
  target: string;
  displayName: string;
  category: 'Google Workspace' | 'Developer & Cloud' | 'Design & Productivity';
  description: string;
  marketplace: string;
}

export interface PluginsResponse {
  agyAvailable: boolean;
  plugins: AgyPlugin[];
  catalog: PluginCatalogItem[];
}

export interface PiAuthMethod {
  type: 'api_key' | 'oauth';
  label: string;
  subscription: boolean;
}

export interface PiProviderOption {
  id: string;
  name: string;
  authMethods: PiAuthMethod[];
  connected: boolean;
}

export interface PiModelOption {
  providerId: string;
  id: string;
  name: string;
  contextWindow: number;
  reasoning: boolean;
  input: string[];
}

export interface PiProvidersResponse {
  providers: PiProviderOption[];
}

export interface PiModelsResponse {
  models: PiModelOption[];
}

export interface AgyModelOption {
  id: string;
  label: string;
  group: string;
}

export interface ModelsResponse {
  agyAvailable: boolean;
  models: AgyModelOption[];
}

export interface QuotaBucket {
  family: string;
  window: string;
  remainingPercent: number;
  resetsAt: string | null;
}

export interface BotUsageSummary {
  botId: string;
  handle: string;
  name: string;
  color: string;
  model: string | null;
  runs: number;
  inputTokens: number;
  outputTokens: number;
  thinkingTokens: number;
  cacheReadTokens: number;
  totalTokens: number;
}

export interface UsageResponse {
  accountUsageAvailable: boolean;
  /** @deprecated Kept temporarily for legacy clients while Agy surfaces are removed. */
  agyAvailable: boolean;
  quotas: QuotaBucket[];
  remainingCredits: number | null;
  totals: {
    runs: number;
    todayRuns: number;
    inputTokens: number;
    outputTokens: number;
    thinkingTokens: number;
    cacheReadTokens: number;
    totalTokens: number;
    todayTokens: number;
  };
  byBot: BotUsageSummary[];
  fetchedAt: string;
}

export interface Bot {
  id: string;
  handle: string; // e.g. "@coder"
  name: string; // e.g. "Coder"
  tagline: string;
  color: string; // editorial desaturated dot hex
  cwd: string;
  agentName: string | null;
  model: string | null;
  providerId?: string | null;
  modelId?: string | null;
  permissionMode: PermissionMode;
  systemRules: string;
  isActive: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface BotWorkspaceMeta {
  botId: string;
  cwd: string;
  exists: boolean;
  skills: BotSkill[];
  mcpServers: McpServerConfig[];
  workspaceFiles: string[];
  rulesFile: string | null;
}

export type WorkspaceFileKind = 'markdown' | 'code' | 'text' | 'image' | 'pdf' | 'binary';

export interface WorkspaceFilePreview {
  botId: string;
  name: string;
  relativePath: string;
  sizeBytes: number;
  updatedAt: string;
  kind: WorkspaceFileKind;
  language: string | null;
  content: string | null;
  truncated: boolean;
  rawUrl: string;
  downloadUrl: string;
}

export interface RoomBotSession {
  roomId: string;
  botId: string;
  conversationId: string | null;
  lastActiveAt: string | null;
}

export interface Room {
  id: string;
  title: string;
  type: RoomType;
  parentRoomId?: string | null;
  isMainThread?: boolean;
  defaultBotId: string | null;
  participantBotIds: string[];
  autoRelay: boolean;
  maxRelayHops: number;
  createdAt: string;
  updatedAt: string;
  lastMessagePreview?: string | null;
  lastMessageAt?: string | null;
  unreadCount?: number;
  sessions?: RoomBotSession[];
  /** Stable project label for a delegated task thread, when one was set. */
  projectKey?: string | null;
}

export type SecretScope = 'all' | 'bots';

export interface BotSecret {
  id: string;
  name: string;
  hint: string;
  scope: SecretScope;
  botIds: string[];
  filePath?: string;
  createdAt: string;
  updatedAt: string;
}

export interface UpsertSecretInput {
  name: string;
  value?: string;
  scope: SecretScope;
  botIds?: string[];
}

export type SecretRequestStatus = 'pending' | 'saved' | 'skipped' | 'expired';

export interface SecretRequest {
  id: string;
  roomId: string;
  botId: string | null;
  name: string;
  title: string;
  description?: string | null;
  placeholder?: string | null;
  scope: SecretScope;
  status: SecretRequestStatus;
  hint?: string | null;
  createdAt: string;
  resolvedAt?: string | null;
}

export interface CreateSecretRequestInput {
  roomId?: string;
  botId?: string | null;
  name: string;
  title?: string;
  description?: string;
  placeholder?: string;
  scope?: SecretScope;
  force?: boolean;
  wait?: boolean;
}

export type AttachmentKind = 'image' | 'video' | 'audio' | 'pdf' | 'file';

export interface MessageAttachment {
  id: string;
  name: string;
  mimeType: string;
  sizeBytes: number;
  kind: AttachmentKind;
  url: string;
}

export type MemoryScope = 'global' | 'room' | 'bot';

export const MEMORY_PROMPT_BUDGET_CHARS = 3000;
export const MEMORY_PINNED_INLINE_LIMIT_CHARS = 600;

export interface MemoryEntry {
  id: string;
  slug: string;
  title: string;
  summary: string;
  contentMd: string;
  scope: MemoryScope;
  roomId: string | null;
  botId: string | null;
  tags: string[];
  pinned: boolean;
  sourceMessageId: string | null;
  createdByType: 'user' | 'bot';
  createdByBotId: string | null;
  updatedByBotId: string | null;
  charCount: number;
  createdAt: string;
  updatedAt: string;
}

export interface MemorySearchResult {
  entry: MemoryEntry;
  snippet: string;
  score: number;
}

export interface MemoryMutationReceipt {
  action: 'created' | 'updated' | 'deleted';
  entryId: string;
  slug: string;
  title: string;
  scope: MemoryScope;
  roomId: string | null;
  botId: string | null;
  pinned: boolean;
  timestamp: string;
}

export interface UpsertMemoryInput {
  slug?: string;
  title: string;
  summary?: string;
  contentMd: string;
  scope?: MemoryScope;
  roomId?: string | null;
  botId?: string | null;
  tags?: string[];
  pinned?: boolean;
  sourceMessageId?: string | null;
}

export interface UpdateMemoryInput {
  slug?: string;
  title?: string;
  summary?: string;
  contentMd?: string;
  scope?: MemoryScope;
  roomId?: string | null;
  botId?: string | null;
  tags?: string[];
  pinned?: boolean;
}

export interface ImportMemoryUrlInput {
  url: string;
  title?: string;
  slug?: string;
  scope?: MemoryScope;
  roomId?: string | null;
  botId?: string | null;
  tags?: string[];
  pinned?: boolean;
}

export interface MemoryContextPreview {
  effectiveRoomId: string | null;
  botId: string | null;
  budgetChars: number;
  usedChars: number;
  pinnedEntries: MemoryEntry[];
  unpinnedCount: number;
  totalCount: number;
}

/** Inter-bot handoff marker. Absent/null on ordinary user and bot messages. */
export type DelegationKind = 'to' | 'from' | 'task' | 'report' | 'sent';

export interface MessageDelegation {
  kind: DelegationKind;
  sourceBotId: string;
  targetBotId: string;
  /** Every bot this handoff addresses. Always includes targetBotId. */
  targetBotIds: string[];
  taskId?: string;
  taskRoomId?: string;
  taskStatus?: 'queued' | 'in_progress' | 'completed' | 'failed' | 'canceled';
}

export function delegationBadgeParts(
  delegation: MessageDelegation,
  botLabel: (botId: string) => string
): { primary: string; secondary: string } {
  const source = botLabel(delegation.sourceBotId).trim() || 'bot';
  const ids =
    delegation.targetBotIds.length > 0
      ? delegation.targetBotIds
      : delegation.targetBotId
        ? [delegation.targetBotId]
        : [];
  const seen = new Set<string>();
  const names: string[] = [];
  for (const id of ids) {
    const name = botLabel(id).trim() || 'bot';
    if (seen.has(name)) continue;
    seen.add(name);
    names.push(name);
  }
  const target = names.join(', ') || 'bot';
  if (delegation.kind === 'sent') return { primary: `Task sent to ${target}`, secondary: `from ${source}` };
  if (delegation.kind === 'task') return { primary: `Task from ${source}`, secondary: `to ${target}` };
  if (delegation.kind === 'report') return { primary: `Report from ${source}`, secondary: `to ${target}` };
  if (delegation.kind === 'to') {
    return { primary: `Message to ${target}`, secondary: `from ${source}` };
  }
  return { primary: `Message from ${source}`, secondary: `to ${target}` };
}

export function formatDelegationLabel(
  delegation: MessageDelegation,
  botLabel: (botId: string) => string
): string {
  const parts = delegationBadgeParts(delegation, botLabel);
  return `${parts.primary} · ${parts.secondary}`;
}

export interface Message {
  id: string;
  roomId: string;
  senderType: MessageSenderType;
  botId: string | null;
  runId: string | null;
  triggeredByBotId: string | null;
  replyToMessageId?: string | null;
  relayHop: number;
  /** Set when one bot hands work to another, or when that result comes back. */
  delegation?: MessageDelegation | null;
  contentMd: string;
  attachments?: MessageAttachment[];
  memoryMutations?: MemoryMutationReceipt[];
  thoughts: string | null;
  traces: ToolTraceItem[];
  segments: MessageSegment[];
  usage: TokenUsage | null;
  durationSeconds: number | null;
  status: MessageStatus;
  errorMessage: string | null;
  createdAt: string;
  completedAt?: string | null;
}

export interface ActiveRunInfo {
  runId: string;
  roomId: string;
  botId: string;
  messageId: string;
  pid: number | null;
  status: 'queued' | 'running';
  startedAt: string;
}

export interface AuthUser {
  id: string;
  name: string;
  username: string;
  role: 'owner';
  createdAt: string;
}

export interface AuthStatusResponse {
  needsSetup: boolean;
  authRequired: boolean;
  authenticated: boolean;
  user: AuthUser | null;
}

export type AgyTransportMode = 'local' | 'ssh';
export type AgyRequestedMode = 'cli' | 'auto' | 'mock';

export interface AgySshConfig {
  host: string;
  port: number;
  username: string;
  identityFile: string;
  remoteAgyBin: string;
  remoteBotsDir: string;
}

export interface AgyConnectionSettings {
  transport: AgyTransportMode;
  requestedMode: AgyRequestedMode;
  localAgyBin: string;
  ssh: AgySshConfig;
}

export interface AgyConnectionStatus {
  transport: AgyTransportMode;
  effectiveMode: 'cli' | 'mock';
  requestedMode: AgyRequestedMode;
  available: boolean;
  version: string | null;
  targetLabel: string;
  error: string | null;
}

export interface AgyConnectionResponse {
  settings: AgyConnectionSettings;
  status: AgyConnectionStatus;
}

export interface UpdateAgyConnectionInput {
  transport?: AgyTransportMode;
  requestedMode?: AgyRequestedMode;
  localAgyBin?: string;
  ssh?: Partial<AgySshConfig>;
}

export interface HealthResponse {
  status: 'ok';
  uptimeSeconds: number;
  agentRuntime: 'agy' | 'pi';
  agentAvailable: boolean;
  /** @deprecated Present only when the Agy runtime is active. */
  agyMode?: 'cli' | 'mock';
  /** @deprecated Present only when the Agy runtime is active. */
  agyRequestedMode?: AgyRequestedMode;
  /** @deprecated Present only when the Agy runtime is active. */
  agyTransport?: AgyTransportMode;
  /** @deprecated Present only when the Agy runtime is active. */
  agyTargetLabel?: string;
  /** @deprecated Present only when the Agy runtime is active. */
  agyAvailable?: boolean;
  /** @deprecated Present only when the Agy runtime is active. */
  agyVersion?: string | null;
  activeRuns: ActiveRunInfo[];
  authRequired: boolean;
}

export interface CreateBotInput {
  handle: string;
  name: string;
  tagline?: string;
  color?: string;
  agentName?: string | null;
  model?: string | null;
  providerId?: string | null;
  modelId?: string | null;
  permissionMode?: PermissionMode;
  systemRules?: string;
}

export interface UpdateBotInput {
  name?: string;
  tagline?: string;
  color?: string;
  agentName?: string | null;
  model?: string | null;
  providerId?: string | null;
  modelId?: string | null;
  permissionMode?: PermissionMode;
  systemRules?: string;
  isActive?: boolean;
}

export interface UpsertSkillInput {
  slug?: string;
  name: string;
  description: string;
  content: string;
}

export interface CreateRoomInput {
  title: string;
  type: RoomType;
  parentRoomId?: string | null;
  defaultBotId?: string | null;
  participantBotIds?: string[];
  autoRelay?: boolean;
  maxRelayHops?: number;
}

export interface UpdateRoomInput {
  title?: string;
  autoRelay?: boolean;
  maxRelayHops?: number;
  participantBotIds?: string[];
}

export interface SendMessageInput {
  content: string;
  targetBotIds?: string[];
  replyToMessageId?: string | null;
  attachmentIds?: string[];
  /**
   * Set when a bot (not the user) hands this prompt to the room.
   * Personal/DM rooms reject it so other bots cannot enter that thread.
   */
  delegationSourceBotId?: string | null;
}

export interface SendMessageResponse {
  userMessage: Message;
  runs: Array<{
    runId: string;
    botId: string;
    messageId: string;
    botMessage: Message;
  }>;
}

export type RoutineTriggerType = 'schedule' | 'webhook';
export type RoutineTimingMode = 'flexible' | 'exact';
export type RoutineReportTarget = 'room' | 'new_thread' | 'muted';

export interface Routine {
  id: string;
  name: string;
  botId: string;
  roomId: string | null;
  triggerType: RoutineTriggerType;
  schedule: string | null; // e.g. "0 8 * * *" or "@every 2h"
  timingMode: RoutineTimingMode;
  reportTarget: RoutineReportTarget;
  prompt: string;
  enabled: boolean;
  webhookToken: string;
  lastRunAt: string | null;
  nextRunAt: string | null;
  lastStatus: 'ok' | 'error' | 'silent' | null;
  lastError: string | null;
  runCount: number;
  createdAt: string;
  updatedAt: string;
}

export interface CreateRoutineInput {
  name: string;
  botId: string;
  roomId?: string | null;
  triggerType?: RoutineTriggerType;
  schedule?: string | null;
  timingMode?: RoutineTimingMode;
  reportTarget?: RoutineReportTarget;
  prompt: string;
  enabled?: boolean;
}

export interface UpdateRoutineInput {
  name?: string;
  botId?: string;
  roomId?: string | null;
  triggerType?: RoutineTriggerType;
  schedule?: string | null;
  timingMode?: RoutineTimingMode;
  reportTarget?: RoutineReportTarget;
  prompt?: string;
  enabled?: boolean;
}

export type BackgroundJobStatus = 'running' | 'completed' | 'failed' | 'canceled';

export interface BackgroundJob {
  id: string;
  roomId: string;
  botId: string;
  label: string;
  command: string;
  cwd: string;
  pid: number | null;
  status: BackgroundJobStatus;
  logPath: string;
  exitCode: number | null;
  followUpNotes: string[];
  startedAt: string;
  finishedAt: string | null;
  reportMessageId: string | null;
}

export interface CreateBackgroundJobInput {
  roomId: string;
  botId: string;
  label: string;
  command: string;
  cwd?: string;
}

export interface BackgroundJobLogsResponse {
  job: BackgroundJob;
  logs: string;
}

export interface ComposioToolkitItem {
  slug: string;
  name: string;
  description: string;
  logo?: string | null;
  category?: string | null;
  connected: boolean;
  connectedAccountId?: string | null;
  authorizedBotIds?: string[];
}

export interface ComposioStatusResponse {
  configured: boolean;
  apiKeyHint: string | null;
  connectedCount: number;
  connectedAt: string | null;
  lastError?: string | null;
}

export interface ComposioCatalogResponse {
  status: ComposioStatusResponse;
  toolkits: ComposioToolkitItem[];
}

/** Normalized Takt SSE events streamed from /api/runs/:runId/stream and /api/rooms/:id/events */
export type TaktSseEvent =
  | {
      type: 'message.created';
      roomId: string;
      message: Message;
      timestamp: string;
    }
  | {
      type: 'message.updated';
      roomId: string;
      message: Message;
      timestamp: string;
    }
  | {
      type: 'run.queued';
      runId: string;
      roomId: string;
      botId: string;
      messageId: string;
      timestamp: string;
    }
  | {
      type: 'run.init';
      runId: string;
      roomId: string;
      botId: string;
      messageId: string;
      conversationId: string | null;
      pid: number | null;
      model?: string;
      permissionMode?: string;
      cwd?: string;
      tools?: string[];
      timestamp: string;
    }
  | {
      type: 'message.delta';
      runId: string;
      roomId: string;
      messageId: string;
      stepIndex: number;
      delta: string;
      timestamp: string;
    }
  | {
      type: 'thought.delta';
      runId: string;
      roomId: string;
      messageId: string;
      delta: string;
      timestamp: string;
    }
  | {
      type: 'tool.start';
      runId: string;
      roomId: string;
      messageId: string;
      trace: ToolTraceItem;
      timestamp: string;
    }
  | {
      type: 'tool.end';
      runId: string;
      roomId: string;
      messageId: string;
      trace: ToolTraceItem;
      timestamp: string;
    }
  | {
      type: 'run.done';
      runId: string;
      roomId: string;
      botId: string;
      messageId: string;
      conversationId: string | null;
      contentMd: string;
      usage: TokenUsage | null;
      durationSeconds: number | null;
      status: 'done' | 'canceled';
      timestamp: string;
    }
  | {
      type: 'run.error';
      runId: string;
      roomId: string;
      botId: string;
      messageId: string;
      error: string;
      stderr?: string;
      timestamp: string;
    }
  | {
      type: 'secret.request.created';
      roomId: string;
      request: SecretRequest;
      timestamp: string;
    }
  | {
      type: 'secret.request.resolved';
      roomId: string;
      request: SecretRequest;
      timestamp: string;
    }
  | {
      type: 'job.updated';
      roomId: string;
      job: BackgroundJob;
      timestamp: string;
    };

export const EDITORIAL_BOT_COLORS = [
  { name: 'Cobalt', hex: '#5B8DEF' },
  { name: 'Ochre', hex: '#D4A359' },
  { name: 'Sage', hex: '#5FA777' },
  { name: 'Terracotta', hex: '#C97A63' },
  { name: 'Slate Violet', hex: '#8B7EC8' },
  { name: 'Steel Teal', hex: '#6CA0A8' },
] as const;

export const SUGGESTED_MODELS = [
  { id: '', label: 'Default (CLI setting)' },
  { id: 'gemini-3.8-flash-high', label: 'Gemini 3.8 Flash (High)' },
  { id: 'gemini-4-neon-high', label: 'Gemini 4 Neon (High)' },
  { id: 'gemini-4-carbon-high', label: 'Gemini 4 Carbon (High)' },
  { id: 'claude-sonnet-5-5-high', label: 'Claude Sonnet 5.5 (High)' },
  { id: 'claude-opus-5-5-high', label: 'Claude Opus 5.5 (High)' },
] as const;

export const MCP_TEMPLATES: McpServerConfig[] = [
  {
    name: 'playwright',
    transport: 'stdio',
    command: 'npx',
    args: ['-y', '@playwright/mcp@latest', '--headless'],
  },
  {
    name: 'supabase',
    transport: 'http',
    url: 'https://mcp.supabase.com/mcp',
  },
  {
    name: 'linear',
    transport: 'http',
    url: 'https://mcp.linear.app/mcp',
  },
  {
    name: 'notion',
    transport: 'stdio',
    command: 'npx',
    args: ['-y', '@notionhq/notion-mcp-server'],
    env: { NOTION_TOKEN: '' },
  },
  {
    name: 'filesystem',
    transport: 'stdio',
    command: 'npx',
    args: ['-y', '@modelcontextprotocol/server-filesystem', './workspace'],
  },
  {
    name: 'github',
    transport: 'stdio',
    command: 'npx',
    args: ['-y', '@modelcontextprotocol/server-github'],
    env: { GITHUB_PERSONAL_ACCESS_TOKEN: '' },
  },
  {
    name: 'fetch',
    transport: 'stdio',
    command: 'uvx',
    args: ['mcp-server-fetch'],
  },
  {
    name: 'postgres',
    transport: 'stdio',
    command: 'npx',
    args: ['-y', '@modelcontextprotocol/server-postgres', 'postgresql://localhost:5432/app'],
  },
  {
    name: 'memory',
    transport: 'stdio',
    command: 'npx',
    args: ['-y', '@modelcontextprotocol/server-memory'],
  },
];

export const SKILL_TEMPLATES: BotSkill[] = [
  {
    slug: 'caveman',
    name: 'caveman',
    description: 'Ultra-terse caveman-speak output mode that cuts response tokens ~65% while keeping code, commands, paths, and technical accuracy 100% intact.',
    content: [
      '# Caveman Mode (Token-Saver)',
      '',
      'Respond terse like smart caveman. Why use many token when few do trick.',
      '',
      '## Rules',
      '1. Drop filler, pleasantries, hedging, and long intros ("Sure!", "I would be happy to...", "In summary...").',
      '2. Use short fragments, bullets, and direct arrows (`cause -> fix`).',
      '3. Match user language (English or Indonesian) while staying ultra-clipped.',
      '',
      '## Never Compress (Keep 100% Exact)',
      '- Code blocks, diffs, terminal commands, file paths, URLs, JSON/YAML, numbers, and exact error messages.',
      '- Security warnings or destructive-action confirmations (always state clearly).',
      '',
      '## Example',
      '- Bad: "The reason this component re-renders is because you are passing an inline object literal on every render. You can fix this by wrapping it in useMemo."',
      '- Good: "Inline object prop -> new ref each render -> re-render. Wrap in `useMemo`."',
    ].join('\n'),
  },
  {
    slug: 'repo-audit',
    name: 'repo-audit',
    description: 'Audit repository architecture, hot paths, and dependency risks before refactoring.',
    content: [
      '# Repo Audit',
      '',
      '1. Inspect `package.json`, entrypoints, and module boundaries.',
      '2. Identify tight coupling, unbounded memory growth, or missing error boundaries.',
      '3. Propose minimal, verifiable diffs with exact file paths.',
    ].join('\n'),
  },
  {
    slug: 'pr-review',
    name: 'pr-review',
    description: 'Structured code review prioritizing correctness, security, and maintainability.',
    content: [
      '# PR Review',
      '',
      '1. Flag correctness bugs, missing input validation, and shell/SQL injection risks.',
      '2. Check edge cases, race conditions, and error handling.',
      '3. Provide concise, actionable diff suggestions.',
    ].join('\n'),
  },
  {
    slug: 'docker-triage',
    name: 'docker-triage',
    description: 'Inspect container health, memory/CPU ceilings, restart loops, and rollback paths.',
    content: [
      '# Docker Triage',
      '',
      '1. Check container health status, OOM events, and open ports.',
      '2. Verify non-root execution, volume mounts, and resource limits.',
      '3. Always provide a one-command rollback path.',
    ].join('\n'),
  },
  {
    slug: 'source-synthesis',
    name: 'source-synthesis',
    description: 'Synthesize technical tradeoffs into structured comparison tables with citations.',
    content: [
      '# Source Synthesis',
      '',
      '1. Compare options across latency, operational complexity, and failure modes.',
      '2. Summarize findings in a crisp Markdown table.',
      '3. Hand off concrete implementation tasks to `@coder` when ready.',
    ].join('\n'),
  },
  {
    slug: 'security-audit',
    name: 'security-audit',
    description: 'Check auth boundaries, secret handling, command execution, and least-privilege policies.',
    content: [
      '# Security Audit',
      '',
      '1. Audit authentication middleware, session cookies, and CORS settings.',
      '2. Verify all child_process spawns avoid `shell: true` and validate paths against traversal.',
      '3. Rank findings by severity with concrete fixes.',
    ].join('\n'),
  },
  {
    slug: 'api-design',
    name: 'api-design',
    description: 'Design clean REST & SSE endpoints with clear contracts, status codes, and pagination.',
    content: [
      '# API Design',
      '',
      '1. Keep resources RESTful with predictable JSON envelopes and error shapes.',
      '2. Validate all request payloads at the boundary.',
      '3. Document streaming/SSE event schemas explicitly.',
    ].join('\n'),
  },
  {
    slug: 'meeting-notes',
    name: 'meeting-notes',
    description: 'Turn raw notes or threads into structured decisions, owners, and next actions.',
    content: [
      '# Meeting Notes',
      '',
      '1. Summarize key decisions in 3–5 bullet points.',
      '2. List action items with explicit owner (`@handle`) and target milestone.',
      '3. Highlight open questions or blockers separately.',
    ].join('\n'),
  },
  {
    slug: 'incident-postmortem',
    name: 'incident-postmortem',
    description: 'Write blameless incident timelines, root cause analyses, and prevention actions.',
    content: [
      '# Incident Postmortem',
      '',
      '1. Document impact, duration, and exact detection/mitigation timeline.',
      '2. Trace root cause using 5 Whys.',
      '3. Propose concrete guardrails, alerts, and automated tests.',
    ].join('\n'),
  },
];

export const PLUGIN_CATALOG: PluginCatalogItem[] = [
  {
    name: 'gmail',
    target: 'gmail@antigravity-plugins-official',
    displayName: 'Gmail',
    category: 'Google Workspace',
    description: 'Search, read, draft, and send emails in Gmail.',
    marketplace: 'antigravity-plugins-official',
  },
  {
    name: 'gdrive',
    target: 'gdrive@antigravity-plugins-official',
    displayName: 'Google Drive',
    category: 'Google Workspace',
    description: 'Search, upload, download, and share Drive files.',
    marketplace: 'antigravity-plugins-official',
  },
  {
    name: 'gdocs',
    target: 'gdocs@antigravity-plugins-official',
    displayName: 'Google Docs',
    category: 'Google Workspace',
    description: 'Read, draft, and edit Google Docs documents.',
    marketplace: 'antigravity-plugins-official',
  },
  {
    name: 'gsheets',
    target: 'gsheets@antigravity-plugins-official',
    displayName: 'Google Sheets',
    category: 'Google Workspace',
    description: 'Read, write, and format spreadsheets.',
    marketplace: 'antigravity-plugins-official',
  },
  {
    name: 'gslides',
    target: 'gslides@antigravity-plugins-official',
    displayName: 'Google Slides',
    category: 'Google Workspace',
    description: 'Read, edit, and export presentations.',
    marketplace: 'antigravity-plugins-official',
  },
  {
    name: 'gcalendar',
    target: 'gcalendar@antigravity-plugins-official',
    displayName: 'Google Calendar',
    category: 'Google Workspace',
    description: 'Check availability, schedule events, and RSVP.',
    marketplace: 'antigravity-plugins-official',
  },
  {
    name: 'chrome-devtools-plugin',
    target: 'chrome-devtools-plugin@antigravity-plugins-official',
    displayName: 'Chrome DevTools',
    category: 'Developer & Cloud',
    description: 'Browser automation, debugging, and performance analysis via DevTools.',
    marketplace: 'antigravity-plugins-official',
  },
  {
    name: 'gemini-api',
    target: 'gemini-api@antigravity-plugins-official',
    displayName: 'Gemini API',
    category: 'Developer & Cloud',
    description: 'Build apps and CLI workflows with Gemini APIs.',
    marketplace: 'antigravity-plugins-official',
  },
  {
    name: 'cloudflare',
    target: 'cloudflare@antigravity-plugins-partners',
    displayName: 'Cloudflare',
    category: 'Developer & Cloud',
    description: 'Deploy Workers, storage, and AI through Cloudflare MCP.',
    marketplace: 'antigravity-plugins-partners',
  },
  {
    name: 'notion',
    target: 'notion@antigravity-plugins-partners',
    displayName: 'Notion',
    category: 'Design & Productivity',
    description: 'Search, create, and manage Notion pages, databases, and wikis.',
    marketplace: 'antigravity-plugins-partners',
  },
  {
    name: 'clickup',
    target: 'clickup@antigravity-plugins-partners',
    displayName: 'ClickUp',
    category: 'Design & Productivity',
    description: 'Manage tasks, time tracking, and workspace collaboration.',
    marketplace: 'antigravity-plugins-partners',
  },
];

export type BrandingIconType = 'default' | 'preset' | 'custom';

export interface AppBranding {
  appName: string;
  iconType: BrandingIconType;
  presetId: string | null;
  faviconUrl: string | null;
  pwaIcon192Url?: string | null;
  pwaIcon512Url?: string | null;
  updatedAt: string | null;
}

export interface UpdateAppBrandingInput {
  appName?: string;
  iconType?: 'default' | 'preset';
  presetId?: string | null;
}

export interface BrandingIconPreset {
  id: string;
  name: string;
  tag: string;
  svg: string;
}

export const DEFAULT_APP_NAME = 'Takt';

export const BRANDING_ICON_PRESETS: BrandingIconPreset[] = [
  {
    id: 'g-bot',
    name: 'G-Bot Chibi',
    tag: 'Robot Sparkle',
    svg: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64" fill="none"><rect width="64" height="64" rx="16" fill="#141414"/><rect x="2" y="2" width="60" height="60" rx="14" stroke="#FFFFFF" stroke-opacity="0.14" stroke-width="2"/><rect x="30.5" y="13" width="3" height="7" rx="1.5" fill="#9AA0A6"/><path d="M32 6L34.2 10.8L39 13L34.2 15.2L32 20L29.8 15.2L25 13L29.8 10.8L32 6Z" fill="#FBBC05"/><circle cx="22" cy="12" r="2.2" fill="#EA4335"/><circle cx="42" cy="12" r="2.2" fill="#34A853"/><rect x="10" y="28" width="5" height="12" rx="2.5" fill="#4285F4"/><rect x="49" y="28" width="5" height="12" rx="2.5" fill="#34A853"/><rect x="14" y="19" width="36" height="32" rx="15" fill="#F8F9FA"/><rect x="19" y="25" width="26" height="17" rx="8.5" fill="#1E232A"/><circle cx="26.5" cy="33" r="3.2" fill="#4285F4"/><circle cx="27.6" cy="31.8" r="1.1" fill="#FFFFFF"/><circle cx="37.5" cy="33" r="3.2" fill="#4285F4"/><circle cx="38.6" cy="31.8" r="1.1" fill="#FFFFFF"/><ellipse cx="22.5" cy="37.5" rx="2.3" ry="1.3" fill="#EA4335" fill-opacity="0.7"/><ellipse cx="41.5" cy="37.5" rx="2.3" ry="1.3" fill="#EA4335" fill-opacity="0.7"/><path d="M29.5 37.5C30.3 39 33.7 39 34.5 37.5" stroke="#FBBC05" stroke-width="2" stroke-linecap="round"/><rect x="23" y="45.5" width="4" height="2.6" rx="1.3" fill="#4285F4"/><rect x="28" y="45.5" width="4" height="2.6" rx="1.3" fill="#EA4335"/><rect x="33" y="45.5" width="4" height="2.6" rx="1.3" fill="#FBBC05"/><rect x="38" y="45.5" width="4" height="2.6" rx="1.3" fill="#34A853"/></svg>`,
  },
  {
    id: 'neko-g',
    name: 'Neko-G',
    tag: 'Kucing Headphone',
    svg: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64" fill="none"><rect width="64" height="64" rx="16" fill="#141414"/><rect x="2" y="2" width="60" height="60" rx="14" stroke="#FFFFFF" stroke-opacity="0.14" stroke-width="2"/><path d="M14 34C14 21.8 22 13 32 13C42 13 50 21.8 50 34" stroke="#EA4335" stroke-width="4.5" stroke-linecap="round"/><path d="M18 26L21 14L30 22Z" fill="#F8F9FA"/><path d="M20.5 23.5L22 17.5L27 21.5Z" fill="#FBBC05"/><path d="M46 26L43 14L34 22Z" fill="#F8F9FA"/><path d="M43.5 23.5L42 17.5L37 21.5Z" fill="#FBBC05"/><ellipse cx="32" cy="36" rx="17" ry="15" fill="#F8F9FA"/><rect x="9" y="29" width="8" height="15" rx="4" fill="#4285F4"/><rect x="47" y="29" width="8" height="15" rx="4" fill="#34A853"/><path d="M22.5 34.5C23.5 31.8 26.5 31.8 27.5 34.5" stroke="#202124" stroke-width="2.6" stroke-linecap="round"/><path d="M36.5 34.5C37.5 31.8 40.5 31.8 41.5 34.5" stroke="#202124" stroke-width="2.6" stroke-linecap="round"/><ellipse cx="21.5" cy="39" rx="2.8" ry="1.7" fill="#EA4335" fill-opacity="0.45"/><ellipse cx="42.5" cy="39" rx="2.8" ry="1.7" fill="#EA4335" fill-opacity="0.45"/><ellipse cx="32" cy="37.5" rx="2" ry="1.4" fill="#EA4335"/><path d="M29 40.5C30 42 31.5 41.5 32 40C32.5 41.5 34 42 35 40.5" stroke="#202124" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>`,
  },
  {
    id: 'mochi-blob',
    name: 'Mochi Blob',
    tag: 'Material Buddy',
    svg: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64" fill="none"><rect width="64" height="64" rx="16" fill="#141414"/><rect x="2" y="2" width="60" height="60" rx="14" stroke="#FFFFFF" stroke-opacity="0.14" stroke-width="2"/><circle cx="15" cy="17" r="4" fill="#EA4335"/><circle cx="50" cy="16" r="3.5" fill="#FBBC05"/><circle cx="51" cy="48" r="4" fill="#34A853"/><path d="M32 14C42.5 14 50 21.5 50 32.5C50 43.5 43.5 51 32 51C20.5 51 14 43.5 14 32.5C14 21.5 21.5 14 32 14Z" fill="#4285F4"/><ellipse cx="25" cy="21" rx="5.5" ry="2.6" transform="rotate(-22 25 21)" fill="#FFFFFF" fill-opacity="0.28"/><circle cx="25.5" cy="32.5" r="3.5" fill="#FFFFFF"/><circle cx="26.2" cy="32" r="1.8" fill="#172B4D"/><circle cx="27" cy="31" r="0.8" fill="#FFFFFF"/><path d="M35.5 32.5C36.8 30 40.2 30 41.5 32.5" stroke="#FFFFFF" stroke-width="2.8" stroke-linecap="round"/><ellipse cx="21" cy="37.5" rx="2.8" ry="1.6" fill="#FBBC05" fill-opacity="0.65"/><ellipse cx="43" cy="37.5" rx="2.8" ry="1.6" fill="#FBBC05" fill-opacity="0.65"/><path d="M28.5 38C30 41.5 34 41.5 35.5 38" stroke="#FFFFFF" stroke-width="2.5" stroke-linecap="round"/></svg>`,
  },
  {
    id: 'chick-g',
    name: 'Chick-G',
    tag: 'Bebek Kacamata',
    svg: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64" fill="none"><rect width="64" height="64" rx="16" fill="#141414"/><rect x="2" y="2" width="60" height="60" rx="14" stroke="#FFFFFF" stroke-opacity="0.14" stroke-width="2"/><path d="M31 16C28 10 33 7 35 14" stroke="#34A853" stroke-width="4" stroke-linecap="round"/><path d="M35 16C37 11 41 12 39 17" stroke="#EA4335" stroke-width="3.5" stroke-linecap="round"/><circle cx="32" cy="35" r="18" fill="#FBBC05"/><ellipse cx="13.5" cy="38" rx="3.5" ry="5.5" transform="rotate(-15 13.5 38)" fill="#F9AB00"/><ellipse cx="50.5" cy="38" rx="3.5" ry="5.5" transform="rotate(15 50.5 38)" fill="#F9AB00"/><circle cx="24.5" cy="33" r="6.2" fill="#FFFFFF" stroke="#4285F4" stroke-width="2.8"/><circle cx="39.5" cy="33" r="6.2" fill="#FFFFFF" stroke="#4285F4" stroke-width="2.8"/><line x1="30.7" y1="33" x2="33.3" y2="33" stroke="#4285F4" stroke-width="2.8"/><circle cx="25" cy="33" r="2.4" fill="#202124"/><circle cx="25.8" cy="32" r="0.9" fill="#FFFFFF"/><circle cx="39" cy="33" r="2.4" fill="#202124"/><circle cx="39.8" cy="32" r="0.9" fill="#FFFFFF"/><path d="M28.5 40.5C28.5 39 35.5 39 35.5 40.5C35.5 42.8 33.5 44.5 32 44.5C30.5 44.5 28.5 42.8 28.5 40.5Z" fill="#EA4335"/></svg>`,
  },
  {
    id: 'dino-g',
    name: 'Dino-G',
    tag: 'Chrome Dino Gemoy',
    svg: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64" fill="none"><rect width="64" height="64" rx="16" fill="#141414"/><rect x="2" y="2" width="60" height="60" rx="14" stroke="#FFFFFF" stroke-opacity="0.14" stroke-width="2"/><circle cx="24" cy="14" r="4" fill="#4285F4"/><circle cx="32" cy="12" r="4.2" fill="#EA4335"/><circle cx="40" cy="14" r="4" fill="#FBBC05"/><rect x="14" y="16" width="36" height="35" rx="16" fill="#34A853"/><ellipse cx="32" cy="45" rx="10" ry="6" fill="#E6F4EA"/><circle cx="24.5" cy="30" r="3.6" fill="#202124"/><circle cx="25.6" cy="28.8" r="1.3" fill="#FFFFFF"/><circle cx="39.5" cy="30" r="3.6" fill="#202124"/><circle cx="40.6" cy="28.8" r="1.3" fill="#FFFFFF"/><ellipse cx="20" cy="35" rx="2.6" ry="1.5" fill="#EA4335" fill-opacity="0.55"/><ellipse cx="44" cy="35" rx="2.6" ry="1.5" fill="#EA4335" fill-opacity="0.55"/><path d="M27.5 35.5C29 38.5 35 38.5 36.5 35.5" stroke="#202124" stroke-width="2.3" stroke-linecap="round"/><path d="M33.5 37L34.5 39.2L35.6 36.6" fill="#FFFFFF"/></svg>`,
  },
  {
    id: 'shiba-g',
    name: 'Shiba-G',
    tag: 'Shiba Dasi Kupu',
    svg: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64" fill="none"><rect width="64" height="64" rx="16" fill="#141414"/><rect x="2" y="2" width="60" height="60" rx="14" stroke="#FFFFFF" stroke-opacity="0.14" stroke-width="2"/><path d="M16 26L19 12L29 20Z" fill="#F9AB00"/><path d="M19 23L20.5 16L26 20Z" fill="#FFF8E1"/><path d="M48 26L45 12L35 20Z" fill="#F9AB00"/><path d="M45 23L43.5 16L38 20Z" fill="#FFF8E1"/><ellipse cx="32" cy="34" rx="18" ry="16" fill="#FBBC05"/><path d="M16 36C16 31 23 30 32 33C41 30 48 31 48 36C48 44 41 50 32 50C23 50 16 44 16 36Z" fill="#FFFDF5"/><ellipse cx="24.5" cy="25" rx="2.4" ry="1.4" fill="#FFFDF5"/><ellipse cx="39.5" cy="25" rx="2.4" ry="1.4" fill="#FFFDF5"/><circle cx="24.5" cy="31" r="2.8" fill="#202124"/><circle cx="25.4" cy="30" r="1" fill="#FFFFFF"/><circle cx="39.5" cy="31" r="2.8" fill="#202124"/><circle cx="40.4" cy="30" r="1" fill="#FFFFFF"/><ellipse cx="32" cy="35" rx="2.6" ry="1.8" fill="#202124"/><path d="M29 38.5C30 40 31.5 39.5 32 38C32.5 39.5 34 40 35 38.5" stroke="#202124" stroke-width="2" stroke-linecap="round"/><path d="M24 47L32 51L24 55V47Z" fill="#4285F4"/><path d="M40 47L32 51L40 55V47Z" fill="#34A853"/><circle cx="32" cy="51" r="2.8" fill="#EA4335"/></svg>`,
  },
  {
    id: 'panda-g',
    name: 'Panda-G',
    tag: 'Panda Sparkle',
    svg: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64" fill="none"><rect width="64" height="64" rx="16" fill="#141414"/><rect x="2" y="2" width="60" height="60" rx="14" stroke="#FFFFFF" stroke-opacity="0.14" stroke-width="2"/><circle cx="17" cy="20" r="7" fill="#2B2E33"/><circle cx="47" cy="20" r="7" fill="#2B2E33"/><circle cx="47" cy="18" r="2.6" fill="#34A853"/><circle cx="51" cy="21" r="2" fill="#FBBC05"/><ellipse cx="32" cy="36" rx="18.5" ry="16" fill="#F8F9FA"/><ellipse cx="23.5" cy="34" rx="5.5" ry="6.5" transform="rotate(-14 23.5 34)" fill="#2B2E33"/><ellipse cx="40.5" cy="34" rx="5.5" ry="6.5" transform="rotate(14 40.5 34)" fill="#2B2E33"/><circle cx="24" cy="33.5" r="2.5" fill="#4285F4"/><circle cx="24.9" cy="32.5" r="1" fill="#FFFFFF"/><circle cx="40" cy="33.5" r="2.5" fill="#4285F4"/><circle cx="40.9" cy="32.5" r="1" fill="#FFFFFF"/><ellipse cx="19" cy="41" rx="2.8" ry="1.6" fill="#EA4335" fill-opacity="0.5"/><ellipse cx="45" cy="41" rx="2.8" ry="1.6" fill="#EA4335" fill-opacity="0.5"/><ellipse cx="32" cy="38.5" rx="2.6" ry="1.7" fill="#2B2E33"/><path d="M29 41.8C30 43.2 31.5 42.8 32 41.2C32.5 42.8 34 43.2 35 41.8" stroke="#2B2E33" stroke-width="2" stroke-linecap="round"/></svg>`,
  },
  {
    id: 'ghosty-g',
    name: 'Ghosty-G',
    tag: 'Hantu Ramah',
    svg: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64" fill="none"><rect width="64" height="64" rx="16" fill="#141414"/><rect x="2" y="2" width="60" height="60" rx="14" stroke="#FFFFFF" stroke-opacity="0.14" stroke-width="2"/><ellipse cx="32" cy="12" rx="10" ry="3" stroke="#FBBC05" stroke-width="2.6"/><path d="M16 34C16 23 23 17 32 17C41 17 48 23 48 34V49C48 51 45.5 52 44 50.2L41 47L37.5 50.5C36 52 34 52 32.5 50.5L32 50L31.5 50.5C30 52 28 52 26.5 50.5L23 47L20 50.2C18.5 52 16 51 16 49V34Z" fill="#F8F9FA"/><circle cx="15" cy="36" r="3.5" fill="#F8F9FA"/><circle cx="49" cy="36" r="3.5" fill="#F8F9FA"/><circle cx="26" cy="32" r="3.5" fill="#4285F4"/><circle cx="27" cy="30.8" r="1.2" fill="#FFFFFF"/><circle cx="38" cy="32" r="3.5" fill="#34A853"/><circle cx="39" cy="30.8" r="1.2" fill="#FFFFFF"/><ellipse cx="21.5" cy="36.5" rx="2.5" ry="1.4" fill="#EA4335" fill-opacity="0.5"/><ellipse cx="42.5" cy="36.5" rx="2.5" ry="1.4" fill="#EA4335" fill-opacity="0.5"/><circle cx="32" cy="37.5" r="2.2" fill="#EA4335"/></svg>`,
  },
  {
    id: 'frog-g',
    name: 'Frog-G',
    tag: 'Kodok Mahkota',
    svg: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64" fill="none"><rect width="64" height="64" rx="16" fill="#141414"/><rect x="2" y="2" width="60" height="60" rx="14" stroke="#FFFFFF" stroke-opacity="0.14" stroke-width="2"/><path d="M25 18L26.5 11L30 15L32 10L34 15L37.5 11L39 18H25Z" fill="#FBBC05"/><circle cx="21" cy="25" r="8" fill="#34A853"/><circle cx="43" cy="25" r="8" fill="#34A853"/><ellipse cx="32" cy="39" rx="19" ry="14" fill="#34A853"/><ellipse cx="32" cy="46" rx="12" ry="5" fill="#CEEAD6"/><circle cx="21" cy="25" r="5" fill="#FFFFFF"/><circle cx="43" cy="25" r="5" fill="#FFFFFF"/><circle cx="21.5" cy="25" r="2.6" fill="#202124"/><circle cx="22.4" cy="24" r="1" fill="#FFFFFF"/><circle cx="42.5" cy="25" r="2.6" fill="#202124"/><circle cx="43.4" cy="24" r="1" fill="#FFFFFF"/><ellipse cx="19" cy="39" rx="3" ry="1.8" fill="#EA4335" fill-opacity="0.55"/><ellipse cx="45" cy="39" rx="3" ry="1.8" fill="#EA4335" fill-opacity="0.55"/><path d="M24 38.5C27 43 37 43 40 38.5" stroke="#1E3A2A" stroke-width="2.6" stroke-linecap="round"/><circle cx="32" cy="14" r="1.6" fill="#4285F4"/></svg>`,
  },
  {
    id: 'astro-g',
    name: 'Astro-G',
    tag: 'Astronot Mini',
    svg: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64" fill="none"><rect width="64" height="64" rx="16" fill="#141414"/><rect x="2" y="2" width="60" height="60" rx="14" stroke="#FFFFFF" stroke-opacity="0.14" stroke-width="2"/><circle cx="13" cy="16" r="2.5" fill="#FBBC05"/><circle cx="51" cy="15" r="3" fill="#EA4335"/><circle cx="52" cy="49" r="2.2" fill="#34A853"/><circle cx="32" cy="33" r="18" fill="#F8F9FA"/><rect x="11" y="28" width="5" height="10" rx="2.5" fill="#4285F4"/><rect x="48" y="28" width="5" height="10" rx="2.5" fill="#EA4335"/><rect x="19" y="23" width="26" height="20" rx="10" fill="#1A233A"/><path d="M23 27.5C24.5 25.5 27.5 25 29.5 25.5" stroke="#4285F4" stroke-width="2.2" stroke-linecap="round"/><circle cx="27" cy="33.5" r="2.6" fill="#FBBC05"/><circle cx="37" cy="33.5" r="2.6" fill="#FBBC05"/><path d="M30 37.5C31 39 33 39 34 37.5" stroke="#34A853" stroke-width="2.2" stroke-linecap="round"/><rect x="22" y="48" width="20" height="5" rx="2.5" fill="#4285F4"/></svg>`,
  },
  {
    id: 'octo-g',
    name: 'Octo-G',
    tag: 'Gurita Imut',
    svg: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64" fill="none"><rect width="64" height="64" rx="16" fill="#141414"/><rect x="2" y="2" width="60" height="60" rx="14" stroke="#FFFFFF" stroke-opacity="0.14" stroke-width="2"/><circle cx="15" cy="17" r="3" fill="#4285F4"/><circle cx="49" cy="16" r="2.5" fill="#34A853"/><circle cx="52" cy="24" r="1.8" fill="#FBBC05"/><circle cx="17" cy="46" r="5" fill="#EA4335"/><circle cx="27" cy="49" r="5" fill="#EA4335"/><circle cx="37" cy="49" r="5" fill="#EA4335"/><circle cx="47" cy="46" r="5" fill="#EA4335"/><ellipse cx="32" cy="32" rx="17" ry="16" fill="#EA4335"/><ellipse cx="25" cy="22" rx="4.5" ry="2.2" transform="rotate(-20 25 22)" fill="#FFFFFF" fill-opacity="0.28"/><circle cx="25.5" cy="33" r="3.6" fill="#FFFFFF"/><circle cx="26.2" cy="33" r="1.9" fill="#202124"/><circle cx="27" cy="32" r="0.8" fill="#FFFFFF"/><circle cx="38.5" cy="33" r="3.6" fill="#FFFFFF"/><circle cx="39.2" cy="33" r="1.9" fill="#202124"/><circle cx="40" cy="32" r="0.8" fill="#FFFFFF"/><ellipse cx="20.5" cy="37.5" rx="2.4" ry="1.4" fill="#FBBC05" fill-opacity="0.7"/><ellipse cx="43.5" cy="37.5" rx="2.4" ry="1.4" fill="#FBBC05" fill-opacity="0.7"/><path d="M29.5 38.5C30.8 41 33.2 41 34.5 38.5" stroke="#FFFFFF" stroke-width="2.4" stroke-linecap="round"/></svg>`,
  },
  {
    id: 'bunny-g',
    name: 'Bunny-G',
    tag: 'Kelinci Floppy',
    svg: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64" fill="none"><rect width="64" height="64" rx="16" fill="#141414"/><rect x="2" y="2" width="60" height="60" rx="14" stroke="#FFFFFF" stroke-opacity="0.14" stroke-width="2"/><rect x="20" y="9" width="9" height="22" rx="4.5" fill="#F8F9FA"/><rect x="22.5" y="13" width="4" height="14" rx="2" fill="#4285F4" fill-opacity="0.45"/><rect x="35" y="12" width="9" height="20" rx="4.5" transform="rotate(22 35 12)" fill="#F8F9FA"/><rect x="37.5" y="16" width="4" height="12" rx="2" transform="rotate(22 37.5 16)" fill="#34A853" fill-opacity="0.45"/><ellipse cx="32" cy="39" rx="17" ry="14" fill="#F8F9FA"/><circle cx="29" cy="25" r="2.6" fill="#EA4335"/><circle cx="33.5" cy="25" r="2.2" fill="#FBBC05"/><circle cx="25" cy="38" r="2.8" fill="#202124"/><circle cx="25.9" cy="37" r="1" fill="#FFFFFF"/><circle cx="39" cy="38" r="2.8" fill="#202124"/><circle cx="39.9" cy="37" r="1" fill="#FFFFFF"/><ellipse cx="20.5" cy="42" rx="2.8" ry="1.6" fill="#EA4335" fill-opacity="0.45"/><ellipse cx="43.5" cy="42" rx="2.8" ry="1.6" fill="#EA4335" fill-opacity="0.45"/><ellipse cx="32" cy="40.5" rx="2" ry="1.4" fill="#EA4335"/><path d="M29.5 43.2C30.5 44.5 31.5 44 32 42.8C32.5 44 33.5 44.5 34.5 43.2" stroke="#202124" stroke-width="1.9" stroke-linecap="round"/></svg>`,
  },
];
