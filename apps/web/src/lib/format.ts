export function formatClock(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  return date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: false });
}

export function formatDuration(seconds: number | null | undefined): string {
  if (seconds === null || seconds === undefined || !Number.isFinite(seconds)) return '';
  if (seconds < 10) return `${seconds.toFixed(1)}s`;
  return `${Math.round(seconds)}s`;
}

function formatCompactTokens(value: number, unit: 'K' | 'M' | 'B'): string {
  const divisor = unit === 'B' ? 1_000_000_000 : unit === 'M' ? 1_000_000 : 1_000;
  const scaled = value / divisor;
  const digits = scaled >= 100 ? 0 : scaled >= 10 ? 1 : 3;
  const fixed = scaled
    .toFixed(digits)
    .replace(/(\.\d*?)0+$/, '$1')
    .replace(/\.$/, '');
  return `${fixed}${unit}`;
}

export function formatTokens(count: number | undefined): string {
  if (!count || !Number.isFinite(count)) return '0';
  if (count >= 1_000_000_000) return formatCompactTokens(count, 'B');
  if (count >= 1_000_000) return formatCompactTokens(count, 'M');
  if (count >= 10_000) return formatCompactTokens(count, 'K');
  return Math.round(count).toLocaleString('en-US');
}

export function formatTokensExact(count: number | undefined): string {
  if (!count || !Number.isFinite(count)) return '0';
  return Math.round(count).toLocaleString('en-US');
}

export function shortenPath(fullPath: string): string {
  if (!fullPath) return '';
  const normalized = fullPath.replace(/\\/g, '/');
  const idx = normalized.lastIndexOf('/bots/');
  if (idx !== -1) {
    return normalized.slice(idx);
  }
  const parts = normalized.split('/').filter(Boolean);
  if (parts.length <= 3) return normalized;
  return `…/${parts.slice(-3).join('/')}`;
}
