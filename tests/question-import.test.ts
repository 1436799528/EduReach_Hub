import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, test } from 'node:test';
import { PGlite } from '@electric-sql/pglite';
import { applyMigrations } from '../scripts/replay';

// IMP-1: the import pipeline's database half. The extractor is covered by
// question-extract.test.ts; this file proves the review state machine:
//   queued -> processing -> extracted -> (approved items) -> exam_questions
// and that extraction alone never writes to a student-facing bank.

let db: PGlite;
let examId: string;
let examTitle: string;

const hash = (character: string) => character.repeat(64);

async function createImport(input: {
  subject?: string;
  checksum?: string;
  verified?: boolean;
  year?: number | null;
} = {}): Promise<string> {
  const { rows } = await db.query<{ id: string }>(
    `insert into public.question_imports(
       exam_id, exam_body, subject, paper_year, source_name, source_verified,
       original_filename, mime_type, file_bytes, checksum, storage_path
     ) values ($1, 'WAEC', $2, $3, $4, $5, 'paper.pdf', 'application/pdf', 1200, $6, $7)
     returning id`,
    [
      examId,
      input.subject || 'Mathematics',
      input.year === undefined ? 2024 : input.year,
      input.verified ? 'West African Examinations Council' : null,
      input.verified === true,
      input.checksum || hash('a'),
      `past-questions/waec/2024/mathematics/${randomUUID()}-paper.pdf`,
    ],
  );
  return rows[0].id;
}

type StagedItem = {
  sourceIndex: number;
  questionText: string;
  optionA: string;
  optionB: string;
  optionC: string;
  optionD: string;
  optionE: string | null;
  correctOption: string | null;
  explanation: string | null;
  passage: string | null;
  topic: string | null;
  rawText: string | null;
  issues: string[];
  duplicateOf: string | null;
  sourceQuestionNumber?: string;
  paperInstruction?: string;
  sectionHeading?: string;
  sectionInstruction?: string;
  questionInstruction?: string;
  sharedPassage?: string;
  questionType?: string;
  marks?: number;
  answerProvenance?: string;
  answerVerificationStatus?: string;
  verificationNotes?: string;
  sourcePage?: number;
  extractionDiagnostics?: Record<string, unknown>;
  importDiagnostics?: Record<string, unknown>;
};

function item(index: number, overrides: Partial<StagedItem> = {}): StagedItem {
  return {
    sourceIndex: index,
    questionText: `Question number ${index}?`,
    optionA: 'One',
    optionB: 'Two',
    optionC: 'Three',
    optionD: 'Four',
    optionE: null,
    correctOption: 'B',
    explanation: null,
    passage: null,
    topic: null,
    rawText: null,
    issues: [],
    duplicateOf: null,
    ...overrides,
  };
}

async function claim(importId: string): Promise<{ status: string; attempts: number } | null> {
  // One call, one claim: asking the function twice in the same statement would
  // make the second call observe the row it just claimed.
  const { rows } = await db.query<{ id: string | null; status: string | null; attempts: number | null }>(
    'select * from public.claim_question_import($1)',
    [importId],
  );
  const row = rows[0];
  return row?.id ? { status: String(row.status), attempts: Number(row.attempts) } : null;
}

async function finish(importId: string, items: StagedItem[]) {
  await db.query('select public.finish_question_import($1, $2::jsonb, $3::text[])', [
    importId,
    JSON.stringify(items),
    [],
  ]);
}

type CommitResult = { inserted: number; duplicates: number; incomplete: number; remaining: number };

async function markHumanVerified(importId: string, sourceIndex?: number): Promise<void> {
  const actorId = randomUUID();
  const { rows } = await db.query<{ id: string; correct_option: string; answer_verified_by: string }>(
    `update public.question_import_items
     set question_verification_status = 'human_verified',
         question_verified_by = $2, question_verified_at = now(),
         answer_verification_status = 'verified', answer_verified_by = $2, answer_verified_at = now(),
         answer_provenance = 'HUMAN_VERIFIED'
     where import_id = $1
       and ($3::integer is null or source_index = $3)
       and correct_option is not null and option_e is null
       and btrim(option_a) <> '' and btrim(option_b) <> '' and btrim(option_c) <> '' and btrim(option_d) <> ''
     returning id, correct_option, answer_verified_by`,
    [importId, actorId, sourceIndex ?? null],
  );
  for (const row of rows) {
    await db.query(
      `insert into public.question_verification_events
       (import_item_id, event_type, actor_type, actor_id, evidence, client_event_id)
       values ($1, 'official_key_verified', 'administrator', $2, $3::jsonb, $4)`,
      [row.id, row.answer_verified_by, JSON.stringify({
        key_source: 'Test-only authoritative answer key',
        key_locator: `question ${sourceIndex ?? 'batch'}`,
        source_identity_confirmed: true,
        answer_option: row.correct_option,
      }), randomUUID()],
    );
  }
}

async function commit(importId: string): Promise<CommitResult> {
  const { rows } = await db.query<{ result: CommitResult }>(
    'select public.commit_question_import($1) as result',
    [importId],
  );
  return rows[0].result;
}

before(async () => {
  db = new PGlite();
  await applyMigrations(db);
  const { rows } = await db.query<{ id: string; title: string }>(
    `insert into public.cbt_exams (title, exam_body, subject, is_active)
     values ('WAEC 2024', 'WAEC', 'General', true)
     returning id, title`,
  );
  examId = rows[0].id;
  examTitle = rows[0].title;
});

after(async () => {
  await db.close();
});

test('atomic publication readiness marker is service-role only', async () => {
  const { rows } = await db.query<{ ready: boolean; anon: boolean; authenticated: boolean; service: boolean }>(`select public.question_import_atomic_ready() as ready,
    has_function_privilege('anon', 'public.question_import_atomic_ready()', 'execute') as anon,
    has_function_privilege('authenticated', 'public.question_import_atomic_ready()', 'execute') as authenticated,
    has_function_privilege('service_role', 'public.question_import_atomic_ready()', 'execute') as service`);
  assert.deepEqual(rows[0], { ready: true, anon: false, authenticated: false, service: true });
});

test('OCR provenance and reconciliation metadata persist through staging and publication', async () => {
  const importId = await createImport({ subject: 'Physics', checksum: hash('f') });
  await claim(importId);
  const staged = item(1, {
    sourceQuestionNumber: '7',
    paperInstruction: 'Answer all questions.',
    sectionHeading: 'Objective Test',
    sectionInstruction: 'Choose one option.',
    questionInstruction: 'Use g = 10 m/s².',
    sharedPassage: 'A body moves along a straight track.',
    questionType: 'numerical',
    marks: 2,
    answerProvenance: 'UNVERIFIED',
    answerVerificationStatus: 'needs_review',
    verificationNotes: 'Check the key against the original marking scheme.',
    sourcePage: 4,
    extractionDiagnostics: { ocrUsed: true, ocrConfidence: 0.71, extractionWarnings: ['Verify OCR text.'] },
    importDiagnostics: { pagesInspected: 15, reconciliation: { questionMarkersDetected: 42, candidatesExtracted: 34 } },
  });
  await finish(importId, [staged]);
  const { rows: imports } = await db.query<{ extraction_diagnostics: { pagesInspected: number } }>(
    'select extraction_diagnostics from public.question_imports where id = $1', [importId],
  );
  assert.equal(imports[0].extraction_diagnostics.pagesInspected, 15);
  const { rows: stagedRows } = await db.query<Record<string, unknown>>(
    'select * from public.question_import_items where import_id = $1', [importId],
  );
  assert.equal(stagedRows[0].source_question_number, '7');
  assert.equal(stagedRows[0].source_page, 4);
  assert.equal(stagedRows[0].marks, 2);
  assert.equal(stagedRows[0].answer_verification_status, 'needs_review');
  assert.deepEqual(stagedRows[0].extraction_diagnostics, staged.extractionDiagnostics);
  await markHumanVerified(importId);
  await db.query("update public.question_import_items set review_status = 'approved' where import_id = $1", [importId]);
  await commit(importId);
  const { rows: bankRows } = await db.query<Record<string, unknown>>(
    'select * from public.exam_questions where import_id = $1', [importId],
  );
  assert.equal(bankRows[0].section_heading, 'Objective Test');
  assert.equal(bankRows[0].section_instruction, 'Choose one option.');
  assert.equal(bankRows[0].source_question_number, '7');
  assert.equal(bankRows[0].source_page, 4);
  assert.equal(bankRows[0].marks, 2);
  assert.equal(bankRows[0].answer_verification_status, 'verified');
  assert.deepEqual(bankRows[0].extraction_diagnostics, staged.extractionDiagnostics);
  // Verification evidence is append-only and retains its staging item. Remove
  // only the temporary live row; the isolated PGlite fixture closes afterward.
  await db.query('delete from public.exam_questions where import_id = $1', [importId]);
});

test('a queued file is claimed once, extracted into staging, and saved only after approval', async () => {
  const importId = await createImport();
  const first = await claim(importId);
  assert.equal(first?.status, 'processing');
  assert.equal(first?.attempts, 1);
  assert.equal(await claim(importId), null, 'a second worker must not claim a job already processing');

  await finish(importId, [
    item(1),
    item(2, { correctOption: null }),
    item(3, { optionE: 'Five' }),
  ]);

  const { rows: staged } = await db.query<{ status: string; item_count: number }>(
    'select status, item_count from public.question_imports where id = $1',
    [importId],
  );
  assert.equal(staged[0].status, 'extracted');
  assert.equal(staged[0].item_count, 3);

  // Extraction alone leaves the live bank untouched.
  const { rows: beforeCommit } = await db.query<{ n: number }>(
    'select count(*)::int as n from public.exam_questions where exam_id = $1',
    [examId],
  );
  assert.equal(beforeCommit[0].n, 0);

  // Approval and publication are both blocked until question and answer checks
  // are recorded independently. Even a privileged caller cannot bypass review.
  await assert.rejects(
    () => db.query("update public.question_import_items set review_status = 'approved' where import_id = $1", [importId]),
    /separately before publication approval|human verified/i,
  );
  assert.equal((await commit(importId)).inserted, 0, 'unapproved items are not published');
  const { rows: afterFailure } = await db.query<{ n: number }>('select count(*)::int as n from public.exam_questions where exam_id = $1', [examId]);
  assert.equal(afterFailure[0].n, 0, 'the failed approval must publish nothing');

  // Fill the explicitly missing answer/option, then record separate verification.
  await db.query(
    `update public.question_import_items
     set correct_option = 'B', option_e = null, answer_verification_status = 'needs_review',
         answer_verified_by = null, answer_verified_at = null
     where import_id = $1 and source_index in (2, 3)`,
    [importId],
  );
  await markHumanVerified(importId);
  await db.query("update public.question_import_items set review_status = 'approved' where import_id = $1", [importId]);
  const rest = await commit(importId);
  assert.equal(rest.inserted, 3);
  assert.equal(rest.duplicates, 0);
  assert.equal(rest.remaining, 0);

  const again = await commit(importId);
  assert.equal(again.inserted, 0, 'saving the same import twice must not duplicate questions');

  const { rows: saved } = await db.query<{
    position: number; subject: string; review_status: string; source_type: string; correct_option: string; import_id: string | null;
  }>(
    `select position, subject, review_status, source_type, correct_option, import_id
     from public.exam_questions where exam_id = $1 order by position`,
    [examId],
  );
  assert.deepEqual(saved.map((row) => row.position), [1, 2, 3]);
  assert.ok(saved.every((row) => row.subject === 'Mathematics'));
  assert.ok(saved.every((row) => row.review_status === 'approved'));
  assert.ok(saved.every((row) => row.source_type === 'unverified'));
  assert.ok(saved.every((row) => row.import_id === importId), 'every saved question points back to its source file');
  assert.deepEqual(saved.map((row) => row.correct_option), ['B', 'B', 'B']);

  const { rows: status } = await db.query<{ status: string; imported_count: number }>(
    'select status, imported_count from public.question_imports where id = $1',
    [importId],
  );
  assert.equal(status[0].status, 'completed');
  assert.equal(status[0].imported_count, 3);

  // The setup screen counts subjects through cbt_subject_availability, and a
  // paper is served through get_cbt_questions_for_subjects. Both must see the
  // saved rows without any further deployment or cache refresh.
  const { rows: availability } = await db.query<{ subject: string; question_count: number }>(
    'select subject, question_count from public.cbt_subject_availability($1)',
    [examId],
  );
  const mathematics = availability.find((row) => row.subject === 'Mathematics');
  assert.equal(mathematics?.question_count, 3);

  const { rows: paper } = await db.query<{ question_text: string }>(
    'select question_text from public.get_cbt_questions_for_subjects($1, $2)',
    [examId, ['Mathematics']],
  );
  assert.equal(paper.length, 3);
  assert.ok(paper.every((row) => row.question_text.startsWith('Question number')));
});

test('publication requires append-only official-key evidence bound to the verified answer', async () => {
  const importId = await createImport({ checksum: hash('d') });
  await claim(importId);
  await finish(importId, [item(1)]);
  const actorId = randomUUID();
  const { rows: staged } = await db.query<{ id: string }>(
    'select id from public.question_import_items where import_id = $1', [importId],
  );
  const itemId = staged[0].id;
  await db.query(
    `update public.question_import_items
     set question_verification_status = 'human_verified', question_verified_by = $2, question_verified_at = now(),
         answer_verification_status = 'verified', answer_verified_by = $2, answer_verified_at = now(),
         answer_provenance = 'HUMAN_VERIFIED'
     where id = $1`, [itemId, actorId],
  );

  // Merely setting `verified` plus an administrator identity is not evidence
  // that the marked answer matches an authoritative key.
  await assert.rejects(
    () => db.query("update public.question_import_items set review_status = 'approved' where id = $1", [itemId]),
    /official-key evidence/i,
  );
  assert.equal((await commit(importId)).inserted, 0, 'a not-approved item remains outside publication');

  // Evidence for a different option cannot certify the current answer.
  await db.query(
    `insert into public.question_verification_events
     (import_item_id,event_type,actor_type,actor_id,evidence,client_event_id)
     values ($1,'official_key_verified','administrator',$2,$3::jsonb,$4)`,
    [itemId, actorId, JSON.stringify({ key_source: 'Published key', key_locator: 'page 1', source_identity_confirmed: true, answer_option: 'A' }), randomUUID()],
  );
  await assert.rejects(
    () => db.query("update public.question_import_items set review_status = 'approved' where id = $1", [itemId]),
    /official-key evidence/i,
  );

  await db.query(
    `insert into public.question_verification_events
     (import_item_id,event_type,actor_type,actor_id,evidence,client_event_id)
     values ($1,'official_key_verified','administrator',$2,$3::jsonb,$4)`,
    [itemId, actorId, JSON.stringify({ key_source: 'Published key', key_locator: 'page 1', source_identity_confirmed: true, answer_option: 'B' }), randomUUID()],
  );
  await db.query("update public.question_import_items set review_status = 'approved' where id = $1", [itemId]);
  assert.equal((await commit(importId)).inserted, 1);

  const { rows: published } = await db.query<{ answer_verification_status: string; question_verification_status: string }>(
    'select answer_verification_status,question_verification_status from public.exam_questions where import_id = $1', [importId],
  );
  assert.deepEqual(published[0], { answer_verification_status: 'verified', question_verification_status: 'approved_for_publication' });
  await db.query(
    `insert into public.question_verification_events
     (import_item_id,event_type,actor_type,actor_id,evidence,client_event_id)
     values ($1,'held','administrator',$2,$3::jsonb,$4)`,
    [itemId, actorId, JSON.stringify({ reason: 'Source key requires re-check.' }), randomUUID()],
  );
  const { rows: quarantined } = await db.query<{ review_status: string }>(
    'select review_status from public.exam_questions where import_id=$1', [importId],
  );
  assert.equal(quarantined[0].review_status, 'needs_review', 'a hold event quarantines the live row');
  const { rows: noLongerAvailable } = await db.query<{ subject: string }>(
    `select subject from public.cbt_subject_availability($1)`, [examId],
  );
  assert.ok(!noLongerAvailable.some((row) => row.subject === 'Physics'), 'held published questions disappear from availability');
  await db.query('delete from public.exam_questions where import_id=$1', [importId]);
});

test('malformed approved options fail the whole publication transaction', async () => {
  const importId = await createImport({ checksum: hash('e') });
  await claim(importId);
  await finish(importId, [item(1, { questionText: 'Distinct valid question for atomic batch?' }), item(2, { questionText: 'Question with repeated choices?', optionB: 'ONE' })]);
  await markHumanVerified(importId);
  await db.query("update public.question_import_items set review_status = 'approved' where import_id = $1", [importId]);
  await assert.rejects(() => commit(importId), /verified wording.*four complete options/i);
  const { rows } = await db.query<{ n: number }>('select count(*)::int as n from public.exam_questions where import_id = $1', [importId]);
  assert.equal(rows[0].n, 0);
});

test('possible duplicate wording is warned about but retained for administrator review', async () => {
  const importId = await createImport({ checksum: hash('b') });
  await claim(importId);
  await finish(importId, [item(1, { questionText: '  QUESTION   number 1? ' })]);
  await markHumanVerified(importId);
  await db.query("update public.question_import_items set review_status = 'approved' where import_id = $1", [importId]);

  const result = await commit(importId);
  assert.equal(result.inserted, 1);
  assert.equal(result.duplicates, 1);

  const { rows } = await db.query<{ review_status: string; issues: string[]; question_id: string | null }>(
    'select review_status, issues, question_id from public.question_import_items where import_id = $1',
    [importId],
  );
  assert.equal(rows[0].review_status, 'imported');
  assert.ok(rows[0].question_id);
  assert.match(rows[0].issues.join(' '), /Potential duplicate wording retained/i);
});

test('a verified source is recorded as an official past question with its year', async () => {
  const importId = await createImport({ subject: 'Physics', checksum: hash('c'), verified: true, year: 2019 });
  await claim(importId);
  await finish(importId, [item(1, { questionText: 'A verified past question about force?' })]);
  await markHumanVerified(importId);
  await db.query("update public.question_import_items set review_status = 'approved' where import_id = $1", [importId]);
  assert.equal((await commit(importId)).inserted, 1);

  const { rows } = await db.query<{
    source_type: string; source_name: string; source_year: number; subject: string;
  }>(
    `select source_type, source_name, source_year, subject
     from public.exam_questions where exam_id = $1 and subject = 'Physics'`,
    [examId],
  );
  assert.equal(rows[0].source_type, 'official_past_question');
  assert.equal(rows[0].source_name, 'West African Examinations Council');
  assert.equal(rows[0].source_year, 2019);
  assert.equal(rows[0].subject, 'Physics');
});

test('imports and their staging rows are unreachable with a client role', async () => {
  const { rows } = await db.query<{ anon: boolean; authenticated: boolean; commit: boolean }>(`
    select
      has_table_privilege('anon', 'public.question_imports', 'select') as anon,
      has_table_privilege('authenticated', 'public.question_import_items', 'select') as authenticated,
      has_function_privilege('authenticated', 'public.commit_question_import(uuid)', 'execute') as commit
  `);
  assert.equal(rows[0].anon, false);
  assert.equal(rows[0].authenticated, false);
  assert.equal(rows[0].commit, false);
});

test('a retry cannot re-extract an import that already reached the bank', async () => {
  const { rows } = await db.query<{ id: string }>(
    `select id from public.question_imports where imported_count > 0 limit 1`,
  );
  await assert.rejects(
    () => finish(rows[0].id, [item(1)]),
    /not being processed/i,
    'finish must refuse a job that is not in processing state',
  );
});

test('only the failure path is retryable, and it keeps the same import row', async () => {
  const importId = await createImport({ checksum: hash('f') });
  await claim(importId);
  await db.query('select public.fail_question_import($1, $2)', [importId, 'The archive was damaged.']);

  const { rows: failed } = await db.query<{ status: string; extraction_error: string; item_count: number }>(
    'select status, extraction_error, item_count from public.question_imports where id = $1',
    [importId],
  );
  assert.equal(failed[0].status, 'failed');
  assert.match(failed[0].extraction_error, /damaged/);
  assert.equal(failed[0].item_count, 0);

  const { rows: created } = await db.query<{ id: string }>(
    `insert into public.question_imports(
       exam_id, exam_body, subject, original_filename, mime_type, file_bytes, checksum, storage_path
     ) values ($1, 'WAEC', 'Mathematics', 'paper.pdf', 'application/pdf', 1200, $2, $3)
     returning id`,
    [examId, hash('f'), `past-questions/waec/undated/mathematics/${randomUUID()}-paper.pdf`],
  ).catch((error) => {
    assert.match(String(error?.message), /duplicate key|unique/i);
    return { rows: [] as Array<{ id: string }> };
  });
  assert.equal(created.length, 0, 'the failed import keeps its checksum lock until it is retried or deleted');
});

test('the attempt cap stops automatic retries from looping forever', async () => {
  // A checksum that cannot collide with the other cases in this file.
  const uniqueChecksum = Array.from({ length: 64 }, () => '0123456789abcdef'[Math.floor(Math.random() * 16)]).join('');
  const importId = await createImport({ checksum: uniqueChecksum });
  for (let attempt = 1; attempt <= 5; attempt += 1) {
    assert.equal((await claim(importId))?.attempts, attempt);
    await db.query('select public.fail_question_import($1, $2)', [importId, 'Extraction failed.']);
  }
  assert.equal(await claim(importId), null, 'a sixth automatic attempt must be refused');
});

test('the audit trail ties saved questions to the imported paper', async () => {
  const { rows } = await db.query<{ exam_title: string; n: number }>(
    `select e.title as exam_title, count(*)::int as n
     from public.exam_questions q
     join public.cbt_exams e on e.id = q.exam_id
     where q.import_id is not null
     group by e.title`,
  );
  assert.equal(rows[0].exam_title, examTitle);
  assert.equal(rows[0].n, 5);
});

test('an extraction that fails on size leaves no staged rows and no bank rows', async () => {
  // The archive budget aborts the whole extraction (see tests/zip-bounds.test.ts:
  // a nested `too_large` is fatal, not a per-file warning). This is the database
  // half of that promise: the import must end up failed with nothing staged, and
  // the student-facing bank must be exactly as it was. A partial paper that looks
  // complete is the failure mode being ruled out.
  const before = await db.query<{ n: number }>(
    'select count(*)::int as n from public.exam_questions where exam_id = $1',
    [examId],
  );
  const importId = await createImport({ checksum: hash('9') });
  await claim(importId);
  await db.query('select public.fail_question_import($1, $2)', [
    importId,
    'The archive expands beyond the 20 MB file / 80 MB total limit. Split it into smaller uploads.',
  ]);

  const { rows: importRow } = await db.query<{ status: string; item_count: number }>(
    'select status, item_count from public.question_imports where id = $1',
    [importId],
  );
  assert.equal(importRow[0].status, 'failed');
  assert.equal(importRow[0].item_count, 0);

  const { rows: staged } = await db.query<{ n: number }>(
    'select count(*)::int as n from public.question_import_items where import_id = $1',
    [importId],
  );
  assert.equal(staged[0].n, 0, 'a failed extraction must stage nothing');

  const after = await db.query<{ n: number }>(
    'select count(*)::int as n from public.exam_questions where exam_id = $1',
    [examId],
  );
  assert.equal(after.rows[0].n, before.rows[0].n, 'a failed extraction must not add or remove bank questions');
});

test('verification evidence distinguishes AI work from human/key review and held questions stay blocked', async () => {
  const importId = await createImport({ subject: 'Physics', checksum: hash('b') });
  await claim(importId);
  await finish(importId, [item(1, {
    sourceQuestionNumber: '4', sourcePage: 3, answerVerificationStatus: 'needs_review',
    extractionDiagnostics: { visualReference: false },
  })]);
  const { rows } = await db.query<{ id: string }>(
    'select id from public.question_import_items where import_id=$1', [importId],
  );
  const itemId = rows[0].id;
  const aiEvidence = {
    principle: 'Conservation of mechanical energy.',
    derivation: 'Set initial potential energy equal to final kinetic energy.',
    formulae_calculations_units: 'H=v^2/(2g)=25/(20)=1.25 m.',
    option_reasoning: { A: 'Matches the calculated height.', B: 'Does not match.' },
    ambiguity: 'Assumes negligible air resistance.',
    assumptions: 'Released from rest; g=10 m/s^2 as printed.',
    practical_cross_check: 'Substitution gives v=sqrt(2gH)=5 m/s.',
  };
  await db.query(`insert into public.question_verification_events
    (import_item_id,event_type,actor_type,actor_id,evidence,client_event_id,created_at)
    values ($1,'ai_solved','ai',null,$2::jsonb,$3,now()-interval '3 minutes')`, [itemId, JSON.stringify(aiEvidence), randomUUID()]);
  await db.query(`insert into public.question_verification_events
    (import_item_id,event_type,actor_type,actor_id,evidence,client_event_id,created_at)
    values ($1,'ai_cross_checked','ai',null,$2::jsonb,$3,now()-interval '2 minutes')`, [itemId, JSON.stringify({ ...aiEvidence, cross_check_method: 'substitution into kinematics', cross_check_result: 'v=5 m/s' }), randomUUID()]);
  const { rows: beforeReview } = await db.query<{ review_status: string; answer_verification_status: string; correct_option: string | null }>(
    'select review_status,answer_verification_status,correct_option from public.question_import_items where id=$1', [itemId],
  );
  assert.deepEqual(beforeReview[0], { review_status: 'pending', answer_verification_status: 'needs_review', correct_option: 'B' }, 'AI evidence does not satisfy human or official verification columns');

  const admin = randomUUID();
  await db.query(`insert into public.question_verification_events
    (import_item_id,event_type,actor_type,actor_id,evidence,client_event_id,created_at)
    values ($1,'held','administrator',$2,$3::jsonb,$4,now()-interval '1 minute')`, [itemId, admin, JSON.stringify({ reason: 'No authoritative marked key; calculation is not key verification.' }), randomUUID()]);
  await db.query(
    `update public.question_import_items
     set question_verification_status='human_verified',question_verified_by=$2,question_verified_at=now(),
         answer_verification_status='verified',answer_provenance='HUMAN_VERIFIED',
         answer_verified_by=$2,answer_verified_at=now()
     where id=$1`, [itemId, admin],
  );
  // A later source check is not the human re-review needed to clear the hold.
  await db.query(`insert into public.question_verification_events
    (import_item_id,event_type,actor_type,actor_id,evidence,client_event_id)
    values ($1,'source_checked','administrator',$2,$3::jsonb,$4)`, [itemId, admin, JSON.stringify({ source_reference: 'original paper page', question_text_checked: true, options_checked: true }), randomUUID()]);
  await assert.rejects(
    () => db.query("update public.question_import_items set review_status='approved' where id=$1", [itemId]),
    /subsequent human review/i,
  );
  const reviewer = randomUUID();
  await db.query(`insert into public.question_verification_events
    (import_item_id,event_type,actor_type,actor_id,evidence,client_event_id,created_at)
    values ($1,'human_reviewed','administrator',$2,$3::jsonb,$4,now()+interval '1 minute')`, [itemId, reviewer, JSON.stringify({ review_summary: 'Independently reworked the item; official key remains unverified.' }), randomUUID()]);
  await assert.rejects(
    () => db.query("update public.question_import_items set review_status='approved' where id=$1", [itemId]),
    /official-key evidence/i,
    'a human re-review may clear a hold but cannot fabricate an authoritative marked key',
  );
  const { rows: events } = await db.query<{ event_type: string; actor_type: string }>(
    'select event_type,actor_type from public.question_verification_events where import_item_id=$1 order by created_at,id', [itemId],
  );
  assert.deepEqual(events.map((event) => event.event_type), ['ai_solved', 'ai_cross_checked', 'held', 'source_checked', 'human_reviewed']);
  assert.ok(events.slice(0, 2).every((event) => event.actor_type === 'ai'));
  assert.ok(events.slice(2).every((event) => event.actor_type === 'administrator'));
  await assert.rejects(
    () => db.query('delete from public.question_verification_events where import_item_id=$1', [itemId]),
    /append-only/i,
  );
  await assert.rejects(
    () => db.query('truncate public.question_verification_events'),
    /append-only/i,
  );
  const { rows: privileges } = await db.query<{ update: boolean; delete: boolean; truncate: boolean }>(
    `select has_table_privilege('service_role','public.question_verification_events','UPDATE') as update,
            has_table_privilege('service_role','public.question_verification_events','DELETE') as delete,
            has_table_privilege('service_role','public.question_verification_events','TRUNCATE') as truncate`,
  );
  assert.deepEqual(privileges[0], { update: false, delete: false, truncate: false }, 'even the server role cannot rewrite or truncate the ledger');
});
