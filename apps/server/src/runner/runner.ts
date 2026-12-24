import type { RunAttachment } from './pi-attachments.js';
import type {
  ActiveRunInfo,
  Bot,
  MessageSegment,
  PiModelOption,
  QuotaBucket,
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

export interface RuntimeProviderStatus {
  id: string;
  name: string;
  connected: boolean;
}

export interface AgentRuntimeStatus {
  available: boolean;
  version: string | null;
  providers?: RuntimeProviderStatus[];
}

export interface ProviderQuotaResult {
  accountUsageAvailable: boolean;
  quotas: QuotaBucket[];
  remainingCredits: number | null;
}

/** Runtime contract used by Takt services independently of the agent harness. */
export interface AgentRunner {
  run(params: RunExecutionParams): Promise<RunExecutionResult>;
  cancel(runId: string): boolean;
  listActiveRuns(): ActiveRunInfo[];
  getRuntimeStatus?(): AgentRuntimeStatus | Promise<AgentRuntimeStatus>;
  getProviderQuotas?(options?: { force?: boolean }): Promise<ProviderQuotaResult>;
  listModels?(providerId?: string, options?: { force?: boolean }): Promise<PiModelOption[]>;
}
