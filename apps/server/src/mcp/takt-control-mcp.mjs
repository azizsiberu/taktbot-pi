#!/usr/bin/env node
/**
 * Takt Control MCP Server (stdio JSON-RPC 2.0)
 *
 * Attached automatically to `@chief` (Chief of Staff) via `.agents/mcp_config.json`.
 * Lets @chief create/update bots, install skills (library, custom, or URL),
 * install skills, create rooms, and delegate commands to peer bots.
 */
import readline from 'node:readline';

const API_URL = (process.env.TAKT_API_URL || 'http://127.0.0.1:3001').replace(/\/+$/, '');
const INTERNAL_TOKEN = process.env.TAKT_INTERNAL_TOKEN || '';

const TOOLS = [
  {
    name: 'takt_delegate_task',
    description: 'Assign a task to a bot in that bot\'s project thread, or hand off group work to your own personal chat by targeting yourself. Sends only the brief, never personal history. The same project reuses the same thread. The final result is automatically reported to this source chat. Use this instead of takt_delegate for personal handoffs.',
    inputSchema: { type: 'object', properties: {
      bot: { type: 'string', description: 'Target bot handle, name or ID; use your own handle to continue in personal chat.' },
      prompt: { type: 'string', description: 'Self-contained task brief, relevant context, references and acceptance criteria.' },
      requestKey: { type: 'string', description: 'Stable unique key for this task. Reuse the same key when retrying to avoid duplicates.' },
      project: { type: 'string', description: 'Stable project name. Follow-up work for the same project must reuse this name so the existing thread is continued.' },
      threadId: { type: 'string', description: 'Existing thread id from takt_list_bot_threads. Pass it to continue that thread.' },
      newThread: { type: 'boolean', description: 'Set true only when the user explicitly wants a new project thread. Otherwise omit it and the latest matching project thread is reused.' },
      knowledgeRefs: { type: 'array', items: { type: 'string' }, description: 'Optional list of Knowledge Base entry slugs or IDs from Global or this Room to attach directly to the task brief.' },
    }, required: ['bot', 'prompt', 'requestKey'] },
  },
  {
    name: 'takt_list_bot_threads',
    description: 'List a bot\'s task threads (not the private root chat) so you can continue the same project instead of opening a new thread.',
    inputSchema: { type: 'object', properties: {
      bot: { type: 'string', description: 'Bot handle, name or ID.' },
    }, required: ['bot'] },
  },
  {
    name: 'takt_get_task',
    description: 'Check a task status in this chat: queued, in_progress, completed, failed or canceled. Does not read other personal chat history.',
    inputSchema: { type: 'object', properties: { taskId: { type: 'string' } }, required: ['taskId'] },
  },
  {
    name: 'takt_steer_task',
    description: 'Steer or revise an active delegated task in-flight without starting from scratch. Stops the current worker turn and immediately resumes the same conversation with the revision.',
    inputSchema: {
      type: 'object',
      properties: {
        taskId: { type: 'string', description: 'Active task ID to revise' },
        instruction: { type: 'string', description: 'New revision or steering instruction from the user' },
      },
      required: ['taskId', 'instruction'],
    },
  },
  {
    name: 'takt_cancel_task',
    description: 'Cancel an active delegated task when the user asks to stop or abort it.',
    inputSchema: {
      type: 'object',
      properties: {
        taskId: { type: 'string', description: 'Active task ID to cancel' },
      },
      required: ['taskId'],
    },
  },
  {
    name: 'takt_start_job',
    description: 'Start a long-running shell command (ffmpeg, video render, build, Python/Whisper, etc.) in the background managed by Takt server so it never hits print timeout. Immediately returns jobId so you can reply briefly to the user. Takt automatically wakes you once when the job completes or fails to deliver the final report.',
    inputSchema: {
      type: 'object',
      properties: {
        label: { type: 'string', description: 'Short human-readable job label (e.g. "Render video TikTok")' },
        command: { type: 'string', description: 'Shell command to execute in the background' },
        cwd: { type: 'string', description: 'Optional working directory relative to your bot workspace' },
      },
      required: ['label', 'command'],
    },
  },
  {
    name: 'takt_list_jobs',
    description: 'List active or recent background jobs in the current chat room.',
    inputSchema: {
      type: 'object',
      properties: {
        activeOnly: { type: 'boolean', description: 'If true, only list currently running jobs' },
      },
    },
  },
  {
    name: 'takt_job_status',
    description: 'Check the status and recent log tail of a background job.',
    inputSchema: {
      type: 'object',
      properties: {
        jobId: { type: 'string', description: 'Background job ID' },
        tail: { type: 'number', description: 'Number of log lines from the end (default 60)' },
      },
      required: ['jobId'],
    },
  },
  {
    name: 'takt_update_job_followup',
    description: 'Attach a user revision or follow-up note to a currently running background job so it will be applied automatically when the job finishes.',
    inputSchema: {
      type: 'object',
      properties: {
        jobId: { type: 'string', description: 'Background job ID' },
        note: { type: 'string', description: 'Revision or follow-up instruction to apply after job completion' },
      },
      required: ['jobId', 'note'],
    },
  },
  {
    name: 'takt_cancel_job',
    description: 'Stop/cancel a running background job when the user asks to abort or restart it with revised parameters.',
    inputSchema: {
      type: 'object',
      properties: {
        jobId: { type: 'string', description: 'Background job ID to cancel' },
      },
      required: ['jobId'],
    },
  },
  {
    name: 'takt_list_models',
    description:
      'List all connected AI providers (OAuth, API key, or custom endpoints) and their available models in Takt. Always call this before creating or updating a bot model so you pick a valid connected providerId and modelId.',
    inputSchema: {
      type: 'object',
      properties: {
        providerId: {
          type: 'string',
          description: 'Optional provider ID filter (e.g. openai-codex, anthropic, google, github-copilot)',
        },
        refresh: {
          type: 'boolean',
          description: 'Set true to force refresh models from connected providers',
        },
      },
    },
  },
  {
    name: 'takt_list_bots',
    description: 'List all bots currently configured in Takt, including their handle, role, providerId, modelId, model, and permission policy.',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'takt_create_bot',
    description:
      'Create a new specialist bot in Takt and auto-scaffold its isolated workspace and DM room. Call takt_list_models first to pick a connected providerId and modelId.',
    inputSchema: {
      type: 'object',
      properties: {
        handle: { type: 'string', description: 'Bot handle, e.g. @designer or @qa' },
        name: { type: 'string', description: 'Display name, e.g. Designer' },
        tagline: { type: 'string', description: 'Short one-line specialty description' },
        color: {
          type: 'string',
          description: 'Editorial hex dot color (#5B8DEF, #D4A359, #5FA777, #C97A63, #8B7EC8, #6CA0A8)',
        },
        permissionMode: {
          type: 'string',
          enum: ['read-only', 'workspace', 'sandbox', 'full'],
          description: 'Tool permission policy for the new bot',
        },
        providerId: {
          type: 'string',
          description: 'Connected provider ID from takt_list_models (e.g. openai-codex, anthropic, google)',
        },
        modelId: {
          type: 'string',
          description: 'Model ID from takt_list_models for the chosen provider (e.g. gpt-5.3-codex, claude-sonnet-4-5)',
        },
        model: {
          type: 'string',
          description: 'Optional shorthand "providerId/modelId" if providerId and modelId are not passed separately',
        },
        systemRules: { type: 'string', description: 'Detailed persona rules written to .agents/rules/persona.md' },
      },
      required: ['handle', 'name'],
    },
  },
  {
    name: 'takt_update_bot',
    description:
      'Update an existing bot by handle (e.g. @coder) or ID, including changing its connected providerId and modelId, name, tagline, permissionMode, or systemRules. Call takt_list_models first to verify connected providers and models.',
    inputSchema: {
      type: 'object',
      properties: {
        bot: { type: 'string', description: 'Bot handle (e.g. @coder) or bot ID' },
        name: { type: 'string' },
        tagline: { type: 'string' },
        providerId: {
          type: 'string',
          description: 'Connected provider ID from takt_list_models (pass null with modelId: null to clear)',
        },
        modelId: {
          type: 'string',
          description: 'Model ID from takt_list_models for the chosen provider',
        },
        model: {
          type: 'string',
          description: 'Optional shorthand "providerId/modelId"',
        },
        permissionMode: { type: 'string', enum: ['read-only', 'workspace', 'sandbox', 'full'] },
        systemRules: { type: 'string' },
      },
      required: ['bot'],
    },
  },
  {
    name: 'takt_delete_bot',
    description:
      'Delete an unused specialist bot by handle (e.g. @oldbot) or ID, cleaning up its DM rooms and group room memberships. Never deletes @chief (Chief of Staff). Optionally delete its workspace directory.',
    inputSchema: {
      type: 'object',
      properties: {
        bot: { type: 'string', description: 'Bot handle (e.g. @oldbot), name, or ID' },
        deleteWorkspace: {
          type: 'boolean',
          description: 'If true, also remove the bot workspace directory from disk (default false)',
        },
      },
      required: ['bot'],
    },
  },
  {
    name: 'takt_install_skill',
    description: 'Install or update a skill (.agents/skills/<slug>/SKILL.md) on a specific bot, either from Markdown content or by importing from a URL/GitHub link.',
    inputSchema: {
      type: 'object',
      properties: {
        bot: { type: 'string', description: 'Target bot handle (e.g. @coder) or bot ID' },
        name: { type: 'string', description: 'Skill name/slug (e.g. sql-optimizer)' },
        description: { type: 'string', description: 'When the bot should activate this skill' },
        content: { type: 'string', description: 'Markdown instructions for SKILL.md (omit if using url)' },
        url: { type: 'string', description: 'Optional raw SKILL.md or GitHub blob URL to import directly' },
      },
      required: ['bot'],
    },
  },
  {
    name: 'takt_configure_mcp',
    description:
      'Add or update a per-bot MCP server in that bot workspace (.agents/mcp_config.json). Supports both stdio and remote Streamable HTTP MCP servers. For servers needing OAuth 2.0 or secret API keys, call takt_request_mcp_auth so credentials stay encrypted outside the workspace.',
    inputSchema: {
      type: 'object',
      properties: {
        bot: { type: 'string', description: 'Target bot handle (e.g. @coder) or bot ID' },
        name: { type: 'string', description: 'MCP server identifier (e.g. supabase, linear, github)' },
        transport: { type: 'string', enum: ['stdio', 'http'] },
        command: { type: 'string', description: 'Executable command for stdio transport (e.g. npx)' },
        args: { type: 'array', items: { type: 'string' }, description: 'Arguments for stdio transport' },
        url: { type: 'string', description: 'Streamable HTTP URL for http transport' },
        headers: { type: 'object', description: 'Optional non-secret HTTP headers map' },
        env: { type: 'object', description: 'Optional non-secret environment variables for stdio transport' },
        disabled: { type: 'boolean', description: 'Set true to temporarily disable this MCP server' },
      },
      required: ['bot', 'name', 'transport'],
    },
  },
  {
    name: 'takt_delete_mcp',
    description: 'Remove a per-bot MCP server from a bot workspace (.agents/mcp_config.json).',
    inputSchema: {
      type: 'object',
      properties: {
        bot: { type: 'string', description: 'Target bot handle (e.g. @coder) or bot ID' },
        name: { type: 'string', description: 'MCP server identifier to remove' },
      },
      required: ['bot', 'name'],
    },
  },
  {
    name: 'takt_list_rooms',
    description: 'List all group and DM rooms in Takt.',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'takt_create_room',
    description: 'Create a new multi-bot group room or 1-on-1 room.',
    inputSchema: {
      type: 'object',
      properties: {
        title: { type: 'string', description: 'Room title (e.g. launch-war-room)' },
        type: { type: 'string', enum: ['group', 'direct'] },
        participantHandles: {
          type: 'array',
          items: { type: 'string' },
          description: 'List of bot handles to include, e.g. ["@chief", "@coder", "@ops"]',
        },
        autoRelay: { type: 'boolean', description: 'Enable automatic bot-to-bot @mention handoff' },
      },
      required: ['title'],
    },
  },
  {
    name: 'takt_clear_room_history',
    description:
      'Clear chat history (messages, attachments, and conversation session) in a room or thread while preserving all bots, skills, MCP servers, rules, and Knowledge Base memories. Defaults to the current room when room is omitted.',
    inputSchema: {
      type: 'object',
      properties: {
        room: {
          type: 'string',
          description: 'Optional room ID, room title (e.g. #hq, ops-chat), or "current" (defaults to the current room)',
        },
      },
    },
  },
  {
    name: 'takt_clear_all_chats',
    description:
      'Clear chat history (messages, attachments, and conversation sessions) across all rooms and threads in Takt. Preserves all bots, skills, MCP servers, rules, Knowledge Base memories, routines, secrets, #hq, and root personal DM rooms.',
    inputSchema: {
      type: 'object',
      properties: {
        deleteThreads: {
          type: 'boolean',
          description: 'If true, also delete secondary child threads while keeping #hq and root DM rooms (default false)',
        },
      },
    },
  },
  {
    name: 'takt_delete_room',
    description:
      'Delete a secondary group room or child thread by ID or title. Core rooms (#hq and root personal DM rooms) cannot be deleted — use takt_clear_room_history for those instead.',
    inputSchema: {
      type: 'object',
      properties: {
        room: { type: 'string', description: 'Room or thread ID or title to delete' },
      },
      required: ['room'],
    },
  },
  {
    name: 'takt_shared_list',
    description: 'List all files currently stored in the cross-bot Shared Workspace.',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'takt_shared_put',
    description:
      'Share a file from your bot workspace into the cross-bot Shared Workspace (by sourcePath), or write text content directly to sharedPath.',
    inputSchema: {
      type: 'object',
      properties: {
        sourcePath: {
          type: 'string',
          description: 'Path inside your bot workspace to copy into Shared Workspace (omit if writing content directly)',
        },
        sharedPath: {
          type: 'string',
          description: 'Relative destination path inside Shared Workspace (e.g. "handoff/spec.md")',
        },
        content: {
          type: 'string',
          description: 'Optional UTF-8 text content to write directly to sharedPath when sourcePath is omitted',
        },
      },
    },
  },
  {
    name: 'takt_shared_get',
    description:
      'Copy a file from the cross-bot Shared Workspace into your own bot workspace (defaults to workspace/<filename>) so your file/bash tools can use it.',
    inputSchema: {
      type: 'object',
      properties: {
        sharedPath: { type: 'string', description: 'Relative path inside Shared Workspace' },
        targetPath: {
          type: 'string',
          description: 'Optional destination path inside your bot workspace (defaults to workspace/<basename>)',
        },
      },
      required: ['sharedPath'],
    },
  },
  {
    name: 'takt_shared_read',
    description: 'Read text content directly from a file in the cross-bot Shared Workspace without copying it.',
    inputSchema: {
      type: 'object',
      properties: {
        sharedPath: { type: 'string', description: 'Relative path inside Shared Workspace' },
      },
      required: ['sharedPath'],
    },
  },
  {
    name: 'takt_shared_delete',
    description: 'Delete a file from the cross-bot Shared Workspace.',
    inputSchema: {
      type: 'object',
      properties: {
        sharedPath: { type: 'string', description: 'Relative path inside Shared Workspace' },
      },
      required: ['sharedPath'],
    },
  },
  {
    name: 'takt_delegate',
    description:
      'Send a directive to one or more bots inside a group room. The room shows "Message to <bot>" on the handoff and "Message from <bot>" on the result. For specialist tasks or continuing in personal chat, use takt_delegate_task instead. Prefer an @mention when you are already in the group room.',
    inputSchema: {
      type: 'object',
      properties: {
        room: { type: 'string', description: 'Room ID or room title (e.g. hq, backend-refactor)' },
        prompt: { type: 'string', description: 'Instruction to send; include @handle mentions to route to specific bots' },
      },
      required: ['room', 'prompt'],
    },
  },
  {
    name: 'takt_list_routines',
    description: 'List all scheduled and webhook routines in Takt, including status (enabled/paused), schedule, and last run info.',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'takt_create_routine',
    description:
      'Create a scheduled or webhook-triggered routine for a specific PIC bot. Routines always run in that PIC bot’s own personal chat (DM) or a personal thread - never in group chats - in a fresh isolated session.',
    inputSchema: {
      type: 'object',
      properties: {
        name: { type: 'string', description: 'Short descriptive name (e.g. "Daily AI Digest")' },
        bot: { type: 'string', description: 'PIC bot handle (e.g. @research) or bot ID' },
        triggerType: { type: 'string', enum: ['schedule', 'webhook'] },
        schedule: {
          type: 'string',
          description: 'Cron expression in local time (e.g. "0 8 * * *") or interval (e.g. "@every 2h", min 5m)',
        },
        timingMode: { type: 'string', enum: ['flexible', 'exact'] },
        reportTarget: { type: 'string', enum: ['room', 'new_thread', 'muted'] },
        prompt: { type: 'string', description: 'Complete instruction prompt the PIC bot runs each time' },
      },
      required: ['name', 'bot', 'prompt'],
    },
  },
  {
    name: 'takt_toggle_routine',
    description: 'Pause or resume a routine by ID or name.',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string', description: 'Routine ID' },
        enabled: { type: 'boolean', description: 'true to resume, false to pause' },
      },
      required: ['id', 'enabled'],
    },
  },
];

async function apiFetch(pathname, init = {}) {
  const headers = {
    'Content-Type': 'application/json',
    ...(INTERNAL_TOKEN ? { Authorization: `Bearer ${INTERNAL_TOKEN}` } : {}),
    ...(init.headers || {}),
  };
  const res = await fetch(`${API_URL}${pathname}`, { ...init, headers });
  const text = await res.text();
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    data = { raw: text };
  }
  if (!res.ok) {
    throw new Error(data?.error || `Takt API ${res.status}: ${text}`);
  }
  return data;
}

async function resolveBotId(botRef) {
  const { bots } = await apiFetch('/api/bots');
  const norm = String(botRef || '').trim().toLowerCase();
  const withAt = norm.startsWith('@') ? norm : `@${norm}`;
  const found = bots.find(
    (b) => b.id.toLowerCase() === norm || b.handle.toLowerCase() === withAt || b.name.toLowerCase() === norm
  );
  if (!found) {
    throw new Error(`Bot "${botRef}" not found. Available: ${bots.map((b) => b.handle).join(', ')}`);
  }
  return found;
}

async function resolveRoomId(roomRef) {
  const { rooms } = await apiFetch('/api/rooms');
  const norm = String(roomRef || '').trim().toLowerCase().replace(/^#+/, '');
  const found = rooms.find(
    (r) => r.id.toLowerCase() === norm || r.title.toLowerCase().replace(/^#+/, '') === norm
  );
  if (!found) {
    throw new Error(`Room "${roomRef}" not found. Available: ${rooms.map((r) => r.title).join(', ')}`);
  }
  return found;
}

async function fetchConnectedProvidersAndModels(opts = {}) {
  const qs = new URLSearchParams();
  if (opts.providerId) qs.set('provider', String(opts.providerId).trim());
  if (opts.refresh) qs.set('refresh', '1');
  const query = qs.toString();

  const [providersRes, modelsRes] = await Promise.all([
    apiFetch('/api/pi/providers'),
    apiFetch(`/api/pi/models${query ? `?${query}` : ''}`),
  ]);

  const allProviders = Array.isArray(providersRes.providers) ? providersRes.providers : [];
  const connected = allProviders.filter((p) => p.configured);
  const connectedIds = new Set(connected.map((p) => p.id));
  const allModels = Array.isArray(modelsRes.models) ? modelsRes.models : [];
  const connectedModels = allModels.filter((m) => connectedIds.has(m.providerId));

  return { connected, connectedIds, connectedModels };
}

async function resolveConnectedModelSelection(args) {
  const hasExplicitProvider = args.providerId !== undefined;
  const hasExplicitModelId = args.modelId !== undefined;
  const hasModel = args.model !== undefined;
  if (!hasExplicitProvider && !hasExplicitModelId && !hasModel) {
    return null;
  }

  let providerId = typeof args.providerId === 'string' ? args.providerId.trim() : '';
  let modelId = typeof args.modelId === 'string' ? args.modelId.trim() : '';
  const rawModel = typeof args.model === 'string' ? args.model.trim() : '';

  // Allow explicit clear when caller passes null/empty
  if (!providerId && !modelId && !rawModel) {
    return { providerId: null, modelId: null, model: null };
  }

  if (!providerId && !modelId && rawModel.includes('/')) {
    const slash = rawModel.indexOf('/');
    providerId = rawModel.slice(0, slash).trim();
    modelId = rawModel.slice(slash + 1).trim();
  } else if (!modelId && rawModel && !rawModel.includes('/')) {
    modelId = rawModel;
  }

  const { connected, connectedModels } = await fetchConnectedProvidersAndModels();
  if (connected.length === 0) {
    throw new Error(
      'No AI providers are connected yet. Ask the owner to connect a provider in Provider Connections first.'
    );
  }

  // Match provider case-insensitively by id or name if supplied
  if (providerId) {
    const normProvider = providerId.toLowerCase();
    const matchedProvider = connected.find(
      (p) => p.id.toLowerCase() === normProvider || String(p.name || '').toLowerCase() === normProvider
    );
    if (!matchedProvider) {
      const connectedSummary = connected.map((p) => `${p.id} (${p.name})`).join(', ');
      throw new Error(
        `Provider "${providerId}" is not connected. Choose from connected providers: ${connectedSummary}. Call takt_list_models to see available models.`
      );
    }
    providerId = matchedProvider.id;
  }

  // If only modelId was given without providerId, find it among connected providers
  if (!providerId && modelId) {
    const normModel = modelId.toLowerCase();
    const matches = connectedModels.filter(
      (m) => m.id.toLowerCase() === normModel || String(m.name || '').toLowerCase() === normModel
    );
    if (matches.length === 1) {
      providerId = matches[0].providerId;
      modelId = matches[0].id;
    } else if (matches.length > 1) {
      const options = matches.map((m) => `${m.providerId}/${m.id}`).join(', ');
      throw new Error(
        `Model "${modelId}" exists on multiple connected providers (${options}). Specify providerId explicitly.`
      );
    } else {
      const sample = connectedModels.slice(0, 12).map((m) => `${m.providerId}/${m.id}`).join(', ');
      throw new Error(
        `Model "${modelId}" was not found on any connected provider. Call takt_list_models first. Examples: ${sample}`
      );
    }
  }

  if (!providerId || !modelId) {
    throw new Error(
      'Provide both providerId and modelId from a connected provider (call takt_list_models to see valid options).'
    );
  }

  const providerModels = connectedModels.filter((m) => m.providerId === providerId);
  if (providerModels.length > 0) {
    const normModel = modelId.toLowerCase();
    const exact = providerModels.find(
      (m) => m.id.toLowerCase() === normModel || String(m.name || '').toLowerCase() === normModel
    );
    if (!exact) {
      const available = providerModels.slice(0, 12).map((m) => m.id).join(', ');
      throw new Error(
        `Model "${modelId}" is not available on connected provider "${providerId}". Available models: ${available}`
      );
    }
    modelId = exact.id;
  }

  return {
    providerId,
    modelId,
    model: `${providerId}/${modelId}`,
  };
}

async function executeTool(name, args = {}) {
  switch (name) {
    case 'takt_list_models': {
      const { connected, connectedModels } = await fetchConnectedProvidersAndModels({
        providerId: args.providerId,
        refresh: Boolean(args.refresh),
      });
      const filterId = typeof args.providerId === 'string' ? args.providerId.trim().toLowerCase() : '';
      const filteredProviders = filterId
        ? connected.filter(
            (p) => p.id.toLowerCase() === filterId || String(p.name || '').toLowerCase() === filterId
          )
        : connected;

      const grouped = filteredProviders.map((provider) => {
        const models = connectedModels
          .filter((m) => m.providerId === provider.id)
          .map((m) => ({
            providerId: m.providerId,
            modelId: m.id,
            name: m.name,
            reasoning: Boolean(m.reasoning),
            contextWindow: m.contextWindow ?? null,
          }));
        return {
          providerId: provider.id,
          name: provider.name,
          authType: provider.authType ?? null,
          modelCount: models.length,
          models,
        };
      });

      return {
        connectedProviders: grouped,
        totalConnectedProviders: grouped.length,
        totalAvailableModels: grouped.reduce((sum, g) => sum + g.modelCount, 0),
        usageNote:
          'Pick a connected providerId and modelId from connectedProviders above and pass both to takt_create_bot or takt_update_bot.',
      };
    }

    case 'takt_list_bots': {
      return await apiFetch('/api/bots');
    }

    case 'takt_create_bot': {
      let selection = await resolveConnectedModelSelection(args);
      if (selection === null) {
        try {
          const [{ bots }, { connectedIds }] = await Promise.all([
            apiFetch('/api/bots'),
            fetchConnectedProvidersAndModels(),
          ]);
          const chief = Array.isArray(bots) ? bots.find((b) => b.id === 'bot_chief') : null;
          if (chief?.providerId && chief?.modelId && connectedIds.has(chief.providerId)) {
            selection = {
              providerId: chief.providerId,
              modelId: chief.modelId,
              model: `${chief.providerId}/${chief.modelId}`,
            };
          }
        } catch {
          // Leave null when no connected provider is available yet.
        }
      }
      return await apiFetch('/api/bots', {
        method: 'POST',
        body: JSON.stringify({
          handle: args.handle,
          name: args.name,
          tagline: args.tagline || '',
          color: args.color || '#6CA0A8',
          permissionMode: args.permissionMode || 'workspace',
          providerId: selection ? selection.providerId : null,
          modelId: selection ? selection.modelId : null,
          model: selection ? selection.model : null,
          systemRules: args.systemRules || '',
        }),
      });
    }

    case 'takt_update_bot': {
      const target = await resolveBotId(args.bot);
      const patch = {};
      if (args.name !== undefined) patch.name = args.name;
      if (args.tagline !== undefined) patch.tagline = args.tagline;
      const selection = await resolveConnectedModelSelection(args);
      if (selection !== null) {
        patch.providerId = selection.providerId;
        patch.modelId = selection.modelId;
        patch.model = selection.model;
      }
      if (args.permissionMode !== undefined) patch.permissionMode = args.permissionMode;
      if (args.systemRules !== undefined) patch.systemRules = args.systemRules;
      return await apiFetch(`/api/bots/${encodeURIComponent(target.id)}`, {
        method: 'PATCH',
        body: JSON.stringify(patch),
      });
    }

    case 'takt_install_skill': {
      const target = await resolveBotId(args.bot);
      if (args.url) {
        return await apiFetch(`/api/bots/${encodeURIComponent(target.id)}/skills/import-url`, {
          method: 'POST',
          body: JSON.stringify({ url: args.url, name: args.name }),
        });
      }
      return await apiFetch(`/api/bots/${encodeURIComponent(target.id)}/skills`, {
        method: 'POST',
        body: JSON.stringify({
          name: args.name,
          description: args.description || '',
          content: args.content,
        }),
      });
    }

    case 'takt_configure_mcp': {
      const target = await resolveBotId(args.bot);
      return await apiFetch(`/api/bots/${encodeURIComponent(target.id)}/mcp`, {
        method: 'POST',
        body: JSON.stringify({
          name: args.name,
          transport: args.transport || 'stdio',
          command: args.command,
          args: args.args,
          url: args.url,
          headers: args.headers,
          env: args.env,
          disabled: args.disabled,
        }),
      });
    }

    case 'takt_delete_mcp': {
      const target = await resolveBotId(args.bot);
      const mcpName = String(args.name || '').trim();
      if (!mcpName) throw new Error('Parameter "name" is required');
      return await apiFetch(
        `/api/bots/${encodeURIComponent(target.id)}/mcp/${encodeURIComponent(mcpName)}`,
        { method: 'DELETE' }
      );
    }

    case 'takt_list_rooms': {
      return await apiFetch('/api/rooms');
    }

    case 'takt_create_room': {
      const { bots } = await apiFetch('/api/bots');
      const ids = [];
      if (Array.isArray(args.participantHandles)) {
        for (const h of args.participantHandles) {
          const norm = String(h).trim().toLowerCase();
          const withAt = norm.startsWith('@') ? norm : `@${norm}`;
          const b = bots.find((x) => x.handle.toLowerCase() === withAt || x.id === norm);
          if (b) ids.push(b.id);
        }
      }
      return await apiFetch('/api/rooms', {
        method: 'POST',
        body: JSON.stringify({
          title: args.title,
          type: args.type || 'group',
          participantBotIds: ids,
          defaultBotId: ids[0] || null,
          autoRelay: args.autoRelay !== undefined ? args.autoRelay : true,
        }),
      });
    }

    case 'takt_delegate': {
      const targetRoom = await resolveRoomId(args.room);
      const sourceBotId = process.env.TAKT_BOT_ID || '';
      return await apiFetch(`/api/rooms/${encodeURIComponent(targetRoom.id)}/messages`, {
        method: 'POST',
        body: JSON.stringify({
          content: args.prompt,
          ...(sourceBotId ? { delegationSourceBotId: sourceBotId } : {}),
        }),
      });
    }

    case 'takt_list_bot_threads': {
      const target = await resolveBotId(args.bot);
      const { rooms } = await apiFetch('/api/rooms');
      const threads = (Array.isArray(rooms) ? rooms : []).filter(
        (room) => room.type === 'direct' && room.defaultBotId === target.id && room.parentRoomId
      );
      return {
        bot: { id: target.id, handle: target.handle, name: target.name },
        threads: threads.map((room) => ({
          id: room.id,
          title: room.title,
          projectKey: room.projectKey ?? null,
          updatedAt: room.updatedAt,
        })),
      };
    }

    case 'takt_delegate_task': {
      const target = await resolveBotId(args.bot);
      return await apiFetch(`/api/rooms/${encodeURIComponent(process.env.TAKT_ROOM_ID || '')}/tasks`, {
        method: 'POST', body: JSON.stringify({
          runId: process.env.TAKT_RUN_ID,
          token: process.env.TAKT_TASK_TOKEN,
          targetBotId: target.id,
          prompt: args.prompt,
          requestKey: args.requestKey,
          ...(typeof args.project === 'string' && args.project.trim() ? { project: args.project } : {}),
          ...(typeof args.threadId === 'string' && args.threadId.trim() ? { threadId: args.threadId } : {}),
          ...(args.newThread === true ? { newThread: true } : {}),
          ...(Array.isArray(args.knowledgeRefs) && args.knowledgeRefs.length > 0 ? { knowledgeRefs: args.knowledgeRefs } : {}),
        }),
      });
    }

    case 'takt_get_task': {
      return await apiFetch(`/api/rooms/${encodeURIComponent(process.env.TAKT_ROOM_ID || '')}/tasks/${encodeURIComponent(args.taskId)}/status`, {
        method: 'POST', body: JSON.stringify({ runId: process.env.TAKT_RUN_ID, token: process.env.TAKT_TASK_TOKEN }),
      });
    }

    case 'takt_steer_task': {
      return await apiFetch(`/api/rooms/${encodeURIComponent(process.env.TAKT_ROOM_ID || '')}/tasks/${encodeURIComponent(args.taskId)}/steer`, {
        method: 'POST',
        body: JSON.stringify({
          runId: process.env.TAKT_RUN_ID,
          token: process.env.TAKT_TASK_TOKEN,
          instruction: args.instruction,
        }),
      });
    }

    case 'takt_cancel_task': {
      return await apiFetch(`/api/rooms/${encodeURIComponent(process.env.TAKT_ROOM_ID || '')}/tasks/${encodeURIComponent(args.taskId)}/cancel`, {
        method: 'POST',
        body: JSON.stringify({
          runId: process.env.TAKT_RUN_ID,
          token: process.env.TAKT_TASK_TOKEN,
        }),
      });
    }

    case 'takt_start_job': {
      const roomId = process.env.TAKT_ROOM_ID || '';
      const botId = process.env.TAKT_BOT_ID || '';
      if (!roomId || !botId) {
        throw new Error('Missing TAKT_ROOM_ID or TAKT_BOT_ID runtime context');
      }
      return await apiFetch('/api/jobs', {
        method: 'POST',
        body: JSON.stringify({
          roomId,
          botId,
          label: args.label,
          command: args.command,
          cwd: args.cwd || undefined,
        }),
      });
    }

    case 'takt_list_jobs': {
      const roomId = process.env.TAKT_ROOM_ID || '';
      const qs = args.activeOnly ? '?active=1' : '';
      return await apiFetch(`/api/jobs/room/${encodeURIComponent(roomId)}${qs}`);
    }

    case 'takt_job_status': {
      const tail = args.tail ? `?tail=${encodeURIComponent(args.tail)}` : '';
      return await apiFetch(`/api/jobs/${encodeURIComponent(args.jobId)}${tail}`);
    }

    case 'takt_update_job_followup': {
      return await apiFetch(`/api/jobs/${encodeURIComponent(args.jobId)}/followup`, {
        method: 'POST',
        body: JSON.stringify({ note: args.note }),
      });
    }

    case 'takt_cancel_job': {
      return await apiFetch(`/api/jobs/${encodeURIComponent(args.jobId)}/cancel`, {
        method: 'POST',
      });
    }

    case 'takt_list_routines': {
      return await apiFetch('/api/routines');
    }

    case 'takt_create_routine': {
      const targetBot = await resolveBotId(args.bot);
      return await apiFetch('/api/routines', {
        method: 'POST',
        body: JSON.stringify({
          name: args.name,
          botId: targetBot.id,
          roomId: null,
          triggerType: args.triggerType || 'schedule',
          schedule: args.schedule || '@every 1h',
          timingMode: args.timingMode || 'flexible',
          reportTarget: args.reportTarget || 'room',
          prompt: args.prompt,
        }),
      });
    }

    case 'takt_toggle_routine': {
      return await apiFetch(`/api/routines/${encodeURIComponent(args.id)}`, {
        method: 'PATCH',
        body: JSON.stringify({ enabled: Boolean(args.enabled) }),
      });
    }

    case 'takt_delete_bot': {
      const target = await resolveBotId(args.bot);
      if (target.id === 'bot_chief') {
        throw new Error('Cannot delete @chief (Chief of Staff).');
      }
      const qs = args.deleteWorkspace === true ? '?deleteWorkspace=1' : '';
      return await apiFetch(`/api/bots/${encodeURIComponent(target.id)}${qs}`, {
        method: 'DELETE',
      });
    }

    case 'takt_clear_room_history': {
      const ref = typeof args.room === 'string' ? args.room.trim() : '';
      let targetRoomId = '';
      if (!ref || ref.toLowerCase() === 'current') {
        targetRoomId = process.env.TAKT_ROOM_ID || '';
        if (!targetRoomId) {
          throw new Error('Missing current room context; specify a room ID or title.');
        }
      } else {
        const targetRoom = await resolveRoomId(ref);
        targetRoomId = targetRoom.id;
      }
      return await apiFetch(`/api/rooms/${encodeURIComponent(targetRoomId)}/clear`, {
        method: 'POST',
        body: JSON.stringify({
          ...(process.env.TAKT_RUN_ID ? { preserveRunId: process.env.TAKT_RUN_ID } : {}),
        }),
      });
    }

    case 'takt_clear_all_chats': {
      return await apiFetch('/api/rooms/clear-all', {
        method: 'POST',
        body: JSON.stringify({
          deleteThreads: args.deleteThreads === true,
          ...(process.env.TAKT_RUN_ID ? { preserveRunId: process.env.TAKT_RUN_ID } : {}),
        }),
      });
    }

    case 'takt_delete_room': {
      const targetRoom = await resolveRoomId(args.room);
      if (targetRoom.id === 'room_hq' || (targetRoom.type === 'direct' && !targetRoom.parentRoomId)) {
        throw new Error(
          `Cannot delete core room "${targetRoom.title}" (${targetRoom.id}). Use takt_clear_room_history to clear its chat history while preserving the room, bots, and skills.`
        );
      }
      return await apiFetch(`/api/rooms/${encodeURIComponent(targetRoom.id)}`, {
        method: 'DELETE',
      });
    }

    case 'takt_shared_list': {
      return await apiFetch('/api/shared-files');
    }

    case 'takt_shared_put': {
      if (typeof args.sourcePath === 'string' && args.sourcePath.trim()) {
        const botId = process.env.TAKT_BOT_ID || '';
        if (!botId) throw new Error('Missing TAKT_BOT_ID runtime context.');
        return await apiFetch('/api/shared-files/copy-from-bot', {
          method: 'POST',
          body: JSON.stringify({
            botId,
            sourcePath: args.sourcePath,
            ...(typeof args.sharedPath === 'string' && args.sharedPath.trim()
              ? { targetPath: args.sharedPath }
              : {}),
          }),
        });
      }
      if (typeof args.content === 'string') {
        return await apiFetch('/api/shared-files/write', {
          method: 'POST',
          body: JSON.stringify({
            path: args.sharedPath,
            content: args.content,
          }),
        });
      }
      throw new Error('Provide either sourcePath (file in your workspace) or content + sharedPath.');
    }

    case 'takt_shared_get': {
      const botId = process.env.TAKT_BOT_ID || '';
      if (!botId) throw new Error('Missing TAKT_BOT_ID runtime context.');
      return await apiFetch('/api/shared-files/copy-to-bot', {
        method: 'POST',
        body: JSON.stringify({
          botId,
          sourcePath: args.sharedPath,
          ...(typeof args.targetPath === 'string' && args.targetPath.trim()
            ? { targetPath: args.targetPath }
            : {}),
        }),
      });
    }

    case 'takt_shared_read': {
      return await apiFetch(`/api/shared-files/content?path=${encodeURIComponent(args.sharedPath)}`);
    }

    case 'takt_shared_delete': {
      return await apiFetch(`/api/shared-files?path=${encodeURIComponent(args.sharedPath)}`, {
        method: 'DELETE',
      });
    }

    default:
      throw new Error(`Unknown tool: ${name}`);
  }
}

function send(msg) {
  process.stdout.write(JSON.stringify(msg) + '\n');
}

const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });

rl.on('line', async (line) => {
  const trimmed = line.trim();
  if (!trimmed) return;

  let req;
  try {
    req = JSON.parse(trimmed);
  } catch {
    return;
  }

  const { id, method, params } = req;

  if (method === 'notifications/initialized' || method === 'notifications/cancelled') {
    return;
  }

  if (method === 'initialize') {
    send({
      jsonrpc: '2.0',
      id,
      result: {
        protocolVersion: params?.protocolVersion || '2024-11-05',
        capabilities: { tools: {} },
        serverInfo: { name: 'takt-control', version: '0.1.0' },
      },
    });
    return;
  }

  if (method === 'ping') {
    send({ jsonrpc: '2.0', id, result: {} });
    return;
  }

  const TASK_ONLY_TOOLS = [
    'takt_list_bots',
    'takt_delegate_task',
    'takt_list_bot_threads',
    'takt_get_task',
    'takt_steer_task',
    'takt_cancel_task',
    'takt_start_job',
    'takt_list_jobs',
    'takt_job_status',
    'takt_update_job_followup',
    'takt_cancel_job',
    'takt_shared_list',
    'takt_shared_put',
    'takt_shared_get',
    'takt_shared_read',
    'takt_shared_delete',
  ];

  if (method === 'tools/list') {
    const tools = process.env.TAKT_TASK_ONLY === '1'
      ? TOOLS.filter((tool) => TASK_ONLY_TOOLS.includes(tool.name))
      : TOOLS;
    send({ jsonrpc: '2.0', id, result: { tools } });
    return;
  }

  if (method === 'tools/call') {
    const toolName = params?.name;
    const toolArgs = params?.arguments || {};
    try {
      if (process.env.TAKT_TASK_ONLY === '1' && !TASK_ONLY_TOOLS.includes(toolName)) {
        throw new Error('This task server only supports task handoffs, background jobs, and steering');
      }
      const output = await executeTool(toolName, toolArgs);
      send({
        jsonrpc: '2.0',
        id,
        result: {
          content: [{ type: 'text', text: JSON.stringify(output, null, 2) }],
        },
      });
    } catch (err) {
      send({
        jsonrpc: '2.0',
        id,
        result: {
          isError: true,
          content: [{ type: 'text', text: err instanceof Error ? err.message : String(err) }],
        },
      });
    }
    return;
  }

  if (id !== undefined) {
    send({
      jsonrpc: '2.0',
      id,
      error: { code: -32601, message: `Method not found: ${method}` },
    });
  }
});
