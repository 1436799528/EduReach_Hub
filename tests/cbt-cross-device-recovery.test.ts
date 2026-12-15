import assert from 'node:assert/strict';
import { test } from 'node:test';
import { indexedDB } from 'fake-indexeddb';
import { CbtAnswerQueue, IndexedDbAnswerJournal } from '../src/lib/cbtAnswerQueue';
import { createCbtRecoveryPackage, parseCbtRecoveryPackage } from '../src/lib/cbtCrossDeviceRecovery';

const scope = { accountId: 'aabbccdd-a1b2-4c3d-8e4f-abcdef012345', attemptId: 'abcdefab-1234-4abc-8def-abcdef123456' };
const ids = ['cabdecab-1234-4abc-8def-cabdec123456', 'eeaaeeaa-1234-4abc-8def-eeaaeeaa1234'];

test('exports only pending device-only operations and imports against exact account, attempt and frozen paper', async () => {
  const journal = new IndexedDbAnswerJournal(indexedDB, `recovery-${crypto.randomUUID()}`);
  try {
    const queue = new CbtAnswerQueue(scope, journal, { state: async () => { throw new Error('not used'); }, answer: async () => { throw new Error('not used'); } });
    const pending = await queue.enqueue(ids[0], 1, 2, null, 0);
    const packet = createCbtRecoveryPackage(scope, ids, await journal.list(scope), '2026-12-08T10:00:00.000Z');
    assert.deepEqual(packet.operations, [{ sourceOperationKey: pending.operationKey, questionId: ids[0], position: 1, selected: 2, baseAnswer: null, expectedRevision: 0 }]);
    const imported = parseCbtRecoveryPackage(JSON.stringify(packet), scope, ids);
    assert.deepEqual(imported, packet);
    assert.equal((await journal.list(scope))[0].status, 'pending', 'export leaves the old-device operation untouched');
    assert.throws(() => parseCbtRecoveryPackage(JSON.stringify(packet), { ...scope, accountId: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb' }, ids), /different account/i);
    assert.throws(() => parseCbtRecoveryPackage(JSON.stringify(packet), scope, [ids[1], ids[0]]), /different account/i);
    const tampered = structuredClone(packet); tampered.operations[0].questionId = ids[1];
    assert.throws(() => parseCbtRecoveryPackage(JSON.stringify(tampered), scope, ids), /does not match/i);
  } finally { await journal.close(); }
});

test('recovery parser rejects oversized and malformed payloads without mutating local journal', async () => {
  const journal = new IndexedDbAnswerJournal(indexedDB, `recovery-${crypto.randomUUID()}`);
  try {
    const queue = new CbtAnswerQueue(scope, journal, { state: async () => { throw new Error('not used'); }, answer: async () => { throw new Error('not used'); } });
    await queue.enqueue(ids[1], 2, 1, null, 0);
    assert.throws(() => parseCbtRecoveryPackage('not-json', scope, ids), /valid JSON/i);
    assert.throws(() => parseCbtRecoveryPackage('x'.repeat(256_001), scope, ids), /too large/i);
    assert.equal((await journal.list(scope))[0].status, 'pending');
  } finally { await journal.close(); }
});
