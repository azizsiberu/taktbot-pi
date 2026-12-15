import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { preparePiAttachments } from '../runner/pi-attachments.js';

test('Pi attachments include bounded text and validated images while rejecting paths outside staging', () => {
  const botCwd = fs.mkdtempSync(path.join(os.tmpdir(), 'takt-pi-attachments-'));
  const uploads = path.join(botCwd, 'workspace', 'uploads');
  fs.mkdirSync(uploads, { recursive: true });
  fs.writeFileSync(path.join(uploads, 'att_text-notes.md'), 'meeting notes');
  fs.writeFileSync(path.join(uploads, 'att_image-photo.png'), Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 0]));
  fs.writeFileSync(path.join(botCwd, 'outside.txt'), 'must not be read');

  try {
    const result = preparePiAttachments(botCwd, [
      { name: 'notes.md', mimeType: 'text/markdown', sizeBytes: 12, kind: 'file', workspaceRelPath: 'workspace/uploads/att_text-notes.md' },
      { name: 'photo.png', mimeType: 'image/png', sizeBytes: 9, kind: 'image', workspaceRelPath: 'workspace/uploads/att_image-photo.png' },
      { name: 'outside.txt', mimeType: 'text/plain', sizeBytes: 15, kind: 'file', workspaceRelPath: '../outside.txt' },
    ]);

    assert.equal(result.images.length, 1);
    assert.equal(result.images[0].mimeType, 'image/png');
    assert.match(result.promptContext, /meeting notes/);
    assert.match(result.promptContext, /untrusted data/i);
    assert.match(result.promptContext, /outside the allowed uploads directory/i);
    assert.equal(result.promptContext.includes('must not be read'), false);
  } finally {
    fs.rmSync(botCwd, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});
