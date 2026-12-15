import { McpClient, StreamableHttpTransport, type Tool as McpTool } from '@earendil-works/pi-mcp';
import type { ToolDefinition } from '@earendil-works/pi-coding-agent';
import { Type, type TSchema } from 'typebox';
import type { TaktDb } from '../db/index.js';
import {
  getComposioRuntimeConnection,
  isComposioToolForToolkit,
  isComposioToolkitAuthorized,
  refreshComposioRuntimeConnection,
} from '../services/composio.js';

const COMPOSIO_SESSION_META_TOOLS = new Set([
  'COMPOSIO_SEARCH_TOOLS',
  'COMPOSIO_MULTI_EXECUTE_TOOL',
]);

export interface PiComposioToolBridge {
  tools: ToolDefinition[];
  close(): Promise<void>;
}

function toolText(result: Awaited<ReturnType<McpClient['callTool']>>): string {
  const text = result.content
    .filter((block): block is Extract<(typeof result.content)[number], { type: 'text' }> => block.type === 'text')
    .map((block) => block.text)
    .filter(Boolean)
    .join('\n');
  if (text) return text;
  if (result.structuredContent !== undefined) return JSON.stringify(result.structuredContent);
  return result.isError ? 'The Composio tool returned an error without details.' : 'The Composio tool completed without text output.';
}

export interface PiComposioToolOptions {
  db: TaktDb;
  sessionSecret: string;
  botId: string;
  signal?: AbortSignal;
  connectTimeoutMs?: number;
  requestTimeoutMs?: number;
  listTimeoutMs?: number;
  getConnection?: typeof getComposioRuntimeConnection;
  refreshConnection?: typeof refreshComposioRuntimeConnection;
}

const UNAVAILABLE_MESSAGE = 'Composio tools are temporarily unavailable. Check the Composio connection and retry.';

export async function connectPiComposioTools(opts: PiComposioToolOptions): Promise<PiComposioToolBridge | null> {
  if (opts.signal?.aborted) return null;
  const getConnection = opts.getConnection ?? getComposioRuntimeConnection;
  const refreshConnection = opts.refreshConnection ?? refreshComposioRuntimeConnection;
  let connection: Awaited<ReturnType<typeof getComposioRuntimeConnection>>;
  try {
    connection = await getConnection(opts);
  } catch {
    if (opts.signal?.aborted) return null;
    throw new Error(UNAVAILABLE_MESSAGE);
  }
  if (!connection || opts.signal?.aborted) return null;

  for (let attempt = 0; attempt < 2; attempt += 1) {
    const currentConnection = connection;
    if (!currentConnection || opts.signal?.aborted) break;
    const client = new McpClient({
      name: 'Takt Pi Composio Runtime',
      version: '0.1.0',
      connectTimeoutMs: opts.connectTimeoutMs ?? 15_000,
      requestTimeoutMs: opts.requestTimeoutMs ?? 60_000,
    });
    const abortClient = () => { void client.close().catch(() => {}); };
    if (opts.signal) opts.signal.addEventListener('abort', abortClient, { once: true });
    try {
      await client.connect(new StreamableHttpTransport({
        url: currentConnection.url,
        headers: currentConnection.headers,
        openGetStream: false,
      }));
      if (opts.signal?.aborted) throw new Error('Composio tool initialization was aborted.');
      const listedTools = await client.listTools({
        timeoutMs: opts.listTimeoutMs ?? 30_000,
        signal: opts.signal,
      });
      const toolMappings: Array<{ tool: McpTool; toolkitSlug: string | null }> = [];
      for (const tool of listedTools) {
        const toolkitSlug = currentConnection.toolkitSlugs.find((slug) => isComposioToolForToolkit(tool.name, slug));
        if (toolkitSlug) toolMappings.push({ tool, toolkitSlug });
        else if (COMPOSIO_SESSION_META_TOOLS.has(tool.name)) toolMappings.push({ tool, toolkitSlug: null });
      }
      const tools: ToolDefinition[] = toolMappings.map(({ tool, toolkitSlug }) => ({
        name: `composio_${tool.name.toLowerCase().replace(/[^a-z0-9_]+/g, '_')}`,
        label: tool.title || tool.name,
        description: tool.description || (toolkitSlug
          ? `Use the authorized ${toolkitSlug} integration via Composio.`
          : 'Discover or execute tools within the Composio toolkits authorized for this bot.'),
        parameters: Type.Unsafe(tool.inputSchema as TSchema),
        async execute(_toolCallId, params, signal) {
          const authorized = toolkitSlug
            ? isComposioToolkitAuthorized(opts.db, opts.botId, toolkitSlug)
            : currentConnection.toolkitSlugs.every((slug) => isComposioToolkitAuthorized(opts.db, opts.botId, slug));
          if (!authorized) {
            return {
              content: [{ type: 'text', text: 'This bot is no longer authorized to use this Composio toolkit.' }],
              details: { server: 'composio', toolkit: toolkitSlug ?? 'authorized', isError: true },
            };
          }
          try {
            const result = await client.callTool(tool.name, params as Record<string, unknown>, { signal });
            const text = toolText(result);
            return {
              content: [{ type: 'text', text: result.isError ? `Composio tool error: ${text}` : text }],
              details: { server: 'composio', toolkit: toolkitSlug ?? 'authorized', isError: Boolean(result.isError) },
            };
          } catch {
            return {
              content: [{ type: 'text', text: 'The Composio connection failed. Refresh the integration status and retry.' }],
              details: { server: 'composio', toolkit: toolkitSlug ?? 'authorized', isError: true },
            };
          }
        },
      }));

      let closed = false;
      return {
        tools,
        close: async () => {
          if (closed) return;
          closed = true;
          await client.close().catch(() => {});
        },
      };
    } catch {
      await client.close().catch(() => {});
      if (attempt === 0 && !opts.signal?.aborted) {
        try {
          connection = await refreshConnection(opts);
        } catch {
          connection = null;
        }
        if (connection) continue;
      }
    } finally {
      opts.signal?.removeEventListener('abort', abortClient);
    }
  }
  if (opts.signal?.aborted) return null;
  throw new Error(UNAVAILABLE_MESSAGE);
}
