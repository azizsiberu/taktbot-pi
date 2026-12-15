import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import Database from 'better-sqlite3';

const BACKUP_FORMAT = 'takt-backup';
const BACKUP_VERSION = 1;

export interface BackupSessionFile {
  path: string;
  size: number;
  sha256: string;
}

export interface BackupManifest {
  format: typeof BACKUP_FORMAT;
  version: typeof BACKUP_VERSION;
  createdAt: string;
  dbFile: 'takt.db';
  dbSha256: string;
  sessionDir: 'pi-sessions';
  sessionFiles: BackupSessionFile[];
  legacyColumnsPreserved: true;
}

export interface BackupPaths {
  dataDir: string;
  dbPath?: string;
  sessionDir?: string;
}

export interface BackupResult {
  backupDir: string;
  manifest: BackupManifest;
}

export interface RestoreResult {
  manifest: BackupManifest;
  restoredDbPath: string;
  restoredSessionDir: string;
}

function resolvePaths(paths: BackupPaths): { dataDir: string; dbPath: string; sessionDir: string } {
  const dataDir = path.resolve(paths.dataDir);
  return {
    dataDir,
    dbPath: path.resolve(paths.dbPath ?? path.join(dataDir, 'takt.db')),
    sessionDir: path.resolve(paths.sessionDir ?? path.join(dataDir, 'pi-sessions')),
  };
}

function sha256File(filePath: string): string {
  const hash = crypto.createHash('sha256');
  hash.update(fs.readFileSync(filePath));
  return hash.digest('hex');
}

function isPathInside(root: string, candidate: string): boolean {
  const relative = path.relative(path.resolve(root), path.resolve(candidate));
  return relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative));
}

function listSessionFiles(sessionDir: string): string[] {
  if (!fs.existsSync(sessionDir)) return [];
  const files: string[] = [];
  const visit = (dir: string) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const fullPath = path.join(dir, entry.name);
      if (entry.isSymbolicLink()) {
        const real = fs.realpathSync(fullPath);
        if (!isPathInside(sessionDir, real)) {
          throw new Error(`Refusing to back up symlink outside the Pi session directory: ${entry.name}`);
        }
      }
      if (entry.isDirectory()) {
        visit(fullPath);
      } else if (entry.isFile()) {
        files.push(fullPath);
      }
    }
  };
  visit(sessionDir);
  return files.sort();
}

export async function createBackup(opts: BackupPaths & { backupDir: string }): Promise<BackupResult> {
  const paths = resolvePaths(opts);
  const backupDir = path.resolve(opts.backupDir);
  if (!fs.existsSync(paths.dbPath)) {
    throw new Error(`Takt database not found: ${paths.dbPath}`);
  }
  fs.rmSync(backupDir, { recursive: true, force: true });
  fs.mkdirSync(backupDir, { recursive: true, mode: 0o700 });

  const backupDbPath = path.join(backupDir, 'takt.db');
  const sqlite = new Database(paths.dbPath, { readonly: true, fileMustExist: true });
  try {
    await sqlite.backup(backupDbPath);
  } finally {
    sqlite.close();
  }

  const sessionFiles: BackupSessionFile[] = [];
  const backupSessionDir = path.join(backupDir, 'pi-sessions');
  fs.mkdirSync(backupSessionDir, { recursive: true, mode: 0o700 });
  for (const sourceFile of listSessionFiles(paths.sessionDir)) {
    const relative = path.relative(paths.sessionDir, sourceFile).split(path.sep).join('/');
    const destination = path.join(backupSessionDir, ...relative.split('/'));
    fs.mkdirSync(path.dirname(destination), { recursive: true, mode: 0o700 });
    fs.copyFileSync(sourceFile, destination);
    sessionFiles.push({
      path: relative,
      size: fs.statSync(destination).size,
      sha256: sha256File(destination),
    });
  }

  const manifest: BackupManifest = {
    format: BACKUP_FORMAT,
    version: BACKUP_VERSION,
    createdAt: new Date().toISOString(),
    dbFile: 'takt.db',
    dbSha256: sha256File(backupDbPath),
    sessionDir: 'pi-sessions',
    sessionFiles,
    legacyColumnsPreserved: true,
  };
  fs.writeFileSync(path.join(backupDir, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`, {
    encoding: 'utf8',
    mode: 0o600,
  });
  return { backupDir, manifest };
}

function readAndValidateManifest(backupDir: string): BackupManifest {
  const manifestPath = path.join(backupDir, 'manifest.json');
  if (!fs.existsSync(manifestPath)) {
    throw new Error('Backup manifest.json is missing.');
  }
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8')) as Partial<BackupManifest>;
  if (manifest.format !== BACKUP_FORMAT || manifest.version !== BACKUP_VERSION) {
    throw new Error('Unsupported Takt backup format or version.');
  }
  if (manifest.dbFile !== 'takt.db' || manifest.sessionDir !== 'pi-sessions') {
    throw new Error('Backup manifest contains unsupported paths.');
  }
  const dbPath = path.join(backupDir, manifest.dbFile);
  if (!fs.existsSync(dbPath) || sha256File(dbPath) !== manifest.dbSha256) {
    throw new Error('Backup database checksum validation failed.');
  }
  if (!Array.isArray(manifest.sessionFiles)) {
    throw new Error('Backup manifest is missing Pi session file metadata.');
  }
  for (const file of manifest.sessionFiles) {
    if (!file || typeof file.path !== 'string' || !file.path || path.isAbsolute(file.path)) {
      throw new Error('Backup manifest contains an invalid session file path.');
    }
    const normalized = path.posix.normalize(file.path);
    if (normalized.startsWith('../') || normalized === '..' || normalized.includes('/../')) {
      throw new Error('Backup manifest contains a path traversal entry.');
    }
    const source = path.join(backupDir, manifest.sessionDir, ...normalized.split('/'));
    if (!isPathInside(path.join(backupDir, manifest.sessionDir), source) || !fs.existsSync(source)) {
      throw new Error(`Backup Pi session file is missing: ${file.path}`);
    }
    if (sha256File(source) !== file.sha256) {
      throw new Error(`Backup Pi session file checksum failed: ${file.path}`);
    }
  }
  return manifest as BackupManifest;
}

export function restoreBackup(opts: BackupPaths & { backupDir: string }): RestoreResult {
  const backupDir = path.resolve(opts.backupDir);
  const paths = resolvePaths(opts);
  const manifest = readAndValidateManifest(backupDir);
  fs.mkdirSync(paths.dataDir, { recursive: true, mode: 0o700 });

  const stagingDir = path.join(paths.dataDir, `.restore-staging-${crypto.randomUUID()}`);
  fs.mkdirSync(stagingDir, { recursive: true, mode: 0o700 });
  try {
    const stagedDb = path.join(stagingDir, 'takt.db');
    fs.copyFileSync(path.join(backupDir, manifest.dbFile), stagedDb);
    const stagedSessions = path.join(stagingDir, 'pi-sessions');
    fs.mkdirSync(stagedSessions, { recursive: true, mode: 0o700 });
    for (const file of manifest.sessionFiles) {
      const normalized = path.posix.normalize(file.path);
      const destination = path.join(stagedSessions, ...normalized.split('/'));
      fs.mkdirSync(path.dirname(destination), { recursive: true, mode: 0o700 });
      fs.copyFileSync(
        path.join(backupDir, manifest.sessionDir, ...normalized.split('/')),
        destination
      );
    }

    // Validate the staged SQLite database can be opened before touching live files.
    const checkDb = new Database(stagedDb, { readonly: true, fileMustExist: true });
    try {
      const integrity = checkDb.pragma('integrity_check', { simple: true });
      if (integrity !== 'ok') {
        throw new Error(`Backup SQLite integrity check failed: ${String(integrity)}`);
      }
    } finally {
      checkDb.close();
    }

    for (const suffix of ['-wal', '-shm']) {
      fs.rmSync(`${paths.dbPath}${suffix}`, { force: true });
    }
    fs.mkdirSync(path.dirname(paths.dbPath), { recursive: true });
    fs.copyFileSync(stagedDb, `${paths.dbPath}.restore-tmp`);
    fs.rmSync(paths.dbPath, { force: true });
    fs.renameSync(`${paths.dbPath}.restore-tmp`, paths.dbPath);

    fs.rmSync(paths.sessionDir, { recursive: true, force: true });
    fs.mkdirSync(path.dirname(paths.sessionDir), { recursive: true });
    fs.renameSync(stagedSessions, paths.sessionDir);
  } finally {
    fs.rmSync(stagingDir, { recursive: true, force: true });
  }

  return {
    manifest,
    restoredDbPath: paths.dbPath,
    restoredSessionDir: paths.sessionDir,
  };
}
