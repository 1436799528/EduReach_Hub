import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { PGlite } from '@electric-sql/pglite';
import { applyMigrations } from '../scripts/replay';

const STUDENT = 'a1111111-1111-4111-8111-111111111111';
const EXAM = 'b1111111-1111-4111-8111-111111111111';
const QUESTIONER = 'c1111111-1111-4111-8111-111111111111';
let db: PGlite;

async function asStudent<T>(run: () => Promise<T>): Promise<T> {
  await db.exec('set role authenticated');
  try {
    await db.query("select set_config('request.jwt.claim.sub',$1,false)", [STUDENT]);
    return await run();
  } finally {
    await db.exec('reset role');
  }
}

before(async () => {
  db = new PGlite();
  await applyMigrations(db);
  await db.exec(`
    insert into auth.users(id,email,raw_user_meta_data) values ('${STUDENT}','student@synthetic.test','{}');
    insert into public.cbt_exams(id,title,exam_body,subject,description,duration_minutes,is_active)
      values ('${EXAM}','V2 public test bank','WAEC','Mathematics','synthetic fixture',30,true);
    insert into public.cbt_bank_security(exam_id,visibility) values ('${EXAM}','public');
    insert into public.exam_questions(
      id,exam_id,subject,question_text,option_a,option_b,option_c,option_d,correct_option,marks,position,
      review_status,answer_verification_status,question_verification_status,
      question_verified_by,question_verified_at,answer_verified_by,answer_verified_at
    )
    select md5('${QUESTIONER}'||n::text)::uuid, '${EXAM}', 'Mathematics', 'Synthetic question '||n,
      'A','B','C','D','A',1,n,'approved','verified','approved_for_publication',
      '${STUDENT}',now(),'${STUDENT}',now()
    from generate_series(1,5) n;
  `);
});

after(async () => { if (db) await db.close(); });

test('authenticated V2 gateway starts/resumes only public-bank attempts with stored protocol identity', async () => {
  const first = await asStudent(async () => (await db.query<any>(
    `select * from public.cbt_v2_start_gateway($1,array['Mathematics'],5,25,'practice',null)`, [EXAM],
  )).rows[0]);
  assert.equal(first.protocol, 'v2');
  assert.equal(first.total_questions, 5);
  assert.equal(first.duration_minutes, 5, 'practice duration follows the server bank pace, not the supplied override');
  assert.equal(first.resumed, false);

  const resumed = await asStudent(async () => (await db.query<any>(
    `select * from public.cbt_v2_start_gateway($1,array['Mathematics'],5,25,'practice',null)`, [EXAM],
  )).rows[0]);
  assert.equal(resumed.attempt_id, first.attempt_id);
  assert.equal(resumed.protocol, 'v2');
  assert.equal(resumed.resumed, true);
  const stored = await db.query<any>('select protocol,expires_at from public.cbt_attempts where id=$1', [first.attempt_id]);
  assert.equal(stored.rows[0].protocol, 'v2');
  assert.equal(new Date(stored.rows[0].expires_at).getTime(), new Date(first.expires_at).getTime(), 'resume preserves the original server deadline');
  await assert.rejects(asStudent(() => db.query(
    `select * from public.start_cbt_attempt_configured($1,array['Mathematics'],5,25,'practice',null)`, [EXAM],
  )), /protocol mismatch/i, 'legacy starts cannot resume or replace a V2 attempt');
});

test('legacy all-bank start/scoring RPCs and internal V2 executors are not authenticated bypasses', async () => {
  const { rows } = await db.query<{ start_old: boolean; start_subjects_old: boolean; submit_old: boolean; submit_subjects_old: boolean; internal_start: boolean; v2_executor_start: boolean }>(`
    select
      has_function_privilege('authenticated','public.start_cbt_attempt(uuid)','execute') as start_old,
      has_function_privilege('authenticated','public.start_cbt_attempt_for_subjects(uuid,text[])','execute') as start_subjects_old,
      has_function_privilege('authenticated','public.submit_cbt_attempt(uuid,uuid,jsonb)','execute') as submit_old,
      has_function_privilege('authenticated','public.submit_cbt_attempt_for_subjects(uuid,uuid,jsonb)','execute') as submit_subjects_old,
      has_function_privilege('authenticated','public.cbt_start_configured_internal(uuid,text[],integer,integer,text,text,text)','execute') as internal_start,
      has_function_privilege('authenticated','public.cbt_start_attempt_v2(uuid,text[],integer,integer,text,text)','execute') as v2_executor_start
  `);
  assert.deepEqual(rows[0], {
    start_old: false, start_subjects_old: false, submit_old: false,
    submit_subjects_old: false, internal_start: false, v2_executor_start: false,
  });
  await db.exec('set role authenticated');
  try {
    await db.query("select set_config('request.jwt.claim.sub',$1,false)", [STUDENT]);
    await assert.rejects(db.query('select * from public.start_cbt_attempt($1)', [EXAM]), /permission denied/i);
    await assert.rejects(db.query('select * from public.submit_cbt_attempt($1,$2,$3::jsonb)', [STUDENT, EXAM, '{}']), /permission denied/i);
  } finally { await db.exec('reset role'); }
});

test('anonymous access, restricted banks and unknown banks fail closed', async () => {
  await db.exec('set role anon');
  try {
    await assert.rejects(db.query('select public.cbt_v2_public_bank_access($1)', [EXAM]), /permission denied/i);
  } finally { await db.exec('reset role'); }

  await db.query("update public.cbt_bank_security set visibility='restricted' where exam_id=$1", [EXAM]);
  await assert.rejects(asStudent(() => db.query(
    `select * from public.cbt_v2_start_gateway($1,array['Mathematics'],5,25,'practice',null)`, [EXAM],
  )), /not available/i);
  await db.query('delete from public.cbt_bank_security where exam_id=$1', [EXAM]);
  await assert.rejects(asStudent(() => db.query(
    `select * from public.cbt_v2_start_gateway($1,array['Mathematics'],5,25,'practice',null)`, [EXAM],
  )), /not available/i);
});
