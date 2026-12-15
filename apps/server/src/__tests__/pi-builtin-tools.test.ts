import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import type { ExtensionAPI, ToolDefinition } from '@earendil-works/pi-coding-agent';
import {
  assertConfinedPiShellCommand,
  createPiBuiltinTools,
  createPiPermissionExtension,
  resolveConfinedPiPath,
  resolvePiToolPolicy,
} from '../runner/pi-builtin-tools.js';

function tempWorkspace(): { root: string; outside: string; cleanup: () => void } {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'takt-pi-tools-'));
  const root = path.join(base, 'bot');
  const outside = path.join(base, 'outside');
  fs.mkdirSync(root, { recursive: true });
  fs.mkdirSync(outside, { recursive: true });
  fs.writeFileSync(path.join(root, 'inside.txt'), 'hello workspace\n', 'utf8');
  fs.writeFileSync(path.join(outside, 'secret.txt'), 'top secret\n', 'utf8');
  return {
    root,
    outside,
    cleanup: () => fs.rmSync(base, { recursive: true, force: true }),
  };
}

function toolNamed(tools: ToolDefinition<any, any, any>[], name: string): ToolDefinition<any, any, any> {
  const tool = tools.find((item) => item.name === name);
  assert.ok(tool, `expected tool ${name}`);
  return tool;
}

async function executeTool(
  tool: ToolDefinition<any, any, any>,
  params: Record<string, unknown>
): Promise<unknown> {
  return tool.execute('call_1', params, undefined, undefined, undefined);
}

test('Pi permission policy maps every Takt mode to allowed built-in tools', () => {
  assert.deepEqual(resolvePiToolPolicy('read-only').allowedTools, ['read', 'grep', 'find', 'ls']);
  assert.deepEqual(resolvePiToolPolicy('readonly').allowedTools, ['read', 'grep', 'find', 'ls']);
  assert.deepEqual(resolvePiToolPolicy('ask').allowedTools, ['read', 'grep', 'find', 'ls']);
  assert.deepEqual(resolvePiToolPolicy('restricted').allowedTools, ['read', 'grep', 'find', 'ls']);
  assert.deepEqual(resolvePiToolPolicy('workspace').allowedTools, ['read', 'grep', 'find', 'ls', 'write', 'edit']);
  assert.deepEqual(resolvePiToolPolicy('sandbox').allowedTools, ['read', 'grep', 'find', 'ls', 'write', 'edit', 'bash']);
  assert.deepEqual(resolvePiToolPolicy('full').allowedTools, ['read', 'grep', 'find', 'ls', 'write', 'edit', 'bash']);
  assert.equal(resolvePiToolPolicy('unknown-mode').permissionMode, 'read-only');
});

test('read-only Pi bots cannot access write, edit, or bash tools', async () => {
  const ws = tempWorkspace();
  try {
    const tools = createPiBuiltinTools({ cwd: ws.root, permissionMode: 'read-only' });
    assert.deepEqual(tools.map((tool) => tool.name).sort(), ['find', 'grep', 'ls', 'read']);
    assert.equal(tools.find((tool) => tool.name === 'write'), undefined);
    assert.equal(tools.find((tool) => tool.name === 'edit'), undefined);
    assert.equal(tools.find((tool) => tool.name === 'bash'), undefined);

    const read = toolNamed(tools, 'read');
    const result = await executeTool(read, { path: 'inside.txt' });
    assert.match((result as { content: Array<{ text?: string }> }).content.map((part) => part.text ?? '').join(''), /hello workspace/);

    await assert.rejects(() => executeTool(read, { path: '../outside/secret.txt' }), /traversal|outside/i);
    await assert.rejects(() => executeTool(read, { path: path.join(ws.outside, 'secret.txt') }), /outside/i);
  } finally {
    ws.cleanup();
  }
});

test('workspace Pi bots can write and edit only inside their own workspace', async () => {
  const ws = tempWorkspace();
  try {
    const tools = createPiBuiltinTools({ cwd: ws.root, permissionMode: 'workspace' });
    assert.equal(tools.find((tool) => tool.name === 'bash'), undefined);
    const write = toolNamed(tools, 'write');
    const edit = toolNamed(tools, 'edit');

    await executeTool(write, { path: 'notes.txt', content: 'alpha\nbeta\n' });
    assert.equal(fs.readFileSync(path.join(ws.root, 'notes.txt'), 'utf8'), 'alpha\nbeta\n');
    await executeTool(edit, { path: 'notes.txt', edits: [{ oldText: 'beta', newText: 'gamma' }] });
    assert.equal(fs.readFileSync(path.join(ws.root, 'notes.txt'), 'utf8'), 'alpha\ngamma\n');

    await assert.rejects(() => executeTool(write, { path: '../outside/escape.txt', content: 'no' }), /traversal|outside/i);
    await assert.rejects(() => executeTool(write, { path: path.join(ws.outside, 'escape.txt'), content: 'no' }), /outside/i);
    assert.equal(fs.existsSync(path.join(ws.outside, 'escape.txt')), false);

    const read = toolNamed(tools, 'read');
    await assert.rejects(() => executeTool(read, { path: '~/secret.txt' }), /outside|home/i);
  } finally {
    ws.cleanup();
  }
});

test('path confinement rejects symlinks that escape the workspace', async () => {
  const ws = tempWorkspace();
  try {
    const linkPath = path.join(ws.root, 'link-outside');
    try {
      fs.symlinkSync(ws.outside, linkPath, process.platform === 'win32' ? 'junction' : 'dir');
    } catch {
      return; // Environment does not permit symlink/junction creation.
    }
    assert.throws(() => resolveConfinedPiPath(ws.root, 'link-outside/secret.txt'), /outside/i);
    const tools = createPiBuiltinTools({ cwd: ws.root, permissionMode: 'full' });
    await assert.rejects(() => executeTool(toolNamed(tools, 'read'), { path: 'link-outside/secret.txt' }), /outside/i);
  } finally {
    ws.cleanup();
  }
});

test('sandbox and full shell guards confine commands and block destructive sandbox operations', () => {
  const ws = tempWorkspace();
  try {
    assert.doesNotThrow(() => assertConfinedPiShellCommand('echo ok', ws.root, { shellMode: 'restricted' }));
    assert.throws(() => assertConfinedPiShellCommand('cat ../outside/secret.txt', ws.root, { shellMode: 'restricted' }), /traversal|outside/i);
    assert.throws(() => assertConfinedPiShellCommand(`cat ${path.join(ws.outside, 'secret.txt')}`, ws.root, { shellMode: 'full' }), /outside/i);
    assert.throws(() => assertConfinedPiShellCommand('cat $HOME/secret.txt', ws.root, { shellMode: 'restricted' }), /environment|home/i);
    assert.throws(() => assertConfinedPiShellCommand('rm -rf .', ws.root, { shellMode: 'restricted' }), /destructive/i);
    assert.throws(() => assertConfinedPiShellCommand('Remove-Item ./inside.txt', ws.root, { shellMode: 'restricted' }), /destructive/i);
    assert.doesNotThrow(() => assertConfinedPiShellCommand('rm -rf ./build', ws.root, { shellMode: 'full' }));
  } finally {
    ws.cleanup();
  }
});

test('sandbox bash executes inside the workspace and rejects escapes', async () => {
  const ws = tempWorkspace();
  try {
    const tools = createPiBuiltinTools({ cwd: ws.root, permissionMode: 'sandbox' });
    const bash = toolNamed(tools, 'bash');
    await assert.rejects(() => executeTool(bash, { command: 'cat ../outside/secret.txt' }), /traversal|outside/i);
    await assert.rejects(() => executeTool(bash, { command: 'rm -rf .' }), /destructive/i);
    const result = await executeTool(bash, { command: 'echo pi-workspace-ok', timeout: 30 });
    const content = (result as { content?: Array<{ text?: string }> }).content?.map((part) => part.text ?? '').join('') ?? '';
    assert.match(content, /pi-workspace-ok/);
  } finally {
    ws.cleanup();
  }
});

test('permission extension blocks hallucinated unauthorized or escaping tool calls', async () => {
  const ws = tempWorkspace();
  try {
    const handlers: Array<(event: Record<string, unknown>) => Promise<Record<string, unknown> | undefined> | Record<string, unknown> | undefined> = [];
    const fakePi = {
      on(event: string, handler: (event: Record<string, unknown>) => Promise<Record<string, unknown> | undefined> | Record<string, unknown> | undefined) {
        if (event === 'tool_call') handlers.push(handler);
        return () => {};
      },
    } as unknown as ExtensionAPI;
    const factory = createPiPermissionExtension({ cwd: ws.root, permissionMode: 'read-only' });
    await factory(fakePi);
    assert.equal(handlers.length, 1);
    assert.deepEqual(await handlers[0]({ toolName: 'write', input: { path: 'x.txt' } }), {
      block: true,
      reason: 'Tool "write" is not permitted for permission mode "read-only".',
    });
    assert.deepEqual(await handlers[0]({ toolName: 'read', input: { path: '../outside/secret.txt' } }), {
      block: true,
      reason: 'Access denied: parent-directory traversal is not allowed ("../outside/secret.txt").',
    });
    assert.equal(await handlers[0]({ toolName: 'read', input: { path: 'inside.txt' } }), undefined);
    assert.equal(await handlers[0]({ toolName: 'takt_send_message', input: {} }), undefined);
  } finally {
    ws.cleanup();
  }
});
