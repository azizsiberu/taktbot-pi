import type { TaktSseEvent } from '@takt/shared';

type Listener = (event: TaktSseEvent) => void;

interface RunChannel {
  history: TaktSseEvent[];
  listeners: Set<Listener>;
  closed: boolean;
  gcTimer?: NodeJS.Timeout;
}

/**
 * In-memory pub/sub + replay buffer for SSE streaming per runId AND live room events.
 * - Per-run channels retain event history briefly so late EventSource clients never miss events.
 * - Per-room channels fan out all message creations and run deltas so bot-to-bot relays stream live.
 */
const GLOBAL_EVENT_TYPES = new Set<TaktSseEvent['type']>([
  'message.created',
  'message.updated',
  'run.queued',
  'run.init',
  'tool.start',
  'run.done',
  'run.error',
  'secret.request.created',
  'secret.request.resolved',
  'mcp.auth.created',
  'mcp.auth.resolved',
  'room.cleared',
  'room.deleted',
  'bot.deleted',
]);

export class StreamHub {
  private channels = new Map<string, RunChannel>();
  private roomListeners = new Map<string, Set<Listener>>();
  private globalListeners = new Set<Listener>();
  private readonly retentionMs = 60_000;

  private ensure(runId: string): RunChannel {
    let ch = this.channels.get(runId);
    if (!ch) {
      ch = { history: [], listeners: new Set(), closed: false };
      this.channels.set(runId, ch);
    }
    return ch;
  }

  publishGlobal(event: TaktSseEvent): void {
    if (this.globalListeners.size === 0) return;
    for (const listener of this.globalListeners) {
      try {
        listener(event);
      } catch {
        // ignore listener errors
      }
    }
  }

  subscribeGlobal(listener: Listener): () => void {
    this.globalListeners.add(listener);
    return () => {
      this.globalListeners.delete(listener);
    };
  }

  publishRoom(roomId: string, event: TaktSseEvent): void {
    const listeners = this.roomListeners.get(roomId);
    if (listeners && listeners.size > 0) {
      for (const listener of listeners) {
        try {
          listener(event);
        } catch {
          // ignore listener errors
        }
      }
    }
    if (GLOBAL_EVENT_TYPES.has(event.type)) {
      this.publishGlobal(event);
    }
  }

  subscribeRoom(roomId: string, listener: Listener): () => void {
    let set = this.roomListeners.get(roomId);
    if (!set) {
      set = new Set();
      this.roomListeners.set(roomId, set);
    }
    set.add(listener);
    return () => {
      set?.delete(listener);
      if (set && set.size === 0) {
        this.roomListeners.delete(roomId);
      }
    };
  }

  publish(runId: string, event: TaktSseEvent): void {
    const ch = this.ensure(runId);
    ch.history.push(event);
    for (const listener of ch.listeners) {
      try {
        listener(event);
      } catch {
        // ignore listener errors
      }
    }

    if ('roomId' in event && event.roomId) {
      this.publishRoom(event.roomId, event);
    }

    if (event.type === 'run.done' || event.type === 'run.error') {
      ch.closed = true;
      if (ch.gcTimer) clearTimeout(ch.gcTimer);
      ch.gcTimer = setTimeout(() => {
        this.channels.delete(runId);
      }, this.retentionMs);
      ch.gcTimer.unref?.();
    }
  }

  subscribe(runId: string, listener: Listener): { unsubscribe: () => void; closed: boolean } {
    const ch = this.ensure(runId);
    for (const pastEvent of ch.history) {
      listener(pastEvent);
    }
    if (ch.closed) {
      return { unsubscribe: () => {}, closed: true };
    }
    ch.listeners.add(listener);
    return {
      closed: false,
      unsubscribe: () => {
        ch.listeners.delete(listener);
      },
    };
  }

  hasChannel(runId: string): boolean {
    return this.channels.has(runId);
  }
}
