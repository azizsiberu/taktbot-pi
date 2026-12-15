import { asc, eq } from 'drizzle-orm';
import { Hono } from 'hono';
import type { BotUsageSummary, QuotaBucket, TokenUsage, UsageResponse } from '@takt/shared';
import type { TaktDb } from '../db/index.js';
import { mapBotRow } from '../db/index.js';
import { bots, messages } from '../db/schema.js';
import type { AgentRunner } from '../runner/runner.js';
import { parseAgyCreditsOutput, parseAgyQuotaOutput } from '../runner/account-usage.js';



export function createUsageRoutes(deps: { db: TaktDb; runner: AgentRunner }): Hono {
  const app = new Hono();
  let quotaCache: {
    quotas: QuotaBucket[];
    remainingCredits: number | null;
    fetchedAt: number;
    targetKey: string;
  } | null = null;
  const QUOTA_TTL_MS = 60_000;

  app.get('/', async (c) => {
    const force = c.req.query('refresh') === '1';

    // 1. Aggregate local SQLite token usage across all bots
    const allBots = deps.db.select().from(bots).orderBy(asc(bots.createdAt)).all().map(mapBotRow);
    const botMsgRows = deps.db
      .select()
      .from(messages)
      .where(eq(messages.senderType, 'bot'))
      .all();

    const byBotMap = new Map<string, BotUsageSummary>();
    for (const bot of allBots) {
      byBotMap.set(bot.id, {
        botId: bot.id,
        handle: bot.handle,
        name: bot.name,
        color: bot.color,
        model: bot.model,
        runs: 0,
        inputTokens: 0,
        outputTokens: 0,
        thinkingTokens: 0,
        cacheReadTokens: 0,
        totalTokens: 0,
      });
    }

    const todayPrefix = new Date().toISOString().slice(0, 10);
    const totals = {
      runs: 0,
      todayRuns: 0,
      inputTokens: 0,
      outputTokens: 0,
      thinkingTokens: 0,
      cacheReadTokens: 0,
      totalTokens: 0,
      todayTokens: 0,
    };

    for (const row of botMsgRows) {
      let usage: TokenUsage | null = null;
      if (row.usageJson) {
        try {
          usage = JSON.parse(row.usageJson) as TokenUsage;
        } catch {
          usage = null;
        }
      }
      const isToday = row.createdAt.startsWith(todayPrefix);
      totals.runs += 1;
      if (isToday) totals.todayRuns += 1;

      if (usage) {
        const inp = Number(usage.inputTokens ?? 0);
        const out = Number(usage.outputTokens ?? 0);
        const thk = Number(usage.thinkingTokens ?? 0);
        const cac = Number(usage.cacheReadTokens ?? 0);
        const tot = Number(usage.totalTokens ?? inp + out);

        totals.inputTokens += inp;
        totals.outputTokens += out;
        totals.thinkingTokens += thk;
        totals.cacheReadTokens += cac;
        totals.totalTokens += tot;
        if (isToday) totals.todayTokens += tot;

        if (row.botId && byBotMap.has(row.botId)) {
          const entry = byBotMap.get(row.botId)!;
          entry.runs += 1;
          entry.inputTokens += inp;
          entry.outputTokens += out;
          entry.thinkingTokens += thk;
          entry.cacheReadTokens += cac;
          entry.totalTokens += tot;
        }
      } else if (row.botId && byBotMap.has(row.botId)) {
        byBotMap.get(row.botId)!.runs += 1;
      }
    }

    // Provider account quotas are optional; show them only when the active runtime supports them.
    let quotas: QuotaBucket[] = [];
    let remainingCredits: number | null = null;
    if (deps.runner.getAccountUsage) {
      const cacheKey = deps.runner.constructor.name;
      if (!force && quotaCache && quotaCache.targetKey === cacheKey && Date.now() - quotaCache.fetchedAt < QUOTA_TTL_MS) {
        quotas = quotaCache.quotas;
        remainingCredits = quotaCache.remainingCredits;
      } else {
        ({ quotas, remainingCredits } = await deps.runner.getAccountUsage());
        quotaCache = { quotas, remainingCredits, fetchedAt: Date.now(), targetKey: cacheKey };
      }
    }

    const byBot = Array.from(byBotMap.values()).sort((a, b) => b.totalTokens - a.totalTokens);

    const payload: UsageResponse = {
      accountUsageAvailable: Boolean(deps.runner.getAccountUsage),
      agyAvailable: Boolean(deps.runner.getAccountUsage),
      quotas,
      remainingCredits,
      totals,
      byBot,
      fetchedAt: new Date().toISOString(),
    };
    return c.json(payload);
  });

  return app;
}
