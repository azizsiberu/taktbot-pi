import assert from 'node:assert/strict';
import { it } from 'node:test';
import { isDeferredActionPromise } from '../services/reply-first.js';
import { selectDelegationThread, type DelegationThreadCandidate } from '../services/task-threads.js';

const thread = (
  id: string,
  updatedAt: string,
  projectKey: string | null,
  title = id
): DelegationThreadCandidate => ({
  id,
  title,
  parentRoomId: 'room_root',
  updatedAt,
  projectKey,
});

it('detects deferred opening promises that stopped before calling tools', () => {
  assert.equal(
    isDeferredActionPromise(
      'Baik, saya akan mempelajari gaya visual video ini sambil menugaskan `@research` untuk meriset topik psikologi anak.'
    ),
    true
  );
  assert.equal(
    isDeferredActionPromise('Oke gue cek dulu folder migrasinya ya.'),
    true
  );
  assert.equal(
    isDeferredActionPromise('Let me inspect the database schema and check the logs.'),
    true
  );
  assert.equal(isDeferredActionPromise('Halo! Ada yang bisa gue bantu hari ini?'), false);
  assert.equal(
    isDeferredActionPromise('Saya akan senang membantu - topik apa yang mau kita pilih?'),
    false
  );
});

it('reuses a specialist thread for the same project', () => {
  const threads = [
    thread('room_old', '2026-01-01T00:00:00.000Z', 'launch video'),
    thread('room_new', '2026-02-01T00:00:00.000Z', 'other'),
  ];
  const same = selectDelegationThread({ threads, project: 'Launch Video' });
  assert.equal(same.reuseId, 'room_old');
  assert.equal(same.adoptProject, false);

  const fresh = selectDelegationThread({ threads, project: 'Brand new' });
  assert.equal(fresh.reuseId, null);

  const forced = selectDelegationThread({ threads, project: 'Launch Video', newThread: true });
  assert.equal(forced.reuseId, null);

  const pinned = selectDelegationThread({ threads, threadId: 'room_new' });
  assert.equal(pinned.reuseId, 'room_new');

  assert.throws(
    () => selectDelegationThread({ threads, threadId: 'missing' }),
    /Task thread was not found/
  );
});

it('adopts the latest unlabeled thread when a project arrives', () => {
  const threads = [thread('room_plain', '2026-03-01T00:00:00.000Z', null, 'Create a video')];
  const choice = selectDelegationThread({ threads, project: 'Launch video' });
  assert.equal(choice.reuseId, 'room_plain');
  assert.equal(choice.adoptProject, true);
  assert.equal(choice.projectKey, 'launch video');
});

it('continues the latest thread when no project was named', () => {
  const threads = [
    thread('room_a', '2026-01-01T00:00:00.000Z', null),
    thread('room_b', '2026-04-01T00:00:00.000Z', 'kept'),
  ];
  const choice = selectDelegationThread({ threads });
  assert.equal(choice.reuseId, 'room_b');
});
