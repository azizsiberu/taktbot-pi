import type { QuotaBucket } from '@takt/shared';

export function parseAgyQuotaOutput(stdout: string): QuotaBucket[] {
  const buckets: QuotaBucket[] = [];
  for (const rawLine of stdout.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    const parts = line.split('\t').map((part) => part.trim());
    if (parts.length < 3) continue;
    const percentage = /(\d+(?:\.\d+)?)\s*%/.exec(parts[2] ?? '');
    if (!percentage) continue;
    const reset = parts[3] && !parts[3].startsWith('1970-01-01') ? parts[3] : null;
    buckets.push({
      family: parts[0] ?? '',
      window: parts[1] ?? '',
      remainingPercent: Number(percentage[1]),
      resetsAt: reset,
    });
  }
  return buckets;
}

export function parseAgyCreditsOutput(stdout: string): number | null {
  for (const rawLine of stdout.split(/\r?\n/)) {
    const parts = rawLine.trim().split('\t').map((part) => part.trim());
    if (parts.length < 2 || !parts[0]?.toLowerCase().includes('remaining credits')) continue;
    const amount = Number((parts[1] ?? '').replace(/[^0-9.-]/g, ''));
    if (Number.isFinite(amount)) return amount;
  }
  return null;
}
