import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createDatabase } from '../db/index.js';
import { MockAgentRunner } from '../runner/mock-runner.js';
import type { AgentRunner } from '../runner/runner.js';
import { createUsageRoutes } from '../routes/usage.js';
import {
  fetchProviderQuotas,
  parseAnthropicOAuthUsageResponse,
  parseGitHubCopilotUsageResponse,
  parseOpenAiWhamUsageResponse,
} from '../services/pi-provider-quotas.js';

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

test('usage route surfaces live OAuth subscription quotas and forwards force refresh', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'takt-usage-live-'));
  const { db, sqlite } = createDatabase(path.join(tmpDir, 'takt.db'));
  try {
    let seenForce: boolean | undefined;
    const base = new MockAgentRunner();
    const runner: AgentRunner = {
      run: (params) => base.run(params),
      cancel: (runId) => base.cancel(runId),
      listActiveRuns: () => base.listActiveRuns(),
      getRuntimeStatus: async () => ({
        available: true,
        version: null,
        providers: [{ id: 'openai-codex', name: 'OpenAI Codex', connected: true }],
      }),
      getProviderQuotas: async (options) => {
        seenForce = options?.force;
        return {
          accountUsageAvailable: true,
          quotas: [
            {
              family: 'OpenAI Codex (Plus)',
              window: '5h window',
              remainingPercent: 72,
              resetsAt: '2026-12-24T22:00:00.000Z',
            },
            {
              family: 'OpenAI Codex (Plus)',
              window: 'Weekly window',
              remainingPercent: 55,
              resetsAt: '2026-12-30T00:00:00.000Z',
            },
          ],
          remainingCredits: 12.5,
        };
      },
    };

    const app = createUsageRoutes({ db, runner });
    const res = await app.request('/?refresh=1');
    assert.equal(res.status, 200);
    const payload = await res.json() as {
      accountUsageAvailable: boolean;
      providersConnected: number;
      quotas: Array<{ family: string; window: string; remainingPercent: number }>;
      remainingCredits: number | null;
    };
    assert.equal(seenForce, true);
    assert.equal(payload.accountUsageAvailable, true);
    assert.equal(payload.providersConnected, 1);
    assert.equal(payload.quotas.length, 2);
    assert.equal(payload.quotas[0]?.window, '5h window');
    assert.equal(payload.quotas[0]?.remainingPercent, 72);
    assert.equal(payload.remainingCredits, 12.5);
  } finally {
    sqlite.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('provider quota parsers handle OpenAI Codex, Anthropic Claude, and GitHub Copilot payloads', () => {
  const nowMs = Date.parse('2026-12-24T12:00:00.000Z');
  const codex = parseOpenAiWhamUsageResponse('openai-codex', {
    plan_type: 'plus',
    rate_limit: {
      primary_window: {
        limit_window_seconds: 18_000,
        used_percent: 35,
        reset_after_seconds: 3_600,
      },
      secondary_window: {
        limit_window_seconds: 604_800,
        used_percent: 44,
        reset_at: 1_798_502_400,
      },
    },
    credits: { balance: '4.5' },
  }, nowMs);
  assert.equal(codex.quotas.length, 2);
  assert.equal(codex.quotas[0]?.family, 'OpenAI Codex (Plus)');
  assert.equal(codex.quotas[0]?.window, '5h window');
  assert.equal(codex.quotas[0]?.remainingPercent, 65);
  assert.equal(codex.quotas[0]?.resetsAt, '2026-12-24T13:00:00.000Z');
  assert.equal(codex.quotas[1]?.window, 'Weekly window');
  assert.equal(codex.quotas[1]?.remainingPercent, 56);
  assert.equal(codex.remainingCredits, 4.5);

  const claude = parseAnthropicOAuthUsageResponse({
    five_hour: { utilization: 22.4, resets_at: '2026-12-24T17:00:00.000Z' },
    seven_day: { utilization: 60, resets_at: '2026-12-31T00:00:00.000Z' },
    seven_day_sonnet: { utilization: 10, resets_at: '2026-12-31T00:00:00.000Z' },
    seven_day_opus: null,
  });
  assert.equal(claude.length, 3);
  assert.equal(claude[0]?.family, 'Claude');
  assert.equal(claude[0]?.window, '5h window');
  assert.equal(claude[0]?.remainingPercent, 78);
  assert.equal(claude[1]?.window, 'Weekly window');
  assert.equal(claude[1]?.remainingPercent, 40);
  assert.equal(claude[2]?.family, 'Claude Sonnet');

  const copilot = parseGitHubCopilotUsageResponse({
    quota_reset_date_utc: '2027-01-01T00:00:00.000Z',
    quota_snapshots: {
      premium_interactions: { entitlement: 300, remaining: 210, percent_remaining: 70, unlimited: false },
      chat: { entitlement: 0, remaining: 0, unlimited: true },
      completions: { entitlement: 0, remaining: 0, unlimited: false },
    },
  });
  assert.equal(copilot.length, 1);
  assert.equal(copilot[0]?.family, 'GitHub Copilot (Premium)');
  assert.equal(copilot[0]?.window, 'Monthly window');
  assert.equal(copilot[0]?.remainingPercent, 70);
  assert.equal(copilot[0]?.resetsAt, '2027-01-01T00:00:00.000Z');
});

test('fetchProviderQuotas queries connected OAuth subscriptions in parallel and degrades gracefully on errors', async () => {
  const seenUrls: string[] = [];
  const fakeFetch: typeof fetch = async (input, init) => {
    const url = String(input);
    seenUrls.push(url);
    const headers = (init?.headers ?? {}) as Record<string, string>;
    if (url.includes('wham/usage')) {
      assert.equal(headers['ChatGPT-Account-Id'], 'acct_123');
      return new Response(JSON.stringify({
        plan_type: 'pro',
        rate_limit: {
          primary_window: { limit_window_seconds: 18_000, used_percent: 15, reset_after_seconds: 7_200 },
        },
      }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }
    if (url.includes('api.anthropic.com')) {
      // Simulate upstream 429 rate-limit: must not fail the whole call
      return new Response('rate limited', { status: 429 });
    }
    if (url.includes('copilot_internal/user')) {
      assert.equal(headers.Authorization, 'token gho_test');
      return new Response(JSON.stringify({
        quota_reset_date_utc: '2027-01-01T00:00:00.000Z',
        quota_snapshots: {
          premium_interactions: { entitlement: 1500, remaining: 1200, percent_remaining: 80, unlimited: false },
        },
      }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }
    return new Response('not found', { status: 404 });
  };

  const result = await fetchProviderQuotas([
    { providerId: 'openai-codex', access: 'tok_codex', accountId: 'acct_123' },
    { providerId: 'anthropic', access: 'tok_claude' },
    { providerId: 'github-copilot', access: 'short_jwt', refresh: 'gho_test' },
  ], { fetchFn: fakeFetch });

  assert.equal(result.accountUsageAvailable, true);
  assert.equal(seenUrls.length, 3);
  assert.equal(result.quotas.length, 2);
  assert.equal(result.quotas[0]?.family, 'OpenAI Codex (Pro)');
  assert.equal(result.quotas[0]?.remainingPercent, 85);
  assert.equal(result.quotas[1]?.family, 'GitHub Copilot (Premium)');
  assert.equal(result.quotas[1]?.remainingPercent, 80);
});
