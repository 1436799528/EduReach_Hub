-- Local forward-only Phase 3.1 candidate.
-- Adds server-owned review markers and calculator permission snapshots for new
-- attempts. Review writes reuse the V2 operation table, attempt revision and
-- active writing-session lease. Do not apply to hosted Supabase in this phase.
begin;

alter table public.cbt_exams
  add column if not exists calculator_allowed boolean not null default false;

alter table public.cbt_attempts
  add column if not exists review_marks jsonb not null default '{}'::jsonb,
  add column if not exists calculator_allowed boolean not null default false;

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'cbt_attempts_review_marks_object_check') then
    alter table public.cbt_attempts add constraint cbt_attempts_review_marks_object_check
      check (jsonb_typeof(review_marks) = 'object');
  end if;
end $$;

create or replace function public.cbt_attempt_snapshot_calculator_rule()
returns trigger language plpgsql security definer set search_path = '' as $function$
declare v_allowed boolean;
begin
  if tg_op = 'INSERT' then
    select e.calculator_allowed into v_allowed from public.cbt_exams e where e.id = new.exam_id;
    new.calculator_allowed := coalesce(v_allowed, false);
  elsif new.calculator_allowed is distinct from old.calculator_allowed then
    raise exception 'The calculator rule is frozen when the attempt starts.';
  end if;
  return new;
end;
$function$;
revoke all on function public.cbt_attempt_snapshot_calculator_rule() from public, anon, authenticated, service_role;
create trigger cbt_attempt_calculator_snapshot
before insert or update of calculator_allowed on public.cbt_attempts
for each row execute function public.cbt_attempt_snapshot_calculator_rule();

-- Preserve review intent as non-scoring metadata in the final result snapshot.
create or replace function public.cbt_attempt_snapshot_review_marks()
returns trigger language plpgsql set search_path = '' as $function$
begin
  if new.v2_result is not null and jsonb_typeof(new.v2_result) = 'object'
     and coalesce(old.review_marks, '{}'::jsonb) <> '{}'::jsonb then
    new.v2_result := new.v2_result || jsonb_build_object('reviewMarks', old.review_marks);
  end if;
  return new;
end;
$function$;
revoke all on function public.cbt_attempt_snapshot_review_marks() from public, anon, authenticated, service_role;
create trigger cbt_attempt_review_marks_result_snapshot
before update of v2_result on public.cbt_attempts
for each row execute function public.cbt_attempt_snapshot_review_marks();

-- The result is returned directly on first submission as well as stored for
-- retries, so decorate both paths with the same non-scoring review metadata.
create or replace function public.cbt_v2_finalize_gateway(
  p_attempt uuid,p_expected_revision bigint,p_operation_key uuid,p_session uuid,p_generation bigint
) returns jsonb language plpgsql security definer set search_path = '' as $function$
declare
  v_user uuid := auth.uid();
  v_result jsonb;
  v_marks jsonb;
begin
  if v_user is null then raise exception 'Authentication required.'; end if;
  v_result := public.cbt_candidate_finalize_leased(
    p_attempt,p_expected_revision,p_operation_key,p_session,p_generation,v_user
  );
  if v_result ->> 'outcome' in ('submitted','replayed','already_submitted') then
    select review_marks into v_marks from public.cbt_attempts where id = p_attempt and user_id = v_user;
    if coalesce(v_marks, '{}'::jsonb) <> '{}'::jsonb then
      v_result := jsonb_set(v_result, '{result}', coalesce(v_result -> 'result', '{}'::jsonb) || jsonb_build_object('reviewMarks', v_marks), true);
    end if;
  end if;
  return v_result;
end;
$function$;

-- Shared answer/review revision: a mark write cannot race past a newer answer
-- revision. The operation table binds a UUID to the exact review payload.
create or replace function public.cbt_candidate_review_mark(
  p_attempt uuid, p_question uuid, p_marked boolean, p_expected_revision bigint,
  p_operation_key uuid, p_expected_user uuid
) returns jsonb language plpgsql security definer set search_path = '' as $function$
declare
  v_user uuid := auth.uid();
  v_attempt public.cbt_attempts%rowtype;
  v_prior public.cbt_v2_operations%rowtype;
  v_request jsonb;
  v_position integer;
  v_marks jsonb;
begin
  if v_user is null then raise exception 'Authentication required.'; end if;
  if p_expected_user is null or p_expected_user <> v_user then raise exception 'Account changed.'; end if;
  if p_attempt is null or p_question is null or p_marked is null or p_operation_key is null
     or p_expected_revision is null or p_expected_revision < 0 or p_expected_revision > 9007199254740991 then
    raise exception 'Invalid review operation.';
  end if;
  select * into v_attempt from public.cbt_attempts where id = p_attempt and user_id = v_user for update;
  if not found then raise exception 'CBT attempt not found.'; end if;
  if v_attempt.protocol <> 'v2' then raise exception 'CBT protocol mismatch.'; end if;
  v_request := jsonb_build_object('kind','review','question',p_question,'marked',p_marked,'expected',p_expected_revision);
  select * into v_prior from public.cbt_v2_operations where attempt_id = p_attempt and operation_key = p_operation_key;
  if found then
    if v_prior.request <> v_request then raise exception 'Operation key used for different input.'; end if;
    return jsonb_build_object('outcome',case when v_prior.outcome = 'accepted' then 'replayed' else 'conflict' end,
      'revision',v_attempt.candidate_answer_revision,'status',v_attempt.status,'reviewMarks',v_attempt.review_marks);
  end if;
  if v_attempt.status <> 'in_progress' then
    return jsonb_build_object('outcome','closed','revision',v_attempt.candidate_answer_revision,
      'status',v_attempt.status,'reviewMarks',v_attempt.review_marks);
  end if;
  if v_attempt.expires_at is not null and v_attempt.expires_at <= clock_timestamp() then
    return jsonb_build_object('outcome','expired','revision',v_attempt.candidate_answer_revision,
      'status',v_attempt.status,'reviewMarks',v_attempt.review_marks);
  end if;
  select u.ordinality::integer into v_position
    from unnest(v_attempt.question_ids) with ordinality u(id, ordinality) where u.id = p_question;
  if v_position is null then raise exception 'Question is not in this paper.'; end if;
  if p_expected_revision <> v_attempt.candidate_answer_revision then
    insert into public.cbt_v2_operations(attempt_id,operation_key,request,outcome,accepted_revision)
      values(p_attempt,p_operation_key,v_request,'conflict',v_attempt.candidate_answer_revision);
    return jsonb_build_object('outcome','conflict','revision',v_attempt.candidate_answer_revision,
      'status',v_attempt.status,'reviewMarks',v_attempt.review_marks);
  end if;
  if v_attempt.candidate_answer_revision >= 9007199254740991 then raise exception 'CBT revision exhausted.'; end if;
  v_marks := case when p_marked
    then v_attempt.review_marks || jsonb_build_object(v_position::text,true)
    else v_attempt.review_marks - v_position::text end;
  -- Review intent is deliberately separate from the answer revision. The row
  -- lock serializes this mutation with answer writes; expectedRevision fences
  -- stale clients without creating gaps in the answer-only revision ledger.
  update public.cbt_attempts set review_marks = v_marks, updated_at = clock_timestamp()
    where id = p_attempt returning * into v_attempt;
  insert into public.cbt_v2_operations(attempt_id,operation_key,request,outcome,accepted_revision)
    values(p_attempt,p_operation_key,v_request,'accepted',v_attempt.candidate_answer_revision);
  return jsonb_build_object('outcome','accepted','revision',v_attempt.candidate_answer_revision,
    'status',v_attempt.status,'reviewMarks',v_attempt.review_marks);
end;
$function$;
alter function public.cbt_candidate_review_mark(uuid,uuid,boolean,bigint,uuid,uuid) owner to cbt_v2_executor;
revoke all on function public.cbt_candidate_review_mark(uuid,uuid,boolean,bigint,uuid,uuid) from public, anon, authenticated, service_role, cbt_v2_client;
grant execute on function public.cbt_candidate_review_mark(uuid,uuid,boolean,bigint,uuid,uuid) to cbt_v2_executor;

create or replace function public.cbt_candidate_review_mark_leased(
  p_attempt uuid,p_question uuid,p_marked boolean,p_expected_revision bigint,p_operation_key uuid,
  p_session uuid,p_generation bigint,p_expected_user uuid
) returns jsonb language plpgsql security definer set search_path = '' as $function$
declare
  v_user uuid := auth.uid();
  v_attempt public.cbt_attempts%rowtype;
  v_session public.cbt_v2_writing_sessions%rowtype;
begin
  if v_user is null then raise exception 'Authentication required.'; end if;
  if p_expected_user is null or p_expected_user <> v_user then raise exception 'Account changed.'; end if;
  if p_session is null or p_generation is null or p_generation < 1 or p_generation > 9007199254740991 then
    raise exception 'Invalid writing session.';
  end if;
  select * into v_attempt from public.cbt_attempts where id = p_attempt and user_id = v_user for update;
  if not found then raise exception 'CBT attempt not found.'; end if;
  if v_attempt.protocol <> 'v2' then raise exception 'CBT protocol mismatch.'; end if;
  if v_attempt.status <> 'in_progress' then raise exception 'CBT attempt is not active.'; end if;
  select * into v_session from public.cbt_v2_writing_sessions
    where id = p_session and attempt_id = p_attempt and owner_id = v_user and generation = p_generation;
  if not found or v_session.status <> 'active'
     or (v_session.expires_at is not null and v_session.expires_at <= clock_timestamp()) then
    raise exception 'CBT writing session is no longer active.';
  end if;
  update public.cbt_v2_writing_sessions set last_activity_at = clock_timestamp() where id = v_session.id;
  return public.cbt_candidate_review_mark(p_attempt,p_question,p_marked,p_expected_revision,p_operation_key,v_user);
end;
$function$;
alter function public.cbt_candidate_review_mark_leased(uuid,uuid,boolean,bigint,uuid,uuid,bigint,uuid) owner to cbt_v2_executor;
revoke all on function public.cbt_candidate_review_mark_leased(uuid,uuid,boolean,bigint,uuid,uuid,bigint,uuid) from public, anon, authenticated, service_role;
grant execute on function public.cbt_candidate_review_mark_leased(uuid,uuid,boolean,bigint,uuid,uuid,bigint,uuid) to cbt_v2_executor;

create or replace function public.cbt_v2_review_gateway(
  p_attempt uuid,p_question uuid,p_marked boolean,p_expected_revision bigint,p_operation_key uuid,
  p_session uuid,p_generation bigint
) returns jsonb language plpgsql security definer set search_path = '' as $function$
declare v_user uuid := auth.uid();
begin
  if v_user is null then raise exception 'Authentication required.'; end if;
  return public.cbt_candidate_review_mark_leased(p_attempt,p_question,p_marked,p_expected_revision,
    p_operation_key,p_session,p_generation,v_user);
end;
$function$;
alter function public.cbt_v2_review_gateway(uuid,uuid,boolean,bigint,uuid,uuid,bigint) owner to cbt_v2_executor;
revoke all on function public.cbt_v2_review_gateway(uuid,uuid,boolean,bigint,uuid,uuid,bigint) from public, anon, authenticated, service_role;
grant execute on function public.cbt_v2_review_gateway(uuid,uuid,boolean,bigint,uuid,uuid,bigint) to authenticated;

-- Shared-passage content is copied to question_import_items.shared_passage
-- and then exam_questions.shared_passage; the staff route clears the legacy
-- staging `passage` field before approval because the existing authoritative
-- key gate requires that field to be empty.
create or replace function public.question_import_content_accessibility_guard()
returns trigger language plpgsql set search_path = '' as $function$
begin
  if new.review_status = 'approved' then
    if coalesce((new.extraction_diagnostics ->> 'visualReference')::boolean,false) then
      if jsonb_typeof(new.diagram_regions) is distinct from 'array' or jsonb_array_length(new.diagram_regions) = 0 then
        raise exception 'A visual question needs at least one reviewed figure region before approval.';
      end if;
    end if;
    if jsonb_typeof(new.diagram_regions) = 'array' and exists (
      select 1 from jsonb_array_elements(new.diagram_regions) f
      where length(btrim(coalesce(f ->> 'altText',''))) < 8
    ) then
      raise exception 'Every selected figure needs a reviewed accessible description before approval.';
    end if;
  end if;
  return new;
end;
$function$;
revoke all on function public.question_import_content_accessibility_guard() from public, anon, authenticated, service_role;
create trigger question_import_content_accessibility_gate
before insert or update of review_status, passage, shared_passage, diagram_regions, extraction_diagnostics
on public.question_import_items
for each row execute function public.question_import_content_accessibility_guard();

commit;
