import assert from 'node:assert/strict';
import test from 'node:test';
import type { McpClient, Tool as McpTool } from '@earendil-works/pi-mcp';
import {
  buildPiInternalMcpServerSpecs,
  connectPiInternalTools,
  createPiToolDefinitions,
} from '../runner/pi-internal-tools.js';

const context = {
  botId: 'bot_writer',
  roomId: 'room_project',
  runId: 'run_123',
  cwd: process.cwd(),
  apiUrl: 'http://127.0.0.1:4321/',
  internalToken: 'internal-token',
  extraEnv: {
    TAKT_TASK_TOKEN: 'task-token',
    TAKT_ROUTINE_ID: 'routine_123',
    OPENAI_API_KEY: 'must-not-be-inherited',
  },
};

test('Pi MCP servers expose only role-appropriate Takt tools and allowlisted run context', () => {
  const [tasks, memory, vault] = buildPiInternalMcpServerSpecs(context);
  assert.equal(tasks.name, 'takt-tasks');
  assert.equal(tasks.env.TAKT_TASK_ONLY, '1');
  assert.equal(memory.name, 'takt-memory');
  assert.equal(vault.name, 'takt-vault');
  for (const server of [tasks, memory, vault]) {
    assert.equal(server.env.TAKT_API_URL, 'http://127.0.0.1:4321');
    assert.equal(server.env.TAKT_INTERNAL_TOKEN, 'internal-token');
    assert.equal(server.env.TAKT_BOT_ID, 'bot_writer');
    assert.equal(server.env.TAKT_ROOM_ID, 'room_project');
    assert.equal(server.env.TAKT_RUN_ID, 'run_123');
    assert.equal(server.env.TAKT_TASK_TOKEN, 'task-token');
    assert.equal(server.env.TAKT_ROUTINE_ID, 'routine_123');
    assert.equal(server.env.OPENAI_API_KEY, undefined);
  }

  const [chiefControl] = buildPiInternalMcpServerSpecs({ ...context, botId: 'bot_chief' });
  assert.equal(chiefControl.name, 'takt-control');
  assert.equal(chiefControl.env.TAKT_TASK_ONLY, undefined);
});

function processAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

async function waitForExit(pids: number[], timeoutMs = 8_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (pids.every((pid) => !processAlive(pid))) return;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  assert.deepEqual(pids.filter(processAlive), [], 'MCP child processes should exit after close');
}

test('Pi runtime starts and closes the role-scoped Takt MCP servers without orphan processes', async () => {
  const bridge = await connectPiInternalTools(context);
  try {
    const names = bridge.tools.map((tool) => tool.name);
    assert.ok(names.includes('takt_delegate_task'));
    assert.ok(names.includes('takt_memory_search'));
    assert.ok(names.includes('takt_list_secrets'));
    assert.ok(!names.includes('takt_create_bot'));
    assert.equal(bridge.pids.length, 3);
  } finally {
    await bridge.close();
    await bridge.close();
  }
  await waitForExit(bridge.pids);
});

test('aborted Pi tool initialization closes already-spawned MCP child processes', async () => {
  const controller = new AbortController();
  const startedPids: number[] = [];
  await assert.rejects(
    () => connectPiInternalTools({
      ...context,
      signal: controller.signal,
      onTransportStarted: (pid) => {
        startedPids.push(pid);
        controller.abort();
      },
    }),
    /aborted/i
  );
  assert.ok(startedPids.length >= 1);
  await waitForExit(startedPids);
});

test('Pi custom tools preserve MCP schemas, pass cancellation, and surface errors', async () => {
  let calledTool = '';
  let calledArgs: Record<string, unknown> = {};
  let calledSignal: AbortSignal | undefined;
  const client = {
    async callTool(name: string, args: Record<string, unknown>, options?: { signal?: AbortSignal }) {
      calledTool = name;
      calledArgs = args;
      calledSignal = options?.signal;
      return { isError: true, content: [{ type: 'text' as const, text: 'Access denied' }] };
    },
  } as unknown as Pick<McpClient, 'callTool'>;
  const mcpTool = {
    name: 'takt_memory_read',
    description: 'Read an authorized memory entry.',
    inputSchema: {
      type: 'object',
      properties: { slug: { type: 'string' } },
      required: ['slug'],
    },
  } as McpTool;
  const [tool] = createPiToolDefinitions([{ name: 'takt-memory', client, tools: [mcpTool] }]);
  const controller = new AbortController();
  const result = await tool.execute(
    'call_1',
    { slug: 'project-notes' } as never,
    controller.signal,
    undefined,
    {} as never
  );

  assert.equal(calledTool, 'takt_memory_read');
  assert.deepEqual(calledArgs, { slug: 'project-notes' });
  assert.equal(calledSignal, controller.signal);
  assert.match(result.content[0]?.type === 'text' ? result.content[0].text : '', /Takt tool error: Access denied/);
  assert.deepEqual(result.details, { server: 'takt-memory', isError: true });
});
