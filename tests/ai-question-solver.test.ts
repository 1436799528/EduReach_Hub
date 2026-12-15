import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { PGlite } from '@electric-sql/pglite';
import { applyMigrations } from '../scripts/replay';
import { AiQuestionSolverError, questionHasVisualReference, solveQuestionWithAi, type SolverQuestion } from '../src/server/aiQuestionSolver';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const migration = readFileSync(resolve(root, 'supabase/migrations/20261208194000_ai_question_solver_and_completed_review.sql'), 'utf8');
const resultPage = readFileSync(resolve(root, 'pages/CbtResultsPage.tsx'), 'utf8');
const reviewPage = readFileSync(resolve(root, 'src/lib/api.ts'), 'utf8');
const routes = readFileSync(resolve(root, 'src/server/aiQuestionSolverRoutes.ts'), 'utf8');

const objective: SolverQuestion = {
  id: 'q-1', exam_id: 'exam-1', subject: 'Physics', exam_body: 'JAMB', question_text: 'What is the SI unit of force?',
  option_a: 'Joule', option_b: 'Newton', option_c: 'Watt', option_d: 'Pascal', correct_option: 'B',
  answer_verification_status: 'verified', answer_verified_by: 'reviewer-1', answer_verified_at: '2026-01-01T00:00:00Z',
};
const reasoning = {
  principle: 'Force is measured in newtons.', derivation: 'Use the SI definition of force.',
  formulaeCalculationsUnits: 'F = ma; kg·m/s² = N.', optionReasoning: 'B is the force unit; the others measure energy, power, and pressure.',
  assumptions: 'The question asks for the SI derived unit.', practicalCrossCheck: 'A 1 kg mass accelerated at 1 m/s² experiences 1 N.',
};
const structured = (patch: Record<string, unknown> = {}) => ({
  proposedOption: 'B', proposedAnswerText: null,
  explanation: 'By Newton’s second law, force equals mass times acceleration. The SI derived unit is the newton.',
  reasoning, ambiguityFlags: [], ...patch,
});

async function withProvider<T>(fn: () => Promise<T>): Promise<T> {
  const old = { provider: process.env.AI_PROVIDER, key: process.env.DEEPSEEK_API_KEY, vision: process.env.AI_QUESTION_SOLVER_VISION_ENABLED };
  process.env.AI_PROVIDER = 'deepseek';
  process.env.DEEPSEEK_API_KEY = 'unit-test-key';
  try { return await fn(); }
  finally {
    if (old.provider === undefined) delete process.env.AI_PROVIDER; else process.env.AI_PROVIDER = old.provider;
    if (old.key === undefined) delete process.env.DEEPSEEK_API_KEY; else process.env.DEEPSEEK_API_KEY = old.key;
    if (old.vision === undefined) delete process.env.AI_QUESTION_SOLVER_VISION_ENABLED; else process.env.AI_QUESTION_SOLVER_VISION_ENABLED = old.vision;
  }
}

function fetchReturning(value: unknown, inspect?: (request: RequestInit) => void): typeof fetch {
  return (async (_input: string | URL | Request, init?: RequestInit) => {
    inspect?.(init || {});
    return new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify(value) } }] }), {
      status: 200, headers: { 'Content-Type': 'application/json' },
    });
  }) as typeof fetch;
}

test('objective solving returns a proposal and flags conflict with an existing verified answer', async () => {
  await withProvider(async () => {
    let sentAuthorization = '';
    const result = await solveQuestionWithAi({ question: objective, existingVerifiedAnswer: 'A', authoritativeKey: 'B' }, fetchReturning(structured(), (request) => {
      sentAuthorization = new Headers(request.headers).get('Authorization') || '';
    }), () => new Date('2026-12-08T00:00:00.000Z'));
    assert.equal(result.solution.proposedOption, 'B');
    assert.equal(result.solution.needsHumanReview, true);
    assert.equal(result.disagreement, true);
    assert.equal(result.existingVerifiedAnswer, 'A');
    assert.equal(result.authoritativeKey, 'B');
    assert.equal(result.model, 'deepseek-flash');
    assert.equal(result.generatedAt, '2026-12-08T00:00:00.000Z');
    assert.equal(sentAuthorization, 'Bearer unit-test-key');
    assert.equal(JSON.stringify(result).includes('unit-test-key'), false);
  });
});

test('calculation questions preserve formula, substitution, units and final explanation', async () => {
  await withProvider(async () => {
    const question = { ...objective, question_text: 'A 2 kg object accelerates at 3 m/s². Find its force.', subject: 'Physics' };
    const result = await solveQuestionWithAi({ question, existingVerifiedAnswer: null, authoritativeKey: null }, fetchReturning(structured({
      proposedOption: 'C', explanation: 'F = ma = 2 kg × 3 m/s² = 6 N.',
      reasoning: { ...reasoning, derivation: 'Substitute mass and acceleration into F = ma.', formulaeCalculationsUnits: 'F = ma = 2 kg × 3 m/s² = 6 kg·m/s² = 6 N.' },
    })));
    assert.match(result.solution.explanation, /2 kg/);
    assert.match(result.solution.reasoning.formulaeCalculationsUnits, /6 N/);
  });
});

test('representative subject cases retain proposal structure without treating mocked output as answer proof', async () => {
  await withProvider(async () => {
    const cases = [
      { subject: 'Mathematics', question: 'Solve 2x + 3 = 11.', proposal: structured({ proposedOption: 'C' }), conflict: true },
      { subject: 'Chemistry', question: 'Which particle has a negative charge?', proposal: structured({ proposedOption: 'A' }), conflict: false },
      { subject: 'Biology', question: 'Which organelle is the primary site of photosynthesis?', proposal: structured({ proposedOption: 'B' }), conflict: false },
      { subject: 'English', question: 'Choose the grammatically correct sentence.', proposal: structured({ proposedOption: 'D' }), conflict: false },
      { subject: 'English', question: 'According to the passage, why did the speaker leave?', proposal: structured({
        proposedOption: null, ambiguityFlags: ['The passage is missing, so the question cannot be resolved from this context.'],
        explanation: 'Insufficient context is available to determine a defensible option.',
      }), conflict: false },
    ];
    for (const item of cases) {
      let submittedPrompt = '';
      const question = { ...objective, subject: item.subject, question_text: item.question };
      const result = await solveQuestionWithAi({
        question,
        existingVerifiedAnswer: item.conflict ? 'A' : null,
        authoritativeKey: item.conflict ? 'B' : null,
      }, fetchReturning(item.proposal, (request) => {
        const body = JSON.parse(String(request.body));
        submittedPrompt = body.messages[1].content;
      }));
      assert.equal(result.solution.needsHumanReview, true);
      assert.match(submittedPrompt, new RegExp(`Subject: ${item.subject}`));
      assert.ok(submittedPrompt.includes(item.question));
      if (item.conflict) {
        assert.equal(result.disagreement, true);
        assert.equal(result.solution.proposedOption, 'C');
      }
      if (item.proposal.proposedOption === null) {
        assert.equal(result.solution.proposedOption, null);
        assert.ok(result.solution.ambiguityFlags.length > 0);
      }
    }
  });
});

test('theory answers use proposed answer text without inventing an MCQ key', async () => {
  await withProvider(async () => {
    const question: SolverQuestion = { ...objective, question_text: 'Explain opportunity cost.', option_a: null, option_b: null, option_c: null, option_d: null, correct_option: null, response_type: 'short_answer' };
    const result = await solveQuestionWithAi({ question, existingVerifiedAnswer: null, authoritativeKey: null }, fetchReturning(structured({
      proposedOption: null, proposedAnswerText: 'The next-best alternative forgone when making a choice.',
      explanation: 'Opportunity cost is the value of the next-best alternative forgone when a scarce resource is allocated.',
    })));
    assert.equal(result.solution.proposedOption, null);
    assert.match(result.solution.proposedAnswerText || '', /next-best alternative/);
  });
});

test('ambiguous or defective questions may be recorded unresolved without a guessed option', async () => {
  await withProvider(async () => {
    const result = await solveQuestionWithAi({ question: objective, existingVerifiedAnswer: null, authoritativeKey: null }, fetchReturning(structured({
      proposedOption: null, ambiguityFlags: ['The question refers to a missing figure; the requested quantity cannot be identified.'],
      explanation: 'Insufficient information is available to determine a defensible option.',
    })));
    assert.equal(result.solution.proposedOption, null);
    assert.equal(result.solution.ambiguityFlags.length, 1);
    assert.equal(result.disagreement, false);
  });
});

test('visual prompts are not sent without explicit vision enablement and actual figure bytes', async () => {
  await withProvider(async () => {
    process.env.AI_QUESTION_SOLVER_VISION_ENABLED = 'false';
    const question = { ...objective, question_text: 'Using the graph above, which value is greatest?' };
    assert.equal(questionHasVisualReference(question), true);
    await assert.rejects(
      solveQuestionWithAi({ question, existingVerifiedAnswer: null, authoritativeKey: null, figureImages: ['data:image/png;base64,AAAA'] }, fetchReturning(structured())),
      (error: unknown) => error instanceof AiQuestionSolverError && error.code === 'visual_unavailable',
    );
  });
});

test('invalid choices and incomplete structured reasoning are rejected before persistence', async () => {
  await withProvider(async () => {
    await assert.rejects(solveQuestionWithAi({ question: objective, existingVerifiedAnswer: null, authoritativeKey: null }, fetchReturning(structured({ proposedOption: 'Z' }))), AiQuestionSolverError);
    await assert.rejects(solveQuestionWithAi({ question: objective, existingVerifiedAnswer: null, authoritativeKey: null }, fetchReturning(structured({ reasoning: { ...reasoning, derivation: '' } }))), AiQuestionSolverError);
  });
});

test('review RPC is owner-only, submitted-only, frozen-paper scoped, and withholds unverified keys', () => {
  assert.match(migration, /a\.user_id = auth\.uid\(\)/);
  assert.match(migration, /a\.status = 'submitted'/);
  assert.match(migration, /unnest\(a\.question_ids\) with ordinality/);
  assert.match(migration, /q\.answer_verification_status = 'verified'/);
  assert.match(migration, /q\.answer_verified_by is not null/);
  assert.match(migration, /then q\.correct_option else null end/);
  assert.match(migration, /grant execute on function public\.get_cbt_result_review\(uuid\) to authenticated/);
});

test('human approval cannot replace a verified key and imported questions remain on official-key review', () => {
  assert.match(migration, /v_question\.answer_verification_status = 'verified'/);
  assert.match(migration, /v_answer <> v_question\.correct_option::text/);
  assert.match(migration, /Imported questions must use the existing source and official-key verification workflow/);
  assert.match(migration, /Submitted attempts already reference this question/);
  assert.match(migration, /grant execute on function public\.admin_review_ai_question_solution[^;]+to service_role/s);
  assert.match(routes, /requireCapability\('cbt\.manage'\)/);
});

test('configured student results do not fall back to client-cached answer keys', () => {
  assert.match(reviewPage, /rpc\('get_cbt_result_review'/);
  assert.match(reviewPage, /Do not fall back to a browser-cached answer breakdown or the older RPC/);
  assert.match(resultPage, /Pending verification/);
  assert.match(resultPage, /'correct', 'Correct'/);
  assert.match(resultPage, /'incorrect', 'Incorrect'/);
  assert.match(resultPage, /'unanswered', 'Unanswered'/);
  assert.match(resultPage, /fetchCbtReviewFigure/);
  assert.match(migration, /a\.status = 'submitted'/);
  assert.doesNotMatch(migration, /update public\.cbt_answers/i);
  assert.doesNotMatch(migration, /update public\.cbt_attempts/i);
});

test('live exams have no result-review disclosure; key corrections remain on the separate regrade route', () => {
  assert.match(migration, /a\.user_id = auth\.uid\(\)/);
  assert.match(migration, /a\.status = 'submitted'/);
  assert.match(migration, /Submitted attempts already reference this question/);
  assert.match(migration, /Use the audited key-correction and regrade workflow/);
  assert.doesNotMatch(routes, /get_cbt_result_review/);
});

test('database review returns only the owner submitted frozen paper, withholds pending keys and preserves saved scores', async () => {
  const db = new PGlite();
  try {
    await applyMigrations(db);
    const student = 'a1000000-0000-4000-8000-000000000001';
    const other = 'a1000000-0000-4000-8000-000000000002';
    const admin = 'a1000000-0000-4000-8000-000000000003';
    const exam = 'b2000000-0000-4000-8000-000000000001';
    const verifiedQuestion = 'c3000000-0000-4000-8000-000000000001';
    const pendingQuestion = 'c3000000-0000-4000-8000-000000000002';
    const proposalQuestion = 'c3000000-0000-4000-8000-000000000003';
    const ownerAttempt = 'd4000000-0000-4000-8000-000000000001';
    const otherAttempt = 'd4000000-0000-4000-8000-000000000002';
    const liveAttempt = 'd4000000-0000-4000-8000-000000000003';
    await db.exec(`
      insert into auth.users(id,email,raw_user_meta_data) values
        ('${student}','student@solver.test','{}'),('${other}','other@solver.test','{}'),('${admin}','admin@solver.test','{}');
      update public.profiles set role='content_editor' where id='${admin}';
      insert into public.cbt_exams(id,title,exam_body,subject,duration_minutes,is_active)
        values ('${exam}','Solver integration','WAEC','Physics',30,true);
      insert into public.exam_questions(
        id,exam_id,subject,question_text,option_a,option_b,option_c,option_d,correct_option,marks,position,
        review_status,question_verification_status,question_verified_by,question_verified_at,
        answer_verification_status,answer_verified_by,answer_verified_at,answer_provenance,explanation
      ) values
        ('${verifiedQuestion}','${exam}','Physics','Verified force question','Newton','Joule','Watt','Pascal','A',2,1,
         'approved','approved_for_publication','${admin}',now(),'verified','${admin}',now(),'HUMAN_VERIFIED','Reviewed explanation.'),
        ('${pendingQuestion}','${exam}','Physics','Pending force question','Newton','Joule','Watt','Pascal','A',2,2,
         'needs_review','human_verified','${admin}',now(),'needs_review',null,null,'UNVERIFIED','Unreviewed text must stay hidden.'),
        ('${proposalQuestion}','${exam}','Physics','Proposal force question','Newton','Joule','Watt','Pascal','A',2,3,
         'needs_review','human_verified','${admin}',now(),'needs_review',null,null,'UNVERIFIED',null);
      insert into public.cbt_attempts(id,user_id,exam_id,status,question_ids,total_questions,correct_answers,score,submitted_at,started_at,expires_at)
        values
        ('${ownerAttempt}','${student}','${exam}','submitted',array['${verifiedQuestion}'::uuid,'${pendingQuestion}'::uuid],2,1,50,now(),now()-interval '20 minutes',now()),
        ('${otherAttempt}','${other}','${exam}','submitted',array['${verifiedQuestion}'::uuid],1,1,100,now(),now()-interval '20 minutes',now()),
        ('${liveAttempt}','${student}','${exam}','in_progress',array['${verifiedQuestion}'::uuid],1,0,null,null,now(),now()+interval '10 minutes');
      insert into public.cbt_answers(attempt_id,question_id,selected_option,is_correct) values
        ('${ownerAttempt}','${verifiedQuestion}','A',true),
        ('${ownerAttempt}','${pendingQuestion}','B',false),
        ('${otherAttempt}','${verifiedQuestion}','A',true);
    `);

    await db.exec('set role authenticated');
    await db.query("select set_config('request.jwt.claim.sub',$1,false)", [student]);
    const ownReview = await db.query<{ question_id: string; selected_option: string | null; verified_correct_option: string | null; explanation: string | null; answer_verified: boolean }>(
      'select * from public.get_cbt_result_review($1) order by position', [ownerAttempt],
    );
    assert.equal(ownReview.rows.length, 2, 'review includes unanswered/pending frozen slots, not just saved answers');
    assert.equal(ownReview.rows[0].question_id, verifiedQuestion);
    assert.equal(ownReview.rows[0].verified_correct_option, 'A');
    assert.equal(ownReview.rows[0].explanation, null, 'legacy answer text is not treated as a reviewed explanation');
    assert.equal(ownReview.rows[0].answer_verified, true);
    assert.equal(ownReview.rows[1].selected_option, 'B');
    assert.equal(ownReview.rows[1].verified_correct_option, null);
    assert.equal(ownReview.rows[1].explanation, null);
    assert.equal(ownReview.rows[1].answer_verified, false);
    assert.equal((await db.query('select * from public.get_cbt_result_review($1)', [otherAttempt])).rows.length, 0,
      'an owner cannot inspect another account’s submitted attempt');
    assert.equal((await db.query('select * from public.get_cbt_result_review($1)', [liveAttempt])).rows.length, 0,
      'an active exam never exposes an answer review');
    await db.query("select set_config('request.jwt.claim.sub',$1,false)", [other]);
    assert.equal((await db.query('select * from public.get_cbt_result_review($1)', [otherAttempt])).rows.length, 1,
      'the second owner can see their own submitted result');
    await db.exec('reset role');

    const proposalUpdatedAt = (await db.query<{ updated_at: string }>(
      'select updated_at::text from public.exam_questions where id=$1', [proposalQuestion],
    )).rows[0].updated_at;
    const proposalInsert = await db.query<{ id: string }>(
      `insert into public.question_verification_events(question_id,event_type,actor_type,actor_id,evidence,client_event_id)
       values($1,'ai_solved','ai',null,$2::jsonb,$3) returning id`,
      [proposalQuestion, JSON.stringify({
        principle: 'Newton’s second law.', derivation: 'Use F = ma.', formulae_calculations_units: 'F = ma in newtons.',
        option_reasoning: 'A is force.', ambiguity: [], assumptions: 'Standard SI units.', practical_cross_check: 'Check dimensions.',
        proposed_option: 'A', explanation: 'F = ma; the answer is Newton.', question_updated_at: proposalUpdatedAt,
      }), 'e5000000-0000-4000-8000-000000000001'],
    );
    const proposalId = proposalInsert.rows[0].id;
    await db.exec('set role service_role');
    await assert.rejects(
      db.query('select public.admin_review_ai_question_solution($1,$2,$3,$4,$5,$6)',
        [proposalId, student, 'approve', 'A', 'Reviewed.', 'Not a staff reviewer.']), /authorized CBT manager/i,
      'service-role access does not bypass the stored reviewer-role check',
    );
    await assert.rejects(
      db.query('select public.admin_review_ai_question_solution($1,$2,$3,$4,$5,$6)',
        [proposalId, admin, null, 'A', 'Reviewed.', 'Missing action must fail closed.']), /Choose approve, correct, reject or hold/i,
      'a null direct-RPC decision is rejected instead of falling through to hold',
    );
    const permission = await db.query<{ authenticated_can_execute: boolean; service_role_can_execute: boolean }>(
      `select has_function_privilege('authenticated','public.admin_review_ai_question_solution(uuid,uuid,text,text,text,text)','execute') as authenticated_can_execute,
              has_function_privilege('service_role','public.admin_review_ai_question_solution(uuid,uuid,text,text,text,text)','execute') as service_role_can_execute`,
    );
    assert.equal(permission.rows[0].authenticated_can_execute, false);
    assert.equal(permission.rows[0].service_role_can_execute, true);
    await db.exec('reset role');
    const beforeScore = (await db.query<{ score: number }>('select score from public.cbt_attempts where id=$1', [ownerAttempt])).rows[0].score;
    await db.exec('set role service_role');
    const approvedResponse = await db.query<{ result: { event_id: string; duplicate?: boolean } }>(
      'select public.admin_review_ai_question_solution($1,$2,$3,$4,$5,$6) as result',
      [proposalId, admin, 'approve', 'A', 'Human-reviewed explanation.', 'Checked the formula and available choices.'],
    );
    const duplicateApproval = await db.query<{ result: { event_id: string; duplicate?: boolean } }>(
      'select public.admin_review_ai_question_solution($1,$2,$3,$4,$5,$6) as result',
      [proposalId, admin, 'approve', 'A', 'Human-reviewed explanation.', 'Checked the formula and available choices.'],
    );
    assert.equal(duplicateApproval.rows[0].result.duplicate, true);
    assert.equal(duplicateApproval.rows[0].result.event_id, approvedResponse.rows[0].result.event_id);
    await assert.rejects(
      db.query('select public.admin_review_ai_question_solution($1,$2,$3,$4,$5,$6)',
        [proposalId, admin, 'correct', 'B', 'Conflicting explanation.', 'Attempt to change a final approval.']), /already has a final human decision/i,
      'a final approval is immutable for that proposal',
    );
    await db.exec('reset role');
    const approvalEvents = await db.query<{ count: number }>(
      `select count(*)::int as count from public.question_verification_events
       where question_id=$1 and event_type='human_reviewed' and evidence->>'proposal_event_id'=$2`,
      [proposalQuestion, proposalId],
    );
    assert.equal(approvalEvents.rows[0].count, 1, 'a duplicate request appends no second review event');

    const refreshedTimestamp = (await db.query<{ updated_at: string }>(
      'select updated_at::text from public.exam_questions where id=$1', [proposalQuestion],
    )).rows[0].updated_at;
    const followupProposal = await db.query<{ id: string }>(
      `insert into public.question_verification_events(question_id,event_type,actor_type,actor_id,evidence,client_event_id)
       values($1,'ai_solved','ai',null,$2::jsonb,$3) returning id`,
      [proposalQuestion, JSON.stringify({
        principle: 'Independent verification required.', derivation: 'Recheck the source.', formulae_calculations_units: 'Not applicable.',
        option_reasoning: 'Proposal is not authoritative.', ambiguity: [], assumptions: 'None.', practical_cross_check: 'Consult source.',
        proposed_option: 'A', explanation: 'Proposed only.', question_updated_at: refreshedTimestamp,
      }), 'e5000000-0000-4000-8000-000000000003'],
    );
    const followupId = followupProposal.rows[0].id;
    const held = await db.query<{ result: { event_id: string; duplicate?: boolean } }>(
      'select public.admin_review_ai_question_solution($1,$2,$3,$4,$5,$6) as result',
      [followupId, admin, 'hold', null, null, 'Need an official source before deciding.'],
    );
    const repeatedHold = await db.query<{ result: { event_id: string; duplicate?: boolean } }>(
      'select public.admin_review_ai_question_solution($1,$2,$3,$4,$5,$6) as result',
      [followupId, admin, 'hold', null, null, 'Need an official source before deciding.'],
    );
    assert.equal(repeatedHold.rows[0].result.duplicate, true);
    assert.equal(repeatedHold.rows[0].result.event_id, held.rows[0].result.event_id);
    await db.query('select public.admin_review_ai_question_solution($1,$2,$3,$4,$5,$6)',
      [followupId, admin, 'reject', null, null, 'Source is unavailable; reject this proposal.']);
    const repeatedRejection = await db.query<{ result: { duplicate?: boolean } }>(
      'select public.admin_review_ai_question_solution($1,$2,$3,$4,$5,$6) as result',
      [followupId, admin, 'reject', null, null, 'Source is unavailable; reject this proposal.'],
    );
    assert.equal(repeatedRejection.rows[0].result.duplicate, true);
    await assert.rejects(
      db.query('select public.admin_review_ai_question_solution($1,$2,$3,$4,$5,$6)',
        [followupId, admin, 'approve', 'A', 'Reviewed after rejection.', 'Conflicting final decision.']), /already has a final human decision/i,
      'a final rejection cannot be changed by retrying a different action on the same proposal',
    );
    const lifecycleEvents = await db.query<{ count: number }>(
      `select count(*)::int as count from public.question_verification_events
       where question_id=$1 and evidence->>'proposal_event_id'=$2 and event_type in ('held','rejected')`,
      [proposalQuestion, followupId],
    );
    assert.equal(lifecycleEvents.rows[0].count, 2, 'hold then rejection remain as separate append-only history events');
    const approved = (await db.query<{ correct_option: string; answer_verification_status: string; answer_verified_by: string }>(
      'select correct_option,answer_verification_status,answer_verified_by from public.exam_questions where id=$1', [proposalQuestion],
    )).rows[0];
    await db.exec('set role service_role');
    assert.equal(approved.correct_option, 'A');
    assert.equal(approved.answer_verification_status, 'verified');
    assert.equal(approved.answer_verified_by, admin);
    await db.exec('reset role');
    const currentQuestionTimestamp = (await db.query<{ updated_at: string }>(
      'select updated_at::text from public.exam_questions where id=$1', [proposalQuestion],
    )).rows[0].updated_at;
    const conflictingProposal = await db.query<{ id: string }>(
      `insert into public.question_verification_events(question_id,event_type,actor_type,actor_id,evidence,client_event_id)
       values($1,'ai_solved','ai',null,$2::jsonb,$3) returning id`,
      [proposalQuestion, JSON.stringify({
        principle: 'Check the alternate option.', derivation: 'Compare choices.', formulae_calculations_units: 'Not applicable.',
        option_reasoning: 'B is the new unverified proposal.', ambiguity: [], assumptions: 'None.', practical_cross_check: 'Check units.',
        proposed_option: 'B', explanation: 'A different proposal.', question_updated_at: currentQuestionTimestamp,
      }), 'e5000000-0000-4000-8000-000000000002'],
    );
    await db.exec('set role service_role');
    await assert.rejects(
      db.query('select public.admin_review_ai_question_solution($1,$2,$3,$4,$5,$6)',
        [conflictingProposal.rows[0].id, admin, 'correct', 'B', 'Conflicting explanation.', 'Attempt to replace a verified key.']), /existing verified answer/i,
      'a later AI-assisted correction cannot overwrite the human-verified key');
    await db.exec('reset role');
    const afterScore = (await db.query<{ score: number }>('select score from public.cbt_attempts where id=$1', [ownerAttempt])).rows[0].score;
    assert.equal(afterScore, beforeScore, 'review actions do not rewrite historical attempt scores');
  } finally {
    await db.close();
  }
});
