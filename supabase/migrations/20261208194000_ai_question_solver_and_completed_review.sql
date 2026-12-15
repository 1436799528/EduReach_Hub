-- Additive AI solution proposals and owner-scoped completed-paper review.
-- AI output remains an immutable proposal in the existing verification ledger;
-- this migration never publishes an AI answer or changes scoring by itself.
-- Depends on the local candidate question-verification fields and ledger.
begin;

-- Reuse the established append-only verification ledger for already-published
-- questions as well as staged import items. Exactly one subject must be set.
alter table public.question_verification_events
  alter column import_item_id drop not null,
  add column if not exists question_id uuid references public.exam_questions(id) on delete restrict;

do $migration$
begin
  if not exists (
    select 1 from pg_constraint
    where conname = 'question_verification_events_one_question_subject'
      and conrelid = 'public.question_verification_events'::regclass
  ) then
    alter table public.question_verification_events
      add constraint question_verification_events_one_question_subject
      check ((import_item_id is not null) <> (question_id is not null));
  end if;
end
$migration$;

create unique index if not exists question_verification_events_question_client_uidx
  on public.question_verification_events(question_id, client_event_id)
  where question_id is not null;
create index if not exists question_verification_events_question_timeline_idx
  on public.question_verification_events(question_id, created_at desc, id desc)
  where question_id is not null;

-- A missing/undeliverable figure is an unresolved agent result, not a claim that
-- the model solved the problem. Preserve the original event checks while adding
-- a distinct, auditable AI-generated unresolved event type.
alter table public.question_verification_events
  drop constraint if exists question_verification_events_event_type_check,
  add constraint question_verification_events_event_type_check
    check (event_type in ('source_checked', 'ai_solved', 'ai_unresolved', 'ai_cross_checked', 'human_reviewed', 'official_key_verified', 'held', 'rejected')),
  drop constraint if exists question_verification_events_check,
  add constraint question_verification_events_actor_check check (
    (event_type in ('human_reviewed', 'official_key_verified', 'held', 'rejected') and actor_type = 'administrator' and actor_id is not null)
    or (event_type in ('ai_solved', 'ai_unresolved', 'ai_cross_checked') and actor_type = 'ai' and actor_id is null)
    or (event_type = 'source_checked' and actor_type in ('ai', 'administrator', 'system'))
  );

-- Read a submitted attempt's exact frozen question IDs, including unanswered
-- items. The service never returns a key or explanation unless the answer has
-- its separate human verifier/timestamp. AI proposal events are student-visible
-- only after an authorized human review approved that exact key.
create or replace function public.get_cbt_result_review(p_attempt_id uuid)
returns table(
  attempt_id uuid,
  exam_id uuid,
  score numeric,
  correct_answers integer,
  total_questions integer,
  submitted_at timestamptz,
  question_id uuid,
  "position" integer,
  subject text,
  question_text text,
  option_a text,
  option_b text,
  option_c text,
  option_d text,
  shared_passage text,
  diagram_regions jsonb,
  selected_option character,
  verified_correct_option character,
  is_correct boolean,
  explanation text,
  marks integer,
  marks_awarded integer,
  answer_verified boolean
)
language sql
stable
security definer
set search_path = ''
as $function$
  select a.id,
         a.exam_id,
         a.score,
         a.correct_answers,
         a.total_questions,
         a.submitted_at,
         q.id,
         slot.ordinality::integer,
         q.subject,
         q.question_text,
         q.option_a,
         q.option_b,
         q.option_c,
         q.option_d,
         q.shared_passage,
         q.diagram_regions,
         ca.selected_option,
         case when q.answer_verification_status = 'verified'
                    and q.answer_verified_by is not null
                    and q.answer_verified_at is not null
              then q.correct_option else null end,
         case when q.answer_verification_status = 'verified'
                    and q.answer_verified_by is not null
                    and q.answer_verified_at is not null
              then ca.is_correct else null end,
         case when q.answer_verification_status = 'verified'
                    and q.answer_verified_by is not null
                    and q.answer_verified_at is not null
              then approved.explanation else null end,
         q.marks,
         case when q.answer_verification_status = 'verified'
                    and q.answer_verified_by is not null
                    and q.answer_verified_at is not null
                    and ca.is_correct is not null
              then case when ca.is_correct then q.marks else 0 end else null end,
         (q.answer_verification_status = 'verified'
           and q.answer_verified_by is not null
           and q.answer_verified_at is not null)
  from public.cbt_attempts a
  cross join lateral unnest(a.question_ids) with ordinality as slot(question_id, ordinality)
  join public.exam_questions q on q.id = slot.question_id and q.exam_id = a.exam_id
  left join public.cbt_answers ca on ca.attempt_id = a.id and ca.question_id = q.id
  left join lateral (
    select e.evidence ->> 'explanation' as explanation
    from public.question_verification_events e
    where e.question_id = q.id
      and e.event_type = 'human_reviewed'
      and e.evidence ->> 'decision' in ('approve', 'correct')
      and e.evidence ->> 'approved_answer' = q.correct_option::text
      and nullif(btrim(e.evidence ->> 'explanation'), '') is not null
      and not exists (
        select 1 from public.question_verification_events later
        where later.question_id = q.id
          and later.evidence ->> 'proposal_event_id' = e.evidence ->> 'proposal_event_id'
          and (later.created_at, later.id) > (e.created_at, e.id)
          and later.event_type in ('human_reviewed', 'held', 'rejected')
      )
    order by e.created_at desc, e.id desc
    limit 1
  ) approved on true
  where a.id = p_attempt_id
    and a.user_id = auth.uid()
    and a.status = 'submitted'
  order by slot.ordinality;
$function$;
revoke all on function public.get_cbt_result_review(uuid) from public, anon, service_role;
grant execute on function public.get_cbt_result_review(uuid) to authenticated;
comment on function public.get_cbt_result_review(uuid) is
  'Owner-only review for a submitted attempt. Uses frozen question_ids, returns unanswered slots, and withholds any answer/explanation lacking human answer verification.';

-- Atomic reviewer decision. The caller remains capability-gated in the server;
-- this service-only RPC also checks the actor's stored staff role. A verified key
-- cannot be overwritten here; corrections to a verified key use the separate
-- audited key-correction and explicit regrade workflow.
create or replace function public.admin_review_ai_question_solution(
  p_proposal_id uuid,
  p_actor uuid,
  p_decision text,
  p_correct_option text default null,
  p_explanation text default null,
  p_review_summary text default null
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_proposal public.question_verification_events%rowtype;
  v_question public.exam_questions%rowtype;
  v_prior public.question_verification_events%rowtype;
  v_has_prior boolean := false;
  v_answer text;
  v_explanation text;
  v_action text;
  v_was_verified boolean;
  v_evidence jsonb;
  v_event_id uuid;
  v_client_event_id uuid := gen_random_uuid();
  v_now timestamptz := clock_timestamp();
begin
  if p_actor is null or not exists (
    select 1 from public.profiles p
    where p.id = p_actor and p.role in ('super_admin', 'content_editor', 'admin', 'moderator')
  ) then
    raise exception 'Question-solution review requires an authorized CBT manager.' using errcode = '42501';
  end if;
  if p_decision is null or p_decision not in ('approve', 'correct', 'reject', 'hold') then
    raise exception 'Choose approve, correct, reject or hold.' using errcode = '22023';
  end if;
  if nullif(btrim(p_review_summary), '') is null or length(p_review_summary) > 1000 then
    raise exception 'A review summary of at most 1000 characters is required.' using errcode = '22023';
  end if;

  -- Lock the immutable proposal row as a per-proposal mutex. Duplicate requests
  -- wait here and inspect the decision appended by the first request.
  select * into v_proposal
  from public.question_verification_events e
  where e.id = p_proposal_id and e.event_type = 'ai_solved' and e.question_id is not null
  for update;
  if not found then raise exception 'AI proposal not found.' using errcode = 'P0002'; end if;
  select * into v_question from public.exam_questions q where q.id = v_proposal.question_id for update;
  if not found then raise exception 'Question not found.' using errcode = 'P0002'; end if;
  select * into v_prior
  from public.question_verification_events e
  where e.question_id = v_proposal.question_id
    and e.evidence ->> 'proposal_event_id' = v_proposal.id::text
    and e.event_type in ('human_reviewed', 'held', 'rejected')
  order by e.created_at desc, e.id desc
  limit 1;
  v_has_prior := found;
  v_was_verified := v_question.answer_verification_status = 'verified'
    and v_question.answer_verified_by is not null and v_question.answer_verified_at is not null;

  if p_decision in ('approve', 'correct') then
    v_answer := upper(btrim(coalesce(p_correct_option, v_proposal.evidence ->> 'proposed_option', '')));
    if v_answer not in ('A', 'B', 'C', 'D') then
      raise exception 'A valid answer option is required.' using errcode = '22023';
    end if;
    if nullif(btrim(case v_answer
          when 'A' then v_question.option_a when 'B' then v_question.option_b
          when 'C' then v_question.option_c when 'D' then v_question.option_d end), '') is null then
      raise exception 'The selected answer is not an available option.' using errcode = '22023';
    end if;
    if p_decision = 'correct' and nullif(btrim(p_explanation), '') is null then
      raise exception 'A corrected answer requires a corrected explanation.' using errcode = '22023';
    end if;
    v_explanation := left(coalesce(nullif(btrim(p_explanation), ''), v_proposal.evidence ->> 'explanation'), 12000);
    if nullif(v_explanation, '') is null then raise exception 'A reviewed explanation is required.' using errcode = '22023'; end if;

    if v_has_prior then
      if v_prior.event_type = 'human_reviewed'
         and v_prior.actor_id = p_actor
         and v_prior.evidence ->> 'decision' = p_decision
         and v_prior.evidence ->> 'review_summary' = btrim(p_review_summary)
         and v_prior.evidence ->> 'approved_answer' = v_answer
         and v_prior.evidence ->> 'explanation' = v_explanation then
        return jsonb_build_object('question_id', v_question.id, 'event_id', v_prior.id,
          'decision', p_decision, 'answer_verified', v_was_verified, 'duplicate', true);
      end if;
      if v_prior.event_type <> 'held' then
        raise exception 'This proposal already has a final human decision. Retry the solver to create a fresh proposal.' using errcode = '23514';
      end if;
    end if;

    if nullif(v_proposal.evidence ->> 'question_updated_at', '') is not null
       and (v_proposal.evidence ->> 'question_updated_at')::timestamptz is distinct from v_question.updated_at then
      raise exception 'The question changed after this proposal was generated. Retry the solver before reviewing it.' using errcode = '23514';
    end if;

    if v_question.answer_verification_status = 'verified'
       and v_question.answer_verified_by is not null and v_question.answer_verified_at is not null then
      if v_answer <> v_question.correct_option::text then
        raise exception 'The proposal conflicts with an existing verified answer. Use the audited key-correction and regrade workflow; this action did not change the key.' using errcode = '23514';
      end if;
      -- Explanation approval only: never overwrite an existing verified answer.
    else
      if v_question.import_id is not null then
        raise exception 'Imported questions must use the existing source and official-key verification workflow before an AI proposal can become authoritative.' using errcode = '23514';
      end if;
      if v_question.review_status = 'rejected'
         or v_question.question_verification_status not in ('human_verified', 'approved_for_publication')
         or v_question.question_verified_by is null then
        raise exception 'Question wording must be human verified separately before answer approval; this review never publishes the question.' using errcode = '23514';
      end if;
      if exists (
        select 1 from public.cbt_answers ans
        join public.cbt_attempts a on a.id = ans.attempt_id
        where ans.question_id = v_question.id and a.status = 'submitted'
      ) then
        raise exception 'Submitted attempts already reference this question. Use the audited key-correction and regrade workflow.' using errcode = '23514';
      end if;
      update public.exam_questions
      set correct_option = v_answer,
          explanation = v_explanation,
          answer_provenance = 'HUMAN_VERIFIED',
          answer_verification_status = 'verified',
          answer_verified_by = p_actor,
          answer_verified_at = v_now,
          verification_notes = 'AI-assisted answer proposal independently reviewed and approved by a human administrator.',
          updated_at = v_now
      where id = v_question.id
      returning * into v_question;
    end if;
    v_action := 'human_reviewed';
    v_evidence := jsonb_build_object(
      'decision', p_decision,
      'approved_answer', v_answer,
      'explanation', v_explanation,
      'proposal_event_id', v_proposal.id,
      'review_summary', btrim(p_review_summary),
      'question_updated_at_at_review', v_question.updated_at,
      'answer_was_already_verified', v_was_verified
    );
  elsif p_decision = 'reject' then
    v_action := 'rejected';
    if v_has_prior then
      if v_prior.event_type = v_action and v_prior.actor_id = p_actor
         and v_prior.evidence ->> 'reason' = btrim(p_review_summary) then
        return jsonb_build_object('question_id', v_question.id, 'event_id', v_prior.id,
          'decision', p_decision, 'answer_verified', v_was_verified, 'duplicate', true);
      end if;
      if v_prior.event_type <> 'held' then
        raise exception 'This proposal already has a final human decision. Retry the solver to create a fresh proposal.' using errcode = '23514';
      end if;
    end if;
    v_evidence := jsonb_build_object('reason', btrim(p_review_summary), 'proposal_event_id', v_proposal.id);
  else
    v_action := 'held';
    if v_has_prior and v_prior.event_type = v_action and v_prior.actor_id = p_actor
       and v_prior.evidence ->> 'reason' = btrim(p_review_summary) then
      return jsonb_build_object('question_id', v_question.id, 'event_id', v_prior.id,
        'decision', p_decision, 'answer_verified', v_was_verified, 'duplicate', true);
    end if;
    if v_has_prior and v_prior.event_type <> 'held' then
      raise exception 'This proposal already has a final human decision. Retry the solver to create a fresh proposal.' using errcode = '23514';
    end if;
    v_evidence := jsonb_build_object('reason', btrim(p_review_summary), 'proposal_event_id', v_proposal.id);
  end if;

  insert into public.question_verification_events(
    question_id, event_type, actor_type, actor_id, evidence, client_event_id
  ) values (
    v_question.id, v_action, 'administrator', p_actor, v_evidence, v_client_event_id
  ) returning id into v_event_id;
  return jsonb_build_object('question_id', v_question.id, 'event_id', v_event_id,
    'decision', p_decision, 'answer_verified', v_question.answer_verification_status = 'verified');
end;
$function$;
revoke all on function public.admin_review_ai_question_solution(uuid, uuid, text, text, text, text)
  from public, anon, authenticated;
grant execute on function public.admin_review_ai_question_solution(uuid, uuid, text, text, text, text)
  to service_role;
comment on function public.admin_review_ai_question_solution(uuid, uuid, text, text, text, text) is
  'Atomically records human review of an AI proposal. AI does not publish or verify; existing verified keys are immutable here.';

commit;
