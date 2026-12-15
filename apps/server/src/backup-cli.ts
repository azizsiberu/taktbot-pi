import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createBackup, restoreBackup } from './services/backup.js';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const action = process.argv[2];
const target = process.argv[3];
const dataDir = path.resolve(repoRoot, process.env.TAKT_DATA_DIR ?? './data');

if ((action !== 'backup' && action !== 'restore') || !target) {
  console.error('Usage: node apps/server/dist/backup-cli.js <backup|restore> <directory>');
  process.exit(2);
}

const targetDir = path.resolve(process.cwd(), target);

try {
  if (action === 'backup') {
    const result = await createBackup({ dataDir, backupDir: targetDir });
    console.log(JSON.stringify({ ok: true, action, dataDir, ...result }, null, 2));
  } else {
    const result = restoreBackup({ dataDir, backupDir: targetDir });
    console.log(JSON.stringify({ ok: true, action, dataDir, ...result }, null, 2));
  }
} catch (error) {
  console.error(error instanceof Error ? error.message : 'Backup operation failed.');
  process.exit(1);
}
