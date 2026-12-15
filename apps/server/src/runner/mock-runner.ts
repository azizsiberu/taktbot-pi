import type { ActiveRunInfo } from '@takt/shared';
import type { AgentRunner, RunExecutionParams, RunExecutionResult } from './runner.js';

export type MockRunHandler = (params: RunExecutionParams) => Promise<RunExecutionResult>;

/** Deterministic runner for service tests; never invokes an external agent process. */
export class MockAgentRunner implements AgentRunner {
  private readonly active = new Map<string, ActiveRunInfo>();
  readonly calls: RunExecutionParams[] = [];
  private readonly handler: MockRunHandler;

  constructor(handler?: MockRunHandler) {
    this.handler = handler ?? (async (params) => {
      const timestamp = new Date().toISOString();
      const conversationId = params.conversationId ?? `mock-session-${params.runId}`;
      params.onEvent({
        type: 'run.init',
        runId: params.runId,
        roomId: params.roomId,
        botId: params.bot.id,
        messageId: params.messageId,
        conversationId,
        pid: null,
        model: params.bot.model ?? undefined,
        timestamp,
      });
      const contentMd = 'Mock runner completed the request.';
      params.onEvent({
        type: 'message.delta',
        runId: params.runId,
        roomId: params.roomId,
        messageId: params.messageId,
        stepIndex: 0,
        delta: contentMd,
        timestamp: new Date().toISOString(),
      });
      params.onEvent({
        type: 'run.done',
        runId: params.runId,
        roomId: params.roomId,
        botId: params.bot.id,
        messageId: params.messageId,
        conversationId,
        contentMd,
        usage: null,
        durationSeconds: 0,
        status: 'done',
        timestamp: new Date().toISOString(),
      });
      return {
        conversationId,
        contentMd,
        thoughts: null,
        traces: [],
        segments: [{ id: `text_${params.runId}`, kind: 'text', stepIndex: 0, contentMd }],
        usage: null,
        durationSeconds: 0,
        status: 'done',
        errorMessage: null,
      };
    });
  }

  listActiveRuns(): ActiveRunInfo[] {
    return [...this.active.values()];
  }

  cancel(runId: string): boolean {
    const run = this.active.get(runId);
    if (!run) return false;
    run.status = 'running';
    return true;
  }

  async run(params: RunExecutionParams): Promise<RunExecutionResult> {
    this.calls.push(params);
    this.active.set(params.runId, {
      runId: params.runId,
      roomId: params.roomId,
      botId: params.bot.id,
      messageId: params.messageId,
      pid: null,
      status: 'running',
      startedAt: new Date().toISOString(),
    });
    try {
      return await this.handler(params);
    } finally {
      this.active.delete(params.runId);
    }
  }
}
