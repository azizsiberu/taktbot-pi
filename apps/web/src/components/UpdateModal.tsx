import { useState } from 'react';
import { motion } from 'motion/react';
import {
  ArrowRight,
  ArrowUpCircle,
  Check,
  Copy,
  ExternalLink,
  GitCommitHorizontal,
  RefreshCw,
  X,
} from 'lucide-react';
import type { AppUpdateStatus } from '@takt/shared';

interface UpdateModalProps {
  status: AppUpdateStatus;
  refreshing: boolean;
  onRefresh: () => void;
  onClose: () => void;
}

const UPDATE_COMMAND = 'git pull && npm run build';

function formatRelativeDate(iso: string | null): string {
  if (!iso) return '';
  const ts = Date.parse(iso);
  if (!Number.isFinite(ts)) return '';
  const diffSec = Math.max(0, Math.floor((Date.now() - ts) / 1000));
  if (diffSec < 60) return 'just now';
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin}m ago`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return `${diffHr}h ago`;
  const diffDay = Math.floor(diffHr / 24);
  if (diffDay < 30) return `${diffDay}d ago`;
  return new Date(ts).toLocaleDateString();
}

export function UpdateModal({ status, refreshing, onRefresh, onClose }: UpdateModalProps) {
  const [copied, setCopied] = useState(false);

  const handleCopyCommand = async () => {
    try {
      await navigator.clipboard.writeText(UPDATE_COMMAND);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    } catch {
      // Fallback for non-secure origins
      const el = document.createElement('textarea');
      el.value = UPDATE_COMMAND;
      el.style.position = 'fixed';
      el.style.opacity = '0';
      document.body.appendChild(el);
      el.select();
      document.execCommand('copy');
      document.body.removeChild(el);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    }
  };

  return (
    <motion.div
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0 }}
      transition={{ duration: 0.15 }}
      onClick={onClose}
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4 backdrop-blur-[2px]"
    >
      <motion.div
        initial={{ opacity: 0, scale: 0.96, y: 8 }}
        animate={{ opacity: 1, scale: 1, y: 0 }}
        exit={{ opacity: 0, scale: 0.96, y: 8 }}
        transition={{ duration: 0.16, ease: 'easeOut' }}
        onClick={(e) => e.stopPropagation()}
        role="dialog"
        aria-modal="true"
        aria-label="Update details"
        className="flex max-h-[85vh] w-full max-w-[540px] flex-col overflow-hidden rounded-[22px] border border-[var(--border-strong)] bg-[var(--bg-panel)] shadow-2xl"
      >
        {/* Header */}
        <div className="flex items-start justify-between gap-3 border-b border-[var(--border-hairline)] px-5 py-4">
          <div className="flex min-w-0 items-center gap-3">
            <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-[var(--accent-primary-soft)] text-[var(--accent-primary)]">
              <ArrowUpCircle className="h-5 w-5" strokeWidth={1.8} />
            </div>
            <div className="min-w-0">
              <h2 className="font-display text-[17px] font-semibold tracking-[-0.01em] text-[var(--text-primary)]">
                {status.hasUpdate ? 'Update available' : 'Up to date'}
              </h2>
              <p className="truncate font-mono-tabular text-[11.5px] text-[var(--text-muted)]">
                {status.repo} · {status.branch}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close update details"
            className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
          >
            <X className="h-4 w-4" strokeWidth={1.8} />
          </button>
        </div>

        {/* Body */}
        <div className="flex flex-1 flex-col gap-4 overflow-y-auto px-5 py-4">
          {/* Version comparison */}
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-[14px] border border-[var(--border-hairline)] bg-[var(--bg-elevated)] px-3.5 py-2.5">
            <div className="flex flex-wrap items-center gap-2 font-mono-tabular text-[12px]">
              <span className="rounded-[7px] bg-[var(--bg-panel)] px-2 py-0.5 text-[var(--text-secondary)] border border-[var(--border-hairline)]">
                {status.currentShortSha ?? 'unknown'}
              </span>
              {status.hasUpdate && (
                <>
                  <ArrowRight className="h-3.5 w-3.5 text-[var(--text-muted)]" />
                  <span className="rounded-[7px] border border-[var(--accent-primary-border)] bg-[var(--accent-primary-soft)] px-2 py-0.5 font-semibold text-[var(--accent-primary)]">
                    {status.latestShortSha ?? 'latest'}
                  </span>
                </>
              )}
            </div>
            {status.hasUpdate ? (
              <span className="rounded-full bg-[var(--accent-primary-soft)] px-2.5 py-0.5 text-[11.5px] font-medium text-[var(--accent-primary)]">
                +{status.behindBy} {status.behindBy === 1 ? 'commit' : 'commits'}
              </span>
            ) : (
              <span className="text-[11.5px] text-[var(--accent-success)]">Latest version installed</span>
            )}
          </div>

          {status.error && (
            <div className="rounded-[12px] border border-[var(--accent-danger)]/30 bg-[var(--accent-danger-soft)] px-3 py-2 text-[12px] text-[var(--accent-danger)]">
              {status.error}
            </div>
          )}

          {/* Changelog list */}
          {status.commits.length > 0 ? (
            <div className="flex flex-col gap-1.5">
              <span className="px-0.5 text-[11.5px] font-semibold uppercase tracking-[0.04em] text-[var(--text-muted)]">
                What&apos;s new
              </span>
              <div className="flex flex-col divide-y divide-[var(--border-hairline)] rounded-[14px] border border-[var(--border-hairline)] bg-[var(--bg-canvas)]">
                {status.commits.map((commit) => (
                  <div
                    key={commit.sha}
                    className="flex items-start gap-2.5 px-3.5 py-2.5 text-[13px]"
                  >
                    <GitCommitHorizontal
                      className="mt-0.5 h-4 w-4 shrink-0 text-[var(--accent-primary)]"
                      strokeWidth={1.7}
                    />
                    <div className="min-w-0 flex-1">
                      <p className="break-words leading-[1.4] text-[var(--text-primary)]">
                        {commit.message}
                      </p>
                      <div className="mt-1 flex flex-wrap items-center gap-2 font-mono-tabular text-[11px] text-[var(--text-muted)]">
                        {commit.url ? (
                          <a
                            href={commit.url}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="inline-flex items-center gap-1 text-[var(--accent-primary)] hover:underline"
                          >
                            <span>{commit.shortSha}</span>
                            <ExternalLink className="h-2.5 w-2.5" />
                          </a>
                        ) : (
                          <span>{commit.shortSha}</span>
                        )}
                        {commit.author && <span>· {commit.author}</span>}
                        {commit.date && <span>· {formatRelativeDate(commit.date)}</span>}
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          ) : status.hasUpdate ? (
            <p className="text-[13px] text-[var(--text-secondary)]">
              A newer commit is available on <span className="font-mono-tabular">{status.branch}</span>. Open the diff on GitHub to inspect the changes.
            </p>
          ) : null}

          {/* Update command helper */}
          {status.hasUpdate && (
            <div className="flex flex-col gap-1.5">
              <span className="px-0.5 text-[11.5px] font-semibold uppercase tracking-[0.04em] text-[var(--text-muted)]">
                How to update
              </span>
              <div className="flex items-center justify-between gap-2 rounded-[12px] border border-[var(--border-hairline)] bg-[var(--bg-elevated)] px-3 py-2">
                <code className="truncate font-mono-tabular text-[12px] text-[var(--text-primary)]">
                  {UPDATE_COMMAND}
                </code>
                <button
                  type="button"
                  onClick={() => void handleCopyCommand()}
                  className="inline-flex shrink-0 items-center gap-1 rounded-[8px] border border-[var(--border-strong)] bg-[var(--bg-panel)] px-2.5 py-1 text-[11.5px] font-medium text-[var(--text-primary)] transition-colors hover:bg-[var(--bg-hover)]"
                >
                  {copied ? (
                    <>
                      <Check className="h-3 w-3 text-[var(--accent-success)]" />
                      <span>Copied</span>
                    </>
                  ) : (
                    <>
                      <Copy className="h-3 w-3" />
                      <span>Copy</span>
                    </>
                  )}
                </button>
              </div>
              <p className="px-0.5 text-[11.5px] text-[var(--text-muted)]">
                Run this command on your server, then restart the app process.
              </p>
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[var(--border-hairline)] px-5 py-3">
          <button
            type="button"
            onClick={onRefresh}
            disabled={refreshing}
            className="inline-flex items-center gap-1.5 rounded-full border border-[var(--border-strong)] bg-[var(--bg-elevated)] px-3 py-1.5 text-[12.5px] font-medium text-[var(--text-primary)] transition-colors hover:bg-[var(--bg-hover)] disabled:opacity-60"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${refreshing ? 'animate-spin' : ''}`} />
            <span>{refreshing ? 'Checking…' : 'Check again'}</span>
          </button>

          <div className="flex items-center gap-2">
            {status.compareUrl && (
              <a
                href={status.compareUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1.5 rounded-full bg-[var(--accent-primary)] px-3.5 py-1.5 text-[12.5px] font-medium text-white transition-colors hover:bg-[var(--accent-primary-hover)]"
              >
                <span>View diff</span>
                <ExternalLink className="h-3.5 w-3.5" />
              </a>
            )}
            <button
              type="button"
              onClick={onClose}
              className="rounded-full border border-[var(--border-hairline)] bg-[var(--bg-panel)] px-3.5 py-1.5 text-[12.5px] font-medium text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
            >
              Close
            </button>
          </div>
        </div>
      </motion.div>
    </motion.div>
  );
}
