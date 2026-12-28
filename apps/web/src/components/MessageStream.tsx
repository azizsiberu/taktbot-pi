import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { ArrowRight, Loader2, MessageCircle } from 'lucide-react';
import type { Bot, McpAuthRequest, Message, Room, SecretRequest, SecretScope } from '@takt/shared';
import { distanceFromBottom, isNearBottom } from '../lib/scroll-follow';
import { useChatAccent } from '../lib/theme';
import { BotAvatar } from './BotAvatar';
import { LiveActivityIndicator } from './LiveActivityIndicator';
import { MessageBlock } from './MessageBlock';
import { SecretRequestCard } from './SecretRequestCard';
import { McpAuthRequestCard } from './McpAuthRequestCard';

export interface ActiveDelegationActivity {
  taskId: string;
  taskRoomId: string;
  botHandle: string;
  label: string;
  startedAt: string;
  runId?: string | null;
}

interface MessageStreamProps {
  room: Room | null;
  messages: Message[];
  loadingHistory?: boolean;
  hasMore?: boolean;
  loadingMore?: boolean;
  onLoadMore?: () => void;
  secretRequests?: SecretRequest[];
  mcpAuthRequests?: McpAuthRequest[];
  activeDelegations?: ActiveDelegationActivity[];
  botsById: Map<string, Bot>;
  onSelectBot: (botId: string) => void;
  onSelectRoom?: (roomId: string) => void;
  onCancelRun: (runId: string) => void;
  onQuickPrompt: (prompt: string) => void;
  onOpenFile: (botId: string, fileRef: string, label?: string) => void;
  onReplyMessage: (message: Message) => void;
  onSaveMessageToMemory?: (message: Message) => void;
  onOpenMemoryEntry?: (entryId: string) => void;
  onSubmitSecretRequest?: (requestId: string, value: string, scope: SecretScope) => Promise<void>;
  onSkipSecretRequest?: (requestId: string) => Promise<void>;
  onUpdateMcpAuthRequest?: (next: McpAuthRequest) => void;
  onSkipMcpAuthRequest?: (requestId: string) => Promise<void>;
  onOpenUsage?: () => void;
  onOpenProviders?: () => void;
}

export const MessageStream = memo(function MessageStream({
  room,
  messages,
  loadingHistory = false,
  hasMore = false,
  loadingMore = false,
  onLoadMore,
  secretRequests = [],
  mcpAuthRequests = [],
  activeDelegations = [],
  botsById,
  onSelectBot,
  onSelectRoom,
  onCancelRun,
  onQuickPrompt,
  onOpenFile,
  onReplyMessage,
  onSaveMessageToMemory,
  onOpenMemoryEntry,
  onSubmitSecretRequest,
  onSkipSecretRequest,
  onUpdateMcpAuthRequest,
  onSkipMcpAuthRequest,
  onOpenUsage,
  onOpenProviders,
}: MessageStreamProps) {
  const scrollerRef = useRef<HTMLDivElement | null>(null);
  const contentRef = useRef<HTMLDivElement | null>(null);
  const stickToBottomRef = useRef(true);
  const pinningRef = useRef(false);
  const pinTimerRef = useRef<number | null>(null);
  const prevFirstMsgIdRef = useRef<string | null>(null);
  const prevLastMsgIdRef = useRef<string | null>(null);
  const prevScrollHeightRef = useRef(0);
  const pendingPrependRef = useRef(false);
  const highlightTimerRef = useRef<number | null>(null);
  const [highlightedId, setHighlightedId] = useState<string | null>(null);
  const [showJump, setShowJump] = useState(false);
  const [nowMs, setNowMs] = useState(() => Date.now());
  const { mode: chatAccentMode } = useChatAccent();

  const roomAccentBot = room?.defaultBotId
    ? botsById.get(room.defaultBotId)
    : room?.participantBotIds?.[0]
      ? botsById.get(room.participantBotIds[0])
      : undefined;
  const userBubbleColor = chatAccentMode === 'bot' ? roomAccentBot?.color : undefined;

  const roomMessages = useMemo(
    () => (room ? messages.filter((m) => m.roomId === room.id) : []),
    [messages, room]
  );

  useEffect(() => {
    if (activeDelegations.length === 0) return;
    const timer = window.setInterval(() => setNowMs(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [activeDelegations.length]);

  const scrollToLatest = useCallback((behavior: ScrollBehavior = 'auto') => {
    const el = scrollerRef.current;
    if (!el) return;
    pinningRef.current = true;
    stickToBottomRef.current = true;
    setShowJump(false);
    if (pinTimerRef.current !== null) {
      window.clearTimeout(pinTimerRef.current);
      pinTimerRef.current = null;
    }
    if (behavior === 'auto') {
      el.scrollTop = el.scrollHeight;
      pinTimerRef.current = window.setTimeout(() => {
        pinningRef.current = false;
        stickToBottomRef.current = true;
        pinTimerRef.current = null;
      }, 60);
    } else {
      el.scrollTo({ top: el.scrollHeight, behavior });
      pinTimerRef.current = window.setTimeout(() => {
        pinningRef.current = false;
        stickToBottomRef.current = true;
        pinTimerRef.current = null;
      }, 450);
    }
  }, []);

  const triggerLoadMore = useCallback(() => {
    if (!hasMore || loadingMore || loadingHistory || !onLoadMore) return;
    const el = scrollerRef.current;
    if (el) {
      prevScrollHeightRef.current = el.scrollHeight;
      pendingPrependRef.current = true;
    }
    onLoadMore();
  }, [hasMore, loadingMore, loadingHistory, onLoadMore]);

  const handleScroll = useCallback(() => {
    if (pinningRef.current) return;
    const el = scrollerRef.current;
    if (!el) return;
    const near = isNearBottom(distanceFromBottom(el.scrollHeight, el.scrollTop, el.clientHeight));
    stickToBottomRef.current = near;
    if (near) setShowJump(false);
    if (el.scrollTop <= 80 && hasMore && !loadingMore && !loadingHistory && onLoadMore) {
      triggerLoadMore();
    }
  }, [hasMore, loadingMore, loadingHistory, onLoadMore, triggerLoadMore]);

  const messagesById = useMemo(
    () => new Map(roomMessages.map((m) => [m.id, m])),
    [roomMessages]
  );

  useEffect(() => {
    stickToBottomRef.current = true;
    pendingPrependRef.current = false;
    prevFirstMsgIdRef.current = null;
    prevLastMsgIdRef.current = null;
    setShowJump(false);
    const frame = window.requestAnimationFrame(() => scrollToLatest('auto'));
    return () => window.cancelAnimationFrame(frame);
  }, [room?.id, scrollToLatest]);

  // Keep pinned to the very bottom as async images, syntax highlighters, and diagrams expand height.
  useEffect(() => {
    const contentEl = contentRef.current;
    if (!contentEl || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(() => {
      if (stickToBottomRef.current && !pendingPrependRef.current) {
        scrollToLatest('auto');
      }
    });
    observer.observe(contentEl);
    return () => observer.disconnect();
  }, [room?.id, scrollToLatest]);

  useLayoutEffect(() => {
    const el = scrollerRef.current;
    const firstId = roomMessages[0]?.id ?? null;
    const lastId = roomMessages[roomMessages.length - 1]?.id ?? null;

    if (
      pendingPrependRef.current &&
      el &&
      firstId &&
      prevFirstMsgIdRef.current &&
      firstId !== prevFirstMsgIdRef.current
    ) {
      const delta = el.scrollHeight - prevScrollHeightRef.current;
      if (delta > 0) {
        el.scrollTop += delta;
      }
      pendingPrependRef.current = false;
      prevFirstMsgIdRef.current = firstId;
      prevLastMsgIdRef.current = lastId;
      return;
    }

    if (!loadingMore && pendingPrependRef.current) {
      pendingPrependRef.current = false;
    }

    const tailChanged = lastId !== prevLastMsgIdRef.current;
    prevFirstMsgIdRef.current = firstId;
    prevLastMsgIdRef.current = lastId;

    if (stickToBottomRef.current) {
      scrollToLatest('auto');
      return;
    }
    if (tailChanged) {
      setShowJump(true);
    }
  }, [roomMessages, loadingHistory, loadingMore, secretRequests.length, scrollToLatest]);

  useEffect(() => {
    return () => {
      if (highlightTimerRef.current !== null) {
        window.clearTimeout(highlightTimerRef.current);
      }
      if (pinTimerRef.current !== null) {
        window.clearTimeout(pinTimerRef.current);
      }
    };
  }, []);

  const handleJumpToMessage = useCallback((messageId: string) => {
    const el = document.querySelector(`[data-message-id="${CSS.escape(messageId)}"]`);
    if (el) {
      el.scrollIntoView({ behavior: 'smooth', block: 'center' });
      setHighlightedId(messageId);
      if (highlightTimerRef.current !== null) {
        window.clearTimeout(highlightTimerRef.current);
      }
      highlightTimerRef.current = window.setTimeout(() => {
        setHighlightedId(null);
      }, 1600);
    }
  }, []);

  if (!room) {
    return (
      <div className="flex flex-1 flex-col items-center justify-center px-6 text-center">
        <div className="mb-3 flex h-12 w-12 items-center justify-center rounded-full border border-[var(--border-hairline)] bg-[var(--bg-panel)] text-[var(--text-secondary)]">
          <MessageCircle className="h-5 w-5" strokeWidth={1.7} />
        </div>
        <p className="font-display text-[17px] font-bold text-[var(--text-primary)]">
          Start a conversation
        </p>
        <p className="mt-1 max-w-[320px] text-[13px] leading-[1.55] text-[var(--text-secondary)]">
          Pick a bot or room from the sidebar to start chatting.
        </p>
      </div>
    );
  }

  const defaultBot = room.defaultBotId ? botsById.get(room.defaultBotId) : undefined;
  const isChief = room.id === 'room_hq' || defaultBot?.id === 'bot_chief';
  const isGroup = room.type === 'group';

  const starterPrompts = isChief
    ? [
        'I need a @coder bot for coding & code review, and @ops for server/Docker tasks',
        'Build a content team: @research for topic research and @writer for drafting docs',
        'Help me design an AI bot team tailored to my daily workflow',
      ]
    : isGroup
      ? [
          'Help split tasks across this group and outline the execution steps',
          'Discuss the best approach and agree on the most efficient work plan',
        ]
      : [
          defaultBot?.name
            ? `Hi ${defaultBot.name}, what can you help with in this workspace?`
            : 'Hi, what can you help with in this workspace?',
          'Help me put together a concise step-by-step work plan',
        ];

  return (
    <div className="relative flex min-h-0 min-w-0 flex-1 flex-col overflow-x-hidden">
    <div
      ref={scrollerRef}
      onScroll={handleScroll}
      className="flex-1 overflow-x-hidden overflow-y-auto px-3.5 py-4 sm:px-6 sm:py-6"
    >
      <div ref={contentRef} className="mx-auto flex w-full min-w-0 max-w-[780px] flex-col gap-4">
        {loadingHistory && roomMessages.length === 0 ? (
          <div className="flex flex-col gap-4 py-6" aria-label="Loading conversation">
            <div className="h-12 w-2/3 animate-pulse rounded-[18px] bg-[var(--bg-elevated)]" />
            <div className="ml-auto h-10 w-1/2 animate-pulse rounded-[18px] bg-[var(--bg-hover)]" />
            <div className="h-20 w-4/5 animate-pulse rounded-[18px] bg-[var(--bg-elevated)]" />
          </div>
        ) : roomMessages.length === 0 ? (
          <div className="flex flex-col items-center px-2 py-10 text-center sm:py-16">
            <div className="rounded-full border border-[var(--border-hairline)] bg-[var(--bg-panel)] p-2 shadow-[var(--shadow-card)]">
              <BotAvatar
                id={isGroup && !isChief ? room.id : defaultBot?.id ?? room.id}
                name={defaultBot?.name ?? room.title}
                color={defaultBot?.color ?? '#0099FF'}
                isChief={isChief}
                isGroup={isGroup && !isChief}
                size={60}
              />
            </div>
            <h2 className="mt-4 font-display text-[24px] font-bold tracking-[-0.02em] text-[var(--text-primary)]">
              {isChief ? 'Chief of Staff' : room.type === 'direct' ? defaultBot?.name ?? room.title : room.title}
            </h2>
            <p className="mt-1.5 max-w-[420px] text-[13.5px] leading-[1.6] text-[var(--text-secondary)]">
              {isChief
                ? 'Your primary assistant - can recruit new bots, install skills & plugins, and coordinate your whole team.'
                : defaultBot?.tagline || 'Send any message to start the conversation.'}
            </p>

            <div className="mt-8 flex w-full max-w-[520px] flex-col gap-2">
              <span className="px-1 text-left text-[11.5px] font-semibold text-[var(--text-muted)]">
                Try asking
              </span>
              {starterPrompts.map((prompt) => (
                <button
                  key={prompt}
                  type="button"
                  onClick={() => onQuickPrompt(prompt)}
                  className="group flex w-full items-center justify-between gap-3 rounded-[16px] border border-[var(--border-hairline)] bg-[var(--bg-panel)] px-4 py-3 text-left text-[13px] text-[var(--text-secondary)] transition-colors hover:border-[var(--border-strong)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                >
                  <span>{prompt}</span>
                  <ArrowRight
                    className="h-3.5 w-3.5 shrink-0 text-[var(--text-muted)] transition-transform group-hover:translate-x-0.5 group-hover:text-[var(--accent-primary)]"
                    strokeWidth={1.8}
                  />
                </button>
              ))}
            </div>
          </div>
        ) : (
          <>
            {(hasMore || loadingMore) && (
              <div className="flex justify-center py-1">
                {loadingMore ? (
                  <span className="inline-flex items-center gap-1.5 rounded-full border border-[var(--border-hairline)] bg-[var(--bg-panel)] px-3 py-1 font-mono-tabular text-[11px] text-[var(--text-secondary)]">
                    <Loader2 className="h-3 w-3 animate-spin text-[var(--accent-primary)]" strokeWidth={1.8} />
                    <span>Loading older messages…</span>
                  </span>
                ) : (
                  <button
                    type="button"
                    onClick={triggerLoadMore}
                    className="rounded-full border border-[var(--border-hairline)] bg-[var(--bg-panel)] px-3 py-1 font-mono-tabular text-[11px] text-[var(--text-secondary)] transition-colors hover:border-[var(--border-strong)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                  >
                    Load older messages
                  </button>
                )}
              </div>
            )}
            {roomMessages.map((msg) => {
              const replyTarget = msg.replyToMessageId
                ? messagesById.get(msg.replyToMessageId)
                : undefined;
              const replyBot = replyTarget?.botId ? botsById.get(replyTarget.botId) : undefined;
              const isLiveMsg = msg.status === 'queued' || msg.status === 'streaming';
              return (
                <div
                  key={msg.id}
                  className={
                    isLiveMsg
                      ? 'w-full min-w-0'
                      : 'w-full min-w-0 [content-visibility:auto] [contain-intrinsic-size:auto_120px]'
                  }
                >
                  <MessageBlock
                    message={msg}
                    bot={msg.botId ? botsById.get(msg.botId) : undefined}
                    botsById={botsById}
                    triggeredByBot={
                      msg.triggeredByBotId ? botsById.get(msg.triggeredByBotId) : undefined
                    }
                    replyToMessage={replyTarget}
                    replyToBot={replyBot}
                    highlighted={highlightedId === msg.id}
                    isGroupRoom={isGroup}
                    userBubbleColor={userBubbleColor}
                    onSelectBot={onSelectBot}
                    onCancelRun={onCancelRun}
                    onQuickPrompt={onQuickPrompt}
                    onOpenFile={onOpenFile}
                    onReply={onReplyMessage}
                    onSaveToMemory={onSaveMessageToMemory}
                    onOpenMemoryEntry={onOpenMemoryEntry}
                    onJumpToMessage={handleJumpToMessage}
                    onOpenUsage={onOpenUsage}
                    onOpenProviders={onOpenProviders}
                  />
                </div>
              );
            })}
          </>
        )}
        {activeDelegations.length > 0 && (
          <div className="flex flex-col gap-1 pt-1">
            {activeDelegations.map((item) => {
              const elapsedSec = Math.max(
                0,
                Math.floor((nowMs - Date.parse(item.startedAt)) / 1000)
              );
              return (
                <LiveActivityIndicator
                  key={item.taskId}
                  botPrefix={item.botHandle}
                  label={item.label}
                  elapsedSec={elapsedSec}
                  onClickLabel={
                    onSelectRoom ? () => onSelectRoom(item.taskRoomId) : undefined
                  }
                  onStop={item.runId ? () => onCancelRun(item.runId!) : undefined}
                />
              );
            })}
          </div>
        )}
        {secretRequests.length > 0 && onSubmitSecretRequest && onSkipSecretRequest && (
          <div className="flex flex-col gap-2.5 pt-1">
            {secretRequests.map((req) => (
              <SecretRequestCard
                key={req.id}
                request={req}
                bot={req.botId ? botsById.get(req.botId) : undefined}
                onSubmit={onSubmitSecretRequest}
                onSkip={onSkipSecretRequest}
              />
            ))}
          </div>
        )}
        {mcpAuthRequests.length > 0 && onUpdateMcpAuthRequest && onSkipMcpAuthRequest && (
          <div className="flex flex-col gap-2.5 pt-1">
            {mcpAuthRequests.map((req) => (
              <McpAuthRequestCard
                key={req.id}
                request={req}
                bot={req.botId ? botsById.get(req.botId) : undefined}
                onUpdated={onUpdateMcpAuthRequest}
                onSkip={onSkipMcpAuthRequest}
              />
            ))}
          </div>
        )}
      </div>
    </div>
    {showJump && (
      <button
        type="button"
        onClick={() => scrollToLatest('smooth')}
        className="absolute bottom-3 left-1/2 z-10 -translate-x-1/2 rounded-full border border-[var(--border-strong)] bg-[var(--bg-panel)] px-3.5 py-1.5 text-[12.5px] font-medium text-[var(--text-primary)] shadow-lg transition-colors hover:bg-[var(--bg-hover)]"
      >
        Jump to latest
      </button>
    )}
    </div>
  );
});
