import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { motion } from 'motion/react';
import {
  AlertCircle,
  Check,
  Code2,
  Copy,
  Download,
  ExternalLink,
  Eye,
  FileCode2,
  FileText,
  Globe,
  Image as ImageIcon,
  Loader2,
  X,
} from 'lucide-react';
import type { WorkspaceFilePreview } from '@takt/shared';
import { api } from '../lib/api';
import { MarkdownRenderer } from './MarkdownRenderer';

interface FileViewerModalProps {
  botId: string;
  filePath: string;
  label?: string;
  onClose: () => void;
  onOpenFile: (botId: string, filePath: string, label?: string) => void;
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export function FileViewerModal({
  botId,
  filePath,
  label,
  onClose,
  onOpenFile,
}: FileViewerModalProps) {
  const [file, setFile] = useState<WorkspaceFilePreview | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [viewMode, setViewMode] = useState<'preview' | 'raw'>('preview');
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onClose]);

  useEffect(() => {
    if (typeof document === 'undefined') return;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.body.style.overflow = previousOverflow;
    };
  }, []);

  useEffect(() => {
    let active = true;
    setLoading(true);
    setError(null);
    setFile(null);
    setViewMode('preview');

    void api
      .getBotFileContent(botId, filePath)
      .then((res) => {
        if (!active) return;
        setFile(res);
      })
      .catch((err) => {
        if (!active) return;
        setError(err instanceof Error ? err.message : 'Failed to load document');
      })
      .finally(() => {
        if (active) setLoading(false);
      });

    return () => {
      active = false;
    };
  }, [botId, filePath]);

  const handleCopy = async () => {
    if (!file?.content) return;
    try {
      await navigator.clipboard.writeText(file.content);
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch {
      // ignore clipboard errors
    }
  };

  const displayName = file?.name || label || filePath;
  const isHtmlFile = Boolean(
    file && (file.language === 'html' || /\.html?$/i.test(file.name)) && file.content !== null
  );
  const isSvgFile = Boolean(file && /\.svg$/i.test(file.name));
  const supportsPreviewToggle = Boolean(file && (file.kind === 'markdown' || isHtmlFile));
  const isFullBleedHtmlPreview = isHtmlFile && viewMode === 'preview';

  const HeaderIcon = isHtmlFile
    ? Globe
    : file?.kind === 'image' || isSvgFile
      ? ImageIcon
      : file?.kind === 'code'
        ? FileCode2
        : FileText;

  const content = (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={`Document viewer: ${displayName}`}
      className="fixed inset-0 z-[80] flex h-dvh w-screen items-center justify-center bg-[var(--overlay-backdrop)] p-2.5 sm:p-5"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <motion.div
        initial={{ opacity: 0, scale: 0.97, y: 8 }}
        animate={{ opacity: 1, scale: 1, y: 0 }}
        exit={{ opacity: 0, scale: 0.97, y: 8 }}
        transition={{ type: 'spring', stiffness: 450, damping: 36 }}
        className={`flex h-[88dvh] w-full flex-col overflow-hidden rounded-[14px] border border-[var(--border-hairline)] bg-[var(--bg-panel)] shadow-2xl ${
          isHtmlFile ? 'max-w-[1080px]' : 'max-w-[880px]'
        }`}
      >
        {/* Header */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border-hairline)] bg-[var(--bg-elevated)] px-4 py-3 sm:px-5">
          <div className="flex min-w-0 flex-1 items-center gap-2.5">
            <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-[8px] border border-[var(--border-hairline)] bg-[var(--bg-hover)] text-[#7CC8FF]">
              <HeaderIcon className="h-4 w-4" strokeWidth={1.6} />
            </div>
            <div className="min-w-0">
              <h2 className="truncate font-display text-[14.5px] font-semibold text-[var(--text-primary)]">
                {displayName}
              </h2>
              <div className="flex flex-wrap items-center gap-x-2 font-mono-tabular text-[11px] text-[var(--text-muted)]">
                <span className="truncate">{file?.relativePath || filePath}</span>
                {file && <span>· {formatBytes(file.sizeBytes)}</span>}
              </div>
            </div>
          </div>

          <div className="flex shrink-0 items-center gap-1.5">
            {supportsPreviewToggle && (
              <div className="flex items-center rounded-[7px] border border-[var(--border-hairline)] bg-[var(--bg-input)] p-0.5 font-mono-tabular text-[11px]">
                <button
                  type="button"
                  onClick={() => setViewMode('preview')}
                  className={`inline-flex items-center gap-1 rounded-[5px] px-2 py-1 transition-colors ${
                    viewMode === 'preview'
                      ? 'bg-[var(--bg-active)] text-[var(--text-primary)]'
                      : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                  }`}
                >
                  <Eye className="h-3 w-3" strokeWidth={1.6} />
                  <span>Preview</span>
                </button>
                <button
                  type="button"
                  onClick={() => setViewMode('raw')}
                  className={`inline-flex items-center gap-1 rounded-[5px] px-2 py-1 transition-colors ${
                    viewMode === 'raw'
                      ? 'bg-[var(--bg-active)] text-[var(--text-primary)]'
                      : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                  }`}
                >
                  <Code2 className="h-3 w-3" strokeWidth={1.6} />
                  <span>{isHtmlFile ? 'Code' : 'Raw'}</span>
                </button>
              </div>
            )}

            {isHtmlFile && file && (
              <a
                href={file.rawUrl}
                target="_blank"
                rel="noopener noreferrer"
                title="Open HTML in new tab"
                className="inline-flex items-center gap-1.5 rounded-[7px] border border-[var(--border-hairline)] bg-[var(--bg-elevated)] px-2.5 py-1.5 font-mono-tabular text-[11.5px] text-[var(--text-primary)] transition-colors hover:border-[var(--border-strong)] hover:text-white"
              >
                <ExternalLink className="h-3.5 w-3.5" strokeWidth={1.6} />
                <span className="hidden sm:inline">Open</span>
              </a>
            )}

            {file?.content !== null && file?.content !== undefined && (
              <button
                type="button"
                onClick={() => void handleCopy()}
                title="Copy document contents"
                className="inline-flex items-center gap-1.5 rounded-[7px] border border-[var(--border-hairline)] bg-[var(--bg-elevated)] px-2.5 py-1.5 font-mono-tabular text-[11.5px] text-[var(--text-primary)] transition-colors hover:border-[var(--border-strong)] hover:text-white"
              >
                {copied ? (
                  <>
                    <Check className="h-3.5 w-3.5 text-[#8BE0A4]" strokeWidth={1.7} />
                    <span className="text-[#8BE0A4]">Copied</span>
                  </>
                ) : (
                  <>
                    <Copy className="h-3.5 w-3.5" strokeWidth={1.6} />
                    <span className="hidden sm:inline">Copy</span>
                  </>
                )}
              </button>
            )}

            {file && (
              <a
                href={file.downloadUrl}
                download={file.name}
                title="Download this file"
                className="inline-flex items-center gap-1.5 rounded-[7px] bg-[#4285F4] px-3 py-1.5 font-mono-tabular text-[11.5px] font-medium text-white transition-colors hover:bg-[#5390F5]"
              >
                <Download className="h-3.5 w-3.5" strokeWidth={1.7} />
                <span>Download</span>
              </a>
            )}

            <button
              type="button"
              onClick={onClose}
              aria-label="Close viewer"
              className="rounded-[7px] p-1.5 text-[var(--text-muted)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
            >
              <X className="h-4 w-4" strokeWidth={1.6} />
            </button>
          </div>
        </div>

        {/* Body */}
        <div
          className={`flex-1 bg-[var(--bg-input)] ${
            isFullBleedHtmlPreview
              ? 'flex flex-col overflow-hidden p-0'
              : 'overflow-y-auto p-4 sm:p-6'
          }`}
        >
          {loading && (
            <div className="flex h-full items-center justify-center gap-2 text-[13px] text-[var(--text-secondary)]">
              <Loader2 className="h-4 w-4 animate-spin text-[#4285F4]" />
              <span>Loading document…</span>
            </div>
          )}

          {!loading && error && (
            <div className="mx-auto mt-10 max-w-[460px] rounded-[12px] border border-[rgba(234,67,53,0.35)] bg-[rgba(234,67,53,0.08)] p-5 text-center">
              <AlertCircle className="mx-auto h-6 w-6 text-[#F28B82]" strokeWidth={1.6} />
              <div className="mt-2.5 text-[14px] font-semibold text-[#FAD2CF]">
                Unable to open document
              </div>
              <p className="mt-1 font-mono-tabular text-[12px] text-[#E6A7A1]">{error}</p>
            </div>
          )}

          {!loading && file && (
            <>
              {file.truncated && (
                <div
                  className={`flex items-center justify-between gap-2 border border-[rgba(251,188,4,0.3)] bg-[rgba(251,188,4,0.08)] px-3 py-2 text-[12px] text-[#FDE69E] ${
                    isFullBleedHtmlPreview ? 'border-x-0 border-t-0' : 'mb-4 rounded-[8px]'
                  }`}
                >
                  <span>
                    File is larger than 1 MB - preview truncated. Use the Download button to view the full file.
                  </span>
                </div>
              )}

              {file.kind === 'markdown' && file.content !== null && (
                viewMode === 'preview' ? (
                  <div className="mx-auto max-w-[740px] rounded-[12px] border border-[var(--border-hairline)] bg-[var(--bg-elevated)] px-5 py-5 sm:px-8 sm:py-7">
                    <MarkdownRenderer
                      content={file.content}
                      onOpenFile={(ref, lbl) => onOpenFile(file.botId, ref, lbl)}
                    />
                  </div>
                ) : (
                  <pre className="overflow-x-auto rounded-[10px] border border-[var(--border-hairline)] bg-[var(--bg-panel)] p-4 font-mono-tabular text-[12.5px] leading-[1.6] text-[#DCDCDC]">
                    <code>{file.content}</code>
                  </pre>
                )
              )}

              {isHtmlFile && file.content !== null && (
                viewMode === 'preview' ? (
                  <iframe
                    srcDoc={file.content}
                    title={file.name}
                    sandbox="allow-scripts allow-forms allow-popups allow-modals"
                    className="h-full w-full flex-1 border-0 bg-white"
                  />
                ) : (
                  <div className="mx-auto max-w-[920px]">
                    <MarkdownRenderer
                      content={`\`\`\`html\n${file.content}\n\`\`\``}
                      defaultCodeOnly
                    />
                  </div>
                )
              )}

              {!isHtmlFile && (file.kind === 'code' || file.kind === 'text') && file.content !== null && (
                <div className="mx-auto max-w-[820px]">
                  <MarkdownRenderer
                    content={`\`\`\`${file.language || 'text'}\n${file.content}\n\`\`\``}
                    defaultCodeOnly
                  />
                </div>
              )}

              {file.kind === 'image' && (
                <div className="flex h-full min-h-[300px] items-center justify-center rounded-[10px] border border-[var(--border-hairline)] bg-[var(--bg-panel)] p-4">
                  <img
                    src={file.rawUrl}
                    alt={file.name}
                    className="max-h-[72dvh] max-w-full rounded-[6px] object-contain"
                  />
                </div>
              )}

              {file.kind === 'pdf' && (
                <iframe
                  src={file.rawUrl}
                  title={file.name}
                  className="h-full min-h-[68dvh] w-full rounded-[8px] border border-[var(--border-hairline)] bg-white"
                />
              )}

              {file.kind === 'binary' && (
                <div className="mx-auto mt-12 max-w-[440px] rounded-[12px] border border-[var(--border-hairline)] bg-[var(--bg-elevated)] p-6 text-center">
                  <FileText className="mx-auto h-8 w-8 text-[var(--text-muted)]" strokeWidth={1.5} />
                  <h3 className="mt-3 text-[15px] font-semibold text-[var(--text-primary)]">{file.name}</h3>
                  <p className="mt-1 text-[12.5px] text-[var(--text-secondary)]">
                    Binary file ({formatBytes(file.sizeBytes)}) cannot be previewed directly
                    in the browser.
                  </p>
                  <a
                    href={file.downloadUrl}
                    download={file.name}
                    className="mt-4 inline-flex items-center gap-1.5 rounded-[8px] bg-[#4285F4] px-4 py-2 text-[13px] font-medium text-white transition-colors hover:bg-[#5390F5]"
                  >
                    <Download className="h-4 w-4" strokeWidth={1.7} />
                    <span>Download File</span>
                  </a>
                </div>
              )}
            </>
          )}
        </div>
      </motion.div>
    </div>
  );

  return typeof document !== 'undefined' ? createPortal(content, document.body) : content;
}
