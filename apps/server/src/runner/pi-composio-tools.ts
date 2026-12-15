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

export async function connectPiComposioTools(opts: {
  db: TaktDb;
  sessionSecret: string;
  botId: string;
}): Promise<PiComposioToolBridge | null> {
  let connection = await getComposioRuntimeConnection(opts);
  if (!connection) return null;

  for (let attempt = 0; attempt < 2; attempt += 1) {
    const currentConnection = connection;
    if (!currentConnection) break;
    const client = new McpClient({
      name: 'Takt Pi Composio Runtime',
      version: '0.1.0',
      connectTimeoutMs: 15_000,
      requestTimeoutMs: 60_000,
    });
    try {
      await client.connect(new StreamableHttpTransport({
        url: currentConnection.url,
        headers: currentConnection.headers,
        openGetStream: false,
      }));
      const listedTools = await client.listTools({ timeoutMs: 30_000 });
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

      return { tools, close: () => client.close() };
    } catch {
      await client.close().catch(() => {});
      if (attempt === 0) {
        connection = await refreshComposioRuntimeConnection(opts);
        if (connection) continue;
      }
    }
  }
  throw new Error('Composio tools are temporarily unavailable. Check the Composio connection and retry.');
}
