import { memo, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import {
  AlertTriangle,
  BookmarkPlus,
  BookOpen,
  Check,
  ChevronDown,
  ChevronRight,
  Copy,
  CornerDownRight,
  Download,
  ExternalLink,
  File as FileIcon,
  FileText,
  Gauge,
  Globe,
  Music,
  Pin,
  Play,
  Plug,
  Reply,
  RotateCcw,
  Square,
} from 'lucide-react';
import type {
  Bot,
  MemoryMutationReceipt,
  Message,
  MessageAttachment,
  MessageDelegation,
  ToolTraceItem,
} from '@takt/shared';
import { delegationBadgeParts } from '@takt/shared';
import { formatClock, formatDuration, formatTokens } from '../lib/format';
import { describeMessageLiveActivity } from '../lib/live-activity';
import { unsegmentedTextPlacement } from '../lib/message-groups';
import { BotAvatar } from './BotAvatar';
import { ExecutionTrace } from './ExecutionTrace';
import { LiveActivityIndicator } from './LiveActivityIndicator';
import { ImageLightbox } from './ImageLightbox';
import { formatUrlChipLabel, MarkdownRenderer, resolveRichEmbedUrl } from './MarkdownRenderer';

function formatAttachmentBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  const kb = bytes / 1024;
  if (kb < 1024) return `${kb < 10 ? kb.toFixed(1) : Math.round(kb)} KB`;
  return `${(kb / 1024).toFixed(1)} MB`;
}

async function copyTextToClipboard(text: string): Promise<boolean> {
  if (navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      // Fall through to execCommand fallback on insecure origins or restricted contexts.
    }
  }
  try {
    const textarea = document.createElement('textarea');
    textarea.value = text;
    textarea.setAttribute('readonly', '');
    textarea.style.position = 'fixed';
    textarea.style.opacity = '0';
    textarea.style.pointerEvents = 'none';
    document.body.appendChild(textarea);
    textarea.select();
    const ok = document.execCommand('copy');
    document.body.removeChild(textarea);
    return ok;
  } catch {
    return false;
  }
}

const PLAIN_URL_REGEX = /https?:\/\/[^\s<>()]+/g;

function renderTextWithUrlChips(text: string, onPrimaryBubble: boolean): ReactNode {
  const nodes: ReactNode[] = [];
  let lastIndex = 0;
  let matchIndex = 0;

  for (const match of text.matchAll(PLAIN_URL_REGEX)) {
    const raw = match[0];
    const start = match.index ?? 0;
    if (start > lastIndex) {
      nodes.push(text.slice(lastIndex, start));
    }

    const trailingMatch = raw.match(/[.,!?;:'"\]}]+$/);
    const trailing = trailingMatch ? trailingMatch[0] : '';
    const cleanedUrl = trailing ? raw.slice(0, -trailing.length) : raw;

    if (cleanedUrl && /^https?:\/\/.+/i.test(cleanedUrl)) {
      nodes.push(
        <a
          key={`url-${matchIndex++}-${start}`}
          href={cleanedUrl}
          target="_blank"
          rel="noopener noreferrer"
          title={cleanedUrl}
          className={`mx-0.5 inline-flex max-w-[min(100%,300px)] items-center gap-1.5 overflow-hidden whitespace-nowrap break-normal [overflow-wrap:normal] rounded-full border px-2.5 py-0.5 align-middle text-[13px] font-medium leading-[1.35] no-underline transition-colors ${
            onPrimaryBubble
              ? 'border-white/25 bg-white/15 text-white hover:bg-white/25'
              : 'border-[var(--border-strong)] bg-[var(--bg-elevated)] text-[var(--accent-primary)] hover:border-[var(--accent-primary-border)] hover:bg-[var(--accent-primary-soft)]'
          }`}
        >
          <Globe className="h-3.5 w-3.5 shrink-0 opacity-80" strokeWidth={1.7} />
          <span className="min-w-0 flex-1 truncate">{formatUrlChipLabel(cleanedUrl)}</span>
          <ExternalLink className="h-3 w-3 shrink-0 opacity-70" strokeWidth={1.7} />
        </a>
      );
      if (trailing) {
        nodes.push(trailing);
      }
    } else {
      nodes.push(raw);
    }

    lastIndex = start + raw.length;
  }

  if (lastIndex === 0) return text;
  if (lastIndex < text.length) {
    nodes.push(text.slice(lastIndex));
  }
  return nodes;
}

function extractFirstEmbedUrl(text: string): { url: string; spec: NonNullable<ReturnType<typeof resolveRichEmbedUrl>> } | null {
  const matches = text.match(/https?:\/\/[^\s<>()]+/g);
  if (!matches) return null;
  for (const raw of matches) {
    const cleaned = raw.replace(/[.,!?;:]+$/, '');
    const spec = resolveRichEmbedUrl(cleaned);
    if (spec) return { url: cleaned, spec };
  }
  return null;
}

function AttachmentGallery({
  attachments,
  alignRight,
  onOpenImage,
}: {
  attachments: MessageAttachment[];
  alignRight?: boolean;
  onOpenImage: (att: MessageAttachment) => void;
}) {
  if (attachments.length === 0) return null;
  const images = attachments.filter((a) => a.kind === 'image');
  const others = attachments.filter((a) => a.kind !== 'image');

  return (
    <div className={`flex w-full min-w-0 max-w-full flex-col gap-2 ${alignRight ? 'items-end' : 'items-start'}`}>
      {images.length > 0 && (
        <div
          className={`grid gap-1.5 ${
            images.length === 1 ? 'grid-cols-1' : 'grid-cols-2'
          } max-w-[440px]`}
        >
          {images.map((img) => (
            <button
              key={img.id}
              type="button"
              onClick={() => onOpenImage(img)}
              title={`${img.name} - click to enlarge`}
              className="group relative overflow-hidden rounded-[14px] border border-[var(--border-hairline)] bg-[var(--bg-elevated)] transition-colors hover:border-[var(--border-strong)]"
            >
              <img
                src={img.url}
                alt={img.name}
                loading="lazy"
                className={`block w-full object-cover ${
                  images.length === 1 ? 'max-h-[320px] min-h-[120px]' : 'h-[160px]'
                }`}
              />
            </button>
          ))}
        </div>
      )}

      {others.map((att) => {
        if (att.kind === 'video') {
          return (
            <div
              key={att.id}
              className="w-full max-w-[460px] overflow-hidden rounded-[14px] border border-[var(--border-hairline)] bg-[var(--bg-panel)]"
            >
              <video
                src={att.url}
                controls
                playsInline
                preload="metadata"
                className="block max-h-[320px] w-full bg-black"
              />
              <div className="flex items-center justify-between gap-2 px-3 py-1.5 text-[11.5px] text-[var(--text-secondary)]">
                <span className="truncate font-mono-tabular">{att.name}</span>
                <a
                  href={`${att.url}?download=1`}
                  download={att.name}
                  className="inline-flex shrink-0 items-center gap-1 text-[var(--accent-primary)] hover:underline"
                >
                  <Download className="h-3 w-3" strokeWidth={1.6} />
                  <span>{formatAttachmentBytes(att.sizeBytes)}</span>
                </a>
              </div>
            </div>
          );
        }

        if (att.kind === 'audio') {
          return (
            <div
              key={att.id}
              className="w-full max-w-[360px] rounded-[14px] border border-[var(--border-hairline)] bg-[var(--bg-panel)] p-2.5"
            >
              <div className="mb-1.5 flex items-center justify-between gap-2 text-[11.5px] text-[var(--text-primary)]">
                <span className="flex min-w-0 items-center gap-1.5">
                  <Music className="h-3.5 w-3.5 shrink-0 text-[var(--accent-success)]" strokeWidth={1.6} />
                  <span className="truncate font-mono-tabular">{att.name}</span>
                </span>
                <span className="shrink-0 font-mono-tabular text-[10.5px] text-[var(--text-muted)]">
                  {formatAttachmentBytes(att.sizeBytes)}
                </span>
              </div>
              <audio src={att.url} controls preload="metadata" className="block w-full" />
            </div>
          );
        }

        return (
          <div
            key={att.id}
            className="flex w-full min-w-0 max-w-full items-center gap-2.5 overflow-hidden rounded-[14px] border border-[var(--border-hairline)] bg-[var(--bg-panel)] px-3 py-2 sm:max-w-[360px]"
          >
            <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-[9px] bg-[var(--bg-elevated)] text-[var(--accent-primary)]">
              {att.kind === 'pdf' ? (
                <FileText className="h-4 w-4 text-[var(--accent-danger)]" strokeWidth={1.7} />
              ) : (
                <FileIcon className="h-4 w-4" strokeWidth={1.7} />
              )}
            </span>
            <div className="min-w-0 flex-1">
              <div className="truncate text-[12.5px] font-medium text-[var(--text-primary)]">{att.name}</div>
              <div className="font-mono-tabular text-[10.5px] text-[var(--text-muted)]">
                {formatAttachmentBytes(att.sizeBytes)}
              </div>
            </div>
            <div className="flex shrink-0 items-center gap-1">
              <a
                href={att.url}
                target="_blank"
                rel="noopener noreferrer"
                title="Open file"
                className="flex h-7 w-7 items-center justify-center rounded-full text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
              >
                <ExternalLink className="h-3.5 w-3.5" strokeWidth={1.6} />
              </a>
              <a
                href={`${att.url}?download=1`}
                download={att.name}
                title="Download file"
                className="flex h-7 w-7 items-center justify-center rounded-full text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
              >
                <Download className="h-3.5 w-3.5" strokeWidth={1.6} />
              </a>
            </div>
          </div>
        );
      })}
    </div>
  );
}

const TASK_STATUS_LABEL: Record<NonNullable<MessageDelegation['taskStatus']>, string> = {
  queued: 'Queued',
  in_progress: 'In progress',
  completed: 'Completed',
  failed: 'Failed',
  canceled: 'Canceled',
};

const TASK_STATUS_DOT: Record<NonNullable<MessageDelegation['taskStatus']>, string> = {
  queued: 'bg-[#D4A359]',
  in_progress: 'bg-[#0099FF] animate-takt-pulse',
  completed: 'bg-[#5FA777]',
  failed: 'bg-[#D9534F]',
  canceled: 'bg-[#666666]',
};

function isCollapsibleTaskReceipt(delegation?: MessageDelegation | null): boolean {
  return Boolean(delegation && ['sent', 'task', 'report'].includes(delegation.kind));
}

function DelegationBadge({
  delegation,
  botsById,
  align,
  collapsible = false,
  expanded = false,
  onToggleExpand,
}: {
  delegation: MessageDelegation;
  botsById?: Map<string, Bot>;
  align: 'start' | 'end';
  collapsible?: boolean;
  expanded?: boolean;
  onToggleExpand?: () => void;
}) {
  const parts = delegationBadgeParts(delegation, (id) => {
    const named = botsById?.get(id);
    return named?.name || named?.handle || 'bot';
  });

  if (collapsible) {
    const peerBotId =
      delegation.kind === 'sent' ? delegation.targetBotId : delegation.sourceBotId;
    const peerBot = botsById?.get(peerBotId);
    const peerName = peerBot?.name || peerBot?.handle || 'bot';
    const verb =
      delegation.kind === 'sent'
        ? 'Messaged'
        : delegation.kind === 'task'
          ? 'Task from'
          : 'Report from';
    const statusLabel = delegation.taskStatus
      ? TASK_STATUS_LABEL[delegation.taskStatus]
      : null;
    const statusDot = delegation.taskStatus
      ? TASK_STATUS_DOT[delegation.taskStatus]
      : null;

    return (
      <div className={`flex flex-wrap items-center gap-1.5 ${expanded ? 'mb-1.5' : ''} ${align === 'end' ? 'justify-end' : 'justify-start'}`}>
        <button
          type="button"
          onClick={onToggleExpand}
          aria-expanded={expanded}
          title={expanded ? 'Hide message content' : 'Click to view message content'}
          className="inline-flex max-w-full items-center gap-1.5 rounded-full border border-[var(--border-hairline)] bg-[var(--bg-panel)] px-2.5 py-1 text-[12px] text-[var(--text-secondary)] transition-colors hover:border-[var(--border-strong)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
        >
          <span className="font-medium text-[var(--text-muted)]">{verb}</span>
          {peerBot && (
            <BotAvatar
              id={peerBot.id}
              name={peerBot.name}
              color={peerBot.color}
              isChief={peerBot.id === 'bot_chief'}
              size={16}
            />
          )}
          <span className="max-w-[180px] truncate font-semibold text-[var(--text-primary)]">{peerName}</span>
          {statusLabel && statusDot && (
            <span className="inline-flex items-center gap-1 font-mono-tabular text-[10.5px] text-[var(--text-muted)]">
              <span className={`h-1.5 w-1.5 shrink-0 rounded-full ${statusDot}`} />
              <span>{statusLabel}</span>
            </span>
          )}
          {expanded ? (
            <ChevronDown className="h-3.5 w-3.5 shrink-0 text-[var(--text-muted)]" strokeWidth={1.8} />
          ) : (
            <ChevronRight className="h-3.5 w-3.5 shrink-0 text-[var(--text-muted)]" strokeWidth={1.8} />
          )}
        </button>

        {delegation.taskRoomId && delegation.kind !== 'task' && (
          <a
            href={`/?room=${encodeURIComponent(delegation.taskRoomId)}`}
            title="Open personal task thread"
            className="inline-flex items-center gap-1 rounded-full border border-[var(--border-hairline)] bg-[var(--bg-panel)] px-2 py-1 font-mono-tabular text-[10.5px] text-[var(--text-secondary)] transition-colors hover:border-[var(--accent-primary-border)] hover:text-[var(--accent-primary)]"
          >
            <span>Open task</span>
            <ExternalLink className="h-2.5 w-2.5" strokeWidth={1.7} />
          </a>
        )}
      </div>
    );
  }

  return (
    <div className={`mb-1.5 flex ${align === 'end' ? 'justify-end' : 'justify-start'}`}>
      <span
        className="inline-flex max-w-full items-center gap-1 rounded-full border border-[var(--accent-primary-border)] bg-[var(--accent-primary-soft)] px-2.5 py-0.5 text-[11px] font-semibold tracking-tight text-[var(--accent-primary)]"
        title={`${parts.primary} (${parts.secondary})`}
      >
        <CornerDownRight className="h-3 w-3 shrink-0" strokeWidth={1.8} />
        <span>{parts.primary}</span>
        <span className="font-medium opacity-85">· {parts.secondary}</span>
        {delegation.taskStatus && (
          <span className="font-medium opacity-85">· {TASK_STATUS_LABEL[delegation.taskStatus]}</span>
        )}
        {delegation.taskRoomId && (
          <a href={`/?room=${encodeURIComponent(delegation.taskRoomId)}`} className="underline" title="Continue in personal chat">Open task</a>
        )}
      </span>
    </div>
  );
}

interface MessageBlockProps {
  message: Message;
  bot?: Bot;
  botsById?: Map<string, Bot>;
  triggeredByBot?: Bot;
  replyToMessage?: Message;
  replyToBot?: Bot;
  highlighted?: boolean;
  isGroupRoom?: boolean;
  userBubbleColor?: string;
  onSelectBot?: (botId: string) => void;
  onCancelRun?: (runId: string) => void;
  onQuickPrompt?: (prompt: string) => void;
  onOpenFile?: (botId: string, fileRef: string, label?: string) => void;
  onReply?: (message: Message) => void;
  onSaveToMemory?: (message: Message) => void;
  onOpenMemoryEntry?: (entryId: string) => void;
  onJumpToMessage?: (messageId: string) => void;
  onOpenUsage?: () => void;
  onOpenProviders?: () => void;
}

function MemoryMutationChips({
  mutations,
  onOpenEntry,
}: {
  mutations: MemoryMutationReceipt[];
  onOpenEntry?: (entryId: string) => void;
}) {
  if (!mutations || mutations.length === 0) return null;

  return (
    <div className="flex w-full min-w-0 max-w-full flex-wrap items-center gap-1.5 pt-0.5">
      {mutations.map((m) => {
        const scopeLabel =
          m.scope === 'global' ? 'Global Memory' : m.scope === 'room' ? 'Room Memory' : 'Bot Memory';
        const verb =
          m.action === 'created'
            ? 'Saved to'
            : m.action === 'updated'
              ? 'Updated'
              : 'Removed from';
        const isDeleted = m.action === 'deleted';

        if (isDeleted || !onOpenEntry) {
          return (
            <span
              key={`${m.entryId}-${m.action}`}
              className="inline-flex min-w-0 max-w-full items-center gap-1.5 overflow-hidden rounded-full border border-[var(--border-hairline)] bg-[var(--bg-panel)] px-2.5 py-1 text-[11.5px] text-[var(--text-secondary)]"
            >
              <BookOpen className="h-3 w-3 shrink-0 text-[var(--text-muted)]" strokeWidth={1.7} />
              <span className="min-w-0 truncate">
                {verb} {scopeLabel}: <strong className="font-medium text-[var(--text-primary)]">{m.title}</strong>
              </span>
            </span>
          );
        }

        return (
          <button
            key={`${m.entryId}-${m.action}`}
            type="button"
            onClick={() => onOpenEntry(m.entryId)}
            title="Click to inspect, edit, or delete in Memory & Knowledge Base"
            className="inline-flex min-w-0 max-w-full items-center gap-1.5 overflow-hidden rounded-full border border-[var(--accent-primary-border)] bg-[var(--accent-primary-soft)] px-2.5 py-1 text-[11.5px] text-[var(--accent-primary)] transition-opacity hover:opacity-85"
          >
            {m.pinned ? (
              <Pin className="h-3 w-3 shrink-0 fill-current" strokeWidth={1.7} />
            ) : (
              <BookOpen className="h-3 w-3 shrink-0" strokeWidth={1.7} />
            )}
            <span className="min-w-0 truncate">
              {verb} {scopeLabel}: <strong className="font-semibold">{m.title}</strong>
            </span>
          </button>
        );
      })}
    </div>
  );
}

type RenderGroup =
  | { id: string; kind: 'text'; contentMd: string }
  | { id: string; kind: 'tools'; traces: ToolTraceItem[] };

function buildRenderGroups(message: Message): RenderGroup[] {
  if (!message.segments || message.segments.length === 0) {
    const fallback: RenderGroup[] = [];
    if (message.traces.length > 0) {
      fallback.push({ id: 'tools-fallback', kind: 'tools', traces: message.traces });
    }
    if (message.contentMd.trim()) {
      fallback.push({ id: 'text-fallback', kind: 'text', contentMd: message.contentMd });
    }
    return fallback;
  }

  const traceById = new Map(message.traces.map((t) => [t.id, t]));
  const groups: RenderGroup[] = [];

  for (const seg of message.segments) {
    if (seg.kind === 'text') {
      if (!seg.contentMd.trim()) continue;
      groups.push({ id: seg.id, kind: 'text', contentMd: seg.contentMd });
    } else {
      const trace = traceById.get(seg.traceId);
      if (!trace) continue;
      const last = groups[groups.length - 1];
      if (last && last.kind === 'tools') {
        last.traces.push(trace);
      } else {
        groups.push({ id: `group-${seg.id}`, kind: 'tools', traces: [trace] });
      }
    }
  }

  return groups;
}

function flatText(value: string): string {
  return value.replace(/\s+/g, ' ').trim();
}

function withVisibleText(message: Message, groups: RenderGroup[]): RenderGroup[] {
  const content = message.contentMd.trim();
  const shown = flatText(
    groups
      .filter((group) => group.kind === 'text')
      .map((group) => group.contentMd)
      .join('\n\n')
  );
  const flatContent = flatText(content);
  if (!flatContent || (shown && (shown === flatContent || shown.includes(flatContent)))) return groups;

  if (!shown) {
    const placement = unsegmentedTextPlacement(
      false,
      groups.some((group) => group.kind === 'tools'),
      true,
      message.status === 'queued' || message.status === 'streaming'
    );
    if (placement === 'none') return groups;
    const text: RenderGroup = { id: 'text-from-content', kind: 'text', contentMd: content };
    return placement === 'before' ? [text, ...groups] : [...groups, text];
  }

  if (!flatContent.startsWith(shown)) return groups;
  const extra = flatContent.slice(shown.length).trim();
  if (!extra) return groups;
  return [...groups, { id: 'text-from-content', kind: 'text', contentMd: extra }];
}

function summarizeReplyText(md: string): string {
  const cleaned = md
    .replace(/```[\s\S]*?```/g, ' [code] ')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/[*_`>#]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!cleaned) return 'Message';
  return cleaned.length > 140 ? `${cleaned.slice(0, 140)}…` : cleaned;
}

function ReplyQuoteBanner({
  replyToMessage,
  replyToBot,
  alignRight,
  onJump,
}: {
  replyToMessage: Message;
  replyToBot?: Bot;
  alignRight?: boolean;
  onJump?: () => void;
}) {
  const senderLabel =
    replyToMessage.senderType === 'user' ? 'You' : replyToBot?.name ?? 'Bot';
  const accentColor =
    replyToMessage.senderType === 'user' ? '#4285F4' : replyToBot?.color ?? '#8B7EC8';

  return (
    <button
      type="button"
      onClick={onJump}
      title="Click to jump to replied message"
      className={`mb-1.5 flex max-w-[85%] items-start gap-2 rounded-[10px] border border-[var(--border-hairline)] bg-[var(--bg-panel)] px-2.5 py-1.5 text-left transition-colors hover:border-[var(--border-strong)] hover:bg-[var(--bg-hover)] sm:max-w-[70%] ${
        alignRight ? 'self-end' : 'self-start'
      }`}
      style={{ borderLeftWidth: '3px', borderLeftColor: accentColor }}
    >
      <Reply className="mt-0.5 h-3 w-3 shrink-0 text-[var(--text-muted)]" strokeWidth={1.7} />
      <div className="min-w-0">
        <div className="truncate text-[11px] font-semibold text-[var(--text-primary)]">{senderLabel}</div>
        <div className="truncate text-[11.5px] text-[var(--text-secondary)]">
          {summarizeReplyText(replyToMessage.contentMd)}
        </div>
      </div>
    </button>
  );
}

interface ParsedErrorCard {
  kind: 'quota' | 'auth' | 'context' | 'timeout' | 'generic';
  title: string;
  summary: string;
  details: string | null;
}

function parseErrorCard(rawMessage: string | null | undefined): ParsedErrorCard {
  const text = (rawMessage ?? '').trim() || 'Run failed without returning an error detail.';
  const detailIndex = text.indexOf('\nDetails:');
  const summary = detailIndex >= 0 ? text.slice(0, detailIndex).trim() : text;
  const details = detailIndex >= 0 ? text.slice(detailIndex + '\nDetails:'.length).trim() : null;

  if (
    /token\/quota limit|rate limit or token quota|output token limit|quota|rate[\s._-]*limit|insufficient_quota|429|402|credits?|billing|usage limit|available balance/i.test(
      text
    )
  ) {
    return { kind: 'quota', title: 'Token / Quota Limit', summary, details };
  }
  if (
    /authentication failed|token expired|invalid_api_key|unauthorized|401|403|connect .+ in takt|provider connections/i.test(
      text
    )
  ) {
    return { kind: 'auth', title: 'Provider Auth Required', summary, details };
  }
  if (/context window|context_length_exceeded|maximum context length/i.test(text)) {
    return { kind: 'context', title: 'Context Limit Exceeded', summary, details };
  }
  if (/timed out/i.test(text)) {
    return { kind: 'timeout', title: 'Run Timed Out', summary, details };
  }
  return { kind: 'generic', title: 'Run Failed', summary, details };
}

export const MessageBlock = memo(function MessageBlock({
  message,
  bot,
  botsById,
  triggeredByBot,
  replyToMessage,
  replyToBot,
  highlighted = false,
  isGroupRoom = false,
  userBubbleColor,
  onSelectBot,
  onCancelRun,
  onQuickPrompt,
  onOpenFile,
  onReply,
  onSaveToMemory,
  onOpenMemoryEntry,
  onJumpToMessage,
  onOpenUsage,
  onOpenProviders,
}: MessageBlockProps) {
  const [lightboxAtt, setLightboxAtt] = useState<MessageAttachment | null>(null);
  const [delegationExpanded, setDelegationExpanded] = useState(false);
  const [copied, setCopied] = useState(false);
  const copyTimerRef = useRef<number | null>(null);
  const isUser = message.senderType === 'user';
  const isLive = message.status === 'queued' || message.status === 'streaming';
  const [liveElapsedSec, setLiveElapsedSec] = useState<number>(() =>
    Math.max(0, Math.floor((Date.now() - Date.parse(message.createdAt)) / 1000))
  );
  const attachments = message.attachments ?? [];

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
    };
  }, []);

  const handleCopyMessage = useCallback(async () => {
    const text = message.contentMd;
    if (!text.trim()) return;
    const ok = await copyTextToClipboard(text);
    if (!ok) return;
    setCopied(true);
    if (copyTimerRef.current !== null) {
      window.clearTimeout(copyTimerRef.current);
    }
    copyTimerRef.current = window.setTimeout(() => {
      setCopied(false);
      copyTimerRef.current = null;
    }, 1800);
  }, [message.contentMd]);

  useEffect(() => {
    if (!isLive) return;
    const update = () => {
      const elapsed = Math.max(0, Math.floor((Date.now() - Date.parse(message.createdAt)) / 1000));
      setLiveElapsedSec(elapsed);
    };
    update();
    const timer = window.setInterval(update, 1000);
    return () => window.clearInterval(timer);
  }, [isLive, message.createdAt]);

  const resolvedBotId = bot?.id ?? message.botId ?? '_any';
  const delegationSourceBotId = message.delegation?.sourceBotId ?? '_any';

  const handleOpenBotFile = useCallback(
    (ref: string, lbl?: string) => {
      onOpenFile?.(resolvedBotId, ref, lbl);
    },
    [onOpenFile, resolvedBotId]
  );

  const handleOpenDelegationFile = useCallback(
    (ref: string, lbl?: string) => {
      onOpenFile?.(delegationSourceBotId, ref, lbl);
    },
    [onOpenFile, delegationSourceBotId]
  );

  if (isUser) {
    const userEmbed = message.contentMd ? extractFirstEmbedUrl(message.contentMd) : null;
    const collapsibleReceipt = isCollapsibleTaskReceipt(message.delegation);
    const isIncomingReceipt = Boolean(
      message.delegation &&
        (message.delegation.kind === 'task' || message.delegation.kind === 'report')
    );
    const receiptAlign: 'start' | 'end' = isIncomingReceipt ? 'start' : 'end';
    const showReceiptBody = !collapsibleReceipt || delegationExpanded || highlighted;

    return (
      <div
        data-message-id={message.id}
        className={`group flex w-full min-w-0 max-w-full flex-col ${isIncomingReceipt ? 'items-start' : 'items-end'} rounded-[16px] transition-all duration-300 ${
          highlighted ? 'bg-[rgba(66,133,244,0.12)] p-1.5 ring-1 ring-[rgba(66,133,244,0.45)]' : ''
        }`}
      >
        {message.delegation && (
          <DelegationBadge
            delegation={message.delegation}
            botsById={botsById}
            align={receiptAlign}
            collapsible={collapsibleReceipt}
            expanded={showReceiptBody}
            onToggleExpand={() => setDelegationExpanded((v) => !v)}
          />
        )}

        {showReceiptBody && replyToMessage && (
          <ReplyQuoteBanner
            replyToMessage={replyToMessage}
            replyToBot={replyToBot}
            alignRight={!isIncomingReceipt}
            onJump={() => onJumpToMessage?.(replyToMessage.id)}
          />
        )}

        {showReceiptBody && (
        <div className="flex min-w-0 max-w-[92%] items-start gap-1 sm:max-w-[74%]">
          {(onReply || (onSaveToMemory && !message.delegation && message.contentMd.trim())) && (
            <div className="mt-1 flex shrink-0 items-center gap-0.5 opacity-0 transition-all group-hover:opacity-100 focus-within:opacity-100">
              {onSaveToMemory && !message.delegation && message.contentMd.trim() && (
                <button
                  type="button"
                  onClick={() => onSaveToMemory(message)}
                  title="Save message to Memory & Knowledge Base"
                  aria-label="Save to memory"
                  className="flex h-7 w-7 items-center justify-center rounded-full text-[var(--text-muted)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--accent-primary)]"
                >
                  <BookmarkPlus className="h-3.5 w-3.5" strokeWidth={1.7} />
                </button>
              )}
              {onReply && (
                <button
                  type="button"
                  onClick={() => onReply(message)}
                  title="Reply to this message"
                  aria-label="Reply to message"
                  className="flex h-7 w-7 items-center justify-center rounded-full text-[var(--text-muted)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                >
                  <Reply className="h-3.5 w-3.5" strokeWidth={1.7} />
                </button>
              )}
            </div>
          )}
          <div className="flex min-w-0 flex-col items-end gap-2">
            {attachments.length > 0 && (
              <AttachmentGallery
                attachments={attachments}
                alignRight
                onOpenImage={(att) => setLightboxAtt(att)}
              />
            )}

            {message.contentMd.trim().length > 0 && (
              <div
                className={`min-w-0 max-w-full overflow-hidden rounded-[22px] rounded-br-[8px] px-4 py-2.5 text-[14.5px] leading-[1.55] ${
                  isIncomingReceipt
                    ? 'border border-[var(--border-hairline)] bg-[var(--bg-panel)] text-[var(--text-primary)]'
                    : 'bg-[var(--bubble-user-bg)] text-[var(--bubble-user-text)]'
                }`}
                style={
                  !isIncomingReceipt && userBubbleColor
                    ? { backgroundColor: userBubbleColor, color: '#FFFFFF' }
                    : undefined
                }
              >
                {message.delegation && ['task', 'report', 'sent'].includes(message.delegation.kind)
                  ? <MarkdownRenderer content={message.contentMd}
                      botId={delegationSourceBotId}
                      onOpenFile={onOpenFile ? handleOpenDelegationFile : undefined} />
                  : <div className="whitespace-pre-wrap break-words [overflow-wrap:anywhere]">{renderTextWithUrlChips(message.contentMd, !isIncomingReceipt)}</div>}
              </div>
            )}

            {userEmbed && (
              <div className="w-full max-w-full overflow-hidden rounded-[12px] border border-[var(--border-hairline)] bg-[var(--bg-panel)] sm:min-w-[280px] sm:max-w-[460px]">
                <div className="flex items-center justify-between gap-2 border-b border-[var(--border-hairline)] bg-[var(--bg-elevated)] px-3 py-1 text-[11px] text-[var(--text-secondary)]">
                  <span>{userEmbed.spec.provider}</span>
                  <a
                    href={userEmbed.url}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1 text-[var(--accent-primary)] hover:underline"
                  >
                    <span>Open</span>
                    <ExternalLink className="h-3 w-3" strokeWidth={1.6} />
                  </a>
                </div>
                <iframe
                  src={userEmbed.spec.embedUrl}
                  title={`${userEmbed.spec.provider} embed`}
                  allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture"
                  allowFullScreen
                  referrerPolicy="strict-origin-when-cross-origin"
                  sandbox="allow-scripts allow-same-origin allow-popups allow-presentation"
                  className={`block w-full border-0 bg-black ${userEmbed.spec.aspectClass}`}
                />
              </div>
            )}
          </div>
        </div>
        )}

        {showReceiptBody && (
        <div
          className={`mt-1 flex flex-wrap items-center gap-2 font-mono-tabular text-[10.5px] text-[var(--text-muted)] opacity-80 transition-opacity group-hover:opacity-100 ${
            isIncomingReceipt ? 'pl-1' : 'pr-1'
          }`}
        >
          {message.contentMd.trim().length > 0 && (
            <button
              type="button"
              onClick={handleCopyMessage}
              title={copied ? 'Copied to clipboard' : 'Copy message'}
              aria-label={copied ? 'Copied' : 'Copy message'}
              className={`inline-flex items-center gap-1 rounded-full px-1.5 py-0.5 transition-colors hover:bg-[var(--bg-hover)] ${
                copied
                  ? 'text-[var(--accent-success)]'
                  : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
              }`}
            >
              {copied ? (
                <Check className="h-3 w-3" strokeWidth={2} />
              ) : (
                <Copy className="h-3 w-3" strokeWidth={1.7} />
              )}
              <span>{copied ? 'Copied' : 'Copy'}</span>
            </button>
          )}
          <span>{formatClock(message.createdAt)}</span>
        </div>
        )}

        {lightboxAtt && (
          <ImageLightbox
            src={lightboxAtt.url}
            alt={lightboxAtt.name}
            downloadUrl={`${lightboxAtt.url}?download=1`}
            onClose={() => setLightboxAtt(null)}
          />
        )}
      </div>
    );
  }

  const renderGroups = useMemo(
    () => withVisibleText(message, buildRenderGroups(message)),
    [message]
  );
  const hasAnyRenderedText = renderGroups.some((g) => g.kind === 'text');
  const hasAnyTools = renderGroups.some((g) => g.kind === 'tools');
  const liveActivityLabel = isLive
    ? message.status === 'queued'
      ? 'Queued — waiting for active turn'
      : describeMessageLiveActivity({
          traces: message.traces,
          thoughts: message.thoughts,
          hasRenderedText: hasAnyRenderedText,
        })
    : null;
  const errorCard = message.status === 'error' ? parseErrorCard(message.errorMessage) : null;

  return (
    <div
      data-message-id={message.id}
      className={`group flex w-full min-w-0 max-w-full flex-col items-start rounded-[16px] transition-all duration-300 ${
        highlighted ? 'bg-[rgba(66,133,244,0.12)] p-1.5 ring-1 ring-[rgba(66,133,244,0.45)]' : ''
      }`}
    >
      {message.delegation && (
        <DelegationBadge delegation={message.delegation} botsById={botsById} align="start" />
      )}

      {/* Bot sender header (clean Page 4 identity + model badge + handoff pill) */}
      {bot && (
        <div className="mb-1.5 flex flex-wrap items-center gap-2 pl-0.5">
          <button
            type="button"
            onClick={() => onSelectBot?.(bot.id)}
            className="inline-flex items-center gap-2 text-left transition-opacity hover:opacity-80"
          >
            <BotAvatar
              id={bot.id}
              name={bot.name}
              color={bot.color}
              isChief={bot.id === 'bot_chief'}
              size={22}
            />
            <span className="text-[13px] font-semibold text-[var(--text-primary)]">{bot.name}</span>
          </button>

          {(bot.providerId && bot.modelId ? `${bot.providerId}/${bot.modelId}` : bot.model) && (
            <span
              title={bot.providerId && bot.modelId ? `${bot.providerId}/${bot.modelId}` : bot.model ?? undefined}
              className="max-w-[220px] truncate rounded-full border border-[var(--border-hairline)] bg-[var(--bg-elevated)] px-2 py-0.5 font-mono-tabular text-[10.5px] text-[var(--text-muted)]"
            >
              {bot.providerId && bot.modelId ? `${bot.providerId}/${bot.modelId}` : bot.model}
            </span>
          )}

          {triggeredByBot && !message.delegation && (
            <span className="inline-flex items-center gap-1 rounded-full bg-[var(--accent-primary-soft)] px-2 py-0.5 font-mono-tabular text-[10.5px] text-[var(--accent-primary)]">
              <CornerDownRight className="h-2.5 w-2.5" strokeWidth={1.6} />
              <span>from {triggeredByBot.handle}</span>
            </span>
          )}
        </div>
      )}

      {replyToMessage && (
        <ReplyQuoteBanner
          replyToMessage={replyToMessage}
          replyToBot={replyToBot}
          onJump={() => onJumpToMessage?.(replyToMessage.id)}
        />
      )}

      {/* Chronological Multi-Bubble Stack (opening reply -> tool pill -> final summary) */}
      <div className="flex w-full min-w-0 max-w-full flex-col items-start gap-2 sm:max-w-[86%]">
        {message.thoughts && !hasAnyTools && (
          <div className="w-full min-w-0 max-w-[640px]">
            <ExecutionTrace traces={[]} thoughts={message.thoughts} isStreaming={isLive} />
          </div>
        )}

        {renderGroups.map((item, idx) => {
          if (item.kind === 'tools') {
            return (
              <div key={item.id} className="w-full min-w-0 max-w-[640px]">
                <ExecutionTrace
                  traces={item.traces}
                  thoughts={idx === 0 ? message.thoughts : null}
                  isStreaming={isLive}
                />
              </div>
            );
          }

          return (
            <div
              key={item.id}
              className="w-fit min-w-0 max-w-full overflow-hidden rounded-[20px] rounded-bl-[8px] border border-[var(--border-hairline)] bg-[var(--bg-panel)] px-4 py-3"
            >
              <MarkdownRenderer
                content={item.contentMd}
                botId={resolvedBotId}
                onOpenFile={onOpenFile ? handleOpenBotFile : undefined}
              />
            </div>
          );
        })}

        {message.memoryMutations && message.memoryMutations.length > 0 && (
          <MemoryMutationChips
            mutations={message.memoryMutations}
            onOpenEntry={onOpenMemoryEntry}
          />
        )}

        {/* Takt live animated rhythm mark + real-time process status */}
        {isLive && (
          <LiveActivityIndicator
            label={liveActivityLabel}
            elapsedSec={liveElapsedSec}
            onStop={message.runId && onCancelRun ? () => onCancelRun(message.runId!) : undefined}
          />
        )}

        {errorCard && (
          <div className="flex w-fit max-w-full flex-col gap-2 rounded-[14px] border border-[var(--accent-danger)]/35 bg-[var(--accent-danger-soft)] px-3.5 py-2.5 text-[12.5px] text-[var(--accent-danger)]">
            <div className="flex items-center gap-1.5 text-[12px] font-semibold">
              <AlertTriangle className="h-3.5 w-3.5 shrink-0" strokeWidth={2} />
              <span>{errorCard.title}</span>
            </div>
            <div className="whitespace-pre-wrap break-words leading-snug text-[var(--text-primary)]">
              {errorCard.summary}
            </div>
            {errorCard.details && (
              <div className="rounded-[8px] bg-[var(--bg-panel)]/70 px-2.5 py-1.5 font-mono-tabular text-[11px] leading-relaxed text-[var(--accent-danger)] whitespace-pre-wrap break-words">
                {errorCard.details}
              </div>
            )}
            <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
              {errorCard.kind === 'quota' && onOpenUsage && (
                <button
                  type="button"
                  onClick={onOpenUsage}
                  className="inline-flex items-center gap-1 rounded-[8px] border border-[var(--accent-primary-border)] bg-[var(--accent-primary-soft)] px-2.5 py-1 text-[11.5px] font-medium text-[var(--accent-primary)] transition-opacity hover:opacity-85"
                >
                  <Gauge className="h-3 w-3" strokeWidth={1.7} />
                  <span>Check Usage</span>
                </button>
              )}
              {(errorCard.kind === 'quota' || errorCard.kind === 'auth') && onOpenProviders && (
                <button
                  type="button"
                  onClick={onOpenProviders}
                  className="inline-flex items-center gap-1 rounded-[8px] border border-[var(--border-strong)] bg-[var(--bg-panel)] px-2.5 py-1 text-[11.5px] font-medium text-[var(--text-primary)] transition-colors hover:bg-[var(--bg-hover)]"
                >
                  <Plug className="h-3 w-3" strokeWidth={1.7} />
                  <span>Providers</span>
                </button>
              )}
              {onQuickPrompt && (
                <>
                  <button
                    type="button"
                    onClick={() => {
                      const mention = isGroupRoom && bot?.handle ? `${bot.handle} ` : '';
                      onQuickPrompt(
                        `${mention}Resume the last task from existing progress in the workspace (do not restart from scratch if output already exists). For heavy or long-running work, run it as a background job.`
                      );
                    }}
                    className="inline-flex items-center gap-1 rounded-[8px] border border-[var(--accent-primary-border)] bg-[var(--accent-primary-soft)] px-2.5 py-1 text-[11.5px] font-medium text-[var(--accent-primary)] transition-opacity hover:opacity-85"
                  >
                    <Play className="h-3 w-3 fill-current" strokeWidth={1.7} />
                    <span>Resume</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      const mention = isGroupRoom && bot?.handle ? `${bot.handle} ` : '';
                      onQuickPrompt(`${mention}Please retry the last request.`);
                    }}
                    className="inline-flex items-center gap-1 rounded-[8px] border border-[var(--border-strong)] bg-[var(--bg-panel)] px-2.5 py-1 text-[11.5px] font-medium text-[var(--text-primary)] transition-colors hover:bg-[var(--bg-hover)]"
                  >
                    <RotateCcw className="h-3 w-3" strokeWidth={1.7} />
                    <span>Retry</span>
                  </button>
                </>
              )}
            </div>
          </div>
        )}
      </div>

      {/* Footer metadata + Copy / Reply actions */}
      {!isLive && (
        <div className="mt-1 flex flex-wrap items-center gap-2 pl-1 font-mono-tabular text-[10.5px] text-[var(--text-muted)] opacity-80 transition-opacity group-hover:opacity-100">
          {message.contentMd.trim().length > 0 && (
            <button
              type="button"
              onClick={handleCopyMessage}
              title={copied ? 'Copied to clipboard' : 'Copy reply'}
              aria-label={copied ? 'Copied' : 'Copy reply'}
              className={`inline-flex items-center gap-1 rounded-full px-1.5 py-0.5 transition-colors hover:bg-[var(--bg-hover)] ${
                copied
                  ? 'text-[var(--accent-success)]'
                  : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
              }`}
            >
              {copied ? (
                <Check className="h-3 w-3" strokeWidth={2} />
              ) : (
                <Copy className="h-3 w-3" strokeWidth={1.7} />
              )}
              <span>{copied ? 'Copied' : 'Copy'}</span>
            </button>
          )}
          {onReply && message.contentMd.trim() && (
            <button
              type="button"
              onClick={() => onReply(message)}
              title={bot ? `Reply to ${bot.name}` : 'Reply to this message'}
              className="inline-flex items-center gap-1 rounded-full px-1.5 py-0.5 text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
            >
              <Reply className="h-3 w-3" strokeWidth={1.7} />
              <span>Reply</span>
            </button>
          )}
          {onSaveToMemory && message.contentMd.trim() && (
            <button
              type="button"
              onClick={() => onSaveToMemory(message)}
              title="Save message to Memory & Knowledge Base"
              className="inline-flex items-center gap-1 rounded-full px-1.5 py-0.5 text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--accent-primary)]"
            >
              <BookmarkPlus className="h-3 w-3" strokeWidth={1.7} />
              <span>Remember</span>
            </button>
          )}
          <span>{formatClock(message.createdAt)}</span>
          {message.status === 'canceled' && <span>· Stopped</span>}
        </div>
      )}
    </div>
  );
});
