import fs from 'node:fs';
import path from 'node:path';
import { eq } from 'drizzle-orm';
import { Hono } from 'hono';
import type { TaktDb } from '../db/index.js';
import { bots } from '../db/schema.js';
import { resolveWorkspaceFile } from '../services/workspace.js';

export interface SharedFileItem {
  path: string;
  sizeBytes: number;
  updatedAt: string;
}

const MAX_READ_BYTES = 512 * 1024;

function ensureSharedRoot(botsDir: string): string {
  const root = path.resolve(botsDir, '_shared');
  fs.mkdirSync(root, { recursive: true });
  return fs.realpathSync.native(root);
}

function resolveSharedFile(sharedRoot: string, rawPath: string): { absolutePath: string; relativePath: string } {
  const cleaned = (rawPath || '').trim().replace(/\\/g, '/').replace(/^\/+/, '');
  if (!cleaned || cleaned.includes('\0')) {
    throw new Error('Shared file path is required.');
  }
  if (cleaned.split('/').some((seg) => seg === '..' || seg === '.')) {
    throw new Error(`Invalid shared file path "${rawPath}".`);
  }
  const candidate = path.resolve(sharedRoot, cleaned);
  if (!candidate.startsWith(sharedRoot + path.sep)) {
    throw new Error(`Access denied: "${rawPath}" is outside the shared workspace.`);
  }
  if (fs.existsSync(candidate)) {
    const real = fs.realpathSync.native(candidate);
    if (!real.startsWith(sharedRoot + path.sep)) {
      throw new Error(`Access denied: symlink escape for "${rawPath}".`);
    }
  }
  const relativePath = path.relative(sharedRoot, candidate).replace(/\\/g, '/');
  return { absolutePath: candidate, relativePath };
}

function resolveBotTargetPath(botCwd: string, rawTarget: string): { absolutePath: string; relativePath: string } {
  const realCwd = fs.realpathSync.native(botCwd);
  const cleaned = (rawTarget || '').trim().replace(/\\/g, '/').replace(/^\/+/, '');
  if (!cleaned || cleaned.includes('\0')) {
    throw new Error('Target workspace path is required.');
  }
  if (cleaned.split('/').some((seg) => seg === '..' || seg === '.')) {
    throw new Error(`Invalid target path "${rawTarget}".`);
  }
  const candidate = path.resolve(realCwd, cleaned);
  if (!candidate.startsWith(realCwd + path.sep)) {
    throw new Error(`Access denied: "${rawTarget}" is outside the bot workspace.`);
  }
  const relativePath = path.relative(realCwd, candidate).replace(/\\/g, '/');
  return { absolutePath: candidate, relativePath };
}

function listSharedFilesRecursive(root: string, dir: string, out: SharedFileItem[]): void {
  if (!fs.existsSync(dir)) return;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.isSymbolicLink()) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      listSharedFilesRecursive(root, full, out);
    } else if (entry.isFile()) {
      const stat = fs.statSync(full);
      out.push({
        path: path.relative(root, full).replace(/\\/g, '/'),
        sizeBytes: stat.size,
        updatedAt: stat.mtime.toISOString(),
      });
    }
  }
}

export function createSharedWorkspaceRoutes(deps: { db: TaktDb; botsDir: string }): Hono {
  const app = new Hono();

  app.get('/', (c) => {
    const sharedRoot = ensureSharedRoot(deps.botsDir);
    const files: SharedFileItem[] = [];
    listSharedFilesRecursive(sharedRoot, sharedRoot, files);
    files.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
    return c.json({ sharedRoot, files });
  });

  app.get('/content', (c) => {
    const sharedRoot = ensureSharedRoot(deps.botsDir);
    const rawPath = c.req.query('path') ?? '';
    let resolved;
    try {
      resolved = resolveSharedFile(sharedRoot, rawPath);
    } catch (err) {
      return c.json({ error: err instanceof Error ? err.message : 'Invalid path' }, 400);
    }

    if (!fs.existsSync(resolved.absolutePath) || !fs.statSync(resolved.absolutePath).isFile()) {
      return c.json({ error: `Shared file "${resolved.relativePath}" not found.` }, 404);
    }

    const stat = fs.statSync(resolved.absolutePath);
    const buf = fs.readFileSync(resolved.absolutePath);
    const truncated = buf.length > MAX_READ_BYTES;
    const slice = truncated ? buf.subarray(0, MAX_READ_BYTES) : buf;
    const isBinary = slice.includes(0);

    return c.json({
      path: resolved.relativePath,
      sizeBytes: stat.size,
      isBinary,
      truncated,
      content: isBinary ? null : slice.toString('utf8'),
    });
  });

  app.post('/write', async (c) => {
    const sharedRoot = ensureSharedRoot(deps.botsDir);
    const body = (await c.req.json()) as { path?: string; content?: string };
    if (typeof body.content !== 'string') {
      return c.json({ error: 'String "content" is required.' }, 400);
    }
    let resolved;
    try {
      resolved = resolveSharedFile(sharedRoot, body.path ?? '');
    } catch (err) {
      return c.json({ error: err instanceof Error ? err.message : 'Invalid path' }, 400);
    }

    fs.mkdirSync(path.dirname(resolved.absolutePath), { recursive: true });
    fs.writeFileSync(resolved.absolutePath, body.content, 'utf8');
    const stat = fs.statSync(resolved.absolutePath);
    return c.json({
      saved: true,
      path: resolved.relativePath,
      sizeBytes: stat.size,
    });
  });

  app.post('/copy-from-bot', async (c) => {
    const sharedRoot = ensureSharedRoot(deps.botsDir);
    const body = (await c.req.json()) as {
      botId?: string;
      sourcePath?: string;
      targetPath?: string;
    };
    const botId = (body.botId ?? '').trim();
    const sourcePath = (body.sourcePath ?? '').trim();
    if (!botId || !sourcePath) {
      return c.json({ error: 'Both "botId" and "sourcePath" are required.' }, 400);
    }

    const botRow = deps.db.select().from(bots).where(eq(bots.id, botId)).get();
    if (!botRow) {
      return c.json({ error: 'Bot not found.' }, 404);
    }

    const botFile = resolveWorkspaceFile({
      botCwd: botRow.cwd,
      botsRoot: deps.botsDir,
      requestedRef: sourcePath,
    });
    if (!botFile || !fs.existsSync(botFile.absolutePath) || !fs.statSync(botFile.absolutePath).isFile()) {
      return c.json({ error: `File "${sourcePath}" not found in bot workspace.` }, 404);
    }

    const targetName = (body.targetPath ?? '').trim() || path.basename(botFile.relativePath);
    let resolvedTarget;
    try {
      resolvedTarget = resolveSharedFile(sharedRoot, targetName);
    } catch (err) {
      return c.json({ error: err instanceof Error ? err.message : 'Invalid targetPath' }, 400);
    }

    fs.mkdirSync(path.dirname(resolvedTarget.absolutePath), { recursive: true });
    fs.copyFileSync(botFile.absolutePath, resolvedTarget.absolutePath);
    const stat = fs.statSync(resolvedTarget.absolutePath);

    return c.json({
      shared: true,
      fromBot: botRow.handle,
      sourcePath: botFile.relativePath,
      sharedPath: resolvedTarget.relativePath,
      sizeBytes: stat.size,
    });
  });

  app.post('/copy-to-bot', async (c) => {
    const sharedRoot = ensureSharedRoot(deps.botsDir);
    const body = (await c.req.json()) as {
      botId?: string;
      sourcePath?: string;
      targetPath?: string;
    };
    const botId = (body.botId ?? '').trim();
    const sourcePath = (body.sourcePath ?? '').trim();
    if (!botId || !sourcePath) {
      return c.json({ error: 'Both "botId" and "sourcePath" are required.' }, 400);
    }

    const botRow = deps.db.select().from(bots).where(eq(bots.id, botId)).get();
    if (!botRow) {
      return c.json({ error: 'Bot not found.' }, 404);
    }

    let resolvedSource;
    try {
      resolvedSource = resolveSharedFile(sharedRoot, sourcePath);
    } catch (err) {
      return c.json({ error: err instanceof Error ? err.message : 'Invalid sourcePath' }, 400);
    }
    if (!fs.existsSync(resolvedSource.absolutePath) || !fs.statSync(resolvedSource.absolutePath).isFile()) {
      return c.json({ error: `Shared file "${resolvedSource.relativePath}" not found.` }, 404);
    }

    const targetRel =
      (body.targetPath ?? '').trim() || `workspace/${path.basename(resolvedSource.relativePath)}`;
    let resolvedTarget;
    try {
      resolvedTarget = resolveBotTargetPath(botRow.cwd, targetRel);
    } catch (err) {
      return c.json({ error: err instanceof Error ? err.message : 'Invalid targetPath' }, 400);
    }

    fs.mkdirSync(path.dirname(resolvedTarget.absolutePath), { recursive: true });
    fs.copyFileSync(resolvedSource.absolutePath, resolvedTarget.absolutePath);
    const stat = fs.statSync(resolvedTarget.absolutePath);

    return c.json({
      copied: true,
      toBot: botRow.handle,
      sharedPath: resolvedSource.relativePath,
      workspacePath: resolvedTarget.relativePath,
      sizeBytes: stat.size,
    });
  });

  app.delete('/', (c) => {
    const sharedRoot = ensureSharedRoot(deps.botsDir);
    const rawPath = c.req.query('path') ?? '';
    let resolved;
    try {
      resolved = resolveSharedFile(sharedRoot, rawPath);
    } catch (err) {
      return c.json({ error: err instanceof Error ? err.message : 'Invalid path' }, 400);
    }

    if (!fs.existsSync(resolved.absolutePath)) {
      return c.json({ error: `Shared file "${resolved.relativePath}" not found.` }, 404);
    }
    fs.unlinkSync(resolved.absolutePath);
    return c.json({ deleted: true, path: resolved.relativePath });
  });

  return app;
}
