import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { McpClient, StdioTransport, type Tool as McpTool } from '@earendil-works/pi-mcp';
import type { ToolDefinition } from '@earendil-works/pi-coding-agent';
import { Type, type TSchema } from 'typebox';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const MCP_DIR = path.resolve(__dirname, '../mcp');

export interface PiInternalToolContext {
  botId: string;
  roomId: string;
  runId: string;
  cwd: string;
  apiUrl: string;
  internalToken: string;
  extraEnv?: Record<string, string>;
}

export interface PiInternalMcpServerSpec {
  name: 'takt-control' | 'takt-tasks' | 'takt-memory' | 'takt-vault';
  script: string;
  env: Record<string, string>;
}

export interface PiInternalToolBridge {
  tools: ToolDefinition[];
  close(): Promise<void>;
}

function inheritedPlatformEnv(): Record<string, string> {
  const env: Record<string, string> = {};
  for (const key of ['PATH', 'SystemRoot', 'WINDIR', 'TEMP', 'TMP']) {
    const value = process.env[key];
    if (value) env[key] = value;
  }
  return env;
}

export function buildPiInternalMcpServerSpecs(context: PiInternalToolContext): PiInternalMcpServerSpec[] {
  const env: Record<string, string> = {
    ...inheritedPlatformEnv(),
    TAKT_API_URL: context.apiUrl.replace(/\/+$/, ''),
    TAKT_INTERNAL_TOKEN: context.internalToken,
    TAKT_BOT_ID: context.botId,
    TAKT_ROOM_ID: context.roomId,
    TAKT_RUN_ID: context.runId,
  };
  for (const key of ['TAKT_TASK_TOKEN', 'TAKT_ROUTINE_ID']) {
    const value = context.extraEnv?.[key];
    if (value) env[key] = value;
  }

  const base = path.resolve(MCP_DIR);
  const controlScript = path.join(base, 'takt-control-mcp.mjs');
  const servers: PiInternalMcpServerSpec[] = [
    {
      name: context.botId === 'bot_chief' ? 'takt-control' : 'takt-tasks',
      script: controlScript,
      env: context.botId === 'bot_chief' ? env : { ...env, TAKT_TASK_ONLY: '1' },
    },
    { name: 'takt-memory', script: path.join(base, 'takt-memory-mcp.mjs'), env },
    { name: 'takt-vault', script: path.join(base, 'takt-vault-mcp.mjs'), env },
  ];
  return servers;
}

function toolText(result: Awaited<ReturnType<McpClient['callTool']>>): string {
  const text = result.content
    .filter((block): block is Extract<(typeof result.content)[number], { type: 'text' }> => block.type === 'text')
    .map((block) => block.text)
    .filter(Boolean)
    .join('\n');
  if (text) return text;
  if (result.structuredContent !== undefined) return JSON.stringify(result.structuredContent);
  return result.isError ? 'The Takt tool returned an error without details.' : 'The Takt tool completed without text output.';
}

export function createPiToolDefinitions(
  connections: Array<{ name: string; client: Pick<McpClient, 'callTool'>; tools: McpTool[] }>
): ToolDefinition[] {
  const names = new Set<string>();
  const definitions: ToolDefinition[] = [];
  for (const connection of connections) {
    for (const tool of connection.tools) {
      if (names.has(tool.name)) throw new Error(`Duplicate Takt tool name: ${tool.name}`);
      names.add(tool.name);
      definitions.push({
        name: tool.name,
        label: tool.name,
        description: tool.description || `Takt ${connection.name} tool.`,
        parameters: Type.Unsafe(tool.inputSchema as TSchema),
        async execute(_toolCallId, params, signal) {
          const result = await connection.client.callTool(tool.name, params as Record<string, unknown>, { signal });
          const text = toolText(result);
          return {
            content: [{ type: 'text', text: result.isError ? `Takt tool error: ${text}` : text }],
            details: { server: connection.name, isError: Boolean(result.isError) },
          };
        },
      });
    }
  }
  return definitions;
}

export async function connectPiInternalTools(context: PiInternalToolContext): Promise<PiInternalToolBridge> {
  const clients: McpClient[] = [];
  const connections: Array<{ name: string; client: McpClient; tools: McpTool[] }> = [];
  try {
    for (const server of buildPiInternalMcpServerSpecs(context)) {
      const client = new McpClient({ name: 'Takt Pi Runtime', version: '0.1.0' });
      clients.push(client);
      const transport = new StdioTransport({
        command: process.execPath,
        args: [server.script],
        cwd: context.cwd,
        env: server.env,
        inheritEnv: false,
        stderr: 'pipe',
      });
      await client.connect(transport);
      connections.push({ name: server.name, client, tools: await client.listTools() });
    }
    return {
      tools: createPiToolDefinitions(connections),
      async close() {
        await Promise.allSettled(clients.map((client) => client.close()));
      },
    };
  } catch (error) {
    await Promise.allSettled(clients.map((client) => client.close()));
    throw error;
  }
}
