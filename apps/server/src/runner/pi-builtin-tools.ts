import fs from 'node:fs';
import path from 'node:path';
import type {
  ExtensionAPI,
  ExtensionFactory,
  ToolDefinition,
} from '@earendil-works/pi-coding-agent';
import {
  createBashToolDefinition,
  createEditToolDefinition,
  createFindToolDefinition,
  createGrepToolDefinition,
  createLsToolDefinition,
  createReadToolDefinition,
  createWriteToolDefinition,
} from '@earendil-works/pi-coding-agent';
import type { PermissionMode } from '@takt/shared';

export const PI_BUILTIN_TOOL_NAMES = ['read', 'grep', 'find', 'ls', 'write', 'edit', 'bash'] as const;
export type PiBuiltinToolName = (typeof PI_BUILTIN_TOOL_NAMES)[number];

export interface PiToolPolicy {
  permissionMode: PermissionMode;
  allowedTools: PiBuiltinToolName[];
  shellMode: 'none' | 'restricted' | 'full';
}

const READ_ONLY_TOOLS: PiBuiltinToolName[] = ['read', 'grep', 'find', 'ls'];
const WORKSPACE_TOOLS: PiBuiltinToolName[] = ['read', 'grep', 'find', 'ls', 'write', 'edit'];
const ALL_TOOLS: PiBuiltinToolName[] = [...PI_BUILTIN_TOOL_NAMES];

/**
 * Maps Takt's permission modes to Pi built-in tools.
 * Every tool remains confined to the bot workspace regardless of mode.
 */
export function resolvePiToolPolicy(permissionMode: PermissionMode | string | null | undefined): PiToolPolicy {
  switch (permissionMode) {
    case 'read-only':
    case 'readonly':
    case 'ask':
    case 'restricted':
      return { permissionMode: 'read-only', allowedTools: [...READ_ONLY_TOOLS], shellMode: 'none' };
    case 'workspace':
      return { permissionMode: 'workspace', allowedTools: [...WORKSPACE_TOOLS], shellMode: 'none' };
    case 'sandbox':
      return { permissionMode: 'sandbox', allowedTools: [...ALL_TOOLS], shellMode: 'restricted' };
    case 'full':
      return { permissionMode: 'full', allowedTools: [...ALL_TOOLS], shellMode: 'full' };
    default:
      // Unknown or restricted modes fail closed to read-only behavior.
      return { permissionMode: 'read-only', allowedTools: [...READ_ONLY_TOOLS], shellMode: 'none' };
  }
}

function normalizeForComparison(value: string): string {
  const normalized = path.resolve(value);
  return process.platform === 'win32' ? normalized.toLowerCase() : normalized;
}

function isInsideRoot(root: string, candidate: string): boolean {
  const relative = path.relative(normalizeForComparison(root), normalizeForComparison(candidate));
  return relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative));
}

function canonicalizeExistingPrefix(candidate: string): string {
  let current = candidate;
  const suffix: string[] = [];
  while (!fs.existsSync(current)) {
    const parent = path.dirname(current);
    if (parent === current) break;
    suffix.unshift(path.basename(current));
    current = parent;
  }
  let realCurrent = current;
  try {
    realCurrent = fs.realpathSync.native(current);
  } catch {
    // Fall back to the lexical path when realpath is unavailable (for example on Windows EPERM).
  }
  return suffix.length ? path.resolve(realCurrent, ...suffix) : path.resolve(realCurrent);
}

/**
 * Resolves a model-supplied path relative to the bot workspace and rejects any
 * absolute, parent-traversal, home-directory, or symlink escape.
 */
export function resolveConfinedPiPath(workspaceCwd: string, inputPath: string | undefined): string {
  const root = fs.realpathSync.native(workspaceCwd);
  const raw = (inputPath ?? '').trim();
  if (!raw) {
    return root;
  }
  if (raw.includes('\0')) {
    throw new Error('Path contains a null byte.');
  }
  const normalizedInput = raw.startsWith('@') ? raw.slice(1) : raw;
  if (!normalizedInput) {
    throw new Error('Path is empty.');
  }
  if (normalizedInput === '~' || normalizedInput.startsWith('~/') || normalizedInput.startsWith('~\\')) {
    throw new Error(`Access denied: path "${inputPath}" is outside the bot workspace.`);
  }
  if (/(^|[\\/])\.\.([\\/]|$)/.test(normalizedInput)) {
    throw new Error(`Access denied: parent-directory traversal is not allowed ("${inputPath}").`);
  }
  const absolute = path.isAbsolute(normalizedInput)
    ? path.resolve(normalizedInput)
    : path.resolve(root, normalizedInput);
  const canonical = canonicalizeExistingPrefix(absolute);
  if (!isInsideRoot(root, canonical)) {
    throw new Error(`Access denied: path "${inputPath}" is outside the bot workspace.`);
  }
  return canonical;
}

const ENV_REFERENCE_PATTERN =
  /\$\{?(?:HOME|USERPROFILE|HOMEDRIVE|HOMEPATH|APPDATA|LOCALAPPDATA|OLDPWD|TEMP|TMP|TMPDIR)\}?|%(?:USERPROFILE|HOMEDRIVE|HOMEPATH|APPDATA|LOCALAPPDATA|TEMP|TMP|CD)%/i;

const DESTRUCTIVE_VERBS = new Set([
  'rm', 'rmdir', 'rd', 'del', 'erase', 'shred', 'unlink', 'mkfs', 'format', 'diskpart',
  'shutdown', 'reboot', 'poweroff', 'halt', 'reg', 'regedit', 'cacls', 'icacls', 'takeown',
  'sudo', 'su', 'runas', 'chmod', 'chown', 'chgrp', 'remove-item', 'ri', 'clear-content', 'clc',
]);

function stripUrlsAndQuotedHeredocs(command: string): string {
  return command
    .replace(/\b(?:https?|ftp|file):\/\/[^\s"'`]+/gi, ' ')
    .replace(/\/dev\/null\b/gi, ' ');
}

function validateAbsolutePathToken(token: string, root: string): void {
  const trimmed = token.replace(/^['"`(]+|[)'"`,;|&<>]+$/g, '');
  if (!trimmed || !path.isAbsolute(trimmed)) return;
  const canonical = canonicalizeExistingPrefix(path.resolve(trimmed));
  if (!isInsideRoot(root, canonical)) {
    throw new Error(`Access denied: command references path "${trimmed}" outside the bot workspace.`);
  }
}

/**
 * Best-effort shell guard. It enforces workspace cwd, rejects obvious escapes
 * (absolute paths outside the workspace, `..`, home shortcuts, and secret env
 * expansion), and blocks destructive verbs in restricted shell modes.
 */
export function assertConfinedPiShellCommand(
  command: string,
  workspaceCwd: string,
  options: { shellMode: 'restricted' | 'full' } = { shellMode: 'restricted' }
): void {
  const root = fs.realpathSync.native(workspaceCwd);
  if (!command || !command.trim()) {
    throw new Error('Command is empty.');
  }
  if (command.includes('\0')) {
    throw new Error('Command contains a null byte.');
  }
  if (ENV_REFERENCE_PATTERN.test(command)) {
    throw new Error('Access denied: command references user or system environment paths.');
  }
  if (/(^|[\s"'`=;(|&])~(?=[\\/\s"'`;|&)]|$)/.test(command)) {
    throw new Error('Access denied: home-directory paths are not allowed.');
  }
  if (/(^|[;&|(]\s*|\s&&\s*|\s\|\|\s*)cd\s*(?:$|[;&|)])/.test(command)) {
    throw new Error('Access denied: changing directory to the home location is not allowed.');
  }

  const scrubbed = stripUrlsAndQuotedHeredocs(command);
  if (/(^|[\s"'`=;(|&\\/])\.\.([\\/]|$)/.test(scrubbed)) {
    throw new Error('Access denied: parent-directory traversal is not allowed in shell commands.');
  }

  for (const match of scrubbed.matchAll(/(?:^|[\s"'`=;(|&])([A-Za-z]:[\\/][^\s"'`;|&<>()]*)/g)) {
    validateAbsolutePathToken(match[1], root);
  }
  for (const match of scrubbed.matchAll(/(?:^|[\s"'`=;(|&])(\/[^\s"'`;|&<>()]*)/g)) {
    validateAbsolutePathToken(match[1], root);
  }
  for (const match of scrubbed.matchAll(/(?:^|[\s"'`=;(|&])(\\\\[^\s"'`;|&<>()]*)/g)) {
    validateAbsolutePathToken(match[1], root);
  }

  if (options.shellMode === 'restricted') {
    if (/(^|\s)-delete(\s|$)/.test(scrubbed)) {
      throw new Error('Access denied: destructive commands are blocked in restricted workspace mode.');
    }
    for (const segment of scrubbed.split(/\r?\n|&&|\|\||[;|&]/)) {
      const cleaned = segment
        .trim()
        .replace(/^(?:[A-Za-z_][A-Za-z0-9_]*=(?:"[^"]*"|'[^']*'|\S*)\s+)+/, '');
      if (!cleaned) continue;
      const first = cleaned.split(/\s+/)[0]?.replace(/^['"`]+|['"`]+$/g, '').toLowerCase() ?? '';
      const base = first.replace(/^.*[\\/]/, '').replace(/\.(exe|cmd|bat|ps1)$/i, '');
      if (DESTRUCTIVE_VERBS.has(base)) {
        throw new Error(`Access denied: destructive command "${base}" is blocked in restricted workspace mode.`);
      }
    }
  }
}

const SAFE_SHELL_ENV_KEYS = [
  'PATH', 'PATHEXT', 'SystemRoot', 'SYSTEMROOT', 'WINDIR', 'windir', 'ComSpec', 'COMSPEC',
  'TERM', 'LANG', 'LC_ALL', 'MSYSTEM', 'ProgramFiles', 'ProgramFiles(x86)',
];

const RESERVED_SHELL_ENV_KEYS = new Set([
  'HOME',
  'USERPROFILE',
  'TAKT_TASK_TOKEN',
  'TAKT_INTERNAL_TOKEN',
]);

function sanitizedShellEnv(
  source: NodeJS.ProcessEnv,
  workspaceRoot: string,
  extraEnv?: Record<string, string>
): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const key of SAFE_SHELL_ENV_KEYS) {
    const value = source[key];
    if (typeof value === 'string' && value) env[key] = value;
  }
  if (extraEnv) {
    for (const [key, value] of Object.entries(extraEnv)) {
      if (RESERVED_SHELL_ENV_KEYS.has(key)) continue;
      if (typeof value === 'string' && value) env[key] = value;
    }
  }
  // Keep home-shaped variables inside the workspace so tools do not wander out.
  env.HOME = workspaceRoot;
  env.USERPROFILE = workspaceRoot;
  return env;
}

function appendConfinementNote(description: string, workspaceRoot: string): string {
  return `${description} All paths are confined to the bot workspace at ${workspaceRoot}.`;
}

function wrapPathTool<TParams extends { path?: string }>(
  definition: ToolDefinition<any, any, any>,
  workspaceRoot: string,
  options: { pathRequired: boolean }
): ToolDefinition<any, any, any> {
  const originalExecute = definition.execute;
  const wrapped: ToolDefinition<any, any, any> = {
    ...definition,
    description: appendConfinementNote(definition.description, workspaceRoot),
    async execute(toolCallId, params, signal, onUpdate, ctx) {
      const input = (params && typeof params === 'object' ? params : {}) as TParams;
      const rawPath = typeof input.path === 'string' ? input.path : undefined;
      if (options.pathRequired && (rawPath === undefined || !rawPath.trim())) {
        throw new Error(`${definition.name} requires a path inside the bot workspace.`);
      }
      const confined = resolveConfinedPiPath(workspaceRoot, rawPath);
      const nextParams = { ...input, path: confined };
      const pinnedCtx = ctx ? { ...ctx, cwd: workspaceRoot } : ctx;
      return originalExecute(toolCallId, nextParams as never, signal, onUpdate, pinnedCtx as never);
    },
  };
  return wrapped;
}

function wrapBashTool(definition: ToolDefinition<any, any, any>, policy: PiToolPolicy, workspaceRoot: string): ToolDefinition<any, any, any> {
  const originalExecute = definition.execute;
  return {
    ...definition,
    description: appendConfinementNote(
      `${definition.description} Commands run in the bot workspace shell (${policy.shellMode} policy).`,
      workspaceRoot
    ),
    async execute(toolCallId, params, signal, onUpdate, ctx) {
      const input = (params && typeof params === 'object' ? params : {}) as { command?: string; timeout?: number };
      if (typeof input.command !== 'string') {
        throw new Error('bash requires a command string.');
      }
      assertConfinedPiShellCommand(input.command, workspaceRoot, {
        shellMode: policy.shellMode === 'full' ? 'full' : 'restricted',
      });
      const pinnedCtx = ctx ? { ...ctx, cwd: workspaceRoot } : ctx;
      return originalExecute(toolCallId, input as never, signal, onUpdate, pinnedCtx as never);
    },
  };
}

/**
 * Creates permission-aware Pi built-in tool definitions confined to `workspaceCwd`.
 * Unauthorized tools are omitted entirely, so the model never sees or can call them.
 */
export function createPiBuiltinTools(options: {
  cwd: string;
  permissionMode: PermissionMode | string | null | undefined;
  extraEnv?: Record<string, string>;
}): ToolDefinition[] {
  fs.mkdirSync(options.cwd, { recursive: true });
  const workspaceRoot = fs.realpathSync.native(options.cwd);
  const policy = resolvePiToolPolicy(options.permissionMode);
  const allowed = new Set<PiBuiltinToolName>(policy.allowedTools);
  const tools: ToolDefinition<any, any, any>[] = [];

  if (allowed.has('read')) {
    tools.push(wrapPathTool(createReadToolDefinition(workspaceRoot), workspaceRoot, { pathRequired: true }));
  }
  if (allowed.has('grep')) {
    tools.push(wrapPathTool(createGrepToolDefinition(workspaceRoot), workspaceRoot, { pathRequired: false }));
  }
  if (allowed.has('find')) {
    tools.push(wrapPathTool(createFindToolDefinition(workspaceRoot), workspaceRoot, { pathRequired: false }));
  }
  if (allowed.has('ls')) {
    tools.push(wrapPathTool(createLsToolDefinition(workspaceRoot), workspaceRoot, { pathRequired: false }));
  }
  if (allowed.has('write')) {
    tools.push(wrapPathTool(createWriteToolDefinition(workspaceRoot), workspaceRoot, { pathRequired: true }));
  }
  if (allowed.has('edit')) {
    tools.push(wrapPathTool(createEditToolDefinition(workspaceRoot), workspaceRoot, { pathRequired: true }));
  }
  if (allowed.has('bash') && policy.shellMode !== 'none') {
    const baseBash = createBashToolDefinition(workspaceRoot, {
      exposeSessionEnvironment: false,
      spawnHook: (context) => ({
        command: context.command,
        cwd: workspaceRoot,
        env: sanitizedShellEnv(context.env, workspaceRoot, options.extraEnv),
      }),
    });
    tools.push(wrapBashTool(baseBash, policy, workspaceRoot));
  }
  return tools;
}

export function createPiPermissionExtension(options: {
  cwd: string;
  permissionMode: PermissionMode | string | null | undefined;
}): ExtensionFactory {
  const policy = resolvePiToolPolicy(options.permissionMode);
  const allowed = new Set<string>(policy.allowedTools);
  const workspaceRoot = fs.realpathSync.native(options.cwd);
  const factory: ExtensionFactory = (pi: ExtensionAPI) => {
    pi.on('tool_call', async (event) => {
      const toolName = (event as { toolName?: string }).toolName ?? '';
      if ((PI_BUILTIN_TOOL_NAMES as readonly string[]).includes(toolName)) {
        if (!allowed.has(toolName)) {
          return {
            block: true,
            reason: `Tool "${toolName}" is not permitted for permission mode "${policy.permissionMode}".`,
          };
        }
        const input = ((event as { input?: Record<string, unknown> }).input ?? {}) as Record<string, unknown>;
        try {
          if (toolName === 'bash') {
            const command = typeof input.command === 'string' ? input.command : '';
            assertConfinedPiShellCommand(command, workspaceRoot, {
              shellMode: policy.shellMode === 'full' ? 'full' : 'restricted',
            });
          } else {
            const rawPath = typeof input.path === 'string' ? input.path : undefined;
            if (!rawPath && ['read', 'write', 'edit'].includes(toolName)) {
              throw new Error(`${toolName} requires a path inside the bot workspace.`);
            }
            if (rawPath !== undefined) {
              resolveConfinedPiPath(workspaceRoot, rawPath);
            }
          }
        } catch (error) {
          return {
            block: true,
            reason: error instanceof Error ? error.message : 'Tool call blocked by Takt workspace policy.',
          };
        }
      }
      return undefined;
    });
  };
  return factory;
}

