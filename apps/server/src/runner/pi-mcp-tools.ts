import { McpClient, StdioTransport, StreamableHttpTransport, type Tool as McpTool } from '@earendil-works/pi-mcp';
import { Type, type TSchema } from 'typebox';
import type { ToolDefinition } from '@earendil-works/pi-coding-agent';
import type { McpServerConfig } from '@takt/shared';
import type { TaktDb } from '../db/index.js';
import { listMcpConnections, resolveMcpRuntimeHeaders } from '../services/mcp-connections.js';
import { listBotMcpServers } from '../services/workspace.js';

const INTERNAL_MCP_NAMES = new Set([
  'takt-control',
  'takt-tasks',
  'takt-memory',
  'takt-vault',
]);

export interface PiCustomMcpBridge {
  tools: ToolDefinition[];
  connectedServers: string[];
  close(): Promise<void>;
}

export interface PiCustomMcpOptions {
  db: TaktDb;
  sessionSecret: string;
  botId: string;
  cwd: string;
  extraEnv?: Record<string, string>;
  signal?: AbortSignal;
  connectTimeoutMs?: number;
  listTimeoutMs?: number;
  requestTimeoutMs?: number;
}

function sanitizeToolSegment(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9_]+/g, '_').replace(/^_+|_+$/g, '') || 'tool';
}

function formatToolText(result: Awaited<ReturnType<McpClient['callTool']>>): string {
  const chunks = result.content
    .filter((block): block is { type: 'text'; text: string } => block.type === 'text' && typeof block.text === 'string')
    .map((block) => block.text.trim())
    .filter(Boolean);
  if (chunks.length > 0) return chunks.join('\n');
  if (result.structuredContent !== undefined) return JSON.stringify(result.structuredContent);
  return result.isError ? 'MCP tool returned an error without details.' : 'MCP tool completed without text output.';
}

/**
 * Connect all enabled external MCP servers for a bot turn in Pi:
 * 1. Direct remote MCP connections saved via OAuth 2.0 or Bearer/API Key (`mcp_connections_v1`).
 * 2. Per-bot workspace MCP servers configured in `.agents/mcp_config.json` (both HTTP and stdio).
 */
export async function connectPiCustomMcpTools(opts: PiCustomMcpOptions): Promise<PiCustomMcpBridge> {
  if (opts.signal?.aborted) {
    return { tools: [], connectedServers: [], close: async () => {} };
  }

  const mergedServers = new Map<string, McpServerConfig>();

  // 1. Direct encrypted MCP connections (global or scoped to this bot)
  const directConnections = listMcpConnections(opts.db, opts.botId);
  for (const conn of directConnections) {
    const key = conn.name.toLowerCase();
    if (INTERNAL_MCP_NAMES.has(key)) continue;
    mergedServers.set(key, {
      name: conn.name,
      transport: 'http',
      url: conn.serverUrl,
    });
  }

  // 2. Per-bot workspace `.agents/mcp_config.json` entries (stdio or HTTP)
  const workspaceServers = listBotMcpServers(opts.cwd);
  for (const srv of workspaceServers) {
    const key = srv.name.toLowerCase();
    if (INTERNAL_MCP_NAMES.has(key)) continue;
    if (srv.disabled) {
      mergedServers.delete(key);
      continue;
    }
    const existing = mergedServers.get(key);
    mergedServers.set(key, {
      ...existing,
      ...srv,
      headers: {
        ...(existing?.headers ?? {}),
        ...(srv.headers ?? {}),
      },
    });
  }

  if (mergedServers.size === 0) {
    return { tools: [], connectedServers: [], close: async () => {} };
  }

  const clients: McpClient[] = [];
  const tools: ToolDefinition[] = [];
  const connectedServers: string[] = [];
  const usedToolNames = new Set<string>();

  const registerTools = (serverName: string, client: McpClient, listedTools: McpTool[]) => {
    const serverSlug = sanitizeToolSegment(serverName);
    for (const tool of listedTools) {
      const baseName = `mcp_${serverSlug}_${sanitizeToolSegment(tool.name)}`;
      let finalName = baseName;
      let suffix = 2;
      while (usedToolNames.has(finalName)) {
        finalName = `${baseName}_${suffix++}`;
      }
      usedToolNames.add(finalName);

      tools.push({
        name: finalName,
        label: tool.title || `${serverName}: ${tool.name}`,
        description: tool.description || `Call ${tool.name} on MCP server "${serverName}".`,
        parameters: Type.Unsafe(tool.inputSchema as TSchema),
        async execute(_toolCallId, params, signal) {
          try {
            const result = await client.callTool(
              tool.name,
              (params ?? {}) as Record<string, unknown>,
              { signal }
            );
            const text = formatToolText(result);
            return {
              content: [{ type: 'text', text: result.isError ? `MCP error (${serverName}/${tool.name}): ${text}` : text }],
              details: { server: serverName, tool: tool.name, isError: Boolean(result.isError) },
            };
          } catch (err) {
            return {
              content: [
                {
                  type: 'text',
                  text: `MCP tool call failed (${serverName}/${tool.name}): ${err instanceof Error ? err.message : 'Connection error'}`,
                },
              ],
              details: { server: serverName, tool: tool.name, isError: true },
            };
          }
        },
      });
    }
  };

  for (const server of mergedServers.values()) {
    if (opts.signal?.aborted) break;

    const client = new McpClient({
      name: `Takt Pi MCP (${server.name})`,
      version: '0.1.0',
      connectTimeoutMs: opts.connectTimeoutMs ?? 12_000,
      requestTimeoutMs: opts.requestTimeoutMs ?? 60_000,
    });

    const abortClient = () => {
      void client.close().catch(() => {});
    };
    if (opts.signal) {
      opts.signal.addEventListener('abort', abortClient, { once: true });
    }

    try {
      if (server.transport === 'http') {
        if (!server.url?.trim()) continue;
        const storedHeaders =
          (await resolveMcpRuntimeHeaders(opts.db, opts.sessionSecret, server.name)) ?? {};
        const mergedHeaders: Record<string, string> = {
          ...(server.headers ?? {}),
          ...storedHeaders,
        };
        await client.connect(
          new StreamableHttpTransport({
            url: server.url.trim(),
            headers: Object.keys(mergedHeaders).length > 0 ? mergedHeaders : undefined,
            openGetStream: false,
          })
        );
      } else {
        if (!server.command?.trim()) continue;
        const env: Record<string, string> = {};
        for (const [k, v] of Object.entries(process.env)) {
          if (typeof v === 'string') env[k] = v;
        }
        if (opts.extraEnv) {
          Object.assign(env, opts.extraEnv);
        }
        if (server.env) {
          Object.assign(env, server.env);
        }
        await client.connect(
          new StdioTransport({
            command: server.command.trim(),
            args: server.args ?? [],
            cwd: opts.cwd,
            env,
            stderr: 'pipe',
          })
        );
      }

      if (opts.signal?.aborted) {
        await client.close().catch(() => {});
        break;
      }

      const listed = await client.listTools({
        timeoutMs: opts.listTimeoutMs ?? 20_000,
        signal: opts.signal,
      });

      clients.push(client);
      connectedServers.push(server.name);
      registerTools(server.name, client, listed);
    } catch (err) {
      await client.close().catch(() => {});
      console.warn(
        `[takt][pi-mcp] Skipped MCP server "${server.name}" for bot ${opts.botId}: ${
          err instanceof Error ? err.message : String(err)
        }`
      );
    } finally {
      if (opts.signal) {
        opts.signal.removeEventListener('abort', abortClient);
      }
    }
  }

  let closed = false;
  return {
    tools,
    connectedServers,
    async close() {
      if (closed) return;
      closed = true;
      await Promise.allSettled(clients.map((client) => client.close()));
    },
  };
}
