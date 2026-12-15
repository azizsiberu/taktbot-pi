import { Hono } from 'hono';
import { streamSSE } from 'hono/streaming';
import type { AgentRunner } from '../runner/runner.js';
import type { StreamHub } from '../runner/stream-hub.js';
import type { MessageDispatcher } from '../services/dispatcher.js';

export function createRunsRoutes(deps: {
  runner: AgentRunner;
  streamHub: StreamHub;
  dispatcher?: MessageDispatcher;
}): Hono {
  const app = new Hono();

  app.get('/', (c) => {
    return c.json({ activeRuns: deps.runner.listActiveRuns() });
  });

  app.get('/:runId/stream', (c) => {
    const runId = c.req.param('runId');

    return streamSSE(c, async (stream) => {
      let done = false;
      let resolveDone!: () => void;
      const donePromise = new Promise<void>((resolve) => {
        resolveDone = resolve;
      });

      const writeQueue: Array<() => Promise<void>> = [];
      let flushing = false;

      const flush = async () => {
        if (flushing) return;
        flushing = true;
        while (writeQueue.length > 0) {
          const job = writeQueue.shift();
          if (job) {
            try {
              await job();
            } catch {
              done = true;
              resolveDone();
              break;
            }
          }
        }
        flushing = false;
      };

      const { unsubscribe, closed } = deps.streamHub.subscribe(runId, (event) => {
        writeQueue.push(async () => {
          await stream.writeSSE({
            event: event.type,
            data: JSON.stringify(event),
          });
          if (event.type === 'run.done' || event.type === 'run.error') {
            done = true;
            resolveDone();
          }
        });
        void flush();
      });

      if (closed) {
        await flush();
        unsubscribe();
        return;
      }

      const heartbeat = setInterval(() => {
        if (done) return;
        writeQueue.push(async () => {
          await stream.writeSSE({ event: 'ping', data: '{}' });
        });
        void flush();
      }, 15_000);

      stream.onAbort(() => {
        done = true;
        resolveDone();
      });

      await donePromise;
      clearInterval(heartbeat);
      unsubscribe();
      await flush();
    });
  });

  app.post('/:runId/cancel', (c) => {
    const runId = c.req.param('runId');
    const canceled = deps.dispatcher ? deps.dispatcher.cancelRun(runId) : deps.runner.cancel(runId);
    return c.json({ runId, canceled });
  });

  return app;
}
