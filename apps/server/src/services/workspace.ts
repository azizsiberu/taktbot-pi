import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type {
  BotSkill,
  BotWorkspaceMeta,
  McpServerConfig,
  PermissionMode,
  UpsertSkillInput,
  WorkspaceFileKind,
  WorkspaceFilePreview,
} from '@takt/shared';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const TAKT_VAULT_MCP_PATH = path.resolve(__dirname, '../mcp/takt-vault-mcp.mjs');
const TAKT_MEMORY_MCP_PATH = path.resolve(__dirname, '../mcp/takt-memory-mcp.mjs');

export function sanitizeSlug(handleOrName: string): string {
  const cleaned = handleOrName
    .toLowerCase()
    .replace(/^@+/, '')
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return cleaned || 'bot';
}

export function normalizeHandle(input: string): string {
  const slug = sanitizeSlug(input);
  return `@${slug}`;
}

export function resolveBotWorkspacePath(botsRoot: string, handle: string): string {
  const slug = sanitizeSlug(handle);
  const resolvedRoot = path.resolve(botsRoot);
  const target = path.resolve(resolvedRoot, slug);
  if (!target.startsWith(resolvedRoot + path.sep) && target !== resolvedRoot) {
    throw new Error(`Invalid bot workspace path for handle "${handle}"`);
  }
  return target;
}

/**
 * Bots keep workspace-level customizations in `.agents/`:
 *   - `.agents/skills/<slug>/SKILL.md`
 *   - `.agents/mcp_config.json`
 *   - `.agents/rules/persona.md`
 */
export function scaffoldBotWorkspace(opts: {
  botsRoot: string;
  handle: string;
  name: string;
  tagline: string;
  permissionMode: PermissionMode;
  systemRules: string;
}): string {
  const botDir = resolveBotWorkspacePath(opts.botsRoot, opts.handle);
  const agentsDir = path.join(botDir, '.agents');
  const rulesDir = path.join(agentsDir, 'rules');
  const skillsDir = path.join(agentsDir, 'skills');
  const workspaceDir = path.join(botDir, 'workspace');

  fs.mkdirSync(rulesDir, { recursive: true });
  fs.mkdirSync(skillsDir, { recursive: true });
  fs.mkdirSync(workspaceDir, { recursive: true });

  // Migrate legacy `.gemini/skills` or `.gemini/mcp_config.json` if present from earlier builds
  migrateLegacyGeminiDir(botDir);

  const rulesPath = path.join(rulesDir, 'persona.md');
  const rulesContent = [
    `# ${opts.name} (${opts.handle})`,
    '',
    opts.tagline ? `> ${opts.tagline}` : '',
    '',
    opts.systemRules?.trim() ||
      `You are ${opts.name} (${opts.handle}), an autonomous specialist agent operating inside Takt. Be concise, precise, and direct.`,
    '',
    '## Communication Habit (Reply-First + Immediate Execution)',
    '1. **Answer directly for simple chat**: For greetings, casual chat, or conceptual questions, answer naturally without running unnecessary tools.',
    '2. **Natural Reply-First with plan, then execute immediately**: Understand the user\'s message first. Open with a natural, friendly reply in the user\'s language (1-2 sentences) explaining your plan / what you are about to check or build - then IMMEDIATELY invoke the required tools (`read_file`, `run_command`, `takt_start_job` for heavy background work, or `takt_delegate_task` for specialist background handoffs) in the SAME turn. NEVER stop your turn after writing the opening plan without calling the tools.',
    '3. **Execute immediately & prefer native tools**: Prefer built-in `list_dir`, `view_file`, `grep_search` over shell commands when inspecting files - do NOT pause for permission unless an action is destructive/irreversible.',
    '4. **Clear wrap-up & rich embeds**: Close with a crisp summary of everything completed (files, paths, bots created, or verification results). When saving documents, images, videos, or audio under `./workspace/`, embed images with `![caption](workspace/image.png)` and link documents/videos/audio as `[filename.mp4](workspace/filename.mp4)` or `[report.md](workspace/report.md)` so Takt renders them inline or opens them in its Document Viewer.',
    '',
    '## Multi-Bot Collaboration & Shared Workspace',
    'In Takt group rooms, you can collaborate directly with other bots by mentioning their `@handle` (e.g. `@chief`, `@coder`, `@ops`, `@research`, `@writer`) when handing off a task or requesting verification.',
    'Because each bot workspace is isolated, use the cross-bot Shared Workspace tools (`takt_shared_put`, `takt_shared_get`, `takt_shared_list`, `takt_shared_read`, `takt_shared_delete`) whenever you need to pass files, drafts, assets, or code artifacts to another bot.',
    '',
    '## Secret Vault (`takt-vault` MCP)',
    '1. **Never ask for raw secrets in chat**: Do not ask the user to paste API keys, tokens, or passwords in chat messages.',
    '2. **Check first**: Call `takt_list_secrets` first so you never ask twice for a key that is already saved.',
    '3. **Request via masked card**: Call `takt_request_secret` with the env variable name (e.g. `OPENAI_API_KEY`), short title, and placeholder (e.g. `sk-...`). Takt shows a masked input card in chat, saves the value encrypted outside your workspace, and returns only `{ status, name, filePath, hint }` (or `skipped` if canceled - never insist if skipped).',
    '4. **Use safely**: Read the secret directly from `filePath` inside your shell command (or use the injected env var). Never print, echo, write it to workspace files, or include it in chat messages.',
    '',
    '## Shared Memory & Knowledge Base (`takt-memory` MCP)',
    '1. **Check Knowledge Base before re-researching**: Pinned memories and a Knowledge Base index are provided in your turn context. Use `takt_memory_read` or `takt_memory_search` to inspect relevant specs, runbooks, and project notes.',
    '2. **Capture durable knowledge**: When the user shares lasting preferences, standing instructions, or project architecture decisions, save or update them via `takt_memory_save` (reuse `slug` to update in place; pin concise standing facts with `pinned: true`, keep long reference docs unpinned).',
    '3. **Respect scope & secrets**: Use `bot` scope for your private specialist memory, `room` scope for room/project context, and `global` scope only for workspace-wide facts. Never store API keys or tokens in memory.',
    '',
  ]
    .filter((line, idx, arr) => !(line === '' && arr[idx - 1] === ''))
    .join('\n');

  fs.writeFileSync(rulesPath, rulesContent, 'utf8');

  const readmePath = path.join(workspaceDir, 'README.md');
  if (!fs.existsSync(readmePath)) {
    fs.writeFileSync(
      readmePath,
      `# ${opts.handle} Workspace\n\nDedicated working directory managed by Takt.\nPermission policy: \`${opts.permissionMode}\`.\n`,
      'utf8'
    );
  }

  return botDir;
}

function migrateLegacyGeminiDir(botDir: string): void {
  const legacyDir = path.join(botDir, '.gemini');
  const agentsDir = path.join(botDir, '.agents');
  if (!fs.existsSync(legacyDir)) return;

  const legacyMcp = path.join(legacyDir, 'mcp_config.json');
  const targetMcp = path.join(agentsDir, 'mcp_config.json');
  if (fs.existsSync(legacyMcp) && !fs.existsSync(targetMcp)) {
    try {
      fs.mkdirSync(agentsDir, { recursive: true });
      fs.copyFileSync(legacyMcp, targetMcp);
    } catch {
      // ignore migration errors
    }
  }

  const legacySkills = path.join(legacyDir, 'skills');
  const targetSkills = path.join(agentsDir, 'skills');
  if (fs.existsSync(legacySkills)) {
    try {
      fs.mkdirSync(targetSkills, { recursive: true });
      for (const entry of fs.readdirSync(legacySkills, { withFileTypes: true })) {
        const src = path.join(legacySkills, entry.name);
        const dest = path.join(targetSkills, entry.name);
        if (!fs.existsSync(dest)) {
          fs.cpSync(src, dest, { recursive: true });
        }
      }
    } catch {
      // ignore migration errors
    }
  }
}

export function parseSkillMarkdown(slug: string, raw: string): BotSkill {
  let name = slug;
  let description = '';
  let body = raw.trim();

  const fmMatch = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/.exec(raw);
  if (fmMatch) {
    const frontmatter = fmMatch[1];
    body = fmMatch[2].trim();
    const nameMatch = /^name:\s*(.+)$/m.exec(frontmatter);
    const descMatch = /^description:\s*(.+)$/m.exec(frontmatter);
    if (nameMatch) name = nameMatch[1].trim().replace(/^["']|["']$/g, '');
    if (descMatch) description = descMatch[1].trim().replace(/^["']|["']$/g, '');
  }

  return { slug, name, description, content: body };
}

function formatSkillMarkdown(skill: BotSkill): string {
  const safeName = skill.name.replace(/\r?\n/g, ' ').trim();
  const safeDesc = skill.description.replace(/\r?\n/g, ' ').trim();
  return [
    '---',
    `name: ${safeName}`,
    `description: ${safeDesc}`,
    '---',
    '',
    skill.content.trim(),
    '',
  ].join('\n');
}

export function listBotSkills(cwd: string): BotSkill[] {
  migrateLegacyGeminiDir(cwd);
  const skillsDir = path.join(cwd, '.agents', 'skills');
  if (!fs.existsSync(skillsDir)) return [];

  const skills: BotSkill[] = [];
  try {
    for (const entry of fs.readdirSync(skillsDir, { withFileTypes: true })) {
      if (entry.isDirectory()) {
        const skillMdPath = path.join(skillsDir, entry.name, 'SKILL.md');
        if (fs.existsSync(skillMdPath)) {
          const raw = fs.readFileSync(skillMdPath, 'utf8');
          skills.push(parseSkillMarkdown(entry.name, raw));
        }
      } else if (entry.name.endsWith('.md')) {
        const slug = entry.name.replace(/\.md$/, '');
        const raw = fs.readFileSync(path.join(skillsDir, entry.name), 'utf8');
        skills.push(parseSkillMarkdown(slug, raw));
      }
    }
  } catch {
    // ignore fs read errors
  }

  return skills.sort((a, b) => a.slug.localeCompare(b.slug));
}

export function upsertBotSkill(cwd: string, input: UpsertSkillInput): BotSkill {
  const slug = sanitizeSlug(input.slug || input.name);
  const skillsDir = path.resolve(cwd, '.agents', 'skills');
  const targetDir = path.resolve(skillsDir, slug);
  if (!targetDir.startsWith(skillsDir + path.sep)) {
    throw new Error('Invalid skill slug');
  }

  fs.mkdirSync(targetDir, { recursive: true });
  const skill: BotSkill = {
    slug,
    name: input.name.trim() || slug,
    description: input.description.trim(),
    content: input.content.trim(),
  };

  fs.writeFileSync(path.join(targetDir, 'SKILL.md'), formatSkillMarkdown(skill), 'utf8');
  return skill;
}

export function normalizeSkillSourceUrl(rawUrl: string): string {
  const trimmed = rawUrl.trim();
  const parsed = new URL(trimmed);
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new Error('Only http(s) URLs are supported for skill import');
  }
  // Convert github.com/<owner>/<repo>/blob/<branch>/<path> to raw.githubusercontent.com
  if (parsed.hostname === 'github.com') {
    const parts = parsed.pathname.split('/').filter(Boolean);
    if (parts.length >= 5 && parts[2] === 'blob') {
      const [owner, repo, , branch, ...rest] = parts;
      return `https://raw.githubusercontent.com/${owner}/${repo}/${branch}/${rest.join('/')}`;
    }
  }
  return trimmed;
}

export async function importSkillFromUrl(
  cwd: string,
  rawUrl: string,
  overrideName?: string
): Promise<BotSkill> {
  const fetchUrl = normalizeSkillSourceUrl(rawUrl);
  const res = await fetch(fetchUrl, {
    headers: { Accept: 'text/plain, text/markdown, */*' },
    signal: AbortSignal.timeout(15_000),
  });
  if (!res.ok) {
    throw new Error(`Failed to fetch skill URL (${res.status} ${res.statusText})`);
  }
  const markdown = await res.text();
  if (!markdown.trim()) {
    throw new Error('Fetched skill file is empty');
  }

  const urlParts = new URL(fetchUrl).pathname.split('/').filter(Boolean);
  const fallbackSlug =
    overrideName?.trim() ||
    (urlParts[urlParts.length - 1]?.toLowerCase() === 'skill.md'
      ? urlParts[urlParts.length - 2]
      : urlParts[urlParts.length - 1]?.replace(/\.md$/i, '')) ||
    'imported-skill';

  const parsed = parseSkillMarkdown(sanitizeSlug(fallbackSlug), markdown);
  return upsertBotSkill(cwd, {
    slug: sanitizeSlug(overrideName?.trim() || parsed.name || fallbackSlug),
    name: overrideName?.trim() || parsed.name || fallbackSlug,
    description: parsed.description || `Imported from ${new URL(fetchUrl).hostname}`,
    content: parsed.content,
  });
}

export function deleteBotSkill(cwd: string, rawSlug: string): boolean {
  const slug = sanitizeSlug(rawSlug);
  const skillsDir = path.resolve(cwd, '.agents', 'skills');
  const targetDir = path.resolve(skillsDir, slug);
  const flatFile = path.resolve(skillsDir, `${slug}.md`);

  if (targetDir.startsWith(skillsDir + path.sep) && fs.existsSync(targetDir)) {
    fs.rmSync(targetDir, { recursive: true, force: true });
    return true;
  }
  if (flatFile.startsWith(skillsDir + path.sep) && fs.existsSync(flatFile)) {
    fs.unlinkSync(flatFile);
    return true;
  }
  return false;
}

interface RawMcpConfigFile {
  mcpServers?: Record<
    string,
    {
      command?: string;
      args?: string[];
      url?: string;
      serverUrl?: string;
      headers?: Record<string, string>;
      env?: Record<string, string>;
      disabled?: boolean;
    }
  >;
}

function readMcpConfigFile(cwd: string): RawMcpConfigFile {
  migrateLegacyGeminiDir(cwd);
  const mcpPath = path.join(cwd, '.agents', 'mcp_config.json');
  if (!fs.existsSync(mcpPath)) {
    return { mcpServers: {} };
  }
  try {
    const parsed = JSON.parse(fs.readFileSync(mcpPath, 'utf8')) as RawMcpConfigFile;
    return {
      mcpServers:
        parsed && typeof parsed.mcpServers === 'object' && parsed.mcpServers !== null
          ? parsed.mcpServers
          : {},
    };
  } catch {
    return { mcpServers: {} };
  }
}

function writeMcpConfigFile(cwd: string, data: RawMcpConfigFile): void {
  const agentsDir = path.join(cwd, '.agents');
  fs.mkdirSync(agentsDir, { recursive: true });
  const mcpPath = path.join(agentsDir, 'mcp_config.json');
  fs.writeFileSync(mcpPath, JSON.stringify(data, null, 2) + '\n', 'utf8');
}

export function listBotMcpServers(cwd: string): McpServerConfig[] {
  const file = readMcpConfigFile(cwd);
  const entries = Object.entries(file.mcpServers ?? {});
  return entries
    .map(([name, cfg]): McpServerConfig => {
      const httpUrl = cfg.url ?? cfg.serverUrl;
      const transport: 'stdio' | 'http' = httpUrl && !cfg.command ? 'http' : 'stdio';
      return {
        name,
        transport,
        command: cfg.command,
        args: Array.isArray(cfg.args) ? cfg.args : undefined,
        url: httpUrl,
        headers: cfg.headers,
        env: cfg.env,
        disabled: Boolean(cfg.disabled),
      };
    })
    .sort((a, b) => a.name.localeCompare(b.name));
}

export function upsertBotMcpServer(cwd: string, server: McpServerConfig): McpServerConfig {
  const name = sanitizeSlug(server.name);
  const file = readMcpConfigFile(cwd);
  const map = { ...(file.mcpServers ?? {}) };

  if (server.transport === 'http') {
    if (!server.url?.trim()) {
      throw new Error('MCP server URL is required for HTTP transport');
    }
    map[name] = {
      serverUrl: server.url.trim(),
      ...(server.headers && Object.keys(server.headers).length > 0 ? { headers: server.headers } : {}),
      ...(server.env && Object.keys(server.env).length > 0 ? { env: server.env } : {}),
      ...(server.disabled ? { disabled: true } : {}),
    };
  } else {
    if (!server.command?.trim()) {
      throw new Error('MCP command is required for stdio transport');
    }
    map[name] = {
      command: server.command.trim(),
      args: (server.args ?? []).map((a) => a.trim()).filter(Boolean),
      ...(server.env && Object.keys(server.env).length > 0 ? { env: server.env } : {}),
      ...(server.disabled ? { disabled: true } : {}),
    };
  }

  writeMcpConfigFile(cwd, { mcpServers: map });
  return {
    ...server,
    name,
  };
}

export function wireBotVaultMcp(
  cwd: string,
  botId: string,
  control?: { port?: number; internalToken?: string }
): void {
  const apiUrl = `http://127.0.0.1:${control?.port ?? 3001}`;
  const env: Record<string, string> = {
    TAKT_API_URL: apiUrl,
    TAKT_BOT_ID: botId,
  };
  if (control?.internalToken) {
    env.TAKT_INTERNAL_TOKEN = control.internalToken;
  }

  upsertBotMcpServer(cwd, {
    name: 'takt-vault',
    transport: 'stdio',
    command: process.execPath,
    args: [TAKT_VAULT_MCP_PATH],
    env,
  });
  upsertBotMcpServer(cwd, {
    name: 'takt-tasks', transport: 'stdio', command: process.execPath,
    args: [path.resolve(path.dirname(TAKT_VAULT_MCP_PATH), 'takt-control-mcp.mjs')],
    env: { ...env, TAKT_TASK_ONLY: '1' },
  });
  upsertBotMcpServer(cwd, {
    name: 'takt-memory',
    transport: 'stdio',
    command: process.execPath,
    args: [TAKT_MEMORY_MCP_PATH],
    env,
  });
}

export function deleteBotMcpServer(cwd: string, rawName: string): boolean {
  const file = readMcpConfigFile(cwd);
  const map = { ...(file.mcpServers ?? {}) };
  if (!(rawName in map)) {
    const slug = sanitizeSlug(rawName);
    if (!(slug in map)) return false;
    delete map[slug];
  } else {
    delete map[rawName];
  }
  writeMcpConfigFile(cwd, { mcpServers: map });
  return true;
}

export function inspectBotWorkspace(botId: string, cwd: string): BotWorkspaceMeta {
  const exists = fs.existsSync(cwd);
  const skills = exists ? listBotSkills(cwd) : [];
  const mcpServers = exists ? listBotMcpServers(cwd) : [];
  const workspaceFiles: string[] = [];
  let rulesFile: string | null = null;

  if (exists) {
    const personaRulesPath = path.join(cwd, '.agents', 'rules', 'persona.md');
    if (fs.existsSync(personaRulesPath)) {
      rulesFile = personaRulesPath;
    }

    const workDir = path.join(cwd, 'workspace');
    if (fs.existsSync(workDir)) {
      try {
        for (const entry of fs.readdirSync(workDir, { withFileTypes: true })) {
          workspaceFiles.push(entry.isDirectory() ? `${entry.name}/` : entry.name);
        }
      } catch {
        // ignore
      }
    }
  }

  return {
    botId,
    cwd,
    exists,
    skills,
    mcpServers,
    workspaceFiles,
    rulesFile,
  };
}

const MAX_PREVIEW_BYTES = 1024 * 1024; // 1 MiB inline text preview cap

const CODE_LANG_BY_EXT: Record<string, string> = {
  '.ts': 'typescript',
  '.tsx': 'tsx',
  '.js': 'javascript',
  '.jsx': 'jsx',
  '.mjs': 'javascript',
  '.cjs': 'javascript',
  '.json': 'json',
  '.jsonc': 'jsonc',
  '.yml': 'yaml',
  '.yaml': 'yaml',
  '.toml': 'toml',
  '.html': 'html',
  '.htm': 'html',
  '.css': 'css',
  '.scss': 'scss',
  '.sql': 'sql',
  '.sh': 'bash',
  '.bash': 'bash',
  '.zsh': 'bash',
  '.ps1': 'powershell',
  '.py': 'python',
  '.go': 'go',
  '.rs': 'rust',
  '.java': 'java',
  '.c': 'c',
  '.cpp': 'cpp',
  '.h': 'c',
  '.php': 'php',
  '.rb': 'ruby',
  '.xml': 'xml',
  '.csv': 'csv',
  '.tsv': 'tsv',
  '.ini': 'ini',
  '.env': 'dotenv',
  '.dockerfile': 'dockerfile',
  '.graphql': 'graphql',
  '.diff': 'diff',
};

const MIME_BY_EXT: Record<string, string> = {
  '.md': 'text/markdown; charset=utf-8',
  '.markdown': 'text/markdown; charset=utf-8',
  '.mdx': 'text/markdown; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.log': 'text/plain; charset=utf-8',
  '.csv': 'text/csv; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.html': 'text/html; charset=utf-8',
  '.htm': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.ts': 'text/plain; charset=utf-8',
  '.xml': 'application/xml; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.avif': 'image/avif',
  '.bmp': 'image/bmp',
  '.pdf': 'application/pdf',
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
  '.mov': 'video/quicktime',
  '.m4v': 'video/mp4',
  '.ogv': 'video/ogg',
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
  '.ogg': 'audio/ogg',
  '.m4a': 'audio/mp4',
  '.aac': 'audio/aac',
  '.flac': 'audio/flac',
  '.opus': 'audio/opus',
};

const IMAGE_EXTS = new Set(['.png', '.jpg', '.jpeg', '.gif', '.webp', '.svg']);
const MARKDOWN_EXTS = new Set(['.md', '.markdown', '.mdx']);
const TEXT_EXTS = new Set(['.txt', '.log', '.env', '.gitignore', '.gitattributes']);

export function getMimeTypeForFile(filePath: string): string {
  const ext = path.extname(filePath).toLowerCase();
  return MIME_BY_EXT[ext] ?? 'application/octet-stream';
}

function isInsideDir(targetPath: string, rootDir: string): boolean {
  const resolvedRoot = path.resolve(rootDir);
  const resolvedTarget = path.resolve(targetPath);
  if (process.platform === 'win32') {
    const a = resolvedTarget.toLowerCase();
    const b = resolvedRoot.toLowerCase();
    return a === b || a.startsWith(b + path.sep);
  }
  return resolvedTarget === resolvedRoot || resolvedTarget.startsWith(resolvedRoot + path.sep);
}

function isSafeExistingFile(candidate: string, allowedRoot: string): string | null {
  try {
    if (!fs.existsSync(candidate)) return null;
    const stat = fs.statSync(candidate);
    if (!stat.isFile()) return null;
    const realTarget = fs.realpathSync(candidate);
    const realRoot = fs.realpathSync(allowedRoot);
    if (!isInsideDir(realTarget, realRoot)) return null;
    return realTarget;
  } catch {
    return null;
  }
}

function normalizeRequestedFileRef(rawRef: string): string {
  let ref = rawRef.trim();
  // Strip #L12-L20 anchor and ?query
  ref = ref.split('#')[0].split('?')[0].trim();

  if (ref.toLowerCase().startsWith('file://')) {
    ref = ref.slice('file://'.length);
    // Windows file:///H:/foo -> H:/foo
    if (/^\/[a-zA-Z]:\//.test(ref)) {
      ref = ref.slice(1);
    }
  }

  try {
    ref = decodeURIComponent(ref);
  } catch {
    // keep raw if malformed percent-encoding
  }

  return ref.trim();
}

function findFileByNameRecursive(
  dir: string,
  targetBaseName: string,
  maxDepth = 5,
  depth = 0
): string | null {
  if (depth > maxDepth) return null;
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return null;
  }

  const targetLower = targetBaseName.toLowerCase();
  for (const entry of entries) {
    if (entry.isFile() && entry.name.toLowerCase() === targetLower) {
      return path.join(dir, entry.name);
    }
  }

  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    if (entry.name === 'node_modules' || entry.name === '.git') continue;
    const found = findFileByNameRecursive(
      path.join(dir, entry.name),
      targetBaseName,
      maxDepth,
      depth + 1
    );
    if (found) return found;
  }

  return null;
}

export function resolveWorkspaceFile(opts: {
  botCwd: string;
  botsRoot: string;
  requestedRef: string;
}): { absolutePath: string; relativePath: string } | null {
  const cleaned = normalizeRequestedFileRef(opts.requestedRef);
  if (!cleaned || cleaned.includes('\0')) return null;

  const resolvedBotCwd = path.resolve(opts.botCwd);
  const resolvedBotsRoot = path.resolve(opts.botsRoot);

  // 1. Direct absolute path (strictly contained inside botsRoot)
  if (path.isAbsolute(cleaned)) {
    const safeAbs = isSafeExistingFile(cleaned, resolvedBotsRoot);
    if (safeAbs) {
      const rel = isInsideDir(safeAbs, resolvedBotCwd)
        ? path.relative(resolvedBotCwd, safeAbs)
        : path.relative(resolvedBotsRoot, safeAbs);
      return { absolutePath: safeAbs, relativePath: rel.replace(/\\/g, '/') };
    }
  }

  // Strip leading ./ or / for relative lookup
  const relClean = cleaned.replace(/^[./\\]+/, '');
  if (!relClean) return null;

  // 2. Relative inside botCwd and botCwd/workspace
  const directCandidates = [
    path.resolve(resolvedBotCwd, relClean),
    path.resolve(resolvedBotCwd, 'workspace', relClean),
    path.resolve(resolvedBotsRoot, relClean),
  ];

  for (const cand of directCandidates) {
    const safe = isSafeExistingFile(cand, resolvedBotsRoot);
    if (safe) {
      const rel = isInsideDir(safe, resolvedBotCwd)
        ? path.relative(resolvedBotCwd, safe)
        : path.relative(resolvedBotsRoot, safe);
      return { absolutePath: safe, relativePath: rel.replace(/\\/g, '/') };
    }
  }

  // 3. Basename search inside botCwd, then across botsRoot (strictly inside botsRoot)
  const baseName = path.basename(relClean);
  if (baseName && baseName !== '.' && baseName !== '..') {
    const inBot = findFileByNameRecursive(resolvedBotCwd, baseName, 5);
    if (inBot) {
      const safe = isSafeExistingFile(inBot, resolvedBotsRoot);
      if (safe) {
        return {
          absolutePath: safe,
          relativePath: path.relative(resolvedBotCwd, safe).replace(/\\/g, '/'),
        };
      }
    }

    const inRoot = findFileByNameRecursive(resolvedBotsRoot, baseName, 5);
    if (inRoot) {
      const safe = isSafeExistingFile(inRoot, resolvedBotsRoot);
      if (safe) {
        return {
          absolutePath: safe,
          relativePath: path.relative(resolvedBotsRoot, safe).replace(/\\/g, '/'),
        };
      }
    }
  }

  return null;
}

export function readWorkspaceFilePreview(opts: {
  botId: string;
  absolutePath: string;
  relativePath: string;
}): WorkspaceFilePreview {
  const stat = fs.statSync(opts.absolutePath);
  const name = path.basename(opts.absolutePath);
  const ext = path.extname(name).toLowerCase();

  let kind: WorkspaceFileKind = 'binary';
  let language: string | null = null;

  if (MARKDOWN_EXTS.has(ext)) {
    kind = 'markdown';
    language = 'markdown';
  } else if (IMAGE_EXTS.has(ext)) {
    kind = 'image';
  } else if (ext === '.pdf') {
    kind = 'pdf';
  } else if (ext in CODE_LANG_BY_EXT) {
    kind = 'code';
    language = CODE_LANG_BY_EXT[ext];
  } else if (TEXT_EXTS.has(ext) || name.toLowerCase() === 'dockerfile' || name.toLowerCase() === 'makefile') {
    kind = 'text';
    language = 'text';
  }

  let content: string | null = null;
  let truncated = false;

  if (kind === 'markdown' || kind === 'code' || kind === 'text') {
    if (stat.size > MAX_PREVIEW_BYTES) {
      const fd = fs.openSync(opts.absolutePath, 'r');
      try {
        const buf = Buffer.alloc(MAX_PREVIEW_BYTES);
        const bytesRead = fs.readSync(fd, buf, 0, MAX_PREVIEW_BYTES, 0);
        content = buf.subarray(0, bytesRead).toString('utf8');
        truncated = true;
      } finally {
        fs.closeSync(fd);
      }
    } else {
      content = fs.readFileSync(opts.absolutePath, 'utf8');
    }
  } else if (kind === 'binary' && stat.size <= 256 * 1024) {
    // Sniff small unknown-extension files to see if they are actually UTF-8 text
    const raw = fs.readFileSync(opts.absolutePath);
    if (!raw.includes(0)) {
      kind = 'text';
      language = 'text';
      content = raw.toString('utf8');
    }
  }

  const encodedPath = encodeURIComponent(opts.relativePath);
  const encodedBotId = encodeURIComponent(opts.botId);

  return {
    botId: opts.botId,
    name,
    relativePath: opts.relativePath,
    sizeBytes: stat.size,
    updatedAt: stat.mtime.toISOString(),
    kind,
    language,
    content,
    truncated,
    rawUrl: `/api/bots/${encodedBotId}/files/raw?path=${encodedPath}`,
    downloadUrl: `/api/bots/${encodedBotId}/files/raw?path=${encodedPath}&download=1`,
  };
}
