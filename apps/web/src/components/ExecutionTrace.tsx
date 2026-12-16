import { memo, useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import { ChevronRight, AlertCircle, CheckCircle2, Loader2, Terminal } from 'lucide-react';
import type { ToolTraceItem } from '@takt/shared';
import { formatDuration } from '../lib/format';
import { describeToolTraceActivity } from '../lib/live-activity';

interface ExecutionTraceProps {
  traces: ToolTraceItem[];
  thoughts?: string | null;
  isStreaming: boolean;
}

export const ExecutionTrace = memo(function ExecutionTrace({
  traces,
  thoughts,
  isStreaming,
}: ExecutionTraceProps) {
  const [expanded, setExpanded] = useState(false);
  const [showThoughts, setShowThoughts] = useState(false);

  if (traces.length === 0 && !thoughts) {
    return null;
  }

  const runningTrace = traces.find((t) => t.state === 'running');
  const totalToolDuration = traces.reduce((acc, t) => acc + (t.durationSeconds ?? 0), 0);
  const hasError = traces.some((t) => t.state === 'error');

  const summaryLabel = runningTrace
    ? `${describeToolTraceActivity(runningTrace)}…`
    : `Used ${traces.length} ${traces.length === 1 ? 'tool' : 'tools'}`;

  return (
    <div className="mb-1 flex w-full min-w-0 max-w-full flex-col gap-1.5">
      {thoughts && (
        <div>
          <button
            type="button"
            onClick={() => setShowThoughts((v) => !v)}
            className="group flex items-center gap-1.5 text-left font-mono-tabular text-[12px] text-[var(--text-muted)] transition-colors hover:text-[var(--text-primary)]"
          >
            <ChevronRight
              className={`h-3.5 w-3.5 transition-transform duration-150 ${showThoughts ? 'rotate-90' : ''}`}
              strokeWidth={1.6}
            />
            <span>Thinking</span>
            {isStreaming && !traces.length && (
              <span className="h-1.5 w-1.5 rounded-full bg-[var(--accent-primary)] animate-takt-pulse" />
            )}
          </button>
          <AnimatePresence initial={false}>
            {showThoughts && (
              <motion.div
                initial={{ height: 0, opacity: 0 }}
                animate={{ height: 'auto', opacity: 1 }}
                exit={{ height: 0, opacity: 0 }}
                transition={{ type: 'spring', stiffness: 450, damping: 36 }}
                className="overflow-hidden"
              >
                <div className="mt-1.5 whitespace-pre-wrap break-words [overflow-wrap:anywhere] rounded-[10px] border border-[var(--border-hairline)] bg-[var(--bg-panel)] px-3 py-2 font-mono-tabular text-[12px] leading-[1.55] text-[var(--text-secondary)]">
                  {thoughts}
                </div>
              </motion.div>
            )}
          </AnimatePresence>
        </div>
      )}

      {traces.length > 0 && (
        <div className="w-full min-w-0 max-w-full overflow-hidden rounded-[14px] border border-[var(--border-hairline)] bg-[var(--bg-panel)]">
          <button
            type="button"
            onClick={() => setExpanded((v) => !v)}
            className="flex w-full min-w-0 items-center gap-2 px-3 py-2.5 text-left transition-colors hover:bg-[var(--bg-hover)] sm:px-3.5"
          >
            <ChevronRight
              className={`h-3.5 w-3.5 shrink-0 text-[var(--text-muted)] transition-transform duration-150 ${
                expanded ? 'rotate-90' : ''
              }`}
              strokeWidth={1.8}
            />
            {runningTrace ? (
              <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-[var(--accent-primary)]" strokeWidth={2} />
            ) : hasError ? (
              <AlertCircle className="h-3.5 w-3.5 shrink-0 text-[var(--accent-danger)]" strokeWidth={1.8} />
            ) : (
              <Terminal className="h-3.5 w-3.5 shrink-0 text-[var(--text-secondary)]" strokeWidth={1.7} />
            )}
            <span className="min-w-0 flex-1 truncate text-[12.5px] font-semibold text-[var(--text-primary)]">
              {summaryLabel}
            </span>
            <span
              className={`ml-auto shrink-0 rounded-full px-2 py-0.5 font-mono-tabular text-[10.5px] font-medium ${
                runningTrace
                  ? 'bg-[var(--accent-primary-soft)] text-[var(--accent-primary)]'
                  : hasError
                    ? 'bg-[var(--accent-danger-soft)] text-[var(--accent-danger)]'
                    : 'bg-[var(--accent-success-soft)] text-[var(--accent-success)]'
              }`}
            >
              {runningTrace
                ? 'Running'
                : totalToolDuration > 0
                  ? `${formatDuration(totalToolDuration)} · ${hasError ? 'Error' : 'Completed'}`
                  : hasError
                    ? 'Error'
                    : 'Completed'}
            </span>
          </button>

          <AnimatePresence initial={false}>
            {expanded && (
              <motion.div
                initial={{ height: 0, opacity: 0 }}
                animate={{ height: 'auto', opacity: 1 }}
                exit={{ height: 0, opacity: 0 }}
                transition={{ type: 'spring', stiffness: 450, damping: 36 }}
                className="overflow-hidden"
              >
                <div className="divide-y divide-[var(--border-hairline)] border-t border-[var(--border-hairline)] bg-[var(--bg-canvas)]/60">
                  {traces.map((trace) => (
                    <div key={trace.id} className="min-w-0 max-w-full px-3 py-2.5 font-mono-tabular text-[12px] sm:px-3.5">
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex min-w-0 items-center gap-2">
                          {trace.state === 'running' ? (
                            <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-[var(--accent-primary)]" strokeWidth={2} />
                          ) : trace.state === 'error' ? (
                            <AlertCircle className="h-3.5 w-3.5 shrink-0 text-[var(--accent-danger)]" strokeWidth={1.8} />
                          ) : (
                            <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-[var(--accent-success)]" strokeWidth={1.8} />
                          )}
                          <span className="truncate font-semibold text-[var(--accent-success)]">
                            {trace.toolName}
                          </span>
                        </div>
                        {trace.durationSeconds !== undefined && (
                          <span className="shrink-0 text-[11px] text-[var(--text-muted)]">
                            {formatDuration(trace.durationSeconds)}
                          </span>
                        )}
                      </div>

                      {trace.parameters && Object.keys(trace.parameters).length > 0 && (
                        <pre className="mt-2 max-w-full overflow-x-auto rounded-[8px] border border-[var(--border-hairline)] bg-[var(--bg-elevated)] px-2.5 py-2 text-[11.5px] leading-[1.5] text-[var(--text-secondary)]">
                          {JSON.stringify(trace.parameters, null, 2)}
                        </pre>
                      )}

                      {trace.output && (
                        <pre className="mt-2 max-h-48 max-w-full overflow-auto rounded-[8px] border border-[var(--border-hairline)] bg-[var(--bg-code)] px-2.5 py-2 text-[11.5px] leading-[1.5] text-[var(--text-primary)]">
                          {trace.output}
                        </pre>
                      )}

                      {trace.error?.message && (
                        <div className="mt-2 break-words [overflow-wrap:anywhere] rounded-[8px] border border-[var(--accent-danger)]/30 bg-[var(--accent-danger-soft)] px-2.5 py-1.5 text-[11.5px] text-[var(--accent-danger)]">
                          {trace.error.message}
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              </motion.div>
            )}
          </AnimatePresence>
        </div>
      )}
    </div>
  );
});
