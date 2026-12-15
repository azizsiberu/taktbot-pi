import type { RunAttachment } from './pi-attachments.js';
import type {
  ActiveRunInfo,
  Bot,
  MessageSegment,
  PiModelOption,
  TaktSseEvent,
  TokenUsage,
  ToolTraceItem,
} from '@takt/shared';

export interface RunExecutionParams {
  runId: string;
  roomId: string;
  messageId: string;
  bot: Bot;
  prompt: string;
  conversationId: string | null;
  attachments?: RunAttachment[];
  sessionMode?: 'resume' | 'fresh';
  printTimeout: string;
  extraEnv?: Record<string, string>;
  onEvent: (event: TaktSseEvent) => void;
}

export interface RunExecutionResult {
  conversationId: string | null;
  contentMd: string;
  thoughts: string | null;
  traces: ToolTraceItem[];
  segments: MessageSegment[];
  usage: TokenUsage | null;
  durationSeconds: number | null;
  status: 'done' | 'error' | 'canceled';
  errorMessage: string | null;
}

export interface AgentRuntimeStatus {
  available: boolean;
  version: string | null;
}

/** Runtime contract used by Takt services independently of the agent harness. */
export interface AgentRunner {
  run(params: RunExecutionParams): Promise<RunExecutionResult>;
  cancel(runId: string): boolean;
  listActiveRuns(): ActiveRunInfo[];
  getRuntimeStatus?(): AgentRuntimeStatus | Promise<AgentRuntimeStatus>;
  listModels?(providerId?: string, options?: { force?: boolean }): Promise<PiModelOption[]>;
  getPluginRuntimeEnv?(db: import('../db/index.js').TaktDb): Promise<Record<string, string>>;
  getAccountUsage?(): Promise<{ quotas: import('@takt/shared').QuotaBucket[]; remainingCredits: number | null }>;
}

/** Capabilities required by the legacy Agy configuration/management surfaces. */
export interface AgyManagementRunner extends AgentRunner {
  getPluginRuntimeEnv(db: import('../db/index.js').TaktDb): Promise<Record<string, string>>;
  getSettings(): import('@takt/shared').AgyConnectionSettings;
  updateSettings(settings: import('@takt/shared').AgyConnectionSettings): void;
  probeConnection(settings?: import('@takt/shared').AgyConnectionSettings): Promise<import('@takt/shared').AgyConnectionStatus>;
  detectStatus(): import('@takt/shared').AgyConnectionStatus;
  spawnAgyCommand(args: string[], opts?: { cwd?: string; env?: NodeJS.ProcessEnv }): import('node:child_process').ChildProcess;
}
