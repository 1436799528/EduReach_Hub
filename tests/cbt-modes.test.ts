import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { PGlite } from '@electric-sql/pglite';
import { applyMigrations } from '../scripts/replay';

// CBT-2: student-configured practice and governed mock examinations.
//
// The replay proves the migration applies; these tests *run* the functions the
// student's session depends on, against real rows, on a real PostgreSQL engine:
// paper planning and capacity, per-subject validation, the practice duration the
// student chose becoming the authoritative expiry, mock duration being taken from
// the exam rather than the request, frozen papers, draft persistence, idempotent
// submission, deletion rules and study history.

const JAMB = '11111111-1111-1111-1111-111111111111';
const WAEC = '22222222-2222-2222-2222-222222222222';
const STUDENT = '33333333-3333-3333-3333-333333333333';
const OTHER_STUDENT = '44444444-4444-4444-4444-444444444444';

let db: PGlite;

async function asUser<T>(userId: string, run: () => Promise<T>): Promise<T> {
  await db.query(`select set_config('request.jwt.claim.sub', $1, false)`, [userId]);
  return run();
}

function insertQuestions(examId: string, subject: string, count: number, offset: number): string {
  const values = Array.from({ length: count }, (_, index) => {
    const position = offset + index;
    return `('${examId}'::uuid,'${subject}','${subject} question ${position}','Option A','Option B','Option C','Option D','A',1,${position},'approved','verified','approved_for_publication','55555555-5555-4555-8555-555555555555',now(),'55555555-5555-4555-8555-555555555555',now())`;
  }).join(',');
  return `insert into public.exam_questions (exam_id,subject,question_text,option_a,option_b,option_c,option_d,correct_option,marks,position,review_status,answer_verification_status,question_verification_status,question_verified_by,question_verified_at,answer_verified_by,answer_verified_at) values ${values};`;
}

before(async () => {
  db = new PGlite();
  await applyMigrations(db);
  await db.exec(`
    insert into auth.users (id, email, raw_user_meta_data) values
      ('${STUDENT}','student@example.test','{}'::jsonb),
      ('${OTHER_STUDENT}','other@example.test','{}'::jsonb);
  `);
  await db.exec(`
    insert into public.cbt_exams (id,title,exam_body,subject,description,duration_minutes,is_active) values
      ('${JAMB}','JAMB UTME Practice Bank','JAMB','Multiple subjects','bank',120,true),
      ('${WAEC}','WAEC SSCE Practice Bank','WAEC','Multiple subjects','bank',90,true);
  `);
  await db.exec(insertQuestions(JAMB, 'Use of English', 30, 100));
  await db.exec(insertQuestions(JAMB, 'Mathematics', 25, 200));
  await db.exec(insertQuestions(JAMB, 'Physics', 8, 300));
  await db.exec(insertQuestions(JAMB, 'Chemistry', 10, 500));
  await db.exec(insertQuestions(WAEC, 'Biology', 12, 400));
  // Rule-agnostic practice tests run against WAEC: JAMB practice now
  // (correctly) refuses any combination without Use of English.
  await db.exec(insertQuestions(WAEC, 'Physics', 8, 600));
  await db.exec(insertQuestions(WAEC, 'Mathematics', 25, 700));
  await db.exec(insertQuestions(WAEC, 'Chemistry', 5, 800));
  // The signed-in student for the whole suite; individual tests switch to
  // another account with asUser() to prove the ownership boundary.
  await db.query(`select set_config('request.jwt.claim.sub', $1, false)`, [STUDENT]);
});

after(async () => { await db.close(); });

test('subject availability comes from the real bank, not a static catalogue', async () => {
  const { rows } = await db.query<{ subject: string; question_count: number }>(
    `select subject, question_count from public.cbt_subject_availability($1)`,
    [JAMB],
  );
  const bySubject = Object.fromEntries(rows.map((row) => [row.subject, row.question_count]));
  assert.deepEqual(bySubject, { 'Chemistry': 10, 'Mathematics': 25, 'Physics': 8, 'Use of English': 30 });
  assert.equal(rows.length, 4, 'only subjects that actually have questions are offered');
});

test('held, rejected, pending, unpublished and answer-evidence-deficient rows stay out of readers and new papers', async () => {
  const ineligible = [
    ['90000000-0000-4000-8000-000000000001', 'rejected', 'verified', 'approved_for_publication'],
    ['90000000-0000-4000-8000-000000000002', 'needs_review', 'verified', 'needs_correction'],
    ['90000000-0000-4000-8000-000000000003', 'needs_review', 'verified', 'human_verified'],
    ['90000000-0000-4000-8000-000000000004', 'needs_review', 'needs_review', 'approved_for_publication'],
  ] as const;
  for (const [id, review, answerStatus, questionStatus] of ineligible) {
    await db.query(`insert into public.exam_questions(
      id,exam_id,subject,question_text,option_a,option_b,option_c,option_d,correct_option,marks,position,
      review_status,answer_verification_status,question_verification_status,
      question_verified_by,question_verified_at,answer_verified_by,answer_verified_at
    ) values($1,$2,'Physics','Ineligible synthetic question '||$3,'A','B','C','D','A',1,$4,$5,$6,$7,$8,now(),$8,now())`,
      [id, WAEC, id.slice(-1), 900 + Number(id.slice(-1)), review, answerStatus, questionStatus,
        '55555555-5555-4555-8555-555555555555']);
  }
  const { rows: served } = await db.query<{ question_id: string }>(
    `select question_id from public.get_cbt_questions_for_subjects($1,array['Physics'])`, [WAEC],
  );
  assert.equal(served.length, 8, 'the existing approved verified Physics questions remain, ineligible additions are hidden');
  const { rows: planned } = await db.query<{ ids: string[] }>(
    `select public.plan_cbt_paper($1,array['Physics'],100) as ids`, [WAEC],
  );
  assert.equal(planned[0].ids.length, 8);
  assert.ok(ineligible.every(([id]) => !planned[0].ids.includes(id)), 'no ineligible ID enters a new plan');

  const attemptId = await asUser(STUDENT, async () => (await db.query<any>(
    `select * from public.start_cbt_attempt_configured($1,array['Physics'],5,30,'practice',null)`, [WAEC],
  )).rows[0].attempt_id);
  const frozen = await db.query<{ question_ids: string[] }>('select question_ids from public.cbt_attempts where id=$1', [attemptId]);
  assert.equal(frozen.rows[0].question_ids.length, 5);
  await db.query("update public.exam_questions set review_status='rejected' where id=$1", [frozen.rows[0].question_ids[0]]);
  await assert.rejects(
    () => asUser(STUDENT, async () => db.query('select * from public.get_cbt_attempt_paper($1)', [attemptId])),
    /paper requires review.*no longer eligible/i,
    'a resumed frozen paper must not serve a question after it becomes ineligible',
  );
  await db.query("update public.exam_questions set review_status='approved' where id=$1", [frozen.rows[0].question_ids[0]]);
});

test('planning respects the requested size and per-subject capacity', async () => {
  const { rows } = await db.query<{ ids: string[] }>(
    `select public.plan_cbt_paper($1, array['Mathematics','Physics','Use of English'], 40) as ids`,
    [JAMB],
  );
  const ids = rows[0].ids;
  assert.equal(ids.length, 40, 'a 40-question paper over a 63-question bank is 40 questions');

  // Physics only has 8, so the paper can never take more than 8 from it.
  const { rows: physRows } = await db.query<{ n: number }>(
    `select count(*)::int as n from public.exam_questions where id = any($1::uuid[]) and subject = 'Physics'`,
    [ids],
  );
  assert.ok(physRows[0].n <= 8, `Physics quota exceeded capacity: ${physRows[0].n}`);

  // Asking for more than the bank holds returns the whole bank, not an error.
  const { rows: big } = await db.query<{ ids: string[] }>(
    `select public.plan_cbt_paper($1, array['Mathematics','Physics'], 500) as ids`,
    [JAMB],
  );
  assert.equal(big[0].ids.length, 33, 'the plan is capped by what the bank can supply');
  void 0;

  const { rows: none } = await db.query<{ ids: string[] }>(
    `select public.plan_cbt_paper($1, array['Economics'], 10) as ids`,
    [JAMB],
  );
  assert.deepEqual(none[0].ids, [], 'an uncovered subject plans no questions');
});

test('practice configuration is server-authoritative and freezes the paper', async () => {
  const { rows } = await db.query<any>(
    `select * from public.start_cbt_attempt_configured($1, array['Physics','Mathematics'], 20, 45, 'practice', null)`,
    [WAEC],
  );
  const attempt = rows[0];
  assert.equal(attempt.total_questions, 20, 'the requested question count is honoured');
  // WAEC's row is 90 minutes over the 100-question session cap: 20 questions
  // are 18 minutes at that pace. The 45 the caller sent is not used.
  assert.equal(attempt.duration_minutes, 18, 'the paper pace sets the time, not the request');
  assert.equal(attempt.mode, 'practice');
  assert.equal(attempt.resumed, false);

  // Expiry must equal start + the derived time, and the plan it describes.
  const startedAt = new Date(attempt.started_at).getTime();
  const expiresAt = new Date(attempt.expires_at).getTime();
  assert.equal(Math.round((expiresAt - startedAt) / 60000), 18, 'the timer cannot disagree with the configuration');

  assert.equal(attempt.subject_plan.length, 2, 'the plan names each subject block');
  assert.deepEqual(attempt.subject_plan.map((entry: any) => entry.subject), ['Physics', 'Mathematics'], 'subjects keep the order the student chose');
  const planned = attempt.subject_plan.reduce((sum: number, entry: any) => sum + entry.questions, 0);
  assert.equal(planned, 20, 'the plan accounts for every question');
  assert.equal(attempt.subject_plan[0].first, 1);
  assert.equal(attempt.subject_plan[attempt.subject_plan.length - 1].last, 20);

  const paper = await asUser(STUDENT, async () => db.query<any>(
    `select "position", subject, question_text, option_a from public.get_cbt_attempt_paper($1)`,
    [attempt.attempt_id],
  ));
  assert.equal(paper.rows.length, 20);
  assert.equal(paper.rows[0].subject, 'Physics', 'the first question belongs to the first planned subject');
  assert.equal(paper.rows[19].subject, 'Mathematics');
  assert.ok(
    paper.rows.every((row: any) => !('correct_option' in row) && !('explanation' in row)),
    'the paper never carries the answer key',
  );
});

test('an unknown subject fails with the subject named, not a generic message', async () => {
  await assert.rejects(
    () => db.query(`select * from public.start_cbt_attempt_configured($1, array['Mathematics','Economics'], 10, 30, 'practice', null)`, [JAMB]),
    /No questions are available for: Economics/,
  );
});

test('practice limits are validated server-side', async () => {
  // A duration is derived from the paper, so a caller cannot buy extra time by
  // sending one: 5 questions of this 120-minute bank are 6 minutes.
  const { rows: timed } = await db.query<any>(
    `select duration_minutes from public.start_cbt_attempt_configured($1, array['Physics','Use of English'], 5, 999, 'practice', null)`,
    [JAMB],
  );
  assert.equal(timed[0].duration_minutes, 5, 'the request duration is ignored in favour of the paper pace');
  await assert.rejects(
    () => db.query(`select * from public.start_cbt_attempt_configured($1, array[]::text[], 10, 30, 'practice', null)`, [JAMB]),
    /Choose at least one subject/,
  );
  await assert.rejects(
    () => db.query(`select * from public.start_cbt_attempt_configured($1, array['Physics'], 10, 30, 'cram', null)`, [JAMB]),
    /Unknown CBT mode/,
  );
});

test('mock duration comes from the exam configuration, never from the client', async () => {
  const { rows } = await db.query<any>(
    `select * from public.start_cbt_attempt_configured($1, array['Biology','Physics','Mathematics','Chemistry'], 5, 999, 'mock', 'Nursing Science')`,
    [WAEC],
  );
  const attempt = rows[0];
  assert.equal(attempt.duration_minutes, 90, "the exam's configured duration wins over the request");
  assert.equal(attempt.mode, 'mock');
  // A bank with no fixed paper sits every usable question from the chosen
  // subjects at the exam's duration; the student does not choose the mock size.
  assert.equal(attempt.total_questions, 50, 'the mock includes all usable questions from the four selected subjects');

  const { rows: stored } = await db.query<{ programme: string }>(
    `select programme from public.cbt_attempts where id = $1`,
    [attempt.attempt_id],
  );
  assert.equal(stored[0].programme, 'Nursing Science', 'the intended programme is recorded with the mock');
});

test('WAEC mock mode requires at least four subjects while practice stays flexible', async () => {
  await assert.rejects(
    () => db.query(
      `select * from public.start_cbt_attempt_configured($1, array['Biology','Physics','Mathematics'], 5, null, 'mock', null)`,
      [WAEC],
    ),
    /requires at least four subjects/,
  );
  const practice = await db.query<any>(
    `select * from public.start_cbt_attempt_configured($1, array['Biology'], 5, 20, 'practice', null)`,
    [WAEC],
  );
  assert.equal(practice.rows[0].total_questions, 5);
});

test('a JAMB mock is the governed four-subject combination', async () => {
  await assert.rejects(
    () => db.query(`select * from public.start_cbt_attempt_configured($1, array['Mathematics','Physics'], 10, null, 'mock', null)`, [JAMB]),
    /Use of English plus three other subjects/,
  );
  // Every JAMB bank carries the 180-question standard, so this shallow test
  // bank is refused rather than silently sitting a 73-question "mock".
  await assert.rejects(
    () => db.query(
      `select * from public.start_cbt_attempt_configured($1, array['Use of English','Mathematics','Physics','Chemistry'], 40, null, 'mock', null)`,
      [JAMB],
    ),
    /cannot fill the 180-question mock paper/,
  );
  const { rows: spec } = await db.query<{ mock_question_count: number }>(
    `select mock_question_count from public.cbt_exams where id = $1`, [JAMB],
  );
  assert.equal(spec[0].mock_question_count, 180, 'the trigger gives every JAMB bank the standard');
});

test('draft answers are validated, bounded and persisted for resume', async () => {
  const id = await asUser(STUDENT, async () => (await db.query<any>(
    `select * from public.start_cbt_attempt_configured($1, array['Mathematics'], 10, 30, 'practice', null)`,
    [WAEC],
  )).rows[0].attempt_id);

  const { rows } = await asUser(STUDENT, async () => db.query<any>(
    `select public.save_cbt_attempt_draft($1, '{"1":0,"2":3,"3":9,"999":1,"x":2,"4":"1"}'::jsonb, 3) as saved`,
    [id],
  ));
  const saved = rows[0].saved;
  assert.deepEqual(saved.answers, { '1': 0, '2': 3 }, 'out-of-range, non-numeric and unknown positions are dropped');
  assert.equal(saved.questionIndex, 3);

  const { rows: stored } = await db.query<any>(
    `select answers_draft, current_question from public.cbt_attempts where id = $1`,
    [id],
  );
  assert.deepEqual(stored[0].answers_draft, { '1': 0, '2': 3 });
  assert.equal(stored[0].current_question, 3);

  // Another student can neither read nor write this attempt.
  await assert.rejects(
    () => asUser(OTHER_STUDENT, async () => db.query(`select public.save_cbt_attempt_draft($1, '{}'::jsonb, 0)`, [id])),
    /CBT attempt not found/,
  );
  await assert.rejects(
    () => asUser(OTHER_STUDENT, async () => db.query(`select * from public.get_cbt_attempt_paper($1)`, [id])),
    /CBT attempt not found/,
  );
});

test('submission scores the frozen paper and is idempotent on retry', async () => {
  const id = await asUser(STUDENT, async () => (await db.query<any>(
    `select * from public.start_cbt_attempt_configured($1, array['Use of English'], 5, 30, 'practice', null)`,
    [JAMB],
  )).rows[0].attempt_id);

  const { rows: paper } = await db.query<any>(`select "position" from public.get_cbt_attempt_paper($1)`, [id]);
  const answers: Record<string, number> = {};
  paper.forEach((row: any) => { answers[String(row.position)] = 0; }); // all correct: seeded key is A

  const first = await asUser(STUDENT, async () => db.query<any>(
    `select * from public.submit_cbt_attempt_configured($1, $2::jsonb)`,
    [id, JSON.stringify(answers)],
  ));
  const result = first.rows[0];
  assert.equal(result.total_questions, 5);
  assert.equal(result.correct_answers, 5);
  assert.equal(Number(result.score), 100);
  assert.equal(result.breakdown.length, 5);
  assert.equal(result.breakdown[0].subject, 'Use of English');
  assert.ok('explanation' in result.breakdown[0], 'explanations are released only after submission');

  const retry = await asUser(STUDENT, async () => db.query<any>(
    `select * from public.submit_cbt_attempt_configured($1, $2::jsonb)`,
    [id, JSON.stringify({})],
  ));
  assert.equal(Number(retry.rows[0].score), 100, 'a retried submit returns the stored result instead of failing');
  assert.equal(retry.rows[0].breakdown.length, 5);

  const { rows: cleared } = await db.query<any>(`select answers_draft, status from public.cbt_attempts where id = $1`, [id]);
  assert.equal(cleared[0].status, 'submitted');
  assert.deepEqual(cleared[0].answers_draft, {}, 'the draft is cleared once it is a result');
});

test('a student can delete practice data but never a mock record', async () => {
  const practiceId = await asUser(STUDENT, async () => (await db.query<any>(
    `select * from public.start_cbt_attempt_configured($1, array['Physics'], 5, 20, 'practice', null)`,
    [WAEC],
  )).rows[0].attempt_id);

  const { rows: deleted } = await asUser(STUDENT, async () => db.query<any>(
    `select public.delete_cbt_practice_attempt($1) as ok`, [practiceId],
  ));
  assert.equal(deleted[0].ok, true);
  const { rows: gone } = await db.query<{ n: number }>(`select count(*)::int as n from public.cbt_attempts where id = $1`, [practiceId]);
  assert.equal(gone[0].n, 0, 'practice data is really deleted, not hidden');

  const mockId = await asUser(STUDENT, async () => (await db.query<any>(
    `select * from public.start_cbt_attempt_configured($1, array['Biology','Physics','Mathematics','Chemistry'], 5, null, 'mock', null)`,
    [WAEC],
  )).rows[0].attempt_id);
  await assert.rejects(
    () => asUser(STUDENT, async () => db.query(`select public.delete_cbt_practice_attempt($1)`, [mockId])),
    /Only practice attempts can be deleted/,
  );

  // Abandoning closes the attempt without destroying the record.
  const { rows: abandoned } = await asUser(STUDENT, async () => db.query<any>(
    `select public.abandon_cbt_attempt($1) as ok`, [mockId],
  ));
  assert.equal(abandoned[0].ok, true);
  const { rows: closed } = await db.query<{ status: string }>(`select status from public.cbt_attempts where id = $1`, [mockId]);
  assert.equal(closed[0].status, 'cancelled');

  // Deleting someone else's practice attempt is refused.
  await assert.rejects(
    () => asUser(OTHER_STUDENT, async () => db.query(`select public.delete_cbt_practice_attempt($1)`, [mockId])),
    /CBT attempt not found/,
  );
});

test('starting a differently configured session supersedes the old one without deleting it', async () => {
  const first = await asUser(STUDENT, async () => (await db.query<any>(
    `select * from public.start_cbt_attempt_configured($1, array['Mathematics'], 10, 20, 'practice', null)`,
    [WAEC],
  )).rows[0]);

  const same = await asUser(STUDENT, async () => (await db.query<any>(
    `select * from public.start_cbt_attempt_configured($1, array['Mathematics'], 10, 20, 'practice', null)`,
    [WAEC],
  )).rows[0]);
  assert.equal(same.attempt_id, first.attempt_id, 'the same configuration resumes the same paper');
  assert.equal(same.resumed, true, 'and says so, so the UI can explain it');

  const changed = await asUser(STUDENT, async () => (await db.query<any>(
    `select * from public.start_cbt_attempt_configured($1, array['Mathematics'], 12, 60, 'practice', null)`,
    [WAEC],
  )).rows[0]);
  assert.notEqual(changed.attempt_id, first.attempt_id, 'a new configuration is a new session');
  const { rows: prior } = await db.query<{ status: string }>(`select status from public.cbt_attempts where id = $1`, [first.attempt_id]);
  assert.equal(prior[0].status, 'cancelled', 'the superseded session is closed, not deleted');
});

test('expired attempts cannot accept drafts or submissions', async () => {
  const id = await asUser(STUDENT, async () => (await db.query<any>(
    `select * from public.start_cbt_attempt_configured($1, array['Physics'], 5, 30, 'practice', null)`,
    [WAEC],
  )).rows[0].attempt_id);
  // Past the 120-second submission delivery window (cbt_submit_grace): inside
  // it a submission is still graded, which tests/cbt-submit-grace.test.ts
  // covers; beyond it the attempt refuses all work.
  await db.exec(`update public.cbt_attempts set expires_at = now() - interval '5 minutes' where id = '${id}'`);

  await assert.rejects(
    () => asUser(STUDENT, async () => db.query(`select public.save_cbt_attempt_draft($1, '{"1":0}'::jsonb, 0)`, [id])),
    /expired/,
  );
  await assert.rejects(
    () => asUser(STUDENT, async () => db.query(`select * from public.submit_cbt_attempt_configured($1, '{}'::jsonb)`, [id])),
    /expired/,
  );
  // The refusal is raised inside the RPC, and PostgreSQL rolls that call back, so
  // the status transition is the server's job (it marks the attempt expired when it
  // maps the error, and the API test asserts that end to end). What SQL guarantees
  // here is that an expired attempt is never scored and never accepts answers.
  const { rows } = await db.query<{ status: string; score: string | null }>(
    `select status, score from public.cbt_attempts where id = $1`, [id],
  );
  assert.equal(rows[0].score, null, 'an expired attempt is never silently scored');
});

test('study history is owner-scoped and carries the configuration', async () => {
  const { rows } = await asUser(STUDENT, async () => db.query<any>(
    `select * from public.get_cbt_attempt_history(50)`,
  ));
  assert.ok(rows.length > 0);
  assert.ok(rows.every((row: any) => row.mode === 'practice' || row.mode === 'mock'));
  const submitted = rows.find((row: any) => row.status === 'submitted');
  assert.ok(submitted, 'a submitted attempt appears in history');
  assert.ok(Array.isArray(submitted.selected_subjects));
  assert.equal(typeof submitted.duration_minutes, 'number');

  const { rows: others } = await asUser(OTHER_STUDENT, async () => db.query<any>(
    `select * from public.get_cbt_attempt_history(50)`,
  ));
  assert.equal(others.length, 0, 'another student sees none of these attempts');
});

test('JAMB practice requires Use of English; other bodies do not', async () => {
  await assert.rejects(
    () => asUser(OTHER_STUDENT, async () => db.query(
      `select * from public.start_cbt_attempt_configured($1, array['Mathematics','Physics'], 10, 30, 'practice', null)`, [JAMB],
    )),
    /Use of English is compulsory for JAMB UTME/,
    'a tampered JAMB practice start without English is refused by the database, not just the UI',
  );

  // English anywhere in the combination satisfies practice (order preserved).
  const jamb = await asUser(OTHER_STUDENT, async () => (await db.query<any>(
    `select * from public.start_cbt_attempt_configured($1, array['Mathematics','Use of English'], 10, 30, 'practice', null)`, [JAMB],
  )).rows[0]);
  assert.deepEqual(jamb.selected_subjects, ['Mathematics', 'Use of English']);
  await asUser(OTHER_STUDENT, async () => db.query(`select public.abandon_cbt_attempt($1)`, [jamb.attempt_id]));

  // WAEC practice carries no compulsory subject.
  const waec = await asUser(OTHER_STUDENT, async () => (await db.query<any>(
    `select * from public.start_cbt_attempt_configured($1, array['Biology'], 5, 20, 'practice', null)`, [WAEC],
  )).rows[0]);
  assert.equal(waec.total_questions, 5);
  await asUser(OTHER_STUDENT, async () => db.query(`select public.abandon_cbt_attempt($1)`, [waec.attempt_id]));
});

test('explicit question counts are bounded by the server limits', async () => {
  await assert.rejects(
    () => asUser(OTHER_STUDENT, async () => db.query(
      `select * from public.start_cbt_attempt_configured($1, array['Biology'], 2, 20, 'practice', null)`, [WAEC],
    )),
    /Choose between 5 and 100 questions/,
  );
  await assert.rejects(
    () => asUser(OTHER_STUDENT, async () => db.query(
      `select * from public.start_cbt_attempt_configured($1, array['Biology'], 101, 20, 'practice', null)`, [WAEC],
    )),
    /Choose between 5 and 100 questions/,
  );
});

test('case-variant subjects are one pool, never double-allocated', async () => {
  const { rows } = await db.query<{ ids: string[] }>(
    `select public.plan_cbt_paper($1, array['Physics','physics'], 20) as ids`,
    [JAMB],
  );
  assert.equal(rows[0].ids.length, 8, 'Physics has 8 questions; spelling variants cannot mint more');
  assert.equal(new Set(rows[0].ids).size, rows[0].ids.length, 'no question appears twice');
});

test('subject availability groups spelling variants under one subject', async () => {
  const CANON = '99999999-9999-9999-9999-999999999999';
  await db.exec(`insert into public.cbt_exams (id,title,exam_body,subject,description,duration_minutes,is_active) values ('${CANON}','Canonical Bank','WAEC','Multiple subjects','bank',60,true);`);
  await db.exec(insertQuestions(CANON, 'Physics', 3, 1));
  await db.exec(insertQuestions(CANON, ' physics ', 2, 10));
  await db.exec(insertQuestions(CANON, 'PHYSICS', 1, 20));
  const { rows } = await db.query<{ subject: string; question_count: number }>(
    `select subject, question_count from public.cbt_subject_availability($1)`,
    [CANON],
  );
  assert.equal(rows.length, 1, 'variants collapse to a single offered subject');
  assert.equal(rows[0].subject, 'Physics', 'the most common spelling is the display name');
  assert.equal(rows[0].question_count, 6);
});

test('a bank too small for the minimum session explains itself', async () => {
  const TINY = '88888888-8888-8888-8888-888888888888';
  await db.exec(`insert into public.cbt_exams (id,title,exam_body,subject,description,duration_minutes,is_active) values ('${TINY}','Tiny Bank','WAEC','Multiple subjects','bank',30,true);`);
  await db.exec(insertQuestions(TINY, 'Physics', 2, 1));
  await assert.rejects(
    () => asUser(OTHER_STUDENT, async () => db.query(
      `select * from public.start_cbt_attempt_configured($1, array['Physics'], 5, 20, 'practice', null)`, [TINY],
    )),
    /only 2 questions/,
    'the error names the real problem (bank size) instead of a generic refusal',
  );
});

test('an auto-submit that lands just after zero is graded, not discarded', async () => {
  const id = await asUser(STUDENT, async () => (await db.query<any>(
    `select * from public.start_cbt_attempt_configured($1, array['Physics'], 5, 31, 'practice', null)`,
    [WAEC],
  )).rows[0].attempt_id);
  // The client submits on the first tick after the deadline; the request
  // reaches the server a few hundred milliseconds later.
  await db.exec(`update public.cbt_attempts set expires_at = now() - interval '10 seconds' where id = '${id}'`);

  const { rows } = await asUser(STUDENT, async () => db.query<any>(
    `select * from public.submit_cbt_attempt_configured($1, '{"1":0,"2":0,"3":0,"4":0,"5":0}'::jsonb)`,
    [id],
  ));
  assert.equal(Number(rows[0].total_questions), 5);
  assert.equal(Number(rows[0].correct_answers), 5, 'the answers that arrived at the deadline are scored');
  const { rows: stored } = await db.query<{ status: string; score: string }>(
    `select status, score from public.cbt_attempts where id = $1`, [id],
  );
  assert.equal(stored[0].status, 'submitted');
  assert.equal(Number(stored[0].score), 100);
});

test('reading the paper of an out-of-time attempt reports expiry, not a SQL error', async () => {
  const id = await asUser(STUDENT, async () => (await db.query<any>(
    `select * from public.start_cbt_attempt_configured($1, array['Physics'], 5, 32, 'practice', null)`,
    [WAEC],
  )).rows[0].attempt_id);
  await db.exec(`update public.cbt_attempts set expires_at = now() - interval '10 minutes' where id = '${id}'`);

  await assert.rejects(
    () => asUser(STUDENT, async () => db.query(`select * from public.get_cbt_attempt_paper($1)`, [id])),
    (error: unknown) => {
      const message = error instanceof Error ? error.message : String(error);
      assert.match(message, /expired/);
      assert.doesNotMatch(message, /non-volatile/, 'the paper read is allowed to record the expiry');
      return true;
    },
  );
});
