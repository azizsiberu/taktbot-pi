#!/usr/bin/env node
/**
 * Takt Vault MCP Server (stdio JSON-RPC 2.0)
 *
 * Attached automatically to every Takt bot via `.agents/mcp_config.json`.
 * Lets any bot list available secret keys (names & file paths only, never values)
 * and trigger an inline masked secret-input card right inside the user's chat.
 */
import readline from 'node:readline';

const API_URL = (process.env.TAKT_API_URL || 'http://127.0.0.1:3001').replace(/\/+$/, '');
const INTERNAL_TOKEN = process.env.TAKT_INTERNAL_TOKEN || '';
const BOT_ID = process.env.TAKT_BOT_ID || '';
const ROOM_ID = process.env.TAKT_ROOM_ID || '';

const TOOLS = [
  {
    name: 'takt_list_secrets',
    description:
      'List secret variable names already saved in the Takt Secret Vault for this bot, including masked hints and external file paths (never returns plaintext values). Always check this before calling takt_request_secret so you do not ask twice.',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'takt_request_secret',
    description:
      'Display an interactive masked secret-input card in the user chat to request an API key or secret. The user enters the value in the card; Takt saves it encrypted outside the workspace and returns only { status, name, filePath, hint } (or { status: "skipped" } if canceled). You NEVER see the secret value directly; read it from filePath inside shell commands without printing or writing it into the workspace or chat.',
    inputSchema: {
      type: 'object',
      properties: {
        name: {
          type: 'string',
          description: 'Environment variable name (e.g. OPENAI_API_KEY, GEMINI_API_KEY, GITHUB_TOKEN)',
        },
        title: {
          type: 'string',
          description: 'Short clear label explaining what this secret is for (e.g. "OpenAI API Key untuk script gambar")',
        },
        description: {
          type: 'string',
          description: 'Optional extra context about how the key will be used',
        },
        placeholder: {
          type: 'string',
          description: 'Optional masked input placeholder (e.g. "sk-...", "ghp_...")',
        },
        scope: {
          type: 'string',
          enum: ['bots', 'all'],
          description: 'Default scope: "bots" (scoped to this bot) or "all" (shared across all bots)',
        },
        force: {
          type: 'boolean',
          description: 'Set true only when explicitly updating/rotating an existing secret',
        },
      },
      required: ['name'],
    },
  },
  {
    name: 'takt_list_mcp_servers',
    description:
      'List all configured and connected MCP servers available to this bot (direct OAuth 2.0 / Bearer / API-key MCP connections, per-bot workspace MCP servers in .agents/mcp_config.json, and Composio toolkits) plus where the user can configure MCP in Extensions Studio. Always check this before asking to connect an MCP server.',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'takt_request_mcp_auth',
    description:
      'Display an interactive MCP connection card directly in the user chat so the user can authenticate via direct OAuth 2.0 (outside Composio), paste a Bearer token / API key, enter custom HTTP headers, or authorize a Composio app. Waits until the user connects or skips and returns { status, serverName, toolCount, accountLabel, tokenHint }. Never ask the user to paste API keys or OAuth tokens in plain chat.',
    inputSchema: {
      type: 'object',
      properties: {
        serverName: {
          type: 'string',
          description: 'Short MCP server identifier (e.g. supabase, linear, notion, github, stripe)',
        },
        title: {
          type: 'string',
          description: 'Clear card title (e.g. "Connect Supabase MCP")',
        },
        description: {
          type: 'string',
          description: 'Brief explanation of why this MCP server is needed',
        },
        kind: {
          type: 'string',
          enum: ['oauth', 'bearer', 'headers', 'composio'],
          description:
            'Preferred auth mode: "oauth" for direct remote MCP OAuth 2.0 (outside Composio), "bearer" for API key / Bearer token, "headers" for custom HTTP headers, or "composio" for a Composio toolkit.',
        },
        serverUrl: {
          type: 'string',
          description: 'Remote Streamable HTTP MCP server URL (e.g. https://mcp.supabase.com/mcp)',
        },
        toolkitSlug: {
          type: 'string',
          description: 'Optional Composio toolkit slug when kind is "composio" (e.g. gmail, slack, notion)',
        },
        headerName: {
          type: 'string',
          description: 'Optional HTTP header name for API keys (defaults to "Authorization" with Bearer prefix)',
        },
        placeholder: {
          type: 'string',
          description: 'Optional masked placeholder for token input (e.g. "sbp_...", "lin_api_...")',
        },
        scope: {
          type: 'string',
          enum: ['all', 'bots'],
          description: '"all" (shared across all bots, default) or "bots" (scoped to this bot)',
        },
        force: {
          type: 'boolean',
          description: 'Set true only when explicitly reconnecting or rotating credentials',
        },
      },
      required: ['serverName'],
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

async function executeTool(name, args = {}) {
  switch (name) {
    case 'takt_list_secrets': {
      const qs = BOT_ID ? `?botId=${encodeURIComponent(BOT_ID)}` : '';
      const data = await apiFetch(`/api/secrets${qs}`);
      const items = (data.secrets || []).map((s) => ({
        name: s.name,
        hint: s.hint === '••••' ? '••••' : `••••${s.hint}`,
        scope: s.scope,
        filePath: s.filePath || null,
        updatedAt: s.updatedAt,
      }));
      return {
        secrets: items,
        usageNote:
          'Never print or write secret values into workspace files or chat messages. Read directly from filePath inside commands (or use the injected environment variable).',
      };
    }

    case 'takt_request_secret': {
      const varName = String(args.name || '').trim();
      if (!varName) {
        throw new Error('Parameter "name" is required (e.g. OPENAI_API_KEY)');
      }
      const res = await apiFetch('/api/secrets/requests', {
        method: 'POST',
        body: JSON.stringify({
          name: varName,
          title: args.title || `Enter ${varName}`,
          description: args.description || undefined,
          placeholder: args.placeholder || undefined,
          scope: args.scope === 'all' ? 'all' : 'bots',
          force: Boolean(args.force),
          botId: BOT_ID || undefined,
          roomId: ROOM_ID || undefined,
          wait: true,
        }),
      });

      if (res.status === 'saved' || res.status === 'already_exists') {
        return {
          status: res.status,
          name: res.name,
          filePath: res.filePath || null,
          hint: res.hint ? (res.hint === '••••' ? '••••' : `••••${res.hint}`) : null,
          usageNote:
            'Secret is stored safely outside your workspace. Read it from filePath inside your shell command (e.g. POSIX: VAR="$(cat \'<filePath>\')" cmd, PowerShell: $env:VAR=(Get-Content -Raw \'<filePath>\').Trim(); cmd). NEVER echo, print, write it to workspace files, or include it in chat messages.',
        };
      }

      return {
        status: res.status || 'skipped',
        name: res.name || varName,
        note:
          res.status === 'expired'
            ? 'The secret prompt timed out before the user submitted it.'
            : 'The user chose to skip providing this secret. Respect their choice and do not ask again unless they request it.',
      };
    }

    case 'takt_list_mcp_servers': {
      const qs = BOT_ID ? `?botId=${encodeURIComponent(BOT_ID)}` : '';
      return await apiFetch(`/api/mcp/summary${qs}`);
    }

    case 'takt_request_mcp_auth': {
      const serverName = String(args.serverName || args.toolkitSlug || '').trim();
      if (!serverName) {
        throw new Error('Parameter "serverName" is required (e.g. supabase, linear, notion)');
      }
      const res = await apiFetch('/api/mcp/auth-requests', {
        method: 'POST',
        body: JSON.stringify({
          serverName,
          title: args.title || `Connect ${serverName} MCP`,
          description: args.description || undefined,
          kind: args.kind || 'oauth',
          serverUrl: args.serverUrl || undefined,
          toolkitSlug: args.toolkitSlug || undefined,
          headerName: args.headerName || undefined,
          placeholder: args.placeholder || undefined,
          scope: args.scope === 'bots' ? 'bots' : 'all',
          force: Boolean(args.force),
          botId: BOT_ID || undefined,
          roomId: ROOM_ID || undefined,
          wait: true,
        }),
      });

      if (res.status === 'connected' || res.status === 'already_connected') {
        return {
          status: res.status,
          serverName: res.serverName || serverName,
          toolCount: res.toolCount ?? null,
          accountLabel: res.accountLabel ?? null,
          tokenHint: res.tokenHint ?? null,
          note:
            'MCP connection is saved and ready. Newly added MCP tools are loaded automatically on the next agent turn if they were not already present in the current turn.',
        };
      }

      return {
        status: res.status || 'skipped',
        serverName: res.serverName || serverName,
        note:
          res.status === 'expired'
            ? 'The MCP connection card timed out before the user finished connecting.'
            : 'The user chose to skip connecting this MCP server. Respect their choice and do not ask again unless they request it.',
      };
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
        serverInfo: { name: 'takt-vault', version: '0.1.0' },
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
          content: [{ type: 'text', text: `Error: ${err instanceof Error ? err.message : String(err)}` }],
        });
      }
      return;
    }

    sendError(id, -32601, `Method not found: ${method}`);
  } catch (err) {
    sendError(id, -32603, err instanceof Error ? err.message : 'Internal MCP error');
  }
});
