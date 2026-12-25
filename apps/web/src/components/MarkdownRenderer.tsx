import { createContext, memo, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import ReactMarkdown, { type Components } from 'react-markdown';
import remarkGfm from 'remark-gfm';
import {
  Check,
  Code2,
  Copy,
  Download,
  ExternalLink,
  Eye,
  FileText,
  Film,
  Globe,
  Music,
  PlaySquare,
} from 'lucide-react';
import { highlightCode } from '../lib/shiki';
import { useTheme } from '../lib/theme';
import { ImageLightbox } from './ImageLightbox';

const FILE_EXT_REGEX =
  /\.(md|markdown|mdx|txt|log|json|jsonc|csv|tsv|yml|yaml|toml|xml|html|htm|css|scss|js|jsx|ts|tsx|mjs|cjs|py|go|rs|java|c|cpp|h|php|rb|sh|bash|ps1|sql|pdf|png|jpg|jpeg|webp|gif|svg|avif|bmp|mp4|webm|mov|m4v|ogv|mp3|wav|ogg|m4a|aac|flac|opus|diff|ini)$/i;

const VIDEO_EXT_REGEX = /\.(mp4|webm|mov|m4v|ogv)(\?.*)?$/i;
const AUDIO_EXT_REGEX = /\.(mp3|wav|ogg|m4a|aac|flac|opus)(\?.*)?$/i;

export function formatUrlChipLabel(href: string, rawLabel?: string): string {
  const trimmedLabel = (rawLabel ?? '').trim();
  const normalizedHref = href.trim().replace(/\/+$/, '');
  const normalizedLabel = trimmedLabel.replace(/\/+$/, '');
  const labelIsRawUrl =
    !trimmedLabel ||
    normalizedLabel === normalizedHref ||
    /^https?:\/\//i.test(trimmedLabel) ||
    /^www\./i.test(trimmedLabel);

  if (!labelIsRawUrl) {
    return trimmedLabel;
  }

  try {
    const parsed = new URL(href);
    const host = parsed.hostname.replace(/^www\./i, '');
    const port = parsed.port ? `:${parsed.port}` : '';
    const path = parsed.pathname === '/' ? '' : parsed.pathname.replace(/\/+$/, '');
    const suffix = `${path}${parsed.search}${parsed.hash}`;
    return `${host}${port}${suffix}` || href;
  } catch {
    return trimmedLabel || href;
  }
}

interface RichEmbedSpec {
  provider: string;
  embedUrl: string;
  aspectClass: string;
}

export function resolveRichEmbedUrl(rawHref: string | undefined): RichEmbedSpec | null {
  if (!rawHref) return null;
  let parsed: URL;
  try {
    parsed = new URL(rawHref);
  } catch {
    return null;
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return null;
  const host = parsed.hostname.replace(/^www\./, '').toLowerCase();

  // YouTube (watch, youtu.be, shorts, embed)
  if (host === 'youtube.com' || host === 'm.youtube.com' || host === 'youtu.be') {
    let videoId: string | null = null;
    if (host === 'youtu.be') {
      videoId = parsed.pathname.split('/').filter(Boolean)[0] ?? null;
    } else if (parsed.pathname === '/watch') {
      videoId = parsed.searchParams.get('v');
    } else if (parsed.pathname.startsWith('/shorts/') || parsed.pathname.startsWith('/embed/')) {
      videoId = parsed.pathname.split('/').filter(Boolean)[1] ?? null;
    }
    if (videoId && /^[A-Za-z0-9_-]{6,20}$/.test(videoId)) {
      return {
        provider: 'YouTube',
        embedUrl: `https://www.youtube-nocookie.com/embed/${videoId}`,
        aspectClass: 'aspect-video',
      };
    }
  }

  // Vimeo
  if (host === 'vimeo.com') {
    const id = parsed.pathname.split('/').filter(Boolean)[0];
    if (id && /^\d+$/.test(id)) {
      return {
        provider: 'Vimeo',
        embedUrl: `https://player.vimeo.com/video/${id}`,
        aspectClass: 'aspect-video',
      };
    }
  }

  // Loom
  if (host === 'loom.com' && parsed.pathname.startsWith('/share/')) {
    const id = parsed.pathname.split('/').filter(Boolean)[1];
    if (id && /^[A-Za-z0-9]+$/.test(id)) {
      return {
        provider: 'Loom',
        embedUrl: `https://www.loom.com/embed/${id}`,
        aspectClass: 'aspect-video',
      };
    }
  }

  // Figma
  if (
    host === 'figma.com' &&
    /^\/(file|design|proto|board|deck)\//.test(parsed.pathname)
  ) {
    return {
      provider: 'Figma',
      embedUrl: `https://www.figma.com/embed?embed_host=takt&url=${encodeURIComponent(rawHref)}`,
      aspectClass: 'h-[380px]',
    };
  }

  // Spotify
  if (host === 'open.spotify.com' && /^\/(track|album|playlist|episode)\//.test(parsed.pathname)) {
    return {
      provider: 'Spotify',
      embedUrl: `https://open.spotify.com/embed${parsed.pathname}`,
      aspectClass: 'h-[152px]',
    };
  }

  return null;
}

function buildWorkspaceRawUrl(botId: string, fileRef: string, download = false): string {
  return `/api/bots/${encodeURIComponent(botId)}/files/raw?path=${encodeURIComponent(fileRef)}${
    download ? '&download=1' : ''
  }`;
}

function EmbedCard({
  spec,
  href,
  label,
}: {
  spec: RichEmbedSpec;
  href: string;
  label: string;
}) {
  const [expanded, setExpanded] = useState(true);
  return (
    <span className="my-2.5 block overflow-hidden rounded-[12px] border border-[var(--border-hairline)] bg-[var(--bg-panel)]">
      <span className="flex items-center justify-between gap-2 border-b border-[var(--border-hairline)] bg-[var(--bg-elevated)] px-3 py-1.5">
        <span className="flex min-w-0 items-center gap-1.5 text-[11.5px] text-[var(--text-secondary)]">
          <PlaySquare className="h-3.5 w-3.5 shrink-0 text-[var(--accent-primary)]" strokeWidth={1.6} />
          <span className="font-medium text-[var(--text-primary)]">{spec.provider}</span>
          {label && label !== href && (
            <span className="truncate text-[var(--text-muted)]">· {label}</span>
          )}
        </span>
        <span className="flex shrink-0 items-center gap-1.5">
          <button
            type="button"
            onClick={() => setExpanded((v) => !v)}
            className="rounded px-1.5 py-0.5 font-mono-tabular text-[10.5px] text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
          >
            {expanded ? 'Hide' : 'Show'}
          </button>
          <a
            href={href}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 font-mono-tabular text-[10.5px] text-[var(--accent-primary)] transition-colors hover:bg-[var(--bg-hover)]"
          >
            <span>Open</span>
            <ExternalLink className="h-3 w-3" strokeWidth={1.6} />
          </a>
        </span>
      </span>
      {expanded && (
        <iframe
          src={spec.embedUrl}
          title={`${spec.provider} embed`}
          allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture"
          allowFullScreen
          referrerPolicy="strict-origin-when-cross-origin"
          sandbox="allow-scripts allow-same-origin allow-popups allow-presentation"
          className={`block w-full border-0 bg-black ${spec.aspectClass}`}
        />
      )}
    </span>
  );
}

function extractTextFromChildren(node: React.ReactNode): string {
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (Array.isArray(node)) return node.map(extractTextFromChildren).join('');
  if (node && typeof node === 'object' && 'props' in node) {
    const props = (node as { props?: { children?: React.ReactNode } }).props;
    return extractTextFromChildren(props?.children);
  }
  return '';
}

function safeUrlTransform(url: string): string {
  const trimmed = url.trim();
  const lower = trimmed.toLowerCase();
  if (
    lower.startsWith('javascript:') ||
    lower.startsWith('vbscript:') ||
    lower.startsWith('data:text/html')
  ) {
    return '';
  }
  // Preserve file:// and relative workspace paths so our custom <a> handler can open FileViewerModal
  return trimmed;
}

function resolveWorkspaceLinkRef(href: string | undefined, label: string): string | null {
  const rawHref = (href ?? '').trim();
  const cleanLabel = label.trim();

  // 1. Explicit file:// URI
  if (rawHref.toLowerCase().startsWith('file://')) {
    return rawHref;
  }

  // 2. Empty href or same-origin root (e.g. broken [report.md](http://localhost:5173/))
  if (cleanLabel && FILE_EXT_REGEX.test(cleanLabel)) {
    if (!rawHref || rawHref === '#' || rawHref === '/') {
      return cleanLabel;
    }
    try {
      const parsed = new URL(rawHref);
      const isLocalOrigin =
        parsed.hostname === 'localhost' ||
        parsed.hostname === '127.0.0.1' ||
        (typeof window !== 'undefined' && parsed.origin === window.location.origin);
      if (isLocalOrigin && (parsed.pathname === '/' || parsed.pathname === '')) {
        return cleanLabel;
      }
    } catch {
      // Not an absolute URL -> handled as relative path below
    }
  }

  // 3. Relative path (not http/https/mailto/tel/#anchor)
  if (
    rawHref &&
    !/^(https?:|mailto:|tel:|#)/i.test(rawHref)
  ) {
    return rawHref;
  }

  return null;
}

function isRenderableHtmlBlock(language: string | undefined, code: string): boolean {
  const lang = (language ?? '').toLowerCase();
  if (lang !== 'html' && lang !== 'htm' && lang !== 'svg') return false;
  const trimmed = code.trim();
  return trimmed.includes('<') && trimmed.includes('>');
}

function wrapHtmlForPreview(language: string | undefined, code: string): string {
  const lang = (language ?? '').toLowerCase();
  if (lang === 'svg' && !/<!doctype|<html/i.test(code)) {
    return `<!doctype html><html><head><meta charset="utf-8"/><style>html,body{margin:0;height:100%;display:flex;align-items:center;justify-content:center;background:#0d0d0d;}svg{max-width:100%;max-height:100%;}</style></head><body>${code}</body></html>`;
  }
  return code;
}

function CodeBlock({
  language,
  code,
  defaultCodeOnly = false,
}: {
  language?: string;
  code: string;
  defaultCodeOnly?: boolean;
}) {
  const { resolved: resolvedTheme } = useTheme();
  const canPreviewHtml = !defaultCodeOnly && isRenderableHtmlBlock(language, code);
  const [mode, setMode] = useState<'preview' | 'code'>(canPreviewHtml ? 'preview' : 'code');
  const [html, setHtml] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    if (mode !== 'code') return;
    let active = true;
    void highlightCode(code, language, resolvedTheme).then((rendered) => {
      if (active && rendered) setHtml(rendered);
    });
    return () => {
      active = false;
    };
  }, [code, language, mode, resolvedTheme]);

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(code);
      setCopied(true);
      setTimeout(() => setCopied(false), 1600);
    } catch {
      // ignore clipboard errors
    }
  };

  const handleOpenInTab = () => {
    const doc = wrapHtmlForPreview(language, code);
    const blob = new Blob([doc], { type: 'text/html;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    window.open(url, '_blank', 'noopener,noreferrer');
    window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
  };

  return (
      <div className="my-3 w-full min-w-0 max-w-full overflow-hidden rounded-[14px] border border-[var(--border-hairline)] bg-[var(--bg-code)]">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border-hairline)] bg-[var(--bg-code-header)] px-3 py-1.5">
        <div className="flex items-center gap-2">
          <span className="font-mono-tabular text-[11px] uppercase tracking-[0.04em] text-[var(--text-secondary)]">
            {language || 'text'}
          </span>
          {canPreviewHtml && (
            <div className="flex items-center rounded-[5px] border border-[var(--border-hairline)] bg-[var(--bg-panel)] p-0.5 font-mono-tabular text-[10.5px]">
              <button
                type="button"
                onClick={() => setMode('preview')}
                className={`inline-flex items-center gap-1 rounded-[4px] px-1.5 py-0.5 transition-colors ${
                  mode === 'preview'
                    ? 'bg-[var(--bg-active)] text-[var(--text-primary)]'
                    : 'text-[var(--text-muted)] hover:text-[var(--text-primary)]'
                }`}
              >
                <Eye className="h-3 w-3" strokeWidth={1.6} />
                <span>Preview</span>
              </button>
              <button
                type="button"
                onClick={() => setMode('code')}
                className={`inline-flex items-center gap-1 rounded-[4px] px-1.5 py-0.5 transition-colors ${
                  mode === 'code'
                    ? 'bg-[var(--bg-active)] text-[var(--text-primary)]'
                    : 'text-[var(--text-muted)] hover:text-[var(--text-primary)]'
                }`}
              >
                <Code2 className="h-3 w-3" strokeWidth={1.6} />
                <span>Code</span>
              </button>
            </div>
          )}
        </div>

        <div className="flex items-center gap-1">
          {canPreviewHtml && (
            <button
              type="button"
              onClick={handleOpenInTab}
              title="Open preview in new tab"
              className="flex items-center gap-1 rounded px-1.5 py-0.5 font-mono-tabular text-[11px] text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
            >
              <ExternalLink className="h-3 w-3" strokeWidth={1.5} />
              <span>Open</span>
            </button>
          )}
          <button
            type="button"
            onClick={handleCopy}
            className="flex items-center gap-1.5 rounded px-1.5 py-0.5 font-mono-tabular text-[11px] text-[var(--accent-primary)] transition-colors hover:bg-[var(--bg-hover)]"
          >
            {copied ? (
              <Check className="h-3 w-3 text-[var(--accent-success)]" strokeWidth={1.8} />
            ) : (
              <Copy className="h-3 w-3" strokeWidth={1.5} />
            )}
            <span>{copied ? 'Copied' : 'Copy'}</span>
          </button>
        </div>
      </div>

      {mode === 'preview' && canPreviewHtml ? (
        <iframe
          srcDoc={wrapHtmlForPreview(language, code)}
          title={`${language || 'html'} preview`}
          sandbox="allow-scripts allow-forms allow-popups allow-modals"
          className="h-[440px] w-full resize-y border-0 bg-white"
        />
      ) : html ? (
        <div className="takt-shiki max-w-full overflow-x-auto" dangerouslySetInnerHTML={{ __html: html }} />
      ) : (
          <pre className="m-0 max-w-full overflow-x-auto bg-[var(--bg-code)] px-4 py-4 font-mono-tabular text-[12.5px] leading-[1.55] text-[var(--text-primary)]">
          <code>{code}</code>
        </pre>
      )}
    </div>
  );
}

interface MarkdownRenderContextValue {
  botId: string;
  defaultCodeOnly: boolean;
  hasOpenFile: boolean;
  openFile: (fileRef: string, label?: string) => void;
  openLightbox: (img: { src: string; alt?: string; downloadUrl?: string }) => void;
}

const MarkdownRenderContext = createContext<MarkdownRenderContextValue>({
  botId: '_any',
  defaultCodeOnly: false,
  hasOpenFile: false,
  openFile: () => {},
  openLightbox: () => {},
});

const REMARK_PLUGINS = [remarkGfm];

const MarkdownPre: Components['pre'] = ({ children }) => <>{children}</>;

const MarkdownTable: Components['table'] = ({ children }) => (
  <div className="my-3 w-full max-w-full overflow-x-auto">
    <table>{children}</table>
  </div>
);

const MarkdownImage: Components['img'] = ({ src, alt }) => {
  const { botId, openLightbox } = useContext(MarkdownRenderContext);
  const rawSrc = (src ?? '').trim();
  if (!rawSrc) return null;
  const isRemoteOrData = /^(https?:|data:image\/|\/api\/)/i.test(rawSrc);
  const resolvedSrc = isRemoteOrData ? rawSrc : buildWorkspaceRawUrl(botId, rawSrc, false);
  const downloadUrl = isRemoteOrData ? rawSrc : buildWorkspaceRawUrl(botId, rawSrc, true);

  return (
    <span className="my-2.5 inline-block max-w-full">
      <button
        type="button"
        onClick={() => openLightbox({ src: resolvedSrc, alt: alt || rawSrc, downloadUrl })}
        title="Click to enlarge image"
        className="group relative block overflow-hidden rounded-[12px] border border-[rgba(255,255,255,0.1)] bg-[#0D0D0D] text-left transition-colors hover:border-[rgba(255,255,255,0.25)]"
      >
        <img
          src={resolvedSrc}
          alt={alt || 'Embedded image'}
          loading="lazy"
          className="block max-h-[420px] max-w-full object-contain"
        />
      </button>
      {alt && (
        <span className="mt-1 block text-[11.5px] text-[#8A8A8A]">{alt}</span>
      )}
    </span>
  );
};

const MarkdownCode: Components['code'] = ({ className, children }) => {
  const { defaultCodeOnly } = useContext(MarkdownRenderContext);
  const match = /language-([\w-]+)/.exec(className || '');
  const text = String(children).replace(/\n$/, '');
  const isBlock = Boolean(match) || text.includes('\n');
  if (!isBlock) {
    return <code className="inline-code">{children}</code>;
  }
  return <CodeBlock language={match?.[1]} code={text} defaultCodeOnly={defaultCodeOnly} />;
};

const MarkdownLink: Components['a'] = ({ href, children }) => {
  const { botId, hasOpenFile, openFile } = useContext(MarkdownRenderContext);
  const label = extractTextFromChildren(children);
  const fileRef = hasOpenFile ? resolveWorkspaceLinkRef(href, label) : null;

  // Workspace video / audio inline player
  if (fileRef) {
    if (VIDEO_EXT_REGEX.test(fileRef)) {
      const rawUrl = buildWorkspaceRawUrl(botId, fileRef, false);
      const dlUrl = buildWorkspaceRawUrl(botId, fileRef, true);
      return (
        <span className="my-2.5 block overflow-hidden rounded-[12px] border border-[rgba(255,255,255,0.1)] bg-[#0E0E0E]">
          <span className="flex items-center justify-between gap-2 border-b border-[rgba(255,255,255,0.07)] bg-[#141414] px-3 py-1.5 text-[11.5px] text-[#D4D4D4]">
            <span className="flex min-w-0 items-center gap-1.5">
              <Film className="h-3.5 w-3.5 shrink-0 text-[#7CC8FF]" strokeWidth={1.6} />
              <span className="truncate font-mono-tabular">{label || fileRef}</span>
            </span>
            <a
              href={dlUrl}
              download
              className="inline-flex shrink-0 items-center gap-1 rounded px-1.5 py-0.5 text-[11px] text-[#8AC4FF] hover:bg-[#222222]"
            >
              <Download className="h-3 w-3" strokeWidth={1.6} />
              <span>Download</span>
            </a>
          </span>
          <video
            src={rawUrl}
            controls
            playsInline
            preload="metadata"
            className="block max-h-[420px] w-full bg-black"
          />
        </span>
      );
    }

    if (AUDIO_EXT_REGEX.test(fileRef)) {
      const rawUrl = buildWorkspaceRawUrl(botId, fileRef, false);
      const dlUrl = buildWorkspaceRawUrl(botId, fileRef, true);
      return (
        <span className="my-2 block rounded-[12px] border border-[rgba(255,255,255,0.1)] bg-[#111111] p-2.5">
          <span className="mb-1.5 flex items-center justify-between gap-2 text-[11.5px] text-[#D4D4D4]">
            <span className="flex min-w-0 items-center gap-1.5">
              <Music className="h-3.5 w-3.5 shrink-0 text-[#8BE0A4]" strokeWidth={1.6} />
              <span className="truncate font-mono-tabular">{label || fileRef}</span>
            </span>
            <a
              href={dlUrl}
              download
              className="inline-flex shrink-0 items-center gap-1 rounded px-1.5 py-0.5 text-[11px] text-[#8AC4FF] hover:bg-[#222222]"
            >
              <Download className="h-3 w-3" strokeWidth={1.6} />
            </a>
          </span>
          <audio src={rawUrl} controls preload="metadata" className="block w-full" />
        </span>
      );
    }

    if (hasOpenFile) {
      return (
        <button
          type="button"
          onClick={() => openFile(fileRef, label || fileRef)}
          title={`Open "${label || fileRef}" in Document Viewer`}
          className="mx-0.5 inline-flex max-w-full items-center gap-1.5 overflow-hidden rounded-[7px] border border-[rgba(66,133,244,0.35)] bg-[rgba(66,133,244,0.12)] px-2 py-0.5 align-baseline font-mono-tabular text-[12.5px] font-medium text-[#8AC4FF] no-underline transition-colors hover:border-[rgba(66,133,244,0.65)] hover:bg-[rgba(66,133,244,0.22)] hover:text-white"
        >
          <FileText className="h-3.5 w-3.5 shrink-0" strokeWidth={1.7} />
          <span className="min-w-0 max-w-full truncate">{children}</span>
        </button>
      );
    }
  }

  // Direct remote video / audio URLs
  if (href && /^https?:\/\//i.test(href) && VIDEO_EXT_REGEX.test(href)) {
    return (
      <span className="my-2.5 block overflow-hidden rounded-[12px] border border-[rgba(255,255,255,0.1)] bg-black">
        <video
          src={href}
          controls
          playsInline
          preload="metadata"
          className="block max-h-[420px] w-full bg-black"
        />
      </span>
    );
  }

  if (href && /^https?:\/\//i.test(href) && AUDIO_EXT_REGEX.test(href)) {
    return (
      <span className="my-2 block rounded-[12px] border border-[rgba(255,255,255,0.1)] bg-[#111111] p-2.5">
        <audio src={href} controls preload="metadata" className="block w-full" />
      </span>
    );
  }

  // Rich third-party embeds (YouTube, Vimeo, Loom, Figma, Spotify)
  const embedSpec = resolveRichEmbedUrl(href);
  if (embedSpec && href) {
    return <EmbedCard spec={embedSpec} href={href} label={label} />;
  }

  if (href && /^https?:\/\//i.test(href)) {
    const trimmedLabel = label.trim();
    const normalizedHref = href.trim().replace(/\/+$/, '');
    const normalizedLabel = trimmedLabel.replace(/\/+$/, '');
    const useCompactUrlLabel =
      !trimmedLabel ||
      normalizedLabel === normalizedHref ||
      /^https?:\/\//i.test(trimmedLabel) ||
      /^www\./i.test(trimmedLabel);

    return (
      <a
        href={href}
        target="_blank"
        rel="noopener noreferrer"
        title={href}
        className="takt-url-chip mx-0.5 inline-flex max-w-[min(100%,300px)] items-center gap-1.5 overflow-hidden whitespace-nowrap rounded-full border border-[var(--border-strong)] bg-[var(--bg-elevated)] px-2.5 py-0.5 align-middle text-[13px] font-medium leading-[1.35] text-[var(--accent-primary)] no-underline transition-colors hover:border-[var(--accent-primary-border)] hover:bg-[var(--accent-primary-soft)]"
      >
        <Globe className="h-3.5 w-3.5 shrink-0 opacity-75" strokeWidth={1.7} />
        <span className="min-w-0 flex-1 truncate">
          {useCompactUrlLabel ? formatUrlChipLabel(href, label) : children}
        </span>
        <ExternalLink className="h-3 w-3 shrink-0 opacity-65" strokeWidth={1.7} />
      </a>
    );
  }

  return (
    <a
      href={href}
      target="_blank"
      rel="noopener noreferrer"
      title={href}
      className="takt-url-chip mx-0.5 inline-flex max-w-[min(100%,300px)] items-center gap-1 overflow-hidden whitespace-nowrap rounded-full border border-[var(--border-hairline)] bg-[var(--bg-elevated)] px-2.5 py-0.5 align-middle text-[13px] font-medium leading-[1.35] text-[var(--accent-primary)] no-underline transition-colors hover:border-[var(--accent-primary-border)] hover:bg-[var(--accent-primary-soft)]"
    >
      <span className="min-w-0 flex-1 truncate">{children}</span>
      <ExternalLink className="h-3 w-3 shrink-0 opacity-65" strokeWidth={1.6} />
    </a>
  );
};

const MARKDOWN_COMPONENTS: Components = {
  pre: MarkdownPre,
  table: MarkdownTable,
  img: MarkdownImage,
  code: MarkdownCode,
  a: MarkdownLink,
};

export const MarkdownRenderer = memo(function MarkdownRenderer({
  content,
  botId = '_any',
  onOpenFile,
  defaultCodeOnly = false,
}: {
  content: string;
  botId?: string;
  onOpenFile?: (fileRef: string, label?: string) => void;
  defaultCodeOnly?: boolean;
}) {
  const [lightbox, setLightbox] = useState<{ src: string; alt?: string; downloadUrl?: string } | null>(
    null
  );

  const onOpenFileRef = useRef(onOpenFile);
  onOpenFileRef.current = onOpenFile;

  const openFile = useCallback((fileRef: string, label?: string) => {
    onOpenFileRef.current?.(fileRef, label);
  }, []);

  const openLightbox = useCallback(
    (img: { src: string; alt?: string; downloadUrl?: string }) => {
      setLightbox(img);
    },
    []
  );

  const hasOpenFile = Boolean(onOpenFile);
  const contextValue = useMemo<MarkdownRenderContextValue>(
    () => ({
      botId,
      defaultCodeOnly,
      hasOpenFile,
      openFile,
      openLightbox,
    }),
    [botId, defaultCodeOnly, hasOpenFile, openFile, openLightbox]
  );

  const normalizedContent = useMemo(
    () =>
      content.replace(
        /<plugin-card\s+[^>]*catalog-id=["']([^"']+)["'][^>]*>\s*<\/plugin-card>/gi,
        (_m, id: string) =>
          `\n> 🔌 **Plugin \`${id}\`** - open **Extensions Studio** in the sidebar to install or connect your account.\n`
      ),
    [content]
  );

  return (
    <div className="takt-prose">
      <MarkdownRenderContext.Provider value={contextValue}>
        <ReactMarkdown
          remarkPlugins={REMARK_PLUGINS}
          urlTransform={safeUrlTransform}
          components={MARKDOWN_COMPONENTS}
        >
          {normalizedContent}
        </ReactMarkdown>
      </MarkdownRenderContext.Provider>

      {lightbox && (
        <ImageLightbox
          src={lightbox.src}
          alt={lightbox.alt}
          downloadUrl={lightbox.downloadUrl}
          onClose={() => setLightbox(null)}
        />
      )}
    </div>
  );
});
