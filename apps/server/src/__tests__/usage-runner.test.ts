import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createDatabase } from '../db/index.js';
import { MockAgentRunner } from '../runner/mock-runner.js';
import { createUsageRoutes } from '../routes/usage.js';

test('usage route reports local Pi telemetry without inventing provider quota support', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'takt-usage-runner-'));
  const { db, sqlite } = createDatabase(path.join(tmpDir, 'takt.db'));
  try {
    const app = createUsageRoutes({ db, runner: new MockAgentRunner() });
    const response = await app.request('/');
    assert.equal(response.status, 200);
    const payload = await response.json() as {
      runtime: string;
      accountUsageAvailable: boolean;
      providersConnected: number;
      providersTotal: number;
      quotas: unknown[];
      remainingCredits: number | null;
      totals: { runs: number };
    };
    assert.equal(payload.runtime, 'pi');
    assert.equal(payload.accountUsageAvailable, false);
    assert.equal(payload.providersConnected, 0);
    assert.equal(payload.providersTotal, 0);
    assert.deepEqual(payload.quotas, []);
    assert.equal(payload.remainingCredits, null);
    assert.equal(payload.totals.runs, 0);
  } finally {
    sqlite.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
