/**
 * Per-(roomId, botId) sequential lock queue.
 * Ensures a single bot in a single room executes one Pi Agent turn at a time,
 * while different bots in the same group room run concurrently.
 */
export class SessionQueue {
  private tails = new Map<string, Promise<void>>();

  enqueue<T>(sessionKey: string, task: () => Promise<T>): Promise<T> {
    const prev = this.tails.get(sessionKey) ?? Promise.resolve();
    let release!: () => void;
    const next = new Promise<void>((resolve) => {
      release = resolve;
    });

    const tail = prev.then(() => next);
    this.tails.set(sessionKey, tail);

    return prev
      .then(() => task())
      .finally(() => {
        release();
        if (this.tails.get(sessionKey) === tail) {
          this.tails.delete(sessionKey);
        }
      });
  }

  isBusy(sessionKey: string): boolean {
    return this.tails.has(sessionKey);
  }
}
