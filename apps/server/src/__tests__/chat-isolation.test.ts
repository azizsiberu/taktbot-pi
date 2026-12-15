import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import { describe, it } from 'node:test';
import { delegationBadgeParts, formatDelegationLabel, type Bot, type MessageDelegation } from '@takt/shared';
import { createTaktApp } from '../app.js';
import type { ServerConfig } from '../config.js';
import { createDatabase, mapMessageDelegation } from '../db/index.js';
import { messages } from '../db/schema.js';
import { seedDefaultData } from '../db/seed.js';
import type { AgentRunner } from '../runner/runner.js';
import { MockAgentRunner } from '../runner/mock-runner.js';
import { selectAutoRelayTargets } from '../services/dispatcher.js';
import { personalRoomBotId } from '../services/room-policy.js';

interface ApiBot {
  id: string;
  handle: string;
  name: string;
}

interface ApiRoom {
  id: string;
  type: 'direct' | 'group';
  title: string;
  defaultBotId: string | null;
  participantBotIds: string[];
  autoRelay: boolean;
  maxRelayHops: number;
  parentRoomId?: string | null;
}

interface ApiDelegation {
  kind: 'to' | 'from';
  sourceBotId: string;
  targetBotId: string;
  targetBotIds: string[];
}

interface ApiMessage {
  id: string;
  senderType: 'user' | 'bot';
  botId: string | null;
  triggeredByBotId: string | null;
  relayHop: number;
  contentMd: string;
  createdAt: string;
  delegation: ApiDelegation | null;
}

function testConfig(tmpDir: string, dbPath: string): ServerConfig {
  return {
    port: 0,
    host: '127.0.0.1',
    nodeEnv: 'test',
    dataDir: path.join(tmpDir, 'data'),
    dbPath,
    botsDir: path.join(tmpDir, 'bots'),
    printTimeout: '60s',
    authPassword: '',
    authToken: '',
    disableAuth: true,
    sessionSecret: 'test-secret',
    internalToken: 'test-internal',
    webDistDir: path.join(tmpDir, 'no-dist'),
  };
}

async function waitForIdle(runner: AgentRunner): Promise<void> {
  let quiet = 0;
  for (let i = 0; i < 200; i++) {
    await new Promise((resolve) => setTimeout(resolve, 150));
    if (runner.listActiveRuns().length === 0) {
      quiet += 1;
      if (quiet >= 4) return;
    } else {
      quiet = 0;
    }
  }
  throw new Error('Timed out waiting for bot runs to finish');
}

function scriptedMockRunner(
  resolve: (params: { botHandle?: string; prompt: string }) => { contentMd: string; delayMs?: number }
): MockAgentRunner {
  return new MockAgentRunner(async (params) => {
    const scripted = resolve({ botHandle: params.bot.handle, prompt: params.prompt });
    if (scripted.delayMs) {
      await new Promise((resolveDelay) => setTimeout(resolveDelay, scripted.delayMs));
    }
    const timestamp = new Date().toISOString();
    const conversationId = params.conversationId ?? `mock-session-${params.runId}`;
    params.onEvent({
      type: 'run.init',
      runId: params.runId,
      roomId: params.roomId,
      botId: params.bot.id,
      messageId: params.messageId,
      conversationId,
      pid: null,
      timestamp,
    });
    params.onEvent({
      type: 'message.delta',
      runId: params.runId,
      roomId: params.roomId,
      messageId: params.messageId,
      stepIndex: 0,
      delta: scripted.contentMd,
      timestamp: new Date().toISOString(),
    });
    params.onEvent({
      type: 'run.done',
      runId: params.runId,
      roomId: params.roomId,
      botId: params.bot.id,
      messageId: params.messageId,
      conversationId,
      contentMd: scripted.contentMd,
      usage: null,
      durationSeconds: 0,
      status: 'done',
      timestamp: new Date().toISOString(),
    });
    return {
      conversationId,
      contentMd: scripted.contentMd,
      thoughts: null,
      traces: [],
      segments: [{ id: `text_${params.runId}`, kind: 'text', stepIndex: 0, contentMd: scripted.contentMd }],
      usage: null,
      durationSeconds: 0,
      status: 'done',
      errorMessage: null,
    };
  });
}

function bot(partial: Partial<Bot> & Pick<Bot, 'id' | 'handle' | 'name'>): Bot {
  const now = '2026-01-01T00:00:00.000Z';
  return {
    tagline: '',
    color: '#5B8DEF',
    cwd: '/tmp/bots',
    agentName: null,
    model: null,
    permissionMode: 'workspace',
    systemRules: '',
    isActive: true,
    createdAt: now,
    updatedAt: now,
    ...partial,
  };
}

describe('personal room policy and delegation labels', () => {
  it('treats only direct rooms as single-bot chats', () => {
    assert.equal(
      personalRoomBotId({
        type: 'group',
        defaultBotId: 'bot_chief',
        participantBotIds: ['bot_chief', 'bot_coder'],
      }),
      null
    );
    assert.equal(
      personalRoomBotId({
        type: 'direct',
        defaultBotId: 'bot_coder',
        participantBotIds: ['bot_coder', 'bot_chief'],
      }),
      'bot_coder'
    );
    assert.equal(
      personalRoomBotId({
        type: 'direct',
        defaultBotId: null,
        participantBotIds: ['bot_ops'],
      }),
      'bot_ops'
    );
    assert.equal(
      personalRoomBotId({ type: 'direct', defaultBotId: null, participantBotIds: [] }),
      null
    );
  });

  it('formats Message to / Message from labels and leaves empty delegation unlabeled', () => {
    const names = (id: string) =>
      ({ bot_coder: 'Coder', bot_ops: 'Ops', bot_chief: 'Chief of Staff' })[id] ?? 'bot';
    const handoff: MessageDelegation = {
      kind: 'to',
      sourceBotId: 'bot_coder',
      targetBotId: 'bot_ops',
      targetBotIds: ['bot_ops'],
    };
    const result: MessageDelegation = {
      kind: 'from',
      sourceBotId: 'bot_ops',
      targetBotId: 'bot_coder',
      targetBotIds: ['bot_coder'],
    };
    assert.deepEqual(delegationBadgeParts(handoff, names), {
      primary: 'Message to Ops',
      secondary: 'from Coder',
    });
    assert.equal(formatDelegationLabel(handoff, names), 'Message to Ops Â· from Coder');
    assert.equal(formatDelegationLabel(result, names), 'Message from Ops Â· to Coder');
    assert.equal(
      mapMessageDelegation({
        delegationKind: null,
        delegationSourceBotId: null,
        delegationTargetBotId: null,
        delegationTargetsJson: null,
      }),
      null
    );
    assert.equal(
      mapMessageDelegation({
        delegationKind: 'sideways',
        delegationSourceBotId: 'bot_ops',
        delegationTargetBotId: 'bot_coder',
        delegationTargetsJson: '["bot_coder"]',
      }),
      null
    );
  });

  it('does not auto-relay inside a personal room, and still relays in a group', () => {
    const coder = bot({ id: 'bot_coder', handle: '@coder', name: 'Coder' });
    const ops = bot({ id: 'bot_ops', handle: '@ops', name: 'Ops' });
    const chief = bot({ id: 'bot_chief', handle: '@chief', name: 'Chief of Staff' });
    const research = bot({ id: 'bot_research', handle: '@research', name: 'Research' });
    const bots = [coder, ops, chief, research];
    const direct = {
      type: 'direct' as const,
      autoRelay: true,
      maxRelayHops: 4,
      defaultBotId: coder.id,
      participantBotIds: [coder.id],
    };
    assert.deepEqual(
      selectAutoRelayTargets({
        room: direct,
        sourceBotId: coder.id,
        triggeredByBotId: null,
        responseText: 'Please ask @ops and @chief to jump in.',
        currentHop: 0,
        bots,
      }),
      []
    );

    const group = {
      type: 'group' as const,
      autoRelay: true,
      maxRelayHops: 3,
      defaultBotId: coder.id,
      participantBotIds: [coder.id, ops.id, chief.id],
    };
    assert.deepEqual(
      selectAutoRelayTargets({
        room: group,
        sourceBotId: coder.id,
        triggeredByBotId: null,
        responseText: '@ops please verify this.',
        currentHop: 0,
        bots,
      }).map((item) => item.id),
      [ops.id]
    );
    assert.deepEqual(
      selectAutoRelayTargets({
        room: { ...group, autoRelay: false },
        sourceBotId: coder.id,
        triggeredByBotId: null,
        responseText: '@ops please verify this.',
        currentHop: 0,
        bots,
      }),
      []
    );
    assert.deepEqual(
      selectAutoRelayTargets({
        room: group,
        sourceBotId: coder.id,
        triggeredByBotId: null,
        responseText: '@ops please verify this.',
        currentHop: 3,
        bots,
      }),
      []
    );
    assert.deepEqual(
      selectAutoRelayTargets({
        room: group,
        sourceBotId: coder.id,
        triggeredByBotId: ops.id,
        responseText: 'Thanks @ops and back to @chief.',
        currentHop: 1,
        bots,
      }).map((item) => item.id),
      [chief.id]
    );
    assert.deepEqual(
      selectAutoRelayTargets({
        room: group,
        sourceBotId: coder.id,
        triggeredByBotId: null,
        responseText: '```\n@ops do not run\n```\nSee `@chief` too.',
        currentHop: 0,
        bots,
      }),
      []
    );
    assert.deepEqual(
      selectAutoRelayTargets({
        room: group,
        sourceBotId: coder.id,
        triggeredByBotId: null,
        responseText: '@ops @research @chief all look',
        currentHop: 0,
        bots,
      }).map((item) => item.id),
      [ops.id, research.id]
    );
  });

  it('adds nullable delegation columns without rewriting existing messages', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'takt-migrate-'));
    try {
      const dbPath = path.join(tmpDir, 'data', 'takt.db');
      fs.mkdirSync(path.dirname(dbPath), { recursive: true });
      const legacy = new Database(dbPath);
      legacy.exec(`
        CREATE TABLE messages (
          id TEXT PRIMARY KEY,
          room_id TEXT NOT NULL,
          sender_type TEXT NOT NULL,
          bot_id TEXT,
          run_id TEXT,
          triggered_by_bot_id TEXT,
          reply_to_message_id TEXT,
          relay_hop INTEGER NOT NULL DEFAULT 0,
          content_md TEXT NOT NULL DEFAULT '',
          attachments_json TEXT NOT NULL DEFAULT '[]',
          thoughts TEXT,
          traces_json TEXT NOT NULL DEFAULT '[]',
          segments_json TEXT NOT NULL DEFAULT '[]',
          usage_json TEXT,
          duration_seconds TEXT,
          status TEXT NOT NULL DEFAULT 'done',
          error_message TEXT,
          created_at TEXT NOT NULL,
          completed_at TEXT
        );
        INSERT INTO messages (id, room_id, sender_type, content_md, status, created_at)
        VALUES ('msg_old', 'room_x', 'user', 'legacy text', 'done', '2026-01-01T00:00:00.000Z');
      `);
      legacy.close();

      const opened = createDatabase(dbPath);
      const row = opened.sqlite
        .prepare(
          `SELECT content_md, status, delegation_kind, delegation_source_bot_id,
                  delegation_target_bot_id, delegation_targets_json
           FROM messages WHERE id = ?`
        )
        .get('msg_old') as {
        content_md: string;
        status: string;
        delegation_kind: string | null;
        delegation_source_bot_id: string | null;
        delegation_target_bot_id: string | null;
        delegation_targets_json: string | null;
      };
      assert.equal(row.content_md, 'legacy text');
      assert.equal(row.status, 'done');
      assert.equal(row.delegation_kind, null);
      assert.equal(row.delegation_source_bot_id, null);
      assert.equal(row.delegation_target_bot_id, null);
      assert.equal(row.delegation_targets_json, null);
      const count = opened.sqlite.prepare('SELECT COUNT(*) AS n FROM messages').get() as { n: number };
      assert.equal(count.n, 1);
      opened.sqlite.close();
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('copies legacy Agy session IDs into the harness-neutral session column', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'takt-session-migrate-'));
    try {
      const dbPath = path.join(tmpDir, 'data', 'takt.db');
      fs.mkdirSync(path.dirname(dbPath), { recursive: true });
      const legacy = new Database(dbPath);
      legacy.exec(`
        CREATE TABLE users (id TEXT PRIMARY KEY, name TEXT NOT NULL, username TEXT NOT NULL UNIQUE, password_hash TEXT NOT NULL, role TEXT NOT NULL DEFAULT 'owner', created_at TEXT NOT NULL);
        CREATE TABLE app_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
        CREATE TABLE bots (id TEXT PRIMARY KEY, handle TEXT NOT NULL UNIQUE, name TEXT NOT NULL, tagline TEXT NOT NULL DEFAULT '', color TEXT NOT NULL DEFAULT '#5B8DEF', cwd TEXT NOT NULL, agent_name TEXT, model TEXT, permission_mode TEXT NOT NULL DEFAULT 'workspace', system_rules TEXT NOT NULL DEFAULT '', is_active INTEGER NOT NULL DEFAULT 1, created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
        CREATE TABLE rooms (id TEXT PRIMARY KEY, title TEXT NOT NULL, type TEXT NOT NULL DEFAULT 'direct', parent_room_id TEXT, default_bot_id TEXT, participant_bot_ids_json TEXT NOT NULL DEFAULT '[]', auto_relay INTEGER NOT NULL DEFAULT 1, max_relay_hops INTEGER NOT NULL DEFAULT 3, created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
        CREATE TABLE room_bot_sessions (room_id TEXT NOT NULL, bot_id TEXT NOT NULL, agy_conversation_id TEXT, last_active_at TEXT, PRIMARY KEY(room_id, bot_id));
        INSERT INTO room_bot_sessions (room_id, bot_id, agy_conversation_id, last_active_at) VALUES ('room_legacy', 'bot_legacy', 'agy-conversation-123', '2026-01-01T00:00:00.000Z');
      `);
      legacy.close();

      const opened = createDatabase(dbPath);
      const row = opened.sqlite.prepare('SELECT conversation_id FROM room_bot_sessions').get() as { conversation_id: string };
      assert.equal(row.conversation_id, 'agy-conversation-123');
      opened.sqlite.close();
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});

describe('personal chat isolation and delegation markers', () => {
  it('keeps a personal thread to its own bot and still relays in groups', { timeout: 60_000 }, async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'takt-isolate-'));
    const dbPath = path.join(tmpDir, 'data', 'takt.db');
    const { db, sqlite } = createDatabase(dbPath);
    seedDefaultData(db, path.join(tmpDir, 'bots'));
    const runnerOverride = scriptedMockRunner(({ botHandle, prompt }) => {
      if (botHandle === '@coder' && /kolaborasi dan handoff review deploy/i.test(prompt)) {
        return { contentMd: 'Deployment reviewed. @ops please verify container memory limits and healthchecks.' };
      }
      if (botHandle === '@ops') {
        return { contentMd: 'Verified deployment container guardrails.' };
      }
      return { contentMd: 'Mock runner completed the request.' };
    });
    const { app, runner } = createTaktApp({ config: testConfig(tmpDir, dbPath), db, runnerOverride });

    try {
      const createCoder = await app.request('/api/bots', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ handle: '@coder', name: 'Coder', permissionMode: 'workspace' }),
      });
      assert.equal(createCoder.status, 201);
      const coder = ((await createCoder.json()) as { bot: ApiBot }).bot;

      const createOps = await app.request('/api/bots', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ handle: '@ops', name: 'Ops', permissionMode: 'sandbox' }),
      });
      assert.equal(createOps.status, 201);
      const ops = ((await createOps.json()) as { bot: ApiBot }).bot;

      const roomsRes = await app.request('/api/rooms');
      const rooms = ((await roomsRes.json()) as { rooms: ApiRoom[] }).rooms;
      const coderDm = rooms.find((room) => room.type === 'direct' && room.defaultBotId === coder.id);
      const chiefDm = rooms.find((room) => room.id === 'room_dm_chief');
      assert.ok(coderDm, 'coder DM should exist');
      assert.ok(chiefDm, 'chief DM should exist');

      const clamped = await app.request('/api/rooms', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          title: '@coder',
          type: 'direct',
          defaultBotId: coder.id,
          participantBotIds: [coder.id, ops.id, 'bot_chief'],
          autoRelay: true,
          maxRelayHops: 4,
        }),
      });
      assert.equal(clamped.status, 201);
      const clampedRoom = ((await clamped.json()) as { room: ApiRoom }).room;
      assert.equal(clampedRoom.autoRelay, false);
      assert.equal(clampedRoom.maxRelayHops, 0);
      assert.deepEqual(clampedRoom.participantBotIds, [coder.id]);

      const patched = await app.request(`/api/rooms/${coderDm.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          autoRelay: true,
          maxRelayHops: 5,
          participantBotIds: [coder.id, 'bot_chief', ops.id],
        }),
      });
      assert.equal(patched.status, 200);
      const patchedRoom = ((await patched.json()) as { room: ApiRoom }).room;
      assert.equal(patchedRoom.type, 'direct');
      assert.equal(patchedRoom.autoRelay, false);
      assert.equal(patchedRoom.maxRelayHops, 0);
      assert.deepEqual(patchedRoom.participantBotIds, [coder.id]);

      const beforeReject = await app.request(`/api/rooms/${coderDm.id}/messages`);
      const beforeCount = ((await beforeReject.json()) as { messages: ApiMessage[] }).messages.length;
      const rejected = await app.request(`/api/rooms/${coderDm.id}/messages`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          content: '@coder do this from chief',
          delegationSourceBotId: 'bot_chief',
        }),
      });
      assert.equal(rejected.status, 403);
      const rejectedBody = (await rejected.json()) as { error: string };
      assert.match(rejectedBody.error, /isolated/i);
      const afterReject = await app.request(`/api/rooms/${coderDm.id}/messages`);
      assert.equal(
        ((await afterReject.json()) as { messages: ApiMessage[] }).messages.length,
        beforeCount
      );

      const mentioned = await app.request(`/api/rooms/${coderDm.id}/messages`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          content: '@chief please join and @ops too',
          targetBotIds: ['bot_chief', ops.id],
        }),
      });
      assert.equal(mentioned.status, 201);
      const mentionedBody = (await mentioned.json()) as {
        runs: Array<{ botId: string }>;
        userMessage: ApiMessage;
      };
      assert.deepEqual(
        mentionedBody.runs.map((run) => run.botId),
        [coder.id]
      );
      assert.equal(mentionedBody.userMessage.delegation, null);

      const chiefMention = await app.request(`/api/rooms/${chiefDm.id}/messages`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          content: '@coder hello from the chief DM',
          targetBotIds: [coder.id],
        }),
      });
      assert.equal(chiefMention.status, 201);
      const chiefMentionBody = (await chiefMention.json()) as { runs: Array<{ botId: string }> };
      assert.deepEqual(
        chiefMentionBody.runs.map((run) => run.botId),
        ['bot_chief']
      );

      db.insert(messages)
        .values({
          id: 'msg_foreign_chief',
          roomId: coderDm.id,
          senderType: 'bot',
          botId: 'bot_chief',
          runId: null,
          triggeredByBotId: null,
          replyToMessageId: null,
          relayHop: 0,
          contentMd: 'I should not be answered as a second bot',
          thoughts: null,
          tracesJson: '[]',
          segmentsJson: '[]',
          usageJson: null,
          durationSeconds: null,
          status: 'done',
          errorMessage: null,
          createdAt: '2020-01-01T00:00:00.000Z',
        })
        .run();

      const replied = await app.request(`/api/rooms/${coderDm.id}/messages`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          content: 'continue with only you',
          replyToMessageId: 'msg_foreign_chief',
        }),
      });
      assert.equal(replied.status, 201);
      const repliedBody = (await replied.json()) as {
        runs: Array<{ botId: string }>;
        userMessage: ApiMessage;
      };
      assert.match(repliedBody.userMessage.contentMd, /continue with only you/);
      // A follow-up while Coder is still running is steered into that run, so the
      // response may not start a second bubble. It must never start another bot.
      assert.ok(repliedBody.runs.every((run) => run.botId === coder.id));

      const groupRes = await app.request('/api/rooms', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          title: 'war-room',
          type: 'group',
          defaultBotId: coder.id,
          participantBotIds: [coder.id, ops.id, 'bot_chief'],
          autoRelay: true,
          maxRelayHops: 3,
        }),
      });
      assert.equal(groupRes.status, 201);
      const group = ((await groupRes.json()) as { room: ApiRoom }).room;
      assert.equal(group.autoRelay, true);
      assert.equal(group.maxRelayHops, 3);
      assert.deepEqual(group.participantBotIds, [coder.id, ops.id, 'bot_chief']);

      const toggledOff = await app.request(`/api/rooms/${group.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ autoRelay: false }),
      });
      assert.equal(((await toggledOff.json()) as { room: ApiRoom }).room.autoRelay, false);
      const toggledOn = await app.request(`/api/rooms/${group.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ autoRelay: true, maxRelayHops: 3 }),
      });
      assert.equal(((await toggledOn.json()) as { room: ApiRoom }).room.autoRelay, true);

      const both = await app.request(`/api/rooms/${group.id}/messages`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ content: '@coder and @ops audit this deploy' }),
      });
      assert.equal(both.status, 201);
      const bothRuns = ((await both.json()) as { runs: Array<{ botId: string }> }).runs.map(
        (run) => run.botId
      );
      assert.deepEqual(bothRuns.sort(), [coder.id, ops.id].sort());

      await waitForIdle(runner);

      const relaySend = await app.request(`/api/rooms/${group.id}/messages`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ content: '@coder kolaborasi dan handoff review deploy' }),
      });
      assert.equal(relaySend.status, 201);

      const delegateSend = await app.request(`/api/rooms/${group.id}/messages`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          content: '@ops check the disk',
          delegationSourceBotId: 'bot_chief',
        }),
      });
      assert.equal(delegateSend.status, 201);
      const delegated = (await delegateSend.json()) as {
        userMessage: ApiMessage;
        runs: Array<{ botId: string; botMessage: ApiMessage }>;
      };
      assert.equal(delegated.userMessage.delegation?.kind, 'to');
      assert.equal(delegated.userMessage.delegation?.sourceBotId, 'bot_chief');
      assert.equal(delegated.userMessage.delegation?.targetBotId, ops.id);
      assert.deepEqual(
        delegated.runs.map((run) => run.botId),
        [ops.id]
      );
      assert.equal(delegated.runs[0].botMessage.delegation?.kind, 'from');
      assert.equal(delegated.runs[0].botMessage.delegation?.sourceBotId, ops.id);
      assert.equal(delegated.runs[0].botMessage.delegation?.targetBotId, 'bot_chief');

      await waitForIdle(runner);

      const coderHistory = (
        (await (await app.request(`/api/rooms/${coderDm.id}/messages`)).json()) as {
          messages: ApiMessage[];
          room: ApiRoom;
        }
      );
      const coderBotIds = coderHistory.messages
        .filter((message) => message.senderType === 'bot' && message.createdAt !== '2020-01-01T00:00:00.000Z')
        .map((message) => message.botId);
      assert.ok(coderBotIds.length > 0);
      assert.ok(coderBotIds.every((id) => id === coder.id));
      assert.equal(
        coderHistory.messages.some(
          (message) => message.senderType === 'bot' && message.botId !== coder.id && message.botId !== 'bot_chief'
        ),
        false
      );
      assert.equal(
        coderHistory.messages.filter((message) => message.botId === 'bot_chief').length,
        1
      );
      assert.deepEqual(coderHistory.room.participantBotIds, [coder.id]);

      const chiefHistory = (
        (await (await app.request(`/api/rooms/${chiefDm.id}/messages`)).json()) as {
          messages: ApiMessage[];
        }
      ).messages;
      assert.ok(chiefHistory.some((message) => message.botId === 'bot_chief'));
      assert.equal(
        chiefHistory.some((message) => message.botId && message.botId !== 'bot_chief'),
        false
      );

      const groupHistory = (
        (await (await app.request(`/api/rooms/${group.id}/messages`)).json()) as {
          messages: ApiMessage[];
        }
      ).messages;
      const relayed = groupHistory.find(
        (message) =>
          message.botId === ops.id &&
          message.triggeredByBotId === coder.id &&
          message.relayHop === 1
      );
      assert.ok(relayed, 'group auto-relay should still hand off to @ops');
      assert.equal(relayed.delegation?.kind, 'from');
      assert.equal(relayed.delegation?.sourceBotId, ops.id);
      assert.equal(relayed.delegation?.targetBotId, coder.id);
      const handoff = groupHistory.find(
        (message) => message.botId === coder.id && message.delegation?.kind === 'to'
      );
      assert.ok(handoff, 'the handing bot message should be marked Message to');
      assert.equal(handoff.delegation?.sourceBotId, coder.id);
      assert.equal(handoff.delegation?.targetBotId, ops.id);

      const delegatedResult = groupHistory.find(
        (message) =>
          message.botId === ops.id &&
          message.delegation?.kind === 'from' &&
          message.delegation.targetBotId === 'bot_chief'
      );
      assert.ok(delegatedResult, 'delegate result should be Message from the worker');

      const exported = await (await app.request(`/api/rooms/${group.id}/export`)).text();
      assert.match(exported, /Message to Ops Â· from Coder/);
      assert.match(exported, /Message from Ops Â· to Coder/);
      assert.match(exported, /Message to Ops Â· from Chief of Staff/);
      assert.match(exported, /Message from Ops Â· to Chief of Staff/);

      db.insert(messages)
        .values({
          id: 'msg_legacy_relay',
          roomId: group.id,
          senderType: 'bot',
          botId: coder.id,
          runId: null,
          triggeredByBotId: ops.id,
          replyToMessageId: null,
          relayHop: 1,
          contentMd: 'Legacy relay body',
          thoughts: null,
          tracesJson: '[]',
          segmentsJson: '[]',
          usageJson: null,
          durationSeconds: null,
          status: 'done',
          errorMessage: null,
          createdAt: '2019-01-01T00:00:00.000Z',
        })
        .run();
      const legacyList = (
        (await (await app.request(`/api/rooms/${group.id}/messages`)).json()) as {
          messages: ApiMessage[];
        }
      ).messages;
      const legacy = legacyList.find((message) => message.id === 'msg_legacy_relay');
      assert.ok(legacy);
      assert.equal(legacy.delegation, null);
      assert.equal(legacy.triggeredByBotId, ops.id);
      const legacyExport = await (await app.request(`/api/rooms/${group.id}/export`)).text();
      assert.match(legacyExport, /Legacy relay body/);
      assert.match(legacyExport, /relay from @ops/);
    } finally {
      sqlite.close();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('does not let a routine post into another bot personal chat', { timeout: 60_000 }, async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'takt-routine-iso-'));
    const dbPath = path.join(tmpDir, 'data', 'takt.db');
    const { db, sqlite } = createDatabase(dbPath);
    seedDefaultData(db, path.join(tmpDir, 'bots'));
    const { app, runner } = createTaktApp({ config: testConfig(tmpDir, dbPath), db, runnerOverride: new MockAgentRunner() });

    try {
      const createCoder = await app.request('/api/bots', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ handle: '@coder', name: 'Coder', permissionMode: 'workspace' }),
      });
      const coder = ((await createCoder.json()) as { bot: ApiBot }).bot;
      const createOps = await app.request('/api/bots', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ handle: '@ops', name: 'Ops', permissionMode: 'sandbox' }),
      });
      const ops = ((await createOps.json()) as { bot: ApiBot }).bot;
      const rooms = (
        (await (await app.request('/api/rooms')).json()) as { rooms: ApiRoom[] }
      ).rooms;
      const coderDm = rooms.find((room) => room.type === 'direct' && room.defaultBotId === coder.id);
      const opsDm = rooms.find((room) => room.type === 'direct' && room.defaultBotId === ops.id);
      assert.ok(coderDm && opsDm);

      const routineRes = await app.request('/api/routines', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: 'Ops digest',
          botId: ops.id,
          roomId: coderDm.id,
          triggerType: 'schedule',
          schedule: '@every 1h',
          reportTarget: 'room',
          prompt: 'Report the disk status',
        }),
      });
      assert.equal(routineRes.status, 201);
      const routineId = ((await routineRes.json()) as { routine: { id: string } }).routine.id;
      const runRes = await app.request(`/api/routines/${routineId}/run`, { method: 'POST' });
      assert.equal(runRes.status, 200);
      const runBody = (await runRes.json()) as { status: string; messageId?: string };
      assert.equal(runBody.status, 'ok');
      assert.ok(runBody.messageId);

      const threadRes = await app.request('/api/routines', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: 'Ops thread',
          botId: ops.id,
          roomId: coderDm.id,
          triggerType: 'schedule',
          schedule: '@every 1h',
          reportTarget: 'new_thread',
          prompt: 'Open a fresh status note',
        }),
      });
      assert.equal(threadRes.status, 201);
      const threadId = ((await threadRes.json()) as { routine: { id: string } }).routine.id;
      const threadRun = await app.request(`/api/routines/${threadId}/run`, { method: 'POST' });
      assert.equal(threadRun.status, 200);

      await waitForIdle(runner);

      const coderMessages = (
        (await (await app.request(`/api/rooms/${coderDm.id}/messages`)).json()) as {
          messages: ApiMessage[];
        }
      ).messages;
      assert.equal(
        coderMessages.some((message) => message.botId === ops.id),
        false
      );
      const refreshedRooms = (
        (await (await app.request('/api/rooms')).json()) as { rooms: ApiRoom[] }
      ).rooms;
      assert.equal(
        refreshedRooms.some((room) => room.parentRoomId === coderDm.id),
        false
      );
      const opsMessages = (
        (await (await app.request(`/api/rooms/${opsDm.id}/messages`)).json()) as {
          messages: ApiMessage[];
        }
      ).messages;
      assert.ok(opsMessages.some((message) => message.senderType === 'bot' && message.botId === ops.id));
      assert.ok(opsMessages.every((message) => message.botId === null || message.botId === ops.id));
    } finally {
      sqlite.close();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('rejects a bot token posting into a personal chat without a delegation source', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'takt-bot-origin-'));
    const dbPath = path.join(tmpDir, 'data', 'takt.db');
    const { db, sqlite } = createDatabase(dbPath);
    seedDefaultData(db, path.join(tmpDir, 'bots'));
    const { app, runner } = createTaktApp({ config: testConfig(tmpDir, dbPath), db, runnerOverride: new MockAgentRunner() });

    try {
      const before = sqlite
        .prepare('select count(*) as n from messages where room_id = ?')
        .get('room_dm_chief') as { n: number };
      const injected = await app.request('/api/rooms/room_dm_chief/messages', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: 'Bearer test-internal',
        },
        body: JSON.stringify({ content: 'pretend the user asked for this' }),
      });
      assert.equal(injected.status, 403);
      const body = (await injected.json()) as { error: string };
      assert.match(body.error, /isolated/i);
      const after = sqlite
        .prepare('select count(*) as n from messages where room_id = ?')
        .get('room_dm_chief') as { n: number };
      assert.equal(after.n, before.n);

      const groupRes = await app.request('/api/rooms', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          title: 'handoff',
          type: 'group',
          defaultBotId: 'bot_chief',
          participantBotIds: ['bot_chief'],
          autoRelay: true,
          maxRelayHops: 3,
        }),
      });
      assert.equal(groupRes.status, 201);
      const group = ((await groupRes.json()) as { room: ApiRoom }).room;
      const allowed = await app.request(`/api/rooms/${group.id}/messages`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: 'Bearer test-internal',
        },
        body: JSON.stringify({
          content: 'status check',
          delegationSourceBotId: 'bot_chief',
        }),
      });
      assert.equal(allowed.status, 201);
      await waitForIdle(runner);
    } finally {
      sqlite.close();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('stops a takt_delegate chain once the hop cap is reached', { timeout: 30_000 }, async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'takt-delegate-cap-'));
    const dbPath = path.join(tmpDir, 'data', 'takt.db');
    const { db, sqlite } = createDatabase(dbPath);
    seedDefaultData(db, path.join(tmpDir, 'bots'));
    const runnerOverride = scriptedMockRunner(({ prompt }) =>
      /slow-test/i.test(prompt)
        ? { contentMd: 'Completed slow test run cleanly.', delayMs: 1200 }
        : { contentMd: 'Mock runner completed the request.' }
    );
    const { app, runner } = createTaktApp({ config: testConfig(tmpDir, dbPath), db, runnerOverride });

    try {
      const groupRes = await app.request('/api/rooms', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          title: 'ping-pong',
          type: 'group',
          defaultBotId: 'bot_chief',
          participantBotIds: ['bot_chief'],
          autoRelay: false,
          maxRelayHops: 3,
        }),
      });
      assert.equal(groupRes.status, 201);
      const group = ((await groupRes.json()) as { room: ApiRoom }).room;

      const started = await app.request(`/api/rooms/${group.id}/messages`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ content: 'slow-test hold this run' }),
      });
      assert.equal(started.status, 201);

      let activeId: string | null = null;
      for (let i = 0; i < 40 && !activeId; i++) {
        const row = sqlite
          .prepare(
            `select id from messages where room_id = ? and bot_id = ? and status in ('queued', 'streaming')`
          )
          .get(group.id, 'bot_chief') as { id: string } | undefined;
        if (row) activeId = row.id;
        else await new Promise((resolve) => setTimeout(resolve, 50));
      }
      assert.ok(activeId, 'chief should still be mid-run');
      sqlite.prepare('update messages set relay_hop = 3 where id = ?').run(activeId);

      const before = sqlite
        .prepare('select count(*) as n from messages where room_id = ?')
        .get(group.id) as { n: number };
      const capped = await app.request(`/api/rooms/${group.id}/messages`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: 'Bearer test-internal',
        },
        body: JSON.stringify({
          content: 'delegate again',
          delegationSourceBotId: 'bot_chief',
        }),
      });
      assert.equal(capped.status, 429);
      const cappedBody = (await capped.json()) as { error: string };
      assert.match(cappedBody.error, /limit/i);
      const after = sqlite
        .prepare('select count(*) as n from messages where room_id = ?')
        .get(group.id) as { n: number };
      assert.equal(after.n, before.n);

      await waitForIdle(runner);
    } finally {
      sqlite.close();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('delivers a blocked routine to #hq, and records an error when nowhere is left', { timeout: 60_000 }, async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'takt-routine-fallback-'));
    const dbPath = path.join(tmpDir, 'data', 'takt.db');
    const { db, sqlite } = createDatabase(dbPath);
    seedDefaultData(db, path.join(tmpDir, 'bots'));
    const { app, runner } = createTaktApp({ config: testConfig(tmpDir, dbPath), db, runnerOverride: new MockAgentRunner() });

    try {
      const createCoder = await app.request('/api/bots', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ handle: '@coder', name: 'Coder', permissionMode: 'workspace' }),
      });
      const coder = ((await createCoder.json()) as { bot: ApiBot }).bot;
      const createOps = await app.request('/api/bots', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ handle: '@ops', name: 'Ops', permissionMode: 'sandbox' }),
      });
      const ops = ((await createOps.json()) as { bot: ApiBot }).bot;
      const rooms = (
        (await (await app.request('/api/rooms')).json()) as { rooms: ApiRoom[] }
      ).rooms;
      const coderDm = rooms.find((room) => room.type === 'direct' && room.defaultBotId === coder.id);
      const opsDm = rooms.find((room) => room.type === 'direct' && room.defaultBotId === ops.id);
      assert.ok(coderDm && opsDm);

      const removed = await app.request(`/api/rooms/${opsDm.id}`, { method: 'DELETE' });
      assert.equal(removed.status, 200);

      const routineRes = await app.request('/api/routines', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: 'Ops nowhere',
          botId: ops.id,
          roomId: coderDm.id,
          triggerType: 'schedule',
          schedule: '@every 1h',
          reportTarget: 'room',
          prompt: 'Report the disk status',
        }),
      });
      assert.equal(routineRes.status, 201);
      const routineId = ((await routineRes.json()) as { routine: { id: string } }).routine.id;
      const landed = await app.request(`/api/routines/${routineId}/run`, { method: 'POST' });
      assert.equal(landed.status, 200);
      const landedBody = (await landed.json()) as { status: string; error?: string; messageId?: string };
      // room_hq is now Chief of Staff's personal 1-on-1 chat, so another bot's blocked routine
      // must NOT leak into room_hq or coderDm and should cleanly record an undelivered error.
      assert.equal(landedBody.status, 'error');
      assert.equal(landedBody.messageId, undefined);
      assert.match(landedBody.error ?? '', /not delivered/i);

      const hqMessages = (
        (await (await app.request('/api/rooms/room_hq/messages')).json()) as {
          messages: ApiMessage[];
        }
      ).messages;
      assert.equal(
        hqMessages.some((message) => message.botId === ops.id),
        false
      );
      const coderMessages = (
        (await (await app.request(`/api/rooms/${coderDm.id}/messages`)).json()) as {
          messages: ApiMessage[];
        }
      ).messages;
      assert.equal(
        coderMessages.some((message) => message.botId === ops.id),
        false
      );

      await waitForIdle(runner);
    } finally {
      sqlite.close();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
