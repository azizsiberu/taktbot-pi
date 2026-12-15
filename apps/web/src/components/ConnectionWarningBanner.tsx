import { AlertTriangle, PlugZap, RefreshCw, ServerCrash } from 'lucide-react';
import type { HealthResponse } from '@takt/shared';

interface ConnectionWarningBannerProps {
  health: HealthResponse | null;
  serverOffline: boolean;
  rechecking: boolean;
  onRecheck: () => void;
  onOpenConnection: () => void;
}

export function ConnectionWarningBanner({
  health,
  serverOffline,
  rechecking,
  onRecheck,
  onOpenConnection,
}: ConnectionWarningBannerProps) {
  // 1. Backend Takt API server itself is unreachable
  if (serverOffline || !health) {
    return (
      <div
        role="alert"
        className="mx-3 mb-2 flex flex-wrap items-center justify-between gap-2.5 rounded-[12px] border border-[rgba(234,67,53,0.38)] bg-[rgba(234,67,53,0.1)] px-3.5 py-2.5 sm:mx-5"
      >
        <div className="flex min-w-0 flex-1 items-start gap-2.5">
          <ServerCrash className="mt-0.5 h-4 w-4 shrink-0 text-[#F28B82]" strokeWidth={1.7} />
          <div className="min-w-0 text-[12.5px] leading-[1.45]">
            <div className="font-semibold text-[#FAD2CF]">
              Takt server disconnected
            </div>
            <p className="text-[#E6A7A1]">
              Backend API is not responding. Make sure the Takt server is running (
              <code className="rounded bg-black/30 px-1 py-0.5 font-mono-tabular text-[11px] text-[#FAD2CF]">
                npm run start
              </code>{' '}
              or{' '}
              <code className="rounded bg-black/30 px-1 py-0.5 font-mono-tabular text-[11px] text-[#FAD2CF]">
                node apps/server/dist/index.js
              </code>
              ).
            </p>
          </div>
        </div>
        <button
          type="button"
          disabled={rechecking}
          onClick={onRecheck}
          className="inline-flex shrink-0 items-center gap-1.5 rounded-[8px] border border-[rgba(242,139,130,0.4)] bg-[rgba(234,67,53,0.18)] px-3 py-1.5 text-[12px] font-medium text-[#FAD2CF] transition-colors hover:bg-[rgba(234,67,53,0.28)] disabled:opacity-50"
        >
          <RefreshCw className={`h-3.5 w-3.5 ${rechecking ? 'animate-spin' : ''}`} strokeWidth={1.7} />
          <span>{rechecking ? 'Checking…' : 'Try Again'}</span>
        </button>
      </div>
    );
  }

  // 2. Pi runtime is healthy and at least one provider is connected -> no warning needed.
  if (health.agentAvailable && health.providersConnected > 0) {
    return null;
  }

  const runtimeUnavailable = !health.agentAvailable;
  const title = runtimeUnavailable
    ? 'Pi runtime is unavailable'
    : 'No AI provider connected';
  const description = runtimeUnavailable
    ? 'The Takt server cannot initialize the Pi Agent runtime. Check the server logs and restart Takt.'
    : 'Open Provider Connections to add an API key or sign in with OAuth for at least one model provider before messaging bots.';

  return (
    <div
      role="alert"
      className={`mx-3 mb-2 flex flex-wrap items-center justify-between gap-2.5 rounded-[12px] border px-3.5 py-2.5 sm:mx-5 ${
        runtimeUnavailable
          ? 'border-[rgba(234,67,53,0.38)] bg-[rgba(234,67,53,0.1)]'
          : 'border-[rgba(251,188,4,0.34)] bg-[rgba(251,188,4,0.08)]'
      }`}
    >
      <div className="flex min-w-0 flex-1 items-start gap-2.5">
        <AlertTriangle
          className={`mt-0.5 h-4 w-4 shrink-0 ${
            runtimeUnavailable ? 'text-[#F28B82]' : 'text-[#FDD663]'
          }`}
          strokeWidth={1.7}
        />
        <div className="min-w-0 text-[12.5px] leading-[1.45]">
          <div className={`font-semibold ${runtimeUnavailable ? 'text-[#FAD2CF]' : 'text-[#FDE69E]'}`}>
            {title}
          </div>
          <p className={runtimeUnavailable ? 'text-[#E6A7A1]' : 'text-[#D6C48D]'}>{description}</p>
        </div>
      </div>

      <div className="flex shrink-0 items-center gap-1.5">
        <button
          type="button"
          disabled={rechecking}
          onClick={onRecheck}
          className={`inline-flex items-center gap-1.5 rounded-[8px] border px-2.5 py-1.5 text-[12px] font-medium transition-colors disabled:opacity-50 ${
            runtimeUnavailable
              ? 'border-[rgba(242,139,130,0.35)] bg-black/20 text-[#FAD2CF] hover:bg-black/35'
              : 'border-[rgba(253,214,99,0.3)] bg-black/20 text-[#FDE69E] hover:bg-black/35'
          }`}
        >
          <RefreshCw className={`h-3.5 w-3.5 ${rechecking ? 'animate-spin' : ''}`} strokeWidth={1.7} />
          <span>{rechecking ? 'Checking...' : 'Recheck'}</span>
        </button>

        <button
          type="button"
          onClick={onOpenConnection}
          className={`inline-flex items-center gap-1.5 rounded-[8px] px-3 py-1.5 text-[12px] font-medium transition-colors ${
            runtimeUnavailable
              ? 'bg-[#EA4335] text-white hover:bg-[#F0574A]'
              : 'bg-[#FBBC04] text-[#111111] hover:bg-[#FCC934]'
          }`}
        >
          <PlugZap className="h-3.5 w-3.5" strokeWidth={1.8} />
          <span>{runtimeUnavailable ? 'Check Runtime' : 'Open Providers'}</span>
        </button>
      </div>
    </div>
  );
}
