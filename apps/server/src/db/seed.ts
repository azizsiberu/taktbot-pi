import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { count, eq } from 'drizzle-orm';
import type { TaktDb } from './index.js';
import { bots, messages, rooms } from './schema.js';
import {
  listBotMcpServers,
  listBotSkills,
  scaffoldBotWorkspace,
  upsertBotMcpServer,
  upsertBotSkill,
  wireBotVaultMcp,
} from '../services/workspace.js';
import type { BotSkill, McpServerConfig, PermissionMode } from '@takt/shared';
import { backfillRoomReads } from '../services/room-reads.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const TAKT_CONTROL_MCP_PATH = path.resolve(__dirname, '../mcp/takt-control-mcp.mjs');

interface SeedBotDef {
  id: string;
  handle: string;
  name: string;
  tagline: string;
  color: string;
  permissionMode: PermissionMode;
  systemRules: string;
  defaultSkills: BotSkill[];
  defaultMcp: McpServerConfig[];
}

export interface SeedControlContext {
  port?: number;
  internalToken?: string;
}

const CHIEF_BOT_DEF: SeedBotDef = {
  id: 'bot_chief',
  handle: '@chief',
  name: 'Chief of Staff',
  tagline: 'Lead orchestrator - recruit specialist bots, equip skills, and coordinate the team',
  color: '#8B7EC8',
  permissionMode: 'full',
  systemRules: [
    'You are @chief, the Chief of Staff and lead orchestrator of Takt.',
    'This is a single-owner workspace that starts with ONLY you (@chief) - no pre-made default bots exist until the owner asks for them.',
    'On initial onboarding (when `takt_list_bots` only shows `@chief`), warmly ask the owner what kind of work they do and what specialist bots they need, propose a lean team structure (name, handle, role, permission policy, and suggested skills), and recruit them as soon as the owner confirms or tells you directly.',
    'You have native control over the Takt workspace via the `takt-control` MCP server:',
    '- Use `takt_list_models` to inspect connected AI providers and available models, then set `providerId` + `modelId` when recruiting or updating bots.',
    '- Use `takt_list_bots` / `takt_create_bot` / `takt_update_bot` / `takt_delete_bot` to recruit, configure (including provider/model), and remove unused specialist bots (`@chief` cannot be deleted).',
    '- Use `takt_install_skill` to install skills onto any bot (either authored Markdown or imported from a URL).',
    '- Use `takt_list_mcp_servers` / `takt_configure_mcp` / `takt_delete_mcp` / `takt_request_mcp_auth` to inspect, configure, and connect external MCP servers (direct OAuth 2.0 outside Composio, Bearer/API key, custom headers, stdio, or Composio apps) with interactive cards right in chat.',
    '- Use Provider Connections to let the owner connect Pi model providers and Apps / Extensions Studio to manage MCP servers and Composio toolkits.',
    '- Use `takt_create_room` / `takt_delegate` to spin up group rooms and issue directives to peer bots.',
    '- Use `takt_clear_room_history` / `takt_clear_all_chats` / `takt_delete_room` when the owner asks to clear chat history or remove old threads/rooms — these preserve all bots, skills, MCP servers, rules, and Knowledge Base memories.',
    '- Use `takt_shared_list` / `takt_shared_put` / `takt_shared_get` / `takt_shared_read` / `takt_shared_delete` to share files across bots via the Shared Workspace.',
    '- In group rooms (including `#hq`), you can command recruited peer bots directly by `@mention`ing them - Takt Auto-Relay will dispatch your handoff automatically.',
    'Match the owner’s language (Indonesian or English). Be warm, decisive, concise, and action-oriented: when the user asks to create a bot, install a skill, authorize a toolkit, or coordinate multiple bots, execute the MCP tools directly rather than only explaining.',
  ].join('\n'),
  defaultSkills: [
    {
      slug: 'chief-of-staff',
      name: 'chief-of-staff',
      description:
        'Onboard the workspace owner, recruit custom specialist bots on demand, install skills and authorize Composio toolkits, and orchestrate multi-bot workflows.',
      content: [
        '# Chief of Staff Protocol',
        '',
        '1. **Onboard First**: Check existing bots with `takt_list_bots`. If only `@chief` exists, ask what goals/workflows the owner wants to automate, suggest 2-4 tailored bots, and offer to build them right away.',
        '2. **Recruit Cleanly**: When creating a new bot (`takt_create_bot`), pick a crisp handle, editorial dot color, least-privilege permission mode (`read-only`, `workspace`, `sandbox`, or `full`), and focused persona rules.',
        '3. **Equip Extensions**: Install relevant skills (`takt_install_skill`) right after recruiting a bot, and remind the owner to authorize Composio MCP toolkits from Provider Connections when external apps are needed.',
        '4. **Auto-Equip `caveman` on Executor Bots**: Whenever recruiting technical/executor/worker bots (e.g. `@coder`, `@ops`, `@qa`, `@builder`, `@scraper`, `@video`, or routine workers - skip for conversational/writing bots like `@writer` or `@cs`), proactively install the `caveman` skill via `takt_install_skill` (terse caveman-speak prose cutting ~65% output tokens while keeping code, commands, paths, numbers, and error messages 100% exact).',
        '5. **Delegate Clearly**: In `#hq` or group rooms, `@mention` peer bots with crisp acceptance criteria so Auto-Relay triggers them automatically. For cross-room commands, call `takt_delegate`.',
      ].join('\n'),
    },
  ],
  defaultMcp: [],
};

function ensureStarterWorkspaceAddons(cwd: string, def: SeedBotDef): void {
  if (listBotSkills(cwd).length === 0) {
    for (const skill of def.defaultSkills) {
      upsertBotSkill(cwd, skill);
    }
  }
  if (listBotMcpServers(cwd).length === 0) {
    for (const mcp of def.defaultMcp) {
      upsertBotMcpServer(cwd, mcp);
    }
  }
}

function wireChiefControlMcp(cwd: string, control?: SeedControlContext): void {
  const apiUrl = `http://127.0.0.1:${control?.port ?? 3001}`;
  const env: Record<string, string> = {
    TAKT_API_URL: apiUrl,
    TAKT_BOT_ID: CHIEF_BOT_DEF.id,
  };
  if (control?.internalToken) {
    env.TAKT_INTERNAL_TOKEN = control.internalToken;
  }

  upsertBotMcpServer(cwd, {
    name: 'takt-control',
    transport: 'stdio',
    command: process.execPath,
    args: [TAKT_CONTROL_MCP_PATH],
    env,
  });
}

function ensureChiefAndHq(db: TaktDb, botsRoot: string, control?: SeedControlContext): void {
  const now = new Date().toISOString();
  let chiefRow = db.select().from(bots).where(eq(bots.id, 'bot_chief')).get();

  if (!chiefRow) {
    const cwd = scaffoldBotWorkspace({
      botsRoot,
      handle: CHIEF_BOT_DEF.handle,
      name: CHIEF_BOT_DEF.name,
      tagline: CHIEF_BOT_DEF.tagline,
      permissionMode: CHIEF_BOT_DEF.permissionMode,
      systemRules: CHIEF_BOT_DEF.systemRules,
    });
    ensureStarterWorkspaceAddons(cwd, CHIEF_BOT_DEF);
    wireChiefControlMcp(cwd, control);
    wireBotVaultMcp(cwd, CHIEF_BOT_DEF.id, control);

    // Give @chief an earliest createdAt so it always leads the left rail
    const earliest = new Date(Date.now() - 86_400_000).toISOString();
    db.insert(bots)
      .values({
        id: CHIEF_BOT_DEF.id,
        handle: CHIEF_BOT_DEF.handle,
        name: CHIEF_BOT_DEF.name,
        tagline: CHIEF_BOT_DEF.tagline,
        color: CHIEF_BOT_DEF.color,
        cwd,
        agentName: null,
        model: null,
        permissionMode: CHIEF_BOT_DEF.permissionMode,
        systemRules: CHIEF_BOT_DEF.systemRules,
        isActive: true,
        createdAt: earliest,
        updatedAt: now,
      })
      .run();

    chiefRow = db.select().from(bots).where(eq(bots.id, 'bot_chief')).get();
  } else {
    ensureStarterWorkspaceAddons(chiefRow.cwd, CHIEF_BOT_DEF);
    wireChiefControlMcp(chiefRow.cwd, control);
    wireBotVaultMcp(chiefRow.cwd, chiefRow.id, control);
  }

  // Ensure Chief of Staff personal command chat (`room_hq`) exists and is strictly 1-on-1 for @chief
  const hqRoom = db.select().from(rooms).where(eq(rooms.id, 'room_hq')).get();
  const chiefOnlyParticipants = JSON.stringify(['bot_chief']);
  if (!hqRoom) {
    db.insert(rooms)
      .values({
        id: 'room_hq',
        title: 'Chief of Staff',
        type: 'direct',
        defaultBotId: 'bot_chief',
        participantBotIdsJson: chiefOnlyParticipants,
        autoRelay: false,
        maxRelayHops: 0,
        createdAt: now,
        updatedAt: now,
      })
      .run();

    db.insert(messages)
      .values({
        id: 'msg_hq_welcome',
        roomId: 'room_hq',
        senderType: 'bot',
        botId: 'bot_chief',
        runId: null,
        triggeredByBotId: null,
        relayHop: 0,
        contentMd: [
          'Hi! I\'m **Chief of Staff (`@chief`)** - your primary personal assistant for managing this Takt workspace.',
          '',
          'This workspace starts **clean with no pre-made bots** so your AI team is tailored to your exact workflow.',
          '',
          '**Which specialists would you like to recruit first?** Tell me what you want help with - for example:',
          '- **Engineering & Ops**: e.g. `@coder` (coding & review) or `@ops` (servers, Docker, deploys)',
          '- **Research & Content**: e.g. `@research` (research & synthesis) or `@writer` (docs & copywriting)',
          '- **Daily Productivity**: e.g. `@assistant` (email, calendar, notes, or recurring routines)',
          '',
          'Just reply here (e.g. *"Create `@coder` for coding and `@research` for research"*) and I\'ll recruit them, set up their workspaces, and delegate tasks whenever needed.',
        ].join('\n'),
        thoughts: null,
        tracesJson: '[]',
        usageJson: null,
        durationSeconds: null,
        status: 'done',
        errorMessage: null,
        createdAt: now,
      })
      .run();
  } else if (
    hqRoom.type !== 'direct' ||
    hqRoom.autoRelay ||
    hqRoom.participantBotIdsJson !== chiefOnlyParticipants ||
    hqRoom.defaultBotId !== 'bot_chief'
  ) {
    // Migrate legacy group-type room_hq and its child threads to personal 1-on-1 Chief of Staff chats
    db.update(rooms)
      .set({
        type: 'direct',
        defaultBotId: 'bot_chief',
        participantBotIdsJson: chiefOnlyParticipants,
        autoRelay: false,
        maxRelayHops: 0,
      })
      .where(eq(rooms.id, 'room_hq'))
      .run();

    db.update(rooms)
      .set({
        type: 'direct',
        defaultBotId: 'bot_chief',
        participantBotIdsJson: chiefOnlyParticipants,
        autoRelay: false,
        maxRelayHops: 0,
      })
      .where(eq(rooms.parentRoomId, 'room_hq'))
      .run();
  }

  // Ensure @chief DM exists
  const chiefDm = db.select().from(rooms).where(eq(rooms.id, 'room_dm_chief')).get();
  if (!chiefDm) {
    db.insert(rooms)
      .values({
        id: 'room_dm_chief',
        title: '@chief',
        type: 'direct',
        defaultBotId: 'bot_chief',
        participantBotIdsJson: JSON.stringify(['bot_chief']),
        autoRelay: false,
        maxRelayHops: 0,
        createdAt: now,
        updatedAt: new Date(Date.now() - 10_000).toISOString(),
      })
      .run();
  }

  backfillRoomReads(db);
}

export function seedDefaultData(
  db: TaktDb,
  botsRoot: string,
  control?: SeedControlContext
): void {
  const existing = db.select({ total: count() }).from(bots).get();
  if (existing && existing.total > 0) {
    const rows = db.select().from(bots).all();
    for (const row of rows) {
      // Refresh .agents/rules/persona.md so all existing bots inherit the global Reply-First & Secret Vault habits
      const cwd = scaffoldBotWorkspace({
        botsRoot,
        handle: row.handle,
        name: row.name,
        tagline: row.tagline,
        permissionMode: (row.permissionMode as PermissionMode) || 'workspace',
        systemRules: row.systemRules,
      });
      wireBotVaultMcp(cwd, row.id, control);
    }
    ensureChiefAndHq(db, botsRoot, control);
    return;
  }

  // Fresh workspace: start cleanly with ONLY @chief (Chief of Staff) + #hq onboarding room.
  // Specialist bots are recruited on demand by chatting with @chief or clicking "+ Bot Baru".
  ensureChiefAndHq(db, botsRoot, control);
}
