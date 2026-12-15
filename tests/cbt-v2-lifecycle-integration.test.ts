import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { PGlite } from '@electric-sql/pglite';
import { applyMigrations } from '../scripts/replay';

const STUDENT = 'a1000000-0000-4000-8000-000000000001';
const OTHER = 'a1000000-0000-4000-8000-000000000002';
const SUBMITTER = 'a1000000-0000-4000-8000-000000000003';
const DEADLINE_STUDENT = 'a1000000-0000-4000-8000-000000000004';
const EXAM = 'b1000000-0000-4000-8000-000000000001';
const KEY = (n: number) => `c1000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
let db: PGlite;
let questions: string[];

async function asUser<T>(user: string, action: () => Promise<T>): Promise<T> {
  await db.exec('set role authenticated');
  try {
    await db.query("select set_config('request.jwt.claim.sub',$1,false)", [user]);
    return await action();
  } finally { await db.exec('reset role'); }
}
async function start(user = STUDENT) {
  return asUser(user, async () => (await db.query<any>(
    `select * from public.cbt_v2_start_gateway($1,array['Mathematics'],5,25,'practice',null)`, [EXAM],
  )).rows[0]);
}
async function session(user: string, attempt: string, requestKey: string, takeover: boolean) {
  return asUser(user, async () => (await db.query<{ result: any }>(
    'select public.cbt_v2_session_gateway($1,$2,$3) as result', [attempt, requestKey, takeover],
  )).rows[0].result);
}
async function answer(user: string, attempt: string, question: string, selected: number | null, revision: number, key: string, lease: any) {
  return asUser(user, async () => (await db.query<{ result: any }>(
    'select public.cbt_v2_answer_gateway($1,$2,$3,$4,$5,$6,$7) as result',
    [attempt, question, selected, revision, key, lease.sessionId, lease.generation],
  )).rows[0].result);
}
async function finalize(user: string, attempt: string, revision: number, key: string, lease: any) {
  return asUser(user, async () => (await db.query<{ result: any }>(
    'select public.cbt_v2_finalize_gateway($1,$2,$3,$4,$5) as result',
    [attempt, revision, key, lease.sessionId, lease.generation],
  )).rows[0].result);
}
async function markReview(user: string, attempt: string, question: string, marked: boolean, revision: number, key: string, lease: any) {
  return asUser(user, async () => (await db.query<{ result: any }>(
    'select public.cbt_v2_review_gateway($1,$2,$3,$4,$5,$6,$7) as result',
    [attempt, question, marked, revision, key, lease.sessionId, lease.generation],
  )).rows[0].result);
}

before(async () => {
  db = new PGlite();
  await applyMigrations(db);
  await db.exec(`
    insert into auth.users(id,email,raw_user_meta_data) values
      ('${STUDENT}','v2-student@synthetic.test','{}'),('${OTHER}','v2-other@synthetic.test','{}'),
      ('${SUBMITTER}','v2-submit@synthetic.test','{}'),('${DEADLINE_STUDENT}','v2-deadline@synthetic.test','{}');
    insert into public.cbt_exams(id,title,exam_body,subject,description,duration_minutes,is_active)
      values ('${EXAM}','V2 integration test bank','WAEC','Mathematics','synthetic integration fixture',30,true);
    insert into public.cbt_bank_security(exam_id,visibility) values ('${EXAM}','public');
    insert into public.exam_questions(
      id,exam_id,subject,question_text,option_a,option_b,option_c,option_d,correct_option,marks,position,
      review_status,answer_verification_status,question_verification_status,
      question_verified_by,question_verified_at,answer_verified_by,answer_verified_at
    )
    select md5('v2-lifecycle-'||n::text)::uuid,'${EXAM}','Mathematics','Synthetic question '||n,
      'A','B','C','D','A',1,n,'approved','verified','approved_for_publication',
      '${STUDENT}',now(),'${STUDENT}',now()
    from generate_series(1,5) n;
  `);
  questions = (await db.query<{ id: string }>('select id from public.exam_questions where exam_id=$1 order by position', [EXAM])).rows.map(row => row.id);
});

after(async () => { if (db) await db.close(); });

async function resetStudentAttempt(user = STUDENT) {
  // The protocol fence allows retained V2 attempts to be removed only by the
  // narrow database executor; this is synthetic fixture cleanup, not a client path.
  await db.exec('set role cbt_v2_executor');
  try {
    await db.query('delete from public.cbt_attempts where user_id=$1 and exam_id=$2', [user, EXAM]);
  } finally {
    await db.exec('reset role');
  }
}

test('start/resume, takeover, simultaneous revisions and operation retries are serialized', async () => {
  await resetStudentAttempt();
  const first = await start();
  const resumed = await start();
  assert.equal(resumed.attempt_id, first.attempt_id);
  assert.equal(resumed.protocol, 'v2');
  assert.equal(resumed.resumed, true);
  assert.equal(new Date(resumed.expires_at).getTime(), new Date(first.expires_at).getTime());

  const deviceA = await session(STUDENT, first.attempt_id, KEY(1), false);
  assert.equal(deviceA.outcome, 'created');
  const sameDeviceRetry = await session(STUDENT, first.attempt_id, KEY(1), false);
  assert.equal(sameDeviceRetry.outcome, 'resumed');
  assert.equal(sameDeviceRetry.sessionId, deviceA.sessionId);

  const outcomes = await Promise.all([
    answer(STUDENT, first.attempt_id, questions[0], 0, 0, KEY(2), deviceA),
    answer(STUDENT, first.attempt_id, questions[1], 1, 0, KEY(3), deviceA),
  ]);
  assert.deepEqual(outcomes.map(row => row.outcome).sort(), ['accepted', 'conflict']);
  const accepted = outcomes.find(row => row.outcome === 'accepted')!;
  const acceptedKey = outcomes[0].outcome === 'accepted' ? KEY(2) : KEY(3);
  const duplicate = await answer(STUDENT, first.attempt_id,
    acceptedKey === KEY(2) ? questions[0] : questions[1],
    acceptedKey === KEY(2) ? 0 : 1, 0, acceptedKey, deviceA);
  assert.equal(duplicate.outcome, 'replayed');
  assert.equal(duplicate.acceptedRevision, accepted.acceptedRevision);
  const stale = await answer(STUDENT, first.attempt_id,
    acceptedKey === KEY(2) ? questions[1] : questions[0],
    acceptedKey === KEY(2) ? 1 : 0, 0, KEY(4), deviceA);
  assert.equal(stale.outcome, 'conflict');
  assert.equal(stale.revision, 1);

  const blocked = await session(STUDENT, first.attempt_id, KEY(5), false);
  assert.equal(blocked.outcome, 'takeover_required');
  const deviceB = await session(STUDENT, first.attempt_id, KEY(6), true);
  assert.equal(deviceB.outcome, 'taken_over');
  assert.equal(deviceB.generation, deviceA.generation + 1);
  await assert.rejects(answer(STUDENT, first.attempt_id, questions[2], 2, 1, KEY(7), deviceA), /writing session.*revoked|session.*active/i);

  const nextQuestion = acceptedKey === KEY(2) ? questions[1] : questions[0];
  const fresh = await answer(STUDENT, first.attempt_id, nextQuestion, 2, 1, KEY(8), deviceB);
  assert.equal(fresh.outcome, 'accepted');
  assert.equal(fresh.revision, 2);
});

test('review marks are leased, idempotent, separate from answer revision, and included at submission', async () => {
  await resetStudentAttempt();
  const attempt = await start();
  const lease = await session(STUDENT, attempt.attempt_id, KEY(41), false);
  const first = await markReview(STUDENT, attempt.attempt_id, questions[0], true, 0, KEY(42), lease);
  assert.equal(first.outcome, 'accepted');
  assert.equal(first.revision, 0, 'review intent must not consume an answer revision');
  assert.deepEqual(first.reviewMarks, { '1': true });
  const replay = await markReview(STUDENT, attempt.attempt_id, questions[0], true, 0, KEY(42), lease);
  assert.equal(replay.outcome, 'replayed');

  const saved = await answer(STUDENT, attempt.attempt_id, questions[0], 0, 0, KEY(43), lease);
  assert.equal(saved.outcome, 'accepted');
  assert.equal(saved.revision, 1);
  const unmarked = await markReview(STUDENT, attempt.attempt_id, questions[0], false, 1, KEY(44), lease);
  assert.equal(unmarked.outcome, 'accepted');
  assert.equal(unmarked.revision, 1);
  assert.deepEqual(unmarked.reviewMarks, {});
  const markedAgain = await markReview(STUDENT, attempt.attempt_id, questions[0], true, 1, KEY(45), lease);
  assert.equal(markedAgain.outcome, 'accepted');
  assert.equal(markedAgain.revision, 1);

  const result = await finalize(STUDENT, attempt.attempt_id, 1, KEY(46), lease);
  assert.equal(result.outcome, 'submitted');
  assert.deepEqual(result.result.reviewMarks, { '1': true });

  await resetStudentAttempt();
  await db.query('update public.cbt_exams set calculator_allowed=true where id=$1', [EXAM]);
  const calculatorAttempt = await start();
  assert.equal((await db.query<{ calculator_allowed: boolean }>('select calculator_allowed from public.cbt_attempts where id=$1', [calculatorAttempt.attempt_id])).rows[0].calculator_allowed, true);
  await db.query('update public.cbt_exams set calculator_allowed=false where id=$1', [EXAM]);
  assert.equal((await db.query<{ calculator_allowed: boolean }>('select calculator_allowed from public.cbt_attempts where id=$1', [calculatorAttempt.attempt_id])).rows[0].calculator_allowed, true, 'the attempt rule is frozen at creation');
});

test('lease-gated submission scores accepted server state once and denies cross-student calls', async () => {
  await resetStudentAttempt(SUBMITTER);
  const attempt = await start(SUBMITTER);
  const device = await session(SUBMITTER, attempt.attempt_id, KEY(11), false);
  const saved = await answer(SUBMITTER, attempt.attempt_id, questions[0], 0, 0, KEY(12), device);
  assert.equal(saved.outcome, 'accepted');

  const staleSubmit = await finalize(SUBMITTER, attempt.attempt_id, 0, KEY(13), device);
  assert.equal(staleSubmit.outcome, 'conflict');
  const submitted = await finalize(SUBMITTER, attempt.attempt_id, 1, KEY(14), device);
  assert.equal(submitted.outcome, 'submitted');
  assert.equal(submitted.result.correct_answers, 1);
  assert.equal(submitted.result.total_questions, 5);
  const repeated = await finalize(SUBMITTER, attempt.attempt_id, 1, KEY(14), device);
  assert.equal(repeated.outcome, 'replayed');
  assert.deepEqual(repeated.result, submitted.result);
  const anotherSubmit = await finalize(SUBMITTER, attempt.attempt_id, 1, KEY(15), device);
  assert.equal(anotherSubmit.outcome, 'already_submitted');

  await assert.rejects(session(OTHER, attempt.attempt_id, KEY(16), true), /attempt not found/i);
  await assert.rejects(answer(OTHER, attempt.attempt_id, questions[1], 1, 1, KEY(17), device), /attempt not found/i);
  await assert.rejects(finalize(OTHER, attempt.attempt_id, 1, KEY(18), device), /attempt not found/i);
  const otherStart = await start(OTHER);
  assert.notEqual(otherStart.attempt_id, attempt.attempt_id);
});

test('a held frozen question is not served on V2 resume and cannot accept writes or finalize', async () => {
  await resetStudentAttempt(STUDENT);
  const attempt = await start(STUDENT);
  const lease = await session(STUDENT, attempt.attempt_id, KEY(31), false);
  await db.query("update public.exam_questions set review_status='needs_review' where id=$1", [questions[0]]);
  await assert.rejects(
    () => answer(STUDENT, attempt.attempt_id, questions[1], 1, 0, KEY(32), lease),
    /draft or frozen paper requires review/i,
  );
  await assert.rejects(
    () => finalize(STUDENT, attempt.attempt_id, 0, KEY(33), lease),
    /draft or frozen paper requires review/i,
  );
  assert.equal((await db.query<{ status: string; score: number | null }>('select status,score from public.cbt_attempts where id=$1', [attempt.attempt_id])).rows[0].status, 'in_progress');
  // Other tests' synthetic V2 attempts also freeze the shared bank fixture;
  // clear the fixture under the executor role before restoring this test row.
  await db.exec('set role cbt_v2_executor');
  try {
    await db.query('delete from public.cbt_attempts where exam_id=$1', [EXAM]);
  } finally {
    await db.exec('reset role');
  }
  await db.query("update public.exam_questions set review_status='approved' where id=$1", [questions[0]]);
});

test('deadline expiry rejects answer writes and cannot be extended by takeover or resume', async () => {
  await resetStudentAttempt(DEADLINE_STUDENT);
  const attempt = await start(DEADLINE_STUDENT);
  const device = await session(DEADLINE_STUDENT, attempt.attempt_id, KEY(21), false);
  await db.exec('set session_replication_role = replica');
  await db.query("update public.cbt_attempts set expires_at=clock_timestamp()-interval '1 second' where id=$1", [attempt.attempt_id]);
  await db.exec('set session_replication_role = origin');
  const before = (await db.query<any>('select candidate_answer_revision,answers_draft,expires_at from public.cbt_attempts where id=$1', [attempt.attempt_id])).rows[0];
  const expired = await answer(DEADLINE_STUDENT, attempt.attempt_id, questions[0], 0, 0, KEY(22), device);
  assert.equal(expired.outcome, 'expired');
  const after = (await db.query<any>('select candidate_answer_revision,answers_draft,expires_at from public.cbt_attempts where id=$1', [attempt.attempt_id])).rows[0];
  assert.equal(after.candidate_answer_revision, before.candidate_answer_revision);
  assert.deepEqual(after.answers_draft, before.answers_draft);
  const takeover = await session(DEADLINE_STUDENT, attempt.attempt_id, KEY(23), true);
  assert.equal(takeover.outcome, 'taken_over');
  const afterTakeover = (await db.query<any>('select expires_at from public.cbt_attempts where id=$1', [attempt.attempt_id])).rows[0];
  assert.equal(new Date(after.expires_at).getTime(), new Date(before.expires_at).getTime());
  assert.equal(new Date(afterTakeover.expires_at).getTime(), new Date(after.expires_at).getTime());
});
