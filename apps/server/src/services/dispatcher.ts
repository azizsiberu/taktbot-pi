import crypto from 'node:crypto';
import { and, desc, eq, inArray } from 'drizzle-orm';
import type {
  BackgroundJob,
  Bot,
  Message,
  MessageDelegation,
  Room,
  SendMessageResponse,
  TaktSseEvent,
} from '@takt/shared';
import type { TaktDb } from '../db/index.js';
import { mapBotRow, mapMessageRow, mapRoomRow } from '../db/index.js';
import { appMeta, bots, messages, roomBotSessions, rooms, tasks, type RoomAttachmentRow } from '../db/schema.js';
import { botMayReplyInRoom, personalRoomBotId, roomAllowsAutoRelay } from './room-policy.js';
import type { AgentRunner, RunExecutionResult } from '../runner/runner.js';
import type { SessionQueue } from '../runner/queue.js';
import type { StreamHub } from '../runner/stream-hub.js';
import type { JobManager } from './jobs.js';
import {
  resolveRoomAttachments,
  stageAttachmentsForBot,
  type StagedBotAttachment,
} from './attachments.js';
import { listSecrets, resolveSecretsForBot } from './secrets.js';
import { listMcpConnections } from './mcp-connections.js';
import { inspectBotWorkspace } from './workspace.js';
import { continuationPrompt, steerPromptAddition } from './live-steer.js';
import { isDeferredActionPromise } from './reply-first.js';
import {
  selectDelegationThread,
  type DelegationThreadCandidate,
} from './task-threads.js';
import {
  buildMemoryPromptContext,
  resolveDelegatedKnowledgeBlock,
} from './memories.js';

interface LiveRun {
  runId: string;
  sessionKey: string;
  roomId: string;
  botId: string;
  messageId: string;
  /** Follow-ups that arrived after the process started and still need a continuation turn. */
  steers: string[];
  /** Visible one-liners already written into the running bubble. */
  notes: string[];
  prompt: string;
  /** True only while `runner.run` is in progress. Before that, steers fold into `prompt`. */
  started: boolean;
  hintApplied: boolean;
  pluginHint: string;
  conversationId: string | null;
  producedTexts: string[];
}

export function stripMarkdownCode(text: string): string {
  // Remove fenced code blocks and inline code spans so code examples don't trigger accidental bot relays
  return text.replace(/```[\s\S]*?```/g, ' ').replace(/`[^`]*`/g, ' ');
}

export function extractMentionedHandles(text: string, ignoreCode = false): string[] {
  const source = ignoreCode ? stripMarkdownCode(text) : text;
  const regex = /(?:^|[\s([{"'])(@[a-zA-Z0-9_-]+)/g;
  const seen = new Set<string>();
  const handles: string[] = [];
  let match: RegExpExecArray | null;
  while ((match = regex.exec(source)) !== null) {
    const handle = match[1].toLowerCase();
    if (!seen.has(handle)) {
      seen.add(handle);
      handles.push(handle);
    }
  }
  return handles;
}

const MAX_RELAY_TARGETS = 2;

/** Max depth of a bot -> bot -> bot chain started through explicit delegation (takt_delegate). */
export const MAX_DELEGATION_HOPS = 3;

export class PersonalRoomIsolationError extends Error {
  readonly status = 403;
  constructor() {
    super('Personal chats are isolated to their bot. Ordinary bot posts are not allowed. Use takt_delegate_task to hand off work in a separate personal thread.');
    this.name = 'PersonalRoomIsolationError';
  }
}

export class DelegationLimitError extends Error {
  readonly status = 429;
  constructor(limit: number) {
    super(
      `Delegation chain limit reached (${limit} hops). Finish the task yourself or report back to the user instead of delegating again.`
    );
    this.name = 'DelegationLimitError';
  }
}

export function selectAutoRelayTargets(opts: {
  room: Pick<Room, 'type' | 'autoRelay' | 'maxRelayHops' | 'defaultBotId' | 'participantBotIds'>;
  sourceBotId: string;
  triggeredByBotId: string | null;
  responseText: string;
  currentHop: number;
  bots: Bot[];
}): Bot[] {
  if (!roomAllowsAutoRelay(opts.room)) return [];
  if (opts.currentHop >= opts.room.maxRelayHops) return [];

  const mentionedHandles = extractMentionedHandles(opts.responseText, true);
  if (mentionedHandles.length === 0) return [];

  const byHandle = new Map(
    opts.bots.filter((bot) => bot.isActive).map((bot) => [bot.handle.toLowerCase(), bot])
  );
  const relayTargets: Bot[] = [];
  for (const handle of mentionedHandles) {
    const target = byHandle.get(handle);
    if (
      target &&
      target.id !== opts.sourceBotId &&
      target.id !== opts.triggeredByBotId &&
      botMayReplyInRoom(opts.room, target.id)
    ) {
      relayTargets.push(target);
    }
    if (relayTargets.length >= MAX_RELAY_TARGETS) break;
  }
  return relayTargets;
}

function delegationColumns(delegation: MessageDelegation | null | undefined): {
  delegationKind: string | null;
  delegationSourceBotId: string | null;
  delegationTargetBotId: string | null;
  delegationTargetsJson: string | null;
  delegationTaskJson: string | null;
} {
  if (!delegation) {
    return {
      delegationKind: null,
      delegationSourceBotId: null,
      delegationTargetBotId: null,
      delegationTargetsJson: null,
      delegationTaskJson: null,
    };
  }
  return {
    delegationKind: delegation.kind,
    delegationSourceBotId: delegation.sourceBotId,
    delegationTargetBotId: delegation.targetBotId,
    delegationTargetsJson: JSON.stringify(delegation.targetBotIds),
    delegationTaskJson: delegation.taskId ? JSON.stringify({ taskId: delegation.taskId,
      taskRoomId: delegation.taskRoomId, taskStatus: delegation.taskStatus }) : null,
  };
}

export interface DispatcherDeps {
  db: TaktDb;
  runner: AgentRunner;
  queue: SessionQueue;
  streamHub: StreamHub;
  printTimeout: string;
  sessionSecret: string;
  jobManager?: JobManager;
}

export class MessageDispatcher {
  private readonly db: TaktDb;
  private readonly runner: AgentRunner;
  private readonly queue: SessionQueue;
  private readonly streamHub: StreamHub;
  private readonly printTimeout: string;
  private readonly sessionSecret: string;
  private readonly jobManager: JobManager | null;
  private readonly trackedRuns = new Map<
    string,
    { roomId: string; botId: string; messageId: string }
  >();
  private readonly canceledQueuedRuns = new Set<string>();
  private readonly steeredMessageIds = new Set<string>();
  private readonly userCanceledRunIds = new Set<string>();
  private readonly clearedRunIds = new Set<string>();
  private readonly liveRuns = new Map<string, LiveRun>();
  /** Earliest unfinished run for a room+bot. User follow-ups steer this run instead of queueing. */
  private readonly sessionLiveRun = new Map<string, string>();

  constructor(deps: DispatcherDeps) {
    this.db = deps.db;
    this.runner = deps.runner;
    this.queue = deps.queue;
    this.streamHub = deps.streamHub;
    this.printTimeout = deps.printTimeout;
    this.sessionSecret = deps.sessionSecret;
    this.jobManager = deps.jobManager ?? null;
  }

  /**
   * Prevent in-flight runs in `roomId` from re-persisting their old session ID
   * after the room's chat history and sessions have been cleared.
   */
  markRoomCleared(roomId: string): void {
    for (const [runId, info] of this.trackedRuns.entries()) {
      if (info.roomId === roomId) {
        this.clearedRunIds.add(runId);
      }
    }
  }

  /**
   * Reconcile orphaned `queued` / `streaming` messages left behind by a prior
   * process crash/restart or unhandled failure.
   */
  reconcileStaleMessages(roomId?: string): number {
    const activeRunnerIds = new Set(this.runner.listActiveRuns().map((r) => r.runId));
    const whereClause = roomId
      ? and(eq(messages.roomId, roomId), inArray(messages.status, ['queued', 'streaming']))
      : inArray(messages.status, ['queued', 'streaming']);

    const staleRows = this.db.select().from(messages).where(whereClause).all();
    let reconciled = 0;
    const nowIso = new Date().toISOString();

    for (const row of staleRows) {
      const runId = row.runId;
      if (runId && (this.trackedRuns.has(runId) || activeRunnerIds.has(runId))) {
        continue;
      }

      this.db
        .update(messages)
        .set({ status: 'canceled' })
        .where(eq(messages.id, row.id))
        .run();
      reconciled++;

      if (runId) {
        this.streamHub.publish(runId, {
          type: 'run.done',
          runId,
          roomId: row.roomId,
          botId: row.botId ?? '',
          messageId: row.id,
          conversationId: null,
          contentMd: row.contentMd,
          usage: null,
          durationSeconds: null,
          status: 'canceled',
          timestamp: nowIso,
        });
      }
    }

    // Recover reports interrupted by a restart, including tasks whose result was
    // persisted just before the process stopped. Skip scanning all tasks on room-scoped
    // GETs unless this room actually had stale messages reconciled.
    if (!roomId || reconciled > 0) {
      const unfinishedTasks = this.db
        .select()
        .from(tasks)
        .all()
        .filter((task) => !task.reportMessageId && (!roomId || task.sourceRoomId === roomId || task.targetRoomId === roomId));
      for (const task of unfinishedTasks) {
        if (task.messageId) this.finishTask(task.messageId);
      }
    }
    return reconciled;
  }

  /**
   * Cancel an active, queued, or orphaned run cleanly so the UI never stays stuck loading.
   */
  cancelRun(runId: string): boolean {
    this.userCanceledRunIds.add(runId);
    const live = this.liveRuns.get(runId);
    if (live) live.steers.length = 0;

    if (this.runner.cancel(runId)) {
      return true;
    }

    const tracked = this.trackedRuns.get(runId);
    if (tracked) {
      this.canceledQueuedRuns.add(runId);
      const nowIso = new Date().toISOString();
      this.db
        .update(messages)
        .set({ status: 'canceled' })
        .where(eq(messages.id, tracked.messageId))
        .run();
      this.streamHub.publish(runId, {
        type: 'run.done',
        runId,
        roomId: tracked.roomId,
        botId: tracked.botId,
        messageId: tracked.messageId,
        conversationId: null,
        contentMd: '',
        usage: null,
        durationSeconds: 0,
        status: 'canceled',
        timestamp: nowIso,
      });
      return true;
    }

    // Fallback: reconcile orphaned DB row matching this runId
    const row = this.db
      .select()
      .from(messages)
      .where(and(eq(messages.runId, runId), inArray(messages.status, ['queued', 'streaming'])))
      .get();

    if (row) {
      this.db
        .update(messages)
        .set({ status: 'canceled' })
        .where(eq(messages.id, row.id))
        .run();
      this.streamHub.publish(runId, {
        type: 'run.done',
        runId,
        roomId: row.roomId,
        botId: row.botId ?? '',
        messageId: row.id,
        conversationId: null,
        contentMd: row.contentMd,
        usage: null,
        durationSeconds: null,
        status: 'canceled',
        timestamp: new Date().toISOString(),
      });
      return true;
    }

    return false;
  }

  resolveTargetBots(room: Room, content: string, explicitTargetIds?: string[]): Bot[] {
    const allBots = this.db
      .select()
      .from(bots)
      .where(eq(bots.isActive, true))
      .all()
      .map(mapBotRow);

    const byHandle = new Map(allBots.map((b) => [b.handle.toLowerCase(), b]));
    const byId = new Map(allBots.map((b) => [b.id, b]));

    // A personal/DM thread belongs to one bot. Mentions, reply targets, and
    // explicit ids must not pull the orchestrator or any other bot into it.
    if (room.type === 'direct') {
      const onlyId = personalRoomBotId(room);
      if (!onlyId) return [];
      const only = byId.get(onlyId);
      return only ? [only] : [];
    }

    const mentionedHandles = extractMentionedHandles(content);
    const mentionedBots: Bot[] = [];
    for (const handle of mentionedHandles) {
      const bot = byHandle.get(handle);
      if (bot) mentionedBots.push(bot);
    }

    if (mentionedBots.length > 0) {
      return mentionedBots;
    }

    if (explicitTargetIds && explicitTargetIds.length > 0) {
      const resolved = explicitTargetIds
        .map((id) => byId.get(id))
        .filter((b): b is Bot => Boolean(b));
      if (resolved.length > 0) return resolved;
    }

    if (room.defaultBotId) {
      const fallback = byId.get(room.defaultBotId);
      if (fallback) return [fallback];
    }

    if (room.participantBotIds.length > 0) {
      const firstParticipant = byId.get(room.participantBotIds[0]);
      if (firstParticipant) return [firstParticipant];
    }

    return allBots.slice(0, 1);
  }

  private getRecentRoomMessages(roomId: string): Message[] {
    return this.db
      .select()
      .from(messages)
      .where(eq(messages.roomId, roomId))
      .orderBy(desc(messages.createdAt))
      .limit(10)
      .all()
      .reverse()
      .map(mapMessageRow);
  }

  private buildPromptWithHabits(opts: {
    room: Room;
    targetBot: Bot;
    promptText: string;
    recentMessages: Message[];
    botLookup: Map<string, Bot>;
    triggeredByBot?: Bot | null;
    replyToMessage?: Message | null;
    stagedAttachments?: StagedBotAttachment[];
    relayHop: number;
  }): string {
    const identityParts = [
      `[Takt Bot Identity: You are ${opts.targetBot.name} (${opts.targetBot.handle}).`,
      opts.targetBot.tagline ? `Role: ${opts.targetBot.tagline}.` : '',
      opts.targetBot.systemRules ? `Persona: ${opts.targetBot.systemRules.replace(/\s+/g, ' ').slice(0, 600)}` : '',
      ']',
    ].filter(Boolean);
    const identityLine = identityParts.join(' ');

    const replyFirstHabit =
      '[Takt Habit - Natural Reply-First: Understand the user\'s request first. For tasks needing tools or background work, start your turn with a natural 1-2 sentence reply in the user\'s language outlining what you are about to check/do (your plan), and IMMEDIATELY call the tools right after in the SAME turn (use `takt_start_job` for heavy commands and `takt_delegate_task` to run specialist work in the background while chat stays responsive). NEVER end your turn after only stating your plan without calling the tools. For casual chat or simple questions, reply directly without tools.]';

    const secretVaultHabit =
      '[Takt Habit - Secret Vault: NEVER ask the user to paste API keys, tokens, or passwords directly in chat. Check `takt_list_secrets` first; if missing, call `takt_request_secret` (with env variable name, short title, and placeholder like `sk-...`) to open a masked secret card in chat. Takt saves it outside your workspace and returns only `{ status, name, filePath }` - read it from `filePath` directly in commands without ever printing, logging, writing it to workspace files, or putting it in chat. If `skipped`, do not insist.]';

    const mcpConnectionHabit =
      '[Takt Habit - MCP & OAuth Connections: Call `takt_list_mcp_servers` first to inspect connected direct OAuth/API-key MCP servers, per-bot `.agents/mcp_config.json` servers, and Composio apps. NEVER ask the user to paste OAuth tokens or MCP API keys in plain chat. To connect a remote MCP server via direct OAuth 2.0 (outside Composio), Bearer/API key, custom headers, or Composio app, call `takt_request_mcp_auth` to display an interactive OAuth / API Key card directly inside the chat. Users can also configure MCP servers manually in Apps / Extensions Studio -> MCP tab.]';

    const chiefModelHabit =
      opts.targetBot.id === 'bot_chief'
        ? '[Takt Chief Controls - Bot Models & Providers: You can configure any bot\'s AI provider and model from the connected provider list. Always call `takt_list_models` first to see which providers are connected and their exact `providerId` + `modelId` pairs, then pass `providerId` and `modelId` in `takt_create_bot` or `takt_update_bot`. Never guess an unconnected provider.]'
        : '';

    const taskHabit = '[Takt Task Handoff: Use takt_delegate_task to assign work to a specialist or continue group work in your own personal chat (target yourself). Supply a self-contained brief with relevant decisions, references and acceptance criteria; never copy unrelated private history. Continue the existing thread for the same project: pass the same project name, or threadId from takt_list_bot_threads. Pass newThread:true only when the user wants a separate project. The result is reported back to this chat. Only the destination bot works in that thread. Do not claim personal handoff is impossible. Use a stable requestKey for retries. Use takt_get_task to check status, takt_steer_task to revise active tasks without starting over, and takt_cancel_task to stop them.]';

    const backgroundJobHabit =
      '[Takt Habit - Background Jobs & Concurrent Chat: For heavy/long shell commands (ffmpeg, Remotion/video render, Whisper, large builds, >1-2 min scripts), run them via `takt_start_job(label, command)` instead of blocking the turn so they never hit print timeout. Reply briefly that it is running in the background; Takt will automatically wake you ONCE when it finishes or fails so you can deliver the final report. If the user sends a follow-up message while a background job or delegated task is active: (1) if it is a different topic, answer directly without disturbing active work; (2) if it is a revision/addition, use `takt_steer_task`, `takt_update_job_followup`, or cancel+restart the job if input params changed; (3) if the user asks to stop/cancel, call `takt_cancel_job` or `takt_cancel_task` and confirm.]';

    const memoryHabit =
      '[Takt Habit - Shared Memory & Knowledge Base: Use `takt_memory_read` or `takt_memory_search` to inspect Knowledge Base docs before re-researching project specs or conventions. When the user states lasting preferences, standing rules, or key project decisions, save/update them via `takt_memory_save` (reuse `slug` to update in place; set `pinned: true` only for concise standing facts, keep long docs unpinned; default to `bot` scope in personal DMs and `room` scope in group rooms, using `global` when shared workspace-wide). Never store API keys or secrets in memory.]';

    const memoryContextBlock = buildMemoryPromptContext(this.db, {
      roomId: opts.room.id,
      botId: opts.targetBot.id,
    }).promptBlock;

    const activeWorkBlock = (() => {
      const items: string[] = [];
      const activeJobs = this.jobManager
        ? this.jobManager.listJobsForRoom(opts.room.id, { activeOnly: true })
        : [];
      for (const job of activeJobs) {
        const elapsedSec = Math.max(0, Math.round((Date.now() - Date.parse(job.startedAt)) / 1000));
        const notes = job.followUpNotes.length > 0 ? ` | pending revisions: ${job.followUpNotes.join('; ')}` : '';
        items.push(`- Background Job ${job.id} ("${job.label}", running ${elapsedSec}s${notes})`);
      }

      const activeTasks = this.db
        .select()
        .from(tasks)
        .where(
          and(
            eq(tasks.sourceRoomId, opts.room.id),
            inArray(tasks.status, ['queued', 'in_progress'])
          )
        )
        .all();
      for (const task of activeTasks) {
        const target = opts.botLookup.get(task.targetBotId)?.handle ?? task.targetBotId;
        items.push(`- Delegated Task ${task.id} (${target}, ${task.status}): "${task.prompt.slice(0, 120)}"`);
      }

      if (items.length === 0) return '';
      return `[Active Background Work in this room - do NOT cancel unless the user asks to stop/revise it:\n${items.join('\n')}\n]`;
    })();

    const workspaceToolsLine = (() => {
      const ws = inspectBotWorkspace(opts.targetBot.id, opts.targetBot.cwd);
      const directMcps = listMcpConnections(this.db, opts.targetBot.id).map((m) => m.name);
      const activeMcps = Array.from(
        new Set([...ws.mcpServers.filter((m) => !m.disabled).map((m) => m.name), ...directMcps])
      );
      const skillNames = ws.skills.map((s) => s.slug);
      const availableSecretNames = listSecrets(this.db)
        .filter((s) => s.scope === 'all' || s.botIds.includes(opts.targetBot.id))
        .map((s) => s.name);

      const segments = [
        `Permission mode: ${opts.targetBot.permissionMode}`,
        activeMcps.length > 0 ? `MCP servers: ${activeMcps.join(', ')}` : 'MCP servers: none',
        skillNames.length > 0 ? `Skills: ${skillNames.join(', ')}` : '',
        availableSecretNames.length > 0
          ? `Vault env keys already injected: ${availableSecretNames.join(', ')}`
          : '',
        'Deliverables saved under `./workspace/` can be embedded inline via `![caption](workspace/image.png)` or linked as `[file](workspace/file.mp4)` / `[doc.md](workspace/doc.md)` for Takt inline media & Document Viewer.',
      ].filter(Boolean);

      return `[Takt Tools Available: ${segments.join(' | ')}]`;
    })();

    const attachmentsBlock = (() => {
      const items = opts.stagedAttachments ?? [];
      if (items.length === 0) return '';
      const list = items
        .map(
          (item) =>
            `- ${item.name} (${item.kind}, ${item.mimeType}, ${Math.max(1, Math.round(item.sizeBytes / 1024))} KB) -> \`${item.workspaceRelPath}\``
        )
        .join('\n');
      return `[User Attachments staged in your workspace - inspect images, PDFs, audio/video, or code files directly with view_file/read tools:\n${list}\n]`;
    })();

    const replyContextLine = (() => {
      if (!opts.replyToMessage) return '';
      const replySender =
        opts.replyToMessage.senderType === 'user'
          ? 'User'
          : opts.botLookup.get(opts.replyToMessage.botId ?? '')?.handle ?? 'Bot';
      const replySnippet = opts.replyToMessage.contentMd.replace(/\s+/g, ' ').trim().slice(0, 800);
      if (!replySnippet) return '';
      return `[Replying to ${replySender}'s message: "${replySnippet}"]`;
    })();

    const effectivePrompt =
      opts.promptText.trim() ||
      (attachmentsBlock ? 'Tolong lihat dan bantu proses file/gambar yang saya lampirkan.' : '');

    if (opts.room.type !== 'group') {
      return [
        identityLine,
        workspaceToolsLine,
        replyFirstHabit,
        secretVaultHabit,
        mcpConnectionHabit,
        chiefModelHabit,
        memoryHabit,
        taskHabit,
        backgroundJobHabit,
        memoryContextBlock,
        activeWorkBlock,
        '',
        replyContextLine,
        attachmentsBlock,
        effectivePrompt,
      ]
        .filter((line, idx, arr) => !(line === '' && idx > 0 && arr[idx - 1] === ''))
        .join('\n');
    }

    const peerHandles = Array.from(opts.botLookup.values())
      .filter((b) => b.isActive && b.id !== opts.targetBot.id)
      .map((b) => b.handle)
      .join(', ');

    const lines = opts.recentMessages
      .filter((m) => m.status === 'done' && m.contentMd.trim().length > 0)
      .slice(-8)
      .map((m) => {
        const sender =
          m.senderType === 'user'
            ? 'User'
            : opts.botLookup.get(m.botId ?? '')?.handle ?? 'Bot';
        const snippet = m.contentMd.replace(/\s+/g, ' ').slice(0, 420);
        return `- ${sender}: ${snippet}`;
      });

    const parts: string[] = [
      `[Takt Group Room: #${opts.room.title} | You are ${opts.targetBot.handle}]`,
      identityLine,
      workspaceToolsLine,
      replyFirstHabit,
      secretVaultHabit,
      mcpConnectionHabit,
      ...(chiefModelHabit ? [chiefModelHabit] : []),
      memoryHabit,
      taskHabit,
      backgroundJobHabit,
    ];
    if (memoryContextBlock) {
      parts.push(memoryContextBlock);
    }
    if (activeWorkBlock) {
      parts.push(activeWorkBlock);
    }

    if (opts.room.autoRelay && peerHandles) {
      parts.push(
        `Peer bots available for handoff: ${peerHandles}. Mention a peer handle (outside code blocks) only if you want them to reply next (hop ${opts.relayHop}/${opts.room.maxRelayHops}).`
      );
    }

    if (lines.length > 0) {
      parts.push('Recent room history for context:');
      parts.push(...lines);
    }

    parts.push('');
    if (replyContextLine) {
      parts.push(replyContextLine);
    }
    if (attachmentsBlock) {
      parts.push(attachmentsBlock);
    }
    if (opts.triggeredByBot) {
      parts.push(`Handoff message from ${opts.triggeredByBot.handle}: ${effectivePrompt}`);
    } else {
      parts.push(`Current request: ${effectivePrompt}`);
    }

    return parts.join('\n');
  }

  private upsertSession(roomId: string, botId: string, conversationId: string | null): void {
    const now = new Date().toISOString();
    const existing = this.db
      .select()
      .from(roomBotSessions)
      .where(and(eq(roomBotSessions.roomId, roomId), eq(roomBotSessions.botId, botId)))
      .get();

    if (existing) {
      this.db
        .update(roomBotSessions)
        .set({
          conversationId: conversationId ?? existing.conversationId ?? existing.agyConversationId,
          lastActiveAt: now,
        })
        .where(and(eq(roomBotSessions.roomId, roomId), eq(roomBotSessions.botId, botId)))
        .run();
    } else {
      this.db
        .insert(roomBotSessions)
        .values({
          roomId,
          botId,
          conversationId,
          agyConversationId: null,
          lastActiveAt: now,
        })
        .run();
    }
  }

  private ensureRoomParticipant(roomId: string, botId: string): void {
    const roomRow = this.db.select().from(rooms).where(eq(rooms.id, roomId)).get();
    if (!roomRow) return;
    const room = mapRoomRow(roomRow);
    if (!botMayReplyInRoom(room, botId)) return;
    if (!room.participantBotIds.includes(botId)) {
      const next = [...room.participantBotIds, botId];
      this.db
        .update(rooms)
        .set({
          participantBotIdsJson: JSON.stringify(next),
          updatedAt: new Date().toISOString(),
        })
        .where(eq(rooms.id, roomId))
        .run();
    }
  }

  private liveRunForSession(sessionKey: string): LiveRun | null {
    const runId = this.sessionLiveRun.get(sessionKey);
    if (!runId) return null;
    return this.liveRuns.get(runId) ?? null;
  }

  private registerLiveRun(live: LiveRun): void {
    this.liveRuns.set(live.runId, live);
    if (!this.sessionLiveRun.has(live.sessionKey)) {
      this.sessionLiveRun.set(live.sessionKey, live.runId);
    }
  }

  private releaseLiveRun(live: LiveRun): void {
    this.liveRuns.delete(live.runId);
    if (this.sessionLiveRun.get(live.sessionKey) !== live.runId) return;
    const next = [...this.liveRuns.values()].find((candidate) => candidate.sessionKey === live.sessionKey);
    if (next) this.sessionLiveRun.set(live.sessionKey, next.runId);
    else this.sessionLiveRun.delete(live.sessionKey);
  }

  /**
   * Reuse an existing queued (not-yet-started) run on the same (roomId, botId)
   * session when background job reports or specialist task reports arrive back-to-back,
   * preventing dozens of stacked empty queued bubbles in chat.
   */
  private coalesceIntoQueuedRun(sessionKey: string, extraPrompt: string): LiveRun | null {
    const clean = extraPrompt.trim();
    if (!clean) return null;
    for (const candidate of this.liveRuns.values()) {
      if (
        candidate.sessionKey === sessionKey &&
        !candidate.started &&
        !this.userCanceledRunIds.has(candidate.runId) &&
        !this.canceledQueuedRuns.has(candidate.runId)
      ) {
        candidate.prompt = `${candidate.prompt}\n\n${clean}`;
        return candidate;
      }
    }
    return null;
  }

  /**
   * Deliver a user follow-up into the run that is already queued or executing.
   * Bumps the live bot bubble's timestamp past the follow-up message so the
   * conversation stays in natural chronological order without a template note.
   */
  private injectUserSteer(sessionKey: string, text: string, afterIso: string): boolean {
    const live = this.liveRunForSession(sessionKey);
    if (!live || this.userCanceledRunIds.has(live.runId)) return false;
    const clean = text.trim();
    if (!clean) return false;

    this.bumpLiveMessageAfter(live, afterIso);
    if (!live.started) {
      live.prompt += steerPromptAddition(clean);
      return true;
    }
    live.steers.push(clean);
    this.runner.cancel(live.runId);
    return true;
  }

  private bumpLiveMessageAfter(live: LiveRun, afterIso: string): void {
    const row = this.db.select().from(messages).where(eq(messages.id, live.messageId)).get();
    if (!row) return;
    if (row.createdAt >= afterIso) return;
    this.db
      .update(messages)
      .set({ createdAt: afterIso })
      .where(eq(messages.id, live.messageId))
      .run();

    const updated = this.db.select().from(messages).where(eq(messages.id, live.messageId)).get();
    if (!updated) return;
    this.streamHub.publishRoom(live.roomId, {
      type: 'message.updated',
      roomId: live.roomId,
      message: mapMessageRow(updated),
      timestamp: afterIso,
    });
  }

  private scheduleBotRun(opts: {
    room: Room;
    bot: Bot;
    promptText: string;
    recentMessages: Message[];
    botLookup: Map<string, Bot>;
    triggeredByBot?: Bot | null;
    replyToMessage?: Message | null;
    attachmentRows?: RoomAttachmentRow[];
    relayHop: number;
    delegation?: MessageDelegation | null;
    suppressAutoRelay?: boolean;
    createdAtIso: string;
  }): { runId: string; botId: string; messageId: string; botMessage: Message } | null {
    if (!botMayReplyInRoom(opts.room, opts.bot.id)) {
      return null;
    }

    const runId = `run_${crypto.randomUUID()}`;
    const botMsgId = `msg_${crypto.randomUUID()}`;
    const delegation = opts.delegation ?? null;

    this.db
      .insert(messages)
      .values({
        id: botMsgId,
        roomId: opts.room.id,
        senderType: 'bot',
        botId: opts.bot.id,
        runId,
        triggeredByBotId: opts.triggeredByBot?.id ?? null,
        relayHop: opts.relayHop,
        ...delegationColumns(delegation),
        contentMd: '',
        thoughts: null,
        tracesJson: '[]',
        segmentsJson: '[]',
        usageJson: null,
        durationSeconds: null,
        status: 'queued',
        errorMessage: null,
        createdAt: opts.createdAtIso,
      })
      .run();

    this.ensureRoomParticipant(opts.room.id, opts.bot.id);

    const botMessage: Message = {
      id: botMsgId,
      roomId: opts.room.id,
      senderType: 'bot',
      botId: opts.bot.id,
      runId,
      triggeredByBotId: opts.triggeredByBot?.id ?? null,
      relayHop: opts.relayHop,
      delegation,
      contentMd: '',
      thoughts: null,
      traces: [],
      segments: [],
      usage: null,
      durationSeconds: null,
      status: 'queued',
      errorMessage: null,
      createdAt: opts.createdAtIso,
    };

    // Broadcast creation to room SSE listeners (critical for live bot-to-bot handoffs!)
    this.streamHub.publishRoom(opts.room.id, {
      type: 'message.created',
      roomId: opts.room.id,
      message: botMessage,
      timestamp: opts.createdAtIso,
    });

    this.streamHub.publish(runId, {
      type: 'run.queued',
      runId,
      roomId: opts.room.id,
      botId: opts.bot.id,
      messageId: botMsgId,
      timestamp: opts.createdAtIso,
    });

    const sessionKey = `${opts.room.id}:${opts.bot.id}`;
    const stagedAttachments = opts.attachmentRows?.length
      ? stageAttachmentsForBot(opts.bot.cwd, opts.attachmentRows)
      : [];
    const promptForBot = this.buildPromptWithHabits({
      room: opts.room,
      targetBot: opts.bot,
      promptText: opts.promptText,
      recentMessages: opts.recentMessages,
      botLookup: opts.botLookup,
      triggeredByBot: opts.triggeredByBot,
      replyToMessage: opts.replyToMessage,
      stagedAttachments,
      relayHop: opts.relayHop,
    });

    this.trackedRuns.set(runId, {
      roomId: opts.room.id,
      botId: opts.bot.id,
      messageId: botMsgId,
    });

    const live: LiveRun = {
      runId,
      sessionKey,
      roomId: opts.room.id,
      botId: opts.bot.id,
      messageId: botMsgId,
      steers: [],
      notes: [],
      prompt: promptForBot,
      started: false,
      hintApplied: false,
      pluginHint: '',
      conversationId: null,
      producedTexts: [],
    };
    this.registerLiveRun(live);

    void this.queue.enqueue(sessionKey, async () => {
      try {
        if (this.canceledQueuedRuns.has(runId) || this.userCanceledRunIds.has(runId)) {
          this.db
            .update(messages)
            .set({ status: 'canceled' })
            .where(eq(messages.id, botMsgId))
            .run();
          return;
        }

        const sessionRow = this.db
          .select()
          .from(roomBotSessions)
          .where(and(eq(roomBotSessions.roomId, opts.room.id), eq(roomBotSessions.botId, opts.bot.id)))
          .get();

        this.db
          .update(messages)
          .set({ status: 'streaming' })
          .where(eq(messages.id, botMsgId))
          .run();

        this.db.update(tasks).set({ status: 'in_progress' }).where(eq(tasks.messageId, botMsgId)).run();
        const activeTask = this.db.select().from(tasks).where(eq(tasks.messageId, botMsgId)).get();
        if (activeTask) this.updateTaskMarkers(activeTask.id, 'in_progress');

        const secretEnv = this.sessionSecret
          ? resolveSecretsForBot(this.db, this.sessionSecret, opts.bot.id)
          : {};
        live.conversationId = sessionRow?.conversationId ?? sessionRow?.agyConversationId ?? null;

        if (this.canceledQueuedRuns.has(runId) || this.userCanceledRunIds.has(runId)) {
          this.db
            .update(messages)
            .set({ status: 'canceled' })
            .where(eq(messages.id, botMsgId))
            .run();
          return;
        }

        const runEnv = {
          ...secretEnv,
          TAKT_BOT_ID: opts.bot.id,
          TAKT_ROOM_ID: opts.room.id,
          TAKT_RUN_ID: runId,
          TAKT_TASK_TOKEN: this.taskToken(runId),
        };

        let terminalEvent: TaktSseEvent | null = null;
        let result: RunExecutionResult | null = null;
        const mergedTraces: RunExecutionResult['traces'] = [];
        const mergedSegments: RunExecutionResult['segments'] = [];
        let mergedThoughts = '';
        let mergedDuration = 0;
        let sawDuration = false;
        let iterationIndex = 0;
        let retriedDeferredPromise = false;

        while (true) {
          if (this.canceledQueuedRuns.has(runId) || this.userCanceledRunIds.has(runId)) {
            this.db
              .update(messages)
              .set({ status: 'canceled' })
              .where(eq(messages.id, botMsgId))
              .run();
            result = null;
            break;
          }

          const stepBase = iterationIndex * 1000;
          iterationIndex++;
          live.started = true;
          const promptNow = live.prompt;
          let iterationTerminal: TaktSseEvent | null = null;
          const iteration = await this.runner.run({
            runId,
            roomId: opts.room.id,
            messageId: botMsgId,
            bot: opts.bot,
            prompt: promptNow,
            conversationId: live.conversationId,
            attachments: iterationIndex === 1 ? stagedAttachments : undefined,
            printTimeout: this.printTimeout,
            extraEnv: runEnv,
            onEvent: (event) => {
              if (event.type === 'run.init' && event.conversationId) {
                live.conversationId = event.conversationId;
                if (!this.clearedRunIds.has(runId)) {
                  this.upsertSession(opts.room.id, opts.bot.id, event.conversationId);
                }
              }
              if (event.type === 'run.done' || event.type === 'run.error') {
                iterationTerminal = event;
                return;
              }
              if (stepBase > 0 && event.type === 'message.delta') {
                this.streamHub.publish(runId, {
                  ...event,
                  stepIndex: (event.stepIndex ?? 0) + stepBase,
                });
                return;
              }
              if (stepBase > 0 && (event.type === 'tool.start' || event.type === 'tool.end')) {
                this.streamHub.publish(runId, {
                  ...event,
                  trace: {
                    ...event.trace,
                    id: `iter${iterationIndex}_${event.trace.id}`,
                    stepIndex: event.trace.stepIndex + stepBase,
                  },
                });
                return;
              }
              this.streamHub.publish(runId, event);
            },
          });
          live.started = false;
          if (iteration.conversationId) {
            live.conversationId = iteration.conversationId;
            if (!this.clearedRunIds.has(runId)) {
              this.upsertSession(opts.room.id, opts.bot.id, iteration.conversationId);
            }
          }
          if (iteration.contentMd.trim()) live.producedTexts.push(iteration.contentMd.trim());
          if (iteration.thoughts) mergedThoughts = mergedThoughts ? `${mergedThoughts}\n${iteration.thoughts}` : iteration.thoughts;
          const offsetTraces =
            stepBase > 0
              ? iteration.traces.map((t) => ({
                  ...t,
                  id: `iter${iterationIndex}_${t.id}`,
                  stepIndex: t.stepIndex + stepBase,
                }))
              : iteration.traces;
          const offsetSegments =
            stepBase > 0
              ? iteration.segments.map((s) =>
                  s.kind === 'text'
                    ? { ...s, id: `text_${s.stepIndex + stepBase}`, stepIndex: s.stepIndex + stepBase }
                    : { ...s, id: `tool_iter${iterationIndex}_${s.traceId}`, traceId: `iter${iterationIndex}_${s.traceId}` }
                )
              : iteration.segments;
          mergedTraces.push(...offsetTraces);
          mergedSegments.push(...offsetSegments);
          if (iteration.durationSeconds !== null) {
            mergedDuration += iteration.durationSeconds;
            sawDuration = true;
          }

          const userStopped = this.userCanceledRunIds.has(runId);
          if (!userStopped && live.steers.length > 0) {
            const extra = live.steers.splice(0);
            // Keep the original room, persona, and request, then add the follow-up.
            live.prompt = `${promptNow}\n\n${continuationPrompt(extra)}`;
            continue;
          }

          // Safety net: if the agent wrote ONLY its Reply-First opening plan ("Baik, saya akan...")
          // and closed the turn before calling any tools, resume the same conversation immediately.
          if (
            !userStopped &&
            !retriedDeferredPromise &&
            iteration.status === 'done' &&
            mergedTraces.length === 0 &&
            Boolean(live.conversationId) &&
            isDeferredActionPromise(iteration.contentMd)
          ) {
            const alreadyDelegated = this.db
              .select({ id: tasks.id })
              .from(tasks)
              .where(eq(tasks.sourceRunId, runId))
              .get();
            if (!alreadyDelegated) {
              retriedDeferredPromise = true;
              live.prompt =
                '[System Continuation: You just sent your opening plan to the user, which is already visible in chat. Now immediately execute that plan using your tools (e.g. read_file, run_command, takt_start_job, takt_delegate_task, or takt_memory_*), then provide the final result. Do NOT repeat the opening greeting.]';
              continue;
            }
          }

          result = iteration;
          terminalEvent = iterationTerminal;
          break;
        }

        if (!result) return;

        const noteBlock = live.notes.join('\n\n');
        const producedBlock = live.producedTexts.join('\n\n');
        const contentMd = [noteBlock, producedBlock].filter((part) => part.trim().length > 0).join('\n\n');
        const noteSegments = live.notes.map((note, index) => ({
          id: `text_steer_${index + 1}`,
          kind: 'text' as const,
          stepIndex: 50_000 + index + 1,
          contentMd: note,
        }));
        const finishedAt = new Date().toISOString();
        this.db
          .update(messages)
          .set({
            contentMd,
            thoughts: mergedThoughts || null,
            tracesJson: JSON.stringify(mergedTraces),
            segmentsJson: JSON.stringify([...noteSegments, ...mergedSegments]),
            usageJson: result.usage ? JSON.stringify(result.usage) : null,
            durationSeconds: sawDuration ? String(Number(mergedDuration.toFixed(2))) : null,
            status: result.status,
            errorMessage: result.errorMessage,
            completedAt: result.status === 'canceled' ? null : finishedAt,
          })
          .where(eq(messages.id, botMsgId))
          .run();

        this.db
          .update(rooms)
          .set({ updatedAt: finishedAt })
          .where(eq(rooms.id, opts.room.id))
          .run();

        const publishedTerminal = terminalEvent as TaktSseEvent | null;
        if (publishedTerminal?.type === 'run.done') {
          this.streamHub.publish(runId, { ...publishedTerminal, contentMd, timestamp: finishedAt });
        } else if (publishedTerminal) {
          this.streamHub.publish(runId, { ...publishedTerminal, timestamp: finishedAt });
        } else if (result.status === 'error') {
          this.streamHub.publish(runId, {
            type: 'run.error',
            runId,
            roomId: opts.room.id,
            botId: opts.bot.id,
            messageId: botMsgId,
            error: result.errorMessage || 'The model run failed without returning details.',
            timestamp: finishedAt,
          });
        }

        // Bot-to-Bot Auto-Relay: check if this bot explicitly @mentioned another bot in a group room.
        // Use the model text only - steering notes quote the user and must not trigger a handoff.
        const relayText = live.producedTexts.join('\n\n');
        const explicitlyHandedOff = this.db.select({ id: tasks.id }).from(tasks).where(eq(tasks.sourceRunId, runId)).get();
        if (!opts.suppressAutoRelay && !explicitlyHandedOff && result.status === 'done' && relayText.trim().length > 0) {
          this.maybeTriggerBotRelay({
            roomId: opts.room.id,
            sourceBot: opts.bot,
            sourceMessageId: botMsgId,
            triggeredByBotId: opts.triggeredByBot?.id ?? null,
            responseText: relayText,
            currentHop: opts.relayHop,
          });
        }
      } catch (err) {
        const errorMsg = err instanceof Error ? err.message : 'Unexpected execution error';
        const errorAt = new Date().toISOString();
        try {
          this.db
            .update(messages)
            .set({
              status: 'error',
              errorMessage: errorMsg,
              completedAt: errorAt,
            })
            .where(eq(messages.id, botMsgId))
            .run();

          this.db
            .update(rooms)
            .set({ updatedAt: errorAt })
            .where(eq(rooms.id, opts.room.id))
            .run();
        } catch {
          // Ignore if SQLite connection was already closed during shutdown/teardown
        }

        this.streamHub.publish(runId, {
          type: 'run.error',
          runId,
          roomId: opts.room.id,
          botId: opts.bot.id,
          messageId: botMsgId,
          error: errorMsg,
          timestamp: errorAt,
        });
      } finally {
        try {
          this.finishTask(botMsgId);
        } catch {
          // Ignore if SQLite connection was already closed during shutdown/teardown
        } finally {
          this.releaseLiveRun(live);
          this.userCanceledRunIds.delete(runId);
          this.clearedRunIds.delete(runId);
          this.trackedRuns.delete(runId);
          this.canceledQueuedRuns.delete(runId);
        }
      }
    }).catch(() => {});

    return {
      runId,
      botId: opts.bot.id,
      messageId: botMsgId,
      botMessage,
    };
  }

  private persistDelegation(messageId: string, delegation: MessageDelegation): void {
    this.db
      .update(messages)
      .set(delegationColumns(delegation))
      .where(eq(messages.id, messageId))
      .run();

    const row = this.db.select().from(messages).where(eq(messages.id, messageId)).get();
    if (!row) return;
    const message = mapMessageRow(row);
    this.streamHub.publishRoom(message.roomId, {
      type: 'message.updated',
      roomId: message.roomId,
      message,
      timestamp: new Date().toISOString(),
    });
  }

  private maybeTriggerBotRelay(opts: {
    roomId: string;
    sourceBot: Bot;
    sourceMessageId: string;
    triggeredByBotId: string | null;
    responseText: string;
    currentHop: number;
  }): void {
    const freshRoomRow = this.db.select().from(rooms).where(eq(rooms.id, opts.roomId)).get();
    if (!freshRoomRow) return;
    const room = mapRoomRow(freshRoomRow);

    const allBots = this.db
      .select()
      .from(bots)
      .where(eq(bots.isActive, true))
      .all()
      .map(mapBotRow);
    const relayTargets = selectAutoRelayTargets({
      room,
      sourceBotId: opts.sourceBot.id,
      triggeredByBotId: opts.triggeredByBotId,
      responseText: opts.responseText,
      currentHop: opts.currentHop,
      bots: allBots,
    });
    if (relayTargets.length === 0) return;

    this.persistDelegation(opts.sourceMessageId, {
      kind: 'to',
      sourceBotId: opts.sourceBot.id,
      targetBotId: relayTargets[0].id,
      targetBotIds: relayTargets.map((bot) => bot.id),
    });

    const botLookup = new Map(allBots.map((b) => [b.id, b]));
    const recentMessages = this.getRecentRoomMessages(opts.roomId);
    const now = Date.now();
    relayTargets.forEach((targetBot, idx) => {
      this.scheduleBotRun({
        room,
        bot: targetBot,
        promptText: opts.responseText,
        recentMessages,
        botLookup,
        triggeredByBot: opts.sourceBot,
        relayHop: opts.currentHop + 1,
        delegation: {
          kind: 'from',
          sourceBotId: targetBot.id,
          targetBotId: opts.sourceBot.id,
          targetBotIds: [opts.sourceBot.id],
        },
        createdAtIso: new Date(now + idx + 10).toISOString(),
      });
    });
  }

  private resolveDelegationSource(botId?: string | null): Bot | null {
    const id = botId?.trim();
    if (!id) return null;
    const row = this.db.select().from(bots).where(eq(bots.id, id)).get();
    if (!row || !row.isActive) {
      throw new Error('Delegation source bot was not found');
    }
    return mapBotRow(row);
  }

  /**
   * Hop depth of the work the delegating bot is doing right now. If the bot has an
   * active (queued/streaming) bubble, its relayHop tells us how deep in a bot-to-bot
   * chain we already are. A bot that is not mid-run (e.g. a routine) starts at 0.
   */
  private currentHopForBot(botId: string): number {
    const activeRunnerIds = new Set(this.runner.listActiveRuns().map((r) => r.runId));
    const active = this.db
      .select({ relayHop: messages.relayHop, runId: messages.runId })
      .from(messages)
      .where(
        and(
          eq(messages.botId, botId),
          eq(messages.senderType, 'bot'),
          inArray(messages.status, ['queued', 'streaming'])
        )
      )
      .all()
      // Ignore orphaned bubbles left behind by a crash or restart.
      .filter((row) => row.runId && (this.trackedRuns.has(row.runId) || activeRunnerIds.has(row.runId)));
    return active.reduce((max, row) => Math.max(max, Number(row.relayHop ?? 0)), 0);
  }

  private taskToken(runId: string): string {
    return crypto.createHmac('sha256', this.sessionSecret).update(`task:${runId}`).digest('hex');
  }

  /**
   * Registers an external run (such as a Routine execution) so the bot can invoke
   * `takt_delegate_task` and `takt_get_task` with valid run credentials.
   */
  registerExternalRun(
    runId: string,
    roomId: string,
    botId: string,
    messageId: string
  ): { token: string; release: () => void } {
    this.trackedRuns.set(runId, { roomId, botId, messageId });
    return {
      token: this.taskToken(runId),
      release: () => {
        this.trackedRuns.delete(runId);
      },
    };
  }

  private taskCaller(runId: string, token: string) {
    const expected = Buffer.from(this.taskToken(runId));
    const supplied = Buffer.from(token);
    const caller = this.trackedRuns.get(runId);
    if (!caller || expected.length !== supplied.length || !crypto.timingSafeEqual(expected, supplied)) {
      throw Object.assign(new Error('Invalid or expired task credential'), { statusCode: 403 });
    }
    return caller;
  }

  verifyRunCaller(
    runId: string,
    token: string
  ): { roomId: string; botId: string; messageId: string } {
    return this.taskCaller(runId, token);
  }

  private taskReceipt(roomId: string, content: string, delegation: MessageDelegation): Message {
    const id = `msg_${crypto.randomUUID()}`;
    const createdAt = new Date().toISOString();
    this.db.insert(messages).values({
      id, roomId, senderType: 'user', contentMd: content, createdAt,
      ...delegationColumns(delegation),
    }).run();
    this.db.update(rooms).set({ updatedAt: createdAt }).where(eq(rooms.id, roomId)).run();
    const message = mapMessageRow(this.db.select().from(messages).where(eq(messages.id, id)).get()!);
    this.streamHub.publishRoom(roomId, { type: 'message.created', roomId, message, timestamp: createdAt });
    return message;
  }

  private threadProjectMetaKey(roomId: string): string {
    return `thread.project.${roomId}`;
  }

  private readThreadProject(roomId: string): string | null {
    const row = this.db.select().from(appMeta).where(eq(appMeta.key, this.threadProjectMetaKey(roomId))).get();
    return row?.value ?? null;
  }

  private writeThreadProject(roomId: string, projectKey: string): void {
    this.db
      .insert(appMeta)
      .values({ key: this.threadProjectMetaKey(roomId), value: projectKey })
      .onConflictDoUpdate({ target: appMeta.key, set: { value: projectKey } })
      .run();
  }

  private delegationThreadsFor(targetBotId: string, rootId: string): DelegationThreadCandidate[] {
    return this.db
      .select()
      .from(rooms)
      .all()
      .filter(
        (row) =>
          row.type === 'direct' && row.parentRoomId === rootId && row.defaultBotId === targetBotId
      )
      .map((row) => ({
        id: row.id,
        title: row.title,
        parentRoomId: row.parentRoomId,
        updatedAt: row.updatedAt,
        projectKey: this.readThreadProject(row.id),
      }));
  }

  createTask(
    runId: string,
    token: string,
    input: {
      targetBotId: string;
      prompt: string;
      requestKey: string;
      threadId?: string | null;
      project?: string | null;
      newThread?: boolean;
      knowledgeRefs?: string[];
    },
    sourceRoomId: string
  ) {
    const caller = this.taskCaller(runId, token);
    if (sourceRoomId !== caller.roomId) throw new Error('Task credential belongs to another chat');
    if (!input.prompt?.trim() || !input.requestKey?.trim() || !input.targetBotId?.trim()) {
      throw new Error('targetBotId, prompt and requestKey are required');
    }
    const existing = this.db.select().from(tasks).where(and(eq(tasks.sourceRunId, runId), eq(tasks.requestKey, input.requestKey))).get();
    if (existing) {
      if (existing.prompt !== input.prompt.trim() || existing.targetBotId !== input.targetBotId) {
        throw new Error('Task request key already belongs to a different task');
      }
      return existing;
    }
    const attachedKnowledgeBlock =
      input.knowledgeRefs && input.knowledgeRefs.length > 0
        ? resolveDelegatedKnowledgeBlock({
            db: this.db,
            callerBotId: caller.botId,
            callerRoomId: caller.roomId,
            refs: input.knowledgeRefs,
          })
        : '';
    const source = this.resolveDelegationSource(caller.botId)!;
    const target = this.resolveDelegationSource(input.targetBotId)!;
    const sourceMessage = this.db.select().from(messages).where(eq(messages.id, caller.messageId)).get()!;
    const hop = sourceMessage.relayHop + 1;
    if (hop > MAX_DELEGATION_HOPS) throw new DelegationLimitError(MAX_DELEGATION_HOPS);
    const root = this.db.select().from(rooms).where(eq(rooms.type, 'direct')).all()
      .find((r) => !r.parentRoomId && personalRoomBotId(mapRoomRow(r)) === target.id);
    if (!root) throw new Error('Target bot personal chat was not found');
    const choice = selectDelegationThread({
      threads: this.delegationThreadsFor(target.id, root.id),
      threadId: input.threadId,
      project: input.project,
      newThread: input.newThread === true,
    });
    const id = `task_${crypto.randomUUID()}`;
    const reusing = Boolean(choice.reuseId);
    const targetRoomId = choice.reuseId ?? `room_${crypto.randomUUID()}`;
    const createdAt = new Date().toISOString();
    const displayProject = input.project?.trim().replace(/\s+/g, ' ').slice(0, 60) || null;
    const title = displayProject || input.prompt.trim().replace(/\s+/g, ' ').slice(0, 60);
    this.db.transaction(() => {
      if (!reusing) {
        this.db.insert(rooms).values({ id: targetRoomId, title,
          type: 'direct', parentRoomId: root.id, defaultBotId: target.id, participantBotIdsJson: JSON.stringify([target.id]),
          autoRelay: false, maxRelayHops: 0, createdAt, updatedAt: createdAt }).run();
      } else {
        this.db.update(rooms).set({
          updatedAt: createdAt,
          ...(choice.adoptProject && displayProject ? { title: displayProject } : {}),
        }).where(eq(rooms.id, targetRoomId)).run();
      }
      this.db.insert(tasks).values({ id, sourceRoomId: caller.roomId, sourceBotId: source.id,
        sourceRunId: runId, requestKey: input.requestKey, targetRoomId, targetBotId: target.id,
        prompt: input.prompt.trim(), createdAt }).run();
    });
    if (choice.projectKey && (!reusing || choice.adoptProject)) {
      this.writeThreadProject(targetRoomId, choice.projectKey);
    }
    const marker = { sourceBotId: source.id, targetBotId: target.id, targetBotIds: [target.id],
      taskId: id, taskRoomId: targetRoomId, taskStatus: 'queued' as const };
    const sent = this.taskReceipt(caller.roomId, `${input.prompt.trim()}\n\n[Continue in personal chat](/?room=${encodeURIComponent(targetRoomId)})`, { kind: 'sent', ...marker });
    const received = this.taskReceipt(targetRoomId, input.prompt.trim(), { kind: 'task', ...marker });
    this.db.update(tasks).set({ sourceReceiptId: sent.id, targetReceiptId: received.id }).where(eq(tasks.id, id)).run();
    const room = mapRoomRow(this.db.select().from(rooms).where(eq(rooms.id, targetRoomId)).get()!);
    const handoffLead = reusing
      ? `[Delegated task ${id} from ${source.name}. Continue this existing project thread. Do not start a new project. Apply this follow-up to the work already in this thread. Write a short plan in text before any tool. Your final response is reported automatically to the source chat. Do not send a second delegation to report back.]`
      : `[Delegated task ${id} from ${source.name}. This is a new project thread. Work from the supplied brief. Write a short plan in text before any tool. Your final response is reported automatically to the source chat. Do not send a second delegation to report back.]`;
    const handoffBody = attachedKnowledgeBlock
      ? `${input.prompt.trim()}\n\n${attachedKnowledgeBlock}`
      : input.prompt.trim();
    const run = this.scheduleBotRun({ room, bot: target, promptText: `${handoffLead}\n${handoffBody}`,
      recentMessages: reusing ? this.getRecentRoomMessages(targetRoomId) : [],
      botLookup: new Map([[target.id, target], [source.id, source]]),
      triggeredByBot: source, relayHop: hop, createdAtIso: new Date(Date.now() + 1).toISOString() });
    if (run) this.db.update(tasks).set({ messageId: run.messageId }).where(eq(tasks.id, id)).run();
    return this.db.select().from(tasks).where(eq(tasks.id, id)).get()!;
  }

  getTask(runId: string, token: string, taskId: string, roomId: string) {
    const caller = this.taskCaller(runId, token);
    if (roomId !== caller.roomId) throw new Error('Task credential belongs to another chat');
    const task = this.db.select().from(tasks).where(eq(tasks.id, taskId)).get();
    if (!task || (task.sourceRoomId !== caller.roomId && task.targetRoomId !== caller.roomId)) {
      throw new Error('Task was not found in this chat');
    }
    return task;
  }

  steerTask(runId: string, token: string, taskId: string, roomId: string, instruction: string) {
    const caller = this.taskCaller(runId, token);
    if (roomId !== caller.roomId) throw new Error('Task credential belongs to another chat');
    const cleanInstruction = instruction.trim();
    if (!cleanInstruction) throw new Error('Steering instruction is required');

    const task = this.db.select().from(tasks).where(eq(tasks.id, taskId)).get();
    if (!task || (task.sourceRoomId !== caller.roomId && task.targetRoomId !== caller.roomId)) {
      throw new Error('Task was not found in this chat');
    }
    if (task.status !== 'queued' && task.status !== 'in_progress') {
      throw new Error(`Task ${taskId} is already ${task.status} and cannot be steered`);
    }

    const targetRoomRow = this.db.select().from(rooms).where(eq(rooms.id, task.targetRoomId)).get();
    const targetBotRow = this.db.select().from(bots).where(eq(bots.id, task.targetBotId)).get();
    const sourceBotRow = this.db.select().from(bots).where(eq(bots.id, task.sourceBotId)).get();
    if (!targetRoomRow || !targetBotRow || !sourceBotRow) {
      throw new Error('Task room or bot was not found');
    }

    // Cancel the in-flight worker turn without triggering a premature canceled report to sourceRoom
    if (task.messageId) {
      this.steeredMessageIds.add(task.messageId);
      const prevMsg = this.db.select().from(messages).where(eq(messages.id, task.messageId)).get();
      if (prevMsg?.runId) {
        this.cancelRun(prevMsg.runId);
      }
    }

    const target = mapBotRow(targetBotRow);
    const source = mapBotRow(sourceBotRow);
    const targetRoom = mapRoomRow(targetRoomRow);

    this.taskReceipt(task.targetRoomId, `[Revision / Steering]\n${cleanInstruction}`, {
      kind: 'task',
      sourceBotId: source.id,
      targetBotId: target.id,
      targetBotIds: [target.id],
      taskId: task.id,
      taskRoomId: task.targetRoomId,
      taskStatus: 'in_progress',
    });

    const run = this.scheduleBotRun({
      room: targetRoom,
      bot: target,
      promptText: `[User Revision / Steering for Task ${task.id}]: ${cleanInstruction}\nApply this revision immediately to your in-progress work without starting over unnecessarily. Your final response will be reported automatically to the source chat.`,
      recentMessages: [],
      botLookup: new Map([
        [target.id, target],
        [source.id, source],
      ]),
      triggeredByBot: source,
      relayHop: 1,
      createdAtIso: new Date(Date.now() + 1).toISOString(),
    });

    if (run) {
      this.db
        .update(tasks)
        .set({ messageId: run.messageId, status: 'in_progress' })
        .where(eq(tasks.id, task.id))
        .run();
      this.updateTaskMarkers(task.id, 'in_progress');
    }

    return this.db.select().from(tasks).where(eq(tasks.id, task.id)).get()!;
  }

  cancelTask(runId: string, token: string, taskId: string, roomId: string) {
    const caller = this.taskCaller(runId, token);
    if (roomId !== caller.roomId) throw new Error('Task credential belongs to another chat');

    const task = this.db.select().from(tasks).where(eq(tasks.id, taskId)).get();
    if (!task || (task.sourceRoomId !== caller.roomId && task.targetRoomId !== caller.roomId)) {
      throw new Error('Task was not found in this chat');
    }
    if (task.status !== 'queued' && task.status !== 'in_progress') {
      return task;
    }

    if (task.messageId) {
      this.steeredMessageIds.add(task.messageId);
      const prevMsg = this.db.select().from(messages).where(eq(messages.id, task.messageId)).get();
      if (prevMsg?.runId) {
        this.cancelRun(prevMsg.runId);
      }
    }

    this.db
      .update(tasks)
      .set({ status: 'canceled', completedAt: new Date().toISOString() })
      .where(eq(tasks.id, task.id))
      .run();
    this.updateTaskMarkers(task.id, 'canceled');
    return this.db.select().from(tasks).where(eq(tasks.id, task.id)).get()!;
  }

  triggerJobReport(job: BackgroundJob, tailLogs: string): void {
    const roomRow = this.db.select().from(rooms).where(eq(rooms.id, job.roomId)).get();
    const botRow = this.db.select().from(bots).where(eq(bots.id, job.botId)).get();
    if (!roomRow || !botRow) return;

    const bot = mapBotRow(botRow);
    if (!bot.isActive) return;

    const room = mapRoomRow(roomRow);
    const allBots = this.db.select().from(bots).all().map(mapBotRow);
    const botLookup = new Map(allBots.map((b) => [b.id, b]));
    const durationSec =
      job.finishedAt && job.startedAt
        ? Math.max(0, Math.round((Date.parse(job.finishedAt) - Date.parse(job.startedAt)) / 1000))
        : null;

    const followUpSection =
      job.followUpNotes.length > 0
        ? `\nPending user revisions/follow-up notes added while the job was running:\n${job.followUpNotes
            .map((n, i) => `${i + 1}. ${n}`)
            .join('\n')}\nAddress or apply these revisions now if needed, then report to the user.`
        : '';

    const promptText = [
      `[Background Job Finished - Auto-Report Required]`,
      `Job ID: ${job.id}`,
      `Label: ${job.label}`,
      `Status: ${job.status} (exit code: ${job.exitCode ?? 'unknown'}${durationSec !== null ? `, duration: ${durationSec}s` : ''})`,
      `Command: ${job.command}`,
      followUpSection,
      tailLogs ? `\nLast log output:\n\`\`\`\n${tailLogs.slice(-4000)}\n\`\`\`` : '\n(No log output captured.)',
      `\nInstructions: Report the final outcome concisely to the user in this chat. If completed and output files were produced in ./workspace/, embed or link them cleanly. If failed, explain the root cause from the logs and suggest the fix or next step. Do NOT re-run the same command automatically unless the user's pending revision explicitly requires it.`,
    ]
      .filter(Boolean)
      .join('\n');

    const sessionKey = `${room.id}:${bot.id}`;
    const coalesced = this.coalesceIntoQueuedRun(sessionKey, promptText);
    if (coalesced) {
      if (this.jobManager) {
        this.jobManager.markReportMessage(job.id, coalesced.messageId);
      }
      return;
    }

    const run = this.scheduleBotRun({
      room,
      bot,
      promptText,
      recentMessages: this.getRecentRoomMessages(room.id),
      botLookup,
      relayHop: 0,
      suppressAutoRelay: true,
      createdAtIso: new Date().toISOString(),
    });

    if (run && this.jobManager) {
      this.jobManager.markReportMessage(job.id, run.messageId);
    }
  }

  private finishTask(messageId: string): void {
    if (this.steeredMessageIds.has(messageId)) {
      this.steeredMessageIds.delete(messageId);
      return;
    }
    const task = this.db.select().from(tasks).where(eq(tasks.messageId, messageId)).get();
    if (!task || task.reportMessageId) return;
    const result = this.db.select().from(messages).where(eq(messages.id, messageId)).get();
    if (!result || !['done', 'error', 'canceled'].includes(result.status)) return;
    const sourceRow = this.db.select().from(bots).where(eq(bots.id, task.sourceBotId)).get();
    const targetRow = this.db.select().from(bots).where(eq(bots.id, task.targetBotId)).get();
    const source = sourceRow ? mapBotRow(sourceRow) : null;
    const target = targetRow ? mapBotRow(targetRow) : null;
    const sourceRoom = this.db.select().from(rooms).where(eq(rooms.id, task.sourceRoomId)).get();
    if (!sourceRoom || !source || !target) return;
    const status = result.status === 'done' ? 'completed' : result.status === 'error' ? 'failed' : 'canceled';
    const fallback = status === 'completed' ? 'Task completed without a text response.'
      : status === 'failed' ? 'Task failed.' : 'Task canceled.';
    const content = [result.contentMd, result.errorMessage].filter(Boolean).join('\n\n') || fallback;
    this.db.transaction(() => {
      const receipt = this.taskReceipt(task.sourceRoomId, content, { kind: 'report', sourceBotId: target.id,
        targetBotId: source.id, targetBotIds: [source.id], taskId: task.id, taskRoomId: task.targetRoomId, taskStatus: status });
      this.db.update(tasks).set({ status, completedAt: new Date().toISOString(), reportMessageId: receipt.id })
        .where(eq(tasks.id, task.id)).run();
    });
    this.updateTaskMarkers(task.id, status);
    // Only the source bot runs in its chat. The specialist never enters that session.
    if (source.isActive) {
      const reportPrompt = `[Task ${task.id}: ${status}. Report from ${target.name}. Brief: ${task.prompt}\nSummarize this report for the user. Do not repeat the completed task or delegate it again. Deliverable paths belong to ${target.handle}'s workspace, not yours.]\n${content}`;
      const sourceSessionKey = `${sourceRoom.id}:${source.id}`;
      if (!this.coalesceIntoQueuedRun(sourceSessionKey, reportPrompt)) {
        this.scheduleBotRun({
          room: mapRoomRow(sourceRoom),
          bot: source,
          promptText: reportPrompt,
          recentMessages: [],
          botLookup: new Map([[source.id, source], [target.id, target]]),
          relayHop: result.relayHop,
          suppressAutoRelay: true,
          createdAtIso: new Date(Date.now() + 1).toISOString(),
        });
      }
    }
  }

  private updateTaskMarkers(taskId: string, status: NonNullable<MessageDelegation['taskStatus']>): void {
    const task = this.db.select().from(tasks).where(eq(tasks.id, taskId)).get();
    if (!task) return;
    const receiptIds = [task.sourceReceiptId, task.targetReceiptId, task.reportMessageId].filter((id): id is string => !!id);
    if (!receiptIds.length) return;
    const rows = this.db.select().from(messages).where(inArray(messages.id, receiptIds)).all();
    for (const row of rows) {
      const marker = mapMessageRow(row).delegation;
      if (marker?.taskId === taskId) this.persistDelegation(row.id, { ...marker, taskStatus: status });
    }
  }

  dispatch(
    roomId: string,
    content: string,
    explicitTargetIds?: string[],
    replyToMessageId?: string | null,
    attachmentIds?: string[],
    delegationSourceBotId?: string | null,
    options: { botOrigin?: boolean } = {}
  ): SendMessageResponse {
    const roomRow = this.db.select().from(rooms).where(eq(rooms.id, roomId)).get();
    if (!roomRow) {
      throw new Error(`Room "${roomId}" not found`);
    }
    const room = mapRoomRow(roomRow);
    const trimmed = content.trim();
    const { attachments, rows: attachmentRows } = resolveRoomAttachments(
      this.db,
      roomId,
      attachmentIds ?? []
    );
    if (!trimmed && attachments.length === 0) {
      throw new Error('Message content or attachment is required');
    }

    const delegationSource = this.resolveDelegationSource(delegationSourceBotId);
    // botOrigin is derived server-side from the internal bot credential, so a bot
    // cannot slip into a personal chat just by omitting delegationSourceBotId.
    if (room.type === 'direct' && (delegationSource || options.botOrigin)) {
      throw new PersonalRoomIsolationError();
    }

    // Explicit delegations continue the delegating bot's hop count so two bots
    // cannot ping-pong work forever through takt_delegate.
    const delegationHop = delegationSource ? this.currentHopForBot(delegationSource.id) + 1 : 0;
    if (delegationSource && delegationHop > MAX_DELEGATION_HOPS) {
      throw new DelegationLimitError(MAX_DELEGATION_HOPS);
    }

    // Clear any orphaned streaming/queued bubbles in this room before dispatching a new turn
    this.reconcileStaleMessages(roomId);

    // Resolve optional replied-to message within the same room
    let replyToMessage: Message | null = null;
    if (replyToMessageId && replyToMessageId.trim()) {
      const replyRow = this.db
        .select()
        .from(messages)
        .where(and(eq(messages.id, replyToMessageId.trim()), eq(messages.roomId, roomId)))
        .get();
      if (replyRow) {
        replyToMessage = mapMessageRow(replyRow);
      }
    }

    // If user replies directly to a bot message in a group room without @mentioning another bot,
    // auto-route to that replied-to bot!
    const effectiveExplicitTargets =
      explicitTargetIds && explicitTargetIds.length > 0
        ? explicitTargetIds
        : replyToMessage?.senderType === 'bot' && replyToMessage.botId
          ? [replyToMessage.botId]
          : undefined;

    const targetBots = this.resolveTargetBots(room, trimmed, effectiveExplicitTargets);
    if (targetBots.length === 0) {
      throw new Error('No active bots available to handle this message');
    }

    const recentMessages = this.getRecentRoomMessages(roomId);
    const allBots = this.db.select().from(bots).all().map(mapBotRow);
    const botLookup = new Map(allBots.map((b) => [b.id, b]));

    const now = new Date();
    const userMsgId = `msg_${crypto.randomUUID()}`;
    const userCreatedAt = now.toISOString();
    const userDelegation: MessageDelegation | null =
      delegationSource && targetBots.length > 0
        ? {
            kind: 'to',
            sourceBotId: delegationSource.id,
            targetBotId: targetBots[0].id,
            targetBotIds: targetBots.map((bot) => bot.id),
          }
        : null;

    this.db
      .insert(messages)
      .values({
        id: userMsgId,
        roomId,
        senderType: 'user',
        botId: null,
        runId: null,
        triggeredByBotId: null,
        replyToMessageId: replyToMessage?.id ?? null,
        relayHop: delegationHop,
        ...delegationColumns(userDelegation),
        contentMd: trimmed,
        attachmentsJson: JSON.stringify(attachments),
        thoughts: null,
        tracesJson: '[]',
        usageJson: null,
        durationSeconds: null,
        status: 'done',
        errorMessage: null,
        createdAt: userCreatedAt,
      })
      .run();

    this.db
      .update(rooms)
      .set({
        updatedAt: userCreatedAt,
        ...(room.parentRoomId &&
        (room.title === 'New conversation' ||
          // Legacy default title from before the UI was English-only.
          room.title === 'Percakapan baru' ||
          room.title.startsWith('Percakapan baru'))
          ? {
              title: (() => {
                const clean = trimmed
                  .replace(/```[\s\S]*?```/g, '')
                  .replace(/\s+/g, ' ')
                  .trim();
                if (!clean) return 'Attachment';
                return clean.length > 42 ? `${clean.slice(0, 42)}…` : clean;
              })(),
            }
          : {}),
      })
      .where(eq(rooms.id, roomId))
      .run();

    const userMessage: Message = {
      id: userMsgId,
      roomId,
      senderType: 'user',
      botId: null,
      runId: null,
      triggeredByBotId: null,
      replyToMessageId: replyToMessage?.id ?? null,
      relayHop: delegationHop,
      delegation: userDelegation,
      contentMd: trimmed,
      attachments,
      thoughts: null,
      traces: [],
      segments: [],
      usage: null,
      durationSeconds: null,
      status: 'done',
      errorMessage: null,
      createdAt: userCreatedAt,
    };

    // Publish user message first so Room SSE subscribers always see strict chronological order
    this.streamHub.publishRoom(roomId, {
      type: 'message.created',
      roomId,
      message: userMessage,
      timestamp: userCreatedAt,
    });

    const runs = targetBots
      .map((bot, idx) => {
        const sessionKey = `${room.id}:${bot.id}`;
        const steerText =
          trimmed ||
          (attachments.length > 0
            ? `User attached ${attachments.map((item) => item.name).join(', ')}`
            : '');
        // A handoff needs its own marked bubble. Only a plain user follow-up
        // joins the run that is already queued or executing.
        const botCreatedAtIso = new Date(now.getTime() + idx + 1).toISOString();
        if (
          !delegationSource &&
          steerText &&
          this.injectUserSteer(sessionKey, steerText, botCreatedAtIso)
        ) {
          return null;
        }
        return this.scheduleBotRun({
          room,
          bot,
          promptText: trimmed,
          recentMessages,
          botLookup,
          triggeredByBot: delegationSource,
          replyToMessage,
          attachmentRows,
          relayHop: delegationHop,
          delegation: delegationSource
            ? {
                kind: 'from',
                sourceBotId: bot.id,
                targetBotId: delegationSource.id,
                targetBotIds: [delegationSource.id],
              }
            : null,
          createdAtIso: botCreatedAtIso,
        });
      })
      .filter((run): run is NonNullable<typeof run> => run !== null);

    return { userMessage, runs };
  }
}
