import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { isCbtShortcutContextSafe, resolveCbtShortcut } from '../src/lib/cbtShortcuts';

const safeModifiers = { altKey: false, ctrlKey: false, metaKey: false, shiftKey: false, repeat: false };

test('CBT shortcut mapping covers candidate A-E and existing numeric answers', () => {
  for (const [key, option] of [['a', 0], ['B', 1], ['c', 2], ['D', 3], ['e', 4], ['E', 4], ['1', 0], ['4', 3], ['5', 4]] as const) {
    assert.deepEqual(resolveCbtShortcut(key, false), { type: 'answer', option });
  }
});

test('CBT navigation, review, submit, and calculator shortcuts are explicit and permission-aware', () => {
  assert.deepEqual(resolveCbtShortcut('n', false), { type: 'next' });
  assert.deepEqual(resolveCbtShortcut('p', false), { type: 'previous' });
  assert.deepEqual(resolveCbtShortcut('r', false), { type: 'review' });
  assert.deepEqual(resolveCbtShortcut('s', false), { type: 'submit' });
  assert.equal(resolveCbtShortcut('y', false), null);
  assert.deepEqual(resolveCbtShortcut('y', true), { type: 'calculator' });
  assert.equal(resolveCbtShortcut('z', true), null);
});

test('CBT shortcuts leave modified, repeated, editable, and interactive key events alone', () => {
  assert.equal(isCbtShortcutContextSafe(null, safeModifiers), true);
  assert.equal(isCbtShortcutContextSafe(null, { ...safeModifiers, ctrlKey: true }), false);
  const input = { isContentEditable: false, closest: () => ({}) } as unknown as HTMLElement;
  const content = { isContentEditable: true, closest: () => null } as unknown as HTMLElement;
  const body = { isContentEditable: false, closest: () => null } as unknown as HTMLElement;
  assert.equal(isCbtShortcutContextSafe(input, safeModifiers), false);
  assert.equal(isCbtShortcutContextSafe(content, safeModifiers), false);
  assert.equal(isCbtShortcutContextSafe(body, safeModifiers), true);
});

test('phase 3.1 contracts remain wired through the secure CBT surfaces', async () => {
  const [server, session, api, migration, imports] = await Promise.all([
    readFile(new URL('../server.ts', import.meta.url), 'utf8'),
    readFile(new URL('../pages/CbtSessionPage.tsx', import.meta.url), 'utf8'),
    readFile(new URL('../src/lib/api.ts', import.meta.url), 'utf8'),
    readFile(new URL('../supabase/migrations/20261208193000_cbt_review_marks_calculator_snapshots.sql', import.meta.url), 'utf8'),
    readFile(new URL('../src/server/question-import/routes.ts', import.meta.url), 'utf8'),
  ]);
  assert.match(server, /cbt_v2_review_gateway/);
  assert.match(server, /renderPdfRegionPreview/);
  assert.match(server, /calculatorAllowed: attemptRow\.calculator_allowed === true/);
  assert.match(session, /writer\.markForReview/);
  assert.match(session, /question\.sharedPassage/);
  assert.match(session, /fetchCbtQuestionFigure/);
  assert.match(session, /attempt\.calculatorAllowed/);
  assert.match(api, /reviewMarks\?: Record<string, true>/);
  assert.match(api, /fetchCbtQuestionFigure/);
  assert.match(migration, /cbt_candidate_review_mark_leased/);
  assert.match(migration, /calculator_allowed/);
  assert.match(imports, /shared_passage: sharedPassage/);
  assert.match(imports, /altText/);
});
