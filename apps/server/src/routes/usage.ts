import { asc, eq } from 'drizzle-orm';
import { Hono } from 'hono';
import type { BotUsageSummary, TokenUsage, UsageResponse } from '@takt/shared';
import type { TaktDb } from '../db/index.js';
import { mapBotRow } from '../db/index.js';
import { bots, messages } from '../db/schema.js';
import type { AgentRunner } from '../runner/runner.js';

export function createUsageRoutes(deps: { db: TaktDb; runner: AgentRunner }): Hono {
  const app = new Hono();

  app.get('/', async (c) => {
    // Aggregate local SQLite token usage across all bots.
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

    const forceRefresh = c.req.query('refresh') === '1';
    const [runtimeStatus, providerQuotas] = await Promise.all([
      Promise.resolve(deps.runner.getRuntimeStatus?.()).then((status) => status ?? {
        available: true,
        version: null,
        providers: [],
      }),
      deps.runner.getProviderQuotas
        ? deps.runner.getProviderQuotas({ force: forceRefresh }).catch(() => ({
            accountUsageAvailable: false,
            quotas: [],
            remainingCredits: null,
          }))
        : Promise.resolve({
            accountUsageAvailable: false,
            quotas: [],
            remainingCredits: null,
          }),
    ]);
    const providers = runtimeStatus.providers ?? [];
    const byBot = Array.from(byBotMap.values()).sort((a, b) => b.totalTokens - a.totalTokens);

    const payload: UsageResponse = {
      runtime: 'pi',
      accountUsageAvailable: providerQuotas.accountUsageAvailable,
      providersConnected: providers.filter((provider) => provider.connected).length,
      providersTotal: providers.length,
      quotas: providerQuotas.quotas,
      remainingCredits: providerQuotas.remainingCredits,
      totals,
      byBot,
      fetchedAt: new Date().toISOString(),
    };
    return c.json(payload);
  });

  return app;
}
