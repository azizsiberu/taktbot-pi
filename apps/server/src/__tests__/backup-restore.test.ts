import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createDatabase } from '../db/index.js';
import { seedDefaultData } from '../db/seed.js';
import { createBackup, restoreBackup } from '../services/backup.js';

function cleanupDir(dir: string): void {
  try {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  } catch {
    // Windows may briefly hold handles during teardown.
  }
}

test('backup and restore preserve SQLite state, legacy agy_conversation_id, and Pi session files', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'takt-backup-restore-'));
  const dataDir = path.join(tmpDir, 'data');
  const dbPath = path.join(dataDir, 'takt.db');
  const sessionDir = path.join(dataDir, 'pi-sessions');
  const backupDir = path.join(tmpDir, 'backup');
  fs.mkdirSync(sessionDir, { recursive: true });
  const { db, sqlite } = createDatabase(dbPath);
  try {
    seedDefaultData(db, path.join(tmpDir, 'bots'));
    sqlite
      .prepare(
        'INSERT INTO room_bot_sessions (room_id, bot_id, conversation_id, agy_conversation_id, last_active_at) VALUES (?, ?, ?, ?, ?)'
      )
      .run('room_dm_chief', 'bot_chief', 'pi-session-ref-1', 'legacy-agy-conv-99', new Date().toISOString());
    const sessionFile = path.join(sessionDir, 'session-one.jsonl');
    fs.writeFileSync(sessionFile, '{"type":"session","id":"pi-1"}\n{"type":"message","text":"hello"}\n', 'utf8');

    const backup = await createBackup({ dataDir, backupDir });
    assert.equal(backup.manifest.format, 'takt-backup');
    assert.equal(backup.manifest.legacyColumnsPreserved, true);
    assert.equal(backup.manifest.sessionFiles.length, 1);
    assert.equal(fs.existsSync(path.join(backupDir, 'pi-sessions', 'session-one.jsonl')), true);

    sqlite.prepare('DELETE FROM room_bot_sessions WHERE room_id = ? AND bot_id = ?').run('room_dm_chief', 'bot_chief');
    fs.writeFileSync(sessionFile, 'mutated-after-backup\n', 'utf8');
    sqlite.close();

    const restored = restoreBackup({ dataDir, backupDir });
    assert.equal(restored.manifest.dbSha256, backup.manifest.dbSha256);
    const reopened = createDatabase(dbPath);
    try {
      const row = reopened.sqlite
        .prepare('SELECT conversation_id, agy_conversation_id FROM room_bot_sessions WHERE room_id = ? AND bot_id = ?')
        .get('room_dm_chief', 'bot_chief') as { conversation_id: string; agy_conversation_id: string } | undefined;
      assert.ok(row);
      assert.equal(row.conversation_id, 'pi-session-ref-1');
      assert.equal(row.agy_conversation_id, 'legacy-agy-conv-99');
    } finally {
      reopened.sqlite.close();
    }
    assert.equal(
      fs.readFileSync(path.join(sessionDir, 'session-one.jsonl'), 'utf8'),
      '{"type":"session","id":"pi-1"}\n{"type":"message","text":"hello"}\n'
    );
  } finally {
    try {
      sqlite.open;
      if (sqlite.open) sqlite.close();
    } catch {
      // Ignore already closed handles.
    }
    cleanupDir(tmpDir);
  }
});

test('restore rejects tampered backups before modifying live data', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'takt-backup-tamper-'));
  const dataDir = path.join(tmpDir, 'data');
  const dbPath = path.join(dataDir, 'takt.db');
  const sessionDir = path.join(dataDir, 'pi-sessions');
  const backupDir = path.join(tmpDir, 'backup');
  fs.mkdirSync(sessionDir, { recursive: true });
  const { db, sqlite } = createDatabase(dbPath);
  try {
    seedDefaultData(db, path.join(tmpDir, 'bots'));
    fs.writeFileSync(path.join(sessionDir, 'session-one.jsonl'), 'original\n', 'utf8');
    await createBackup({ dataDir, backupDir });
    sqlite.close();

    fs.appendFileSync(path.join(backupDir, 'takt.db'), 'corrupt');
    assert.throws(() => restoreBackup({ dataDir, backupDir }), /checksum/i);
    assert.equal(fs.readFileSync(path.join(sessionDir, 'session-one.jsonl'), 'utf8'), 'original\n');

    const secondBackup = await createBackup({ dataDir, backupDir: path.join(tmpDir, 'backup-2') });
    assert.ok(secondBackup.manifest.dbSha256);
    const manifestPath = path.join(tmpDir, 'backup-2', 'manifest.json');
    const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8')) as { sessionFiles: Array<{ path: string }> };
    manifest.sessionFiles[0].path = '../../escape.jsonl';
    fs.writeFileSync(manifestPath, JSON.stringify(manifest), 'utf8');
    assert.throws(() => restoreBackup({ dataDir, backupDir: path.join(tmpDir, 'backup-2') }), /traversal/i);
  } finally {
    try {
      if (sqlite.open) sqlite.close();
    } catch {
      // Ignore already closed handles.
    }
    cleanupDir(tmpDir);
  }
});
