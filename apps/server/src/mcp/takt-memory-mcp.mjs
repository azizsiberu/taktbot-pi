#!/usr/bin/env node
/**
 * Takt Memory & Knowledge Base MCP Server (stdio JSON-RPC 2.0)
 *
 * Attached automatically to every Takt bot via `.agents/mcp_config.json`.
 * Lets bots search, read, list, save/update, and delete entries across visible
 * scopes (`global`, active `room`, and the bot's private `bot` scope) with
 * automatic secret-leak prevention and live chat mutation chips.
 */
import readline from 'node:readline';

const API_URL = (process.env.TAKT_API_URL || 'http://127.0.0.1:3001').replace(/\/+$/, '');
const INTERNAL_TOKEN = process.env.TAKT_INTERNAL_TOKEN || '';
const BOT_ID = process.env.TAKT_BOT_ID || '';
const ROOM_ID = process.env.TAKT_ROOM_ID || '';
const RUN_ID = process.env.TAKT_RUN_ID || '';
const TASK_TOKEN = process.env.TAKT_TASK_TOKEN || '';

const TOOLS = [
  {
    name: 'takt_memory_search',
    description:
      'Full-text search (BM25 ranked) across visible Shared Memory & Knowledge Base entries (Global, active Room/Project, and your private Bot memory). Use this before re-researching project specs, conventions, or decisions.',
    inputSchema: {
      type: 'object',
      properties: {
        query: {
          type: 'string',
          description: 'Keywords or phrase to search across titles, summaries, tags, and Markdown content',
        },
        scope: {
          type: 'string',
          enum: ['global', 'room', 'bot'],
          description: 'Optional scope filter ("global", "room", or "bot")',
        },
        tag: {
          type: 'string',
          description: 'Optional tag filter (without #)',
        },
        limit: {
          type: 'number',
          description: 'Maximum results to return (default 10)',
        },
      },
      required: ['query'],
    },
  },
  {
    name: 'takt_memory_read',
    description:
      'Read the full Markdown content of a specific Memory or Knowledge Base entry by slug or ID.',
    inputSchema: {
      type: 'object',
      properties: {
        slug: {
          type: 'string',
          description: 'Entry slug or ID (e.g. "api-spec" or "mem_...")',
        },
        scope: {
          type: 'string',
          enum: ['global', 'room', 'bot'],
          description: 'Optional scope disambiguator when multiple scopes share a slug',
        },
      },
      required: ['slug'],
    },
  },
  {
    name: 'takt_memory_list',
    description:
      'List visible Memory & Knowledge Base entries (titles, slugs, summaries, scopes, tags, and pinned state).',
    inputSchema: {
      type: 'object',
      properties: {
        scope: {
          type: 'string',
          enum: ['global', 'room', 'bot'],
          description: 'Optional filter by scope',
        },
        tag: {
          type: 'string',
          description: 'Optional filter by tag',
        },
        pinnedOnly: {
          type: 'boolean',
          description: 'If true, only list pinned entries',
        },
      },
    },
  },
  {
    name: 'takt_memory_save',
    description:
      'Create or update (by slug + scope) a Memory fact or Knowledge Base Markdown document. Defaults to "bot" scope in personal DMs and "room" scope in group rooms unless scope is specified. Never store API keys or passwords here - use takt_request_secret instead.',
    inputSchema: {
      type: 'object',
      properties: {
        title: {
          type: 'string',
          description: 'Short clear title (e.g. "Frontend Stack Conventions" or "Billing API Spec")',
        },
        contentMd: {
          type: 'string',
          description: 'Concise fact or structured Markdown document',
        },
        slug: {
          type: 'string',
          description: 'Stable kebab-case slug. Reusing an existing slug in the same scope updates it in place.',
        },
        summary: {
          type: 'string',
          description: 'Optional 1-sentence summary (helpful for long reference docs)',
        },
        scope: {
          type: 'string',
          enum: ['global', 'room', 'bot'],
          description:
            '"bot" (your private cross-thread specialist memory), "room" (shared in this room/project), or "global" (shared across all bots - use when user asks to share workspace-wide or as @chief)',
        },
        tags: {
          type: 'array',
          items: { type: 'string' },
          description: 'Optional lowercase topic tags (e.g. ["architecture", "api"])',
        },
        pinned: {
          type: 'boolean',
          description:
            'Set true ONLY for core preferences, standing rules, or key project facts that should be auto-injected into every turn prompt. Keep reference docs unpinned (false) so they stay searchable without bloating prompts.',
        },
      },
      required: ['title', 'contentMd'],
    },
  },
  {
    name: 'takt_memory_delete',
    description: 'Delete an obsolete or incorrect Memory / Knowledge Base entry by slug or ID.',
    inputSchema: {
      type: 'object',
      properties: {
        slug: {
          type: 'string',
          description: 'Entry slug or ID to delete',
        },
        scope: {
          type: 'string',
          enum: ['global', 'room', 'bot'],
          description: 'Scope of the entry (required when deleting a "global" entry)',
        },
      },
      required: ['slug'],
    },
  },
];

async function apiFetch(pathname, init = {}) {
  const headers = {
    'Content-Type': 'application/json',
    ...(INTERNAL_TOKEN ? { Authorization: `Bearer ${INTERNAL_TOKEN}` } : {}),
    ...(BOT_ID ? { 'x-takt-bot-id': BOT_ID } : {}),
    ...(ROOM_ID ? { 'x-takt-room-id': ROOM_ID } : {}),
    ...(RUN_ID ? { 'x-takt-run-id': RUN_ID } : {}),
    ...(TASK_TOKEN ? { 'x-takt-task-token': TASK_TOKEN } : {}),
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

async function executeTool(name, args = {}) {
  switch (name) {
    case 'takt_memory_search': {
      const q = String(args.query || '').trim();
      if (!q) throw new Error('Parameter "query" is required');
      const params = new URLSearchParams({ q });
      if (args.scope) params.set('scope', String(args.scope));
      if (args.tag) params.set('tag', String(args.tag));
      params.set('limit', String(Math.min(Math.max(Number(args.limit) || 10, 1), 50)));
      const data = await apiFetch(`/api/memories?${params.toString()}`);
      return {
        count: (data.results || []).length,
        results: (data.results || []).map((r) => ({
          id: r.entry.id,
          slug: r.entry.slug,
          title: r.entry.title,
          scope: r.entry.scope,
          pinned: r.entry.pinned,
          tags: r.entry.tags,
          snippet: r.snippet,
          charCount: r.entry.charCount,
          updatedAt: r.entry.updatedAt,
        })),
      };
    }

    case 'takt_memory_read': {
      const slug = String(args.slug || '').trim();
      if (!slug) throw new Error('Parameter "slug" is required');
      const qs = args.scope ? `?scope=${encodeURIComponent(String(args.scope))}` : '';
      const data = await apiFetch(`/api/memories/${encodeURIComponent(slug)}${qs}`);
      return data.entry;
    }

    case 'takt_memory_list': {
      const params = new URLSearchParams();
      if (args.scope) params.set('scope', String(args.scope));
      if (args.tag) params.set('tag', String(args.tag));
      if (args.pinnedOnly) params.set('pinned', '1');
      params.set('limit', '50');
      const qs = params.toString();
      const data = await apiFetch(`/api/memories${qs ? `?${qs}` : ''}`);
      return {
        count: (data.entries || []).length,
        entries: (data.entries || []).map((e) => ({
          id: e.id,
          slug: e.slug,
          title: e.title,
          summary: e.summary,
          scope: e.scope,
          pinned: e.pinned,
          tags: e.tags,
          charCount: e.charCount,
          updatedAt: e.updatedAt,
        })),
      };
    }

    case 'takt_memory_save': {
      const title = String(args.title || '').trim();
      const contentMd = String(args.contentMd || '').trim();
      if (!title || !contentMd) {
        throw new Error('Both "title" and "contentMd" are required');
      }
      const data = await apiFetch('/api/memories', {
        method: 'POST',
        body: JSON.stringify({
          title,
          contentMd,
          ...(args.slug ? { slug: String(args.slug) } : {}),
          ...(args.summary ? { summary: String(args.summary) } : {}),
          ...(args.scope ? { scope: String(args.scope) } : {}),
          ...(Array.isArray(args.tags) ? { tags: args.tags } : {}),
          ...(args.pinned !== undefined ? { pinned: Boolean(args.pinned) } : {}),
        }),
      });
      return {
        action: data.action,
        id: data.entry.id,
        slug: data.entry.slug,
        title: data.entry.title,
        scope: data.entry.scope,
        pinned: data.entry.pinned,
        tags: data.entry.tags,
      };
    }

    case 'takt_memory_delete': {
      const slug = String(args.slug || '').trim();
      if (!slug) throw new Error('Parameter "slug" is required');
      const qs = args.scope ? `?scope=${encodeURIComponent(String(args.scope))}` : '';
      return await apiFetch(`/api/memories/${encodeURIComponent(slug)}${qs}`, {
        method: 'DELETE',
      });
    }

    default:
      throw new Error(`Unknown tool: ${name}`);
  }
}

function sendResponse(id, result) {
  process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', id, result })}\n`);
}

function sendError(id, code, message) {
  process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', id, error: { code, message } })}\n`);
}

const rl = readline.createInterface({ input: process.stdin, terminal: false });

rl.on('line', async (line) => {
  const trimmed = line.trim();
  if (!trimmed) return;

  let msg;
  try {
    msg = JSON.parse(trimmed);
  } catch {
    return;
  }

  const { id, method, params } = msg;

  if (method === 'notifications/initialized' || id === undefined) {
    return;
  }

  try {
    if (method === 'initialize') {
      sendResponse(id, {
        protocolVersion: params?.protocolVersion || '2024-11-05',
        capabilities: { tools: {} },
        serverInfo: { name: 'takt-memory', version: '0.1.0' },
      });
      return;
    }

    if (method === 'ping') {
      sendResponse(id, {});
      return;
    }

    if (method === 'tools/list') {
      sendResponse(id, { tools: TOOLS });
      return;
    }

    if (method === 'tools/call') {
      const toolName = params?.name;
      const toolArgs = params?.arguments || {};
      try {
        const result = await executeTool(toolName, toolArgs);
        sendResponse(id, {
          content: [{ type: 'text', text: JSON.stringify(result, null, 2) }],
        });
      } catch (err) {
        sendResponse(id, {
          isError: true,
          content: [
            { type: 'text', text: `Error: ${err instanceof Error ? err.message : String(err)}` },
          ],
        });
      }
      return;
    }

    sendError(id, -32601, `Method not found: ${method}`);
  } catch (err) {
    sendError(id, -32603, err instanceof Error ? err.message : 'Internal MCP error');
  }
});
