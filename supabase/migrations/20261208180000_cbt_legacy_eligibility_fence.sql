-- Local forward-only legacy boundary. Close the old all-bank start/scoring
-- signatures and make both legacy question readers fail closed on any question
-- that is not currently approved, answer-verified, and publication-verified.
-- Depends on 20261208140000_cbt_verified_question_serving.sql and the CBT
-- protocol/lifecycle migrations. Hosted migration application is out of scope.
begin;

create or replace function public.get_cbt_questions(p_exam_id uuid)
returns table(
  "position" integer,
  question_text text,
  option_a text,
  option_b text,
  option_c text,
  option_d text
)
language sql
stable
security definer
set search_path = ''
as $function$
  select q.position, q.question_text, q.option_a, q.option_b, q.option_c, q.option_d
  from public.exam_questions q
  join public.cbt_exams e on e.id = q.exam_id and e.is_active = true
  where q.exam_id = p_exam_id
    and q.review_status = 'approved'
    and q.answer_verification_status = 'verified'
    and q.question_verification_status = 'approved_for_publication'
  order by q.position, q.id;
$function$;

create or replace function public.get_cbt_questions_for_subjects(
  p_exam_id uuid,
  p_subjects text[]
)
returns table(
  question_id uuid,
  "position" integer,
  subject text,
  question_text text,
  option_a text,
  option_b text,
  option_c text,
  option_d text
)
language sql
stable
security definer
set search_path = ''
as $function$
with requested as (
  select public.cbt_subject_key(u.value) as subject_key, min(u.ordinality)::int as subject_order
  from unnest(coalesce(p_subjects, '{}'::text[])) with ordinality u(value, ordinality)
  where trim(u.value) <> ''
  group by public.cbt_subject_key(u.value)
), ranked as (
  select q.id, q.subject, q.question_text, q.option_a, q.option_b, q.option_c, q.option_d,
         r.subject_order, r.subject_key, e.exam_body,
         row_number() over (
           partition by public.cbt_subject_key(q.subject)
           order by q.position, q.id
         ) as subject_position
  from public.exam_questions q
  join requested r on public.cbt_subject_key(q.subject) = r.subject_key
  join public.cbt_exams e on e.id = q.exam_id and e.is_active = true
  where q.exam_id = p_exam_id
    and q.review_status = 'approved'
    and q.answer_verification_status = 'verified'
    and q.question_verification_status = 'approved_for_publication'
), limited as (
  select * from ranked
  where subject_position <= case
    when upper(exam_body) = 'JAMB' and subject_key = 'english' then 60
    else 40
  end
)
select id, row_number() over (order by subject_order, subject_position)::int,
       subject, question_text, option_a, option_b, option_c, option_d
from limited
order by subject_order, subject_position;
$function$;

create or replace function public.get_cbt_attempt_paper(p_attempt_id uuid)
returns table(
  "position" integer,
  subject text,
  question_id uuid,
  question_text text,
  option_a text,
  option_b text,
  option_c text,
  option_d text
)
language plpgsql
volatile
security definer
set search_path = ''
as $function$
declare
  v_user uuid := auth.uid();
  v_attempt public.cbt_attempts%rowtype;
  v_now timestamptz := clock_timestamp();
  v_expected integer;
  v_eligible integer;
begin
  if v_user is null then raise exception 'Authentication required.'; end if;
  select * into v_attempt
  from public.cbt_attempts
  where id = p_attempt_id and user_id = v_user
  for update;
  if not found then raise exception 'CBT attempt not found.'; end if;
  if v_attempt.protocol <> 'legacy' then raise exception 'CBT protocol mismatch.'; end if;
  if v_attempt.status = 'in_progress'
     and v_attempt.expires_at is not null
     and v_attempt.expires_at + public.cbt_submit_grace() <= v_now then
    update public.cbt_attempts set status = 'expired', updated_at = v_now
    where id = v_attempt.id and status = 'in_progress';
    raise exception 'This CBT attempt has expired.';
  end if;

  if coalesce(cardinality(v_attempt.question_ids), 0) > 0 then
    v_expected := cardinality(v_attempt.question_ids);
    select count(*)::int into v_eligible
    from unnest(v_attempt.question_ids) with ordinality slot(question_id, ordinal)
    join public.exam_questions q on q.id = slot.question_id and q.exam_id = v_attempt.exam_id
    where q.review_status = 'approved'
      and q.answer_verification_status = 'verified'
      and q.question_verification_status = 'approved_for_publication';
    if v_eligible <> v_expected
       or (select count(distinct id) from unnest(v_attempt.question_ids) ids(id)) <> v_expected then
      raise exception 'This CBT paper requires review because one or more frozen questions are no longer eligible.';
    end if;
    return query
      select slot.ordinality::int, trim(q.subject), q.id, q.question_text,
             q.option_a, q.option_b, q.option_c, q.option_d
      from unnest(v_attempt.question_ids) with ordinality slot(question_id, ordinality)
      join public.exam_questions q on q.id = slot.question_id and q.exam_id = v_attempt.exam_id
      order by slot.ordinality;
    return;
  end if;

  return query
    select p."position", p.subject, p.question_id, p.question_text,
           p.option_a, p.option_b, p.option_c, p.option_d
    from public.get_cbt_questions_for_subjects(v_attempt.exam_id, v_attempt.selected_subjects) p
    order by p."position";
end;
$function$;

-- These obsolete signatures are not used by the current server API. They
-- create unconfigured/all-bank papers or score a client-supplied exam instead
-- of the stored frozen paper. Authenticated application callers must use the
-- configured start and submit gateways, which bind owner, protocol and paper.
revoke execute on function public.start_cbt_attempt(uuid) from public, anon, authenticated;
revoke execute on function public.start_cbt_attempt_for_subjects(uuid, text[]) from public, anon, authenticated;
revoke execute on function public.submit_cbt_attempt(uuid, uuid, jsonb) from public, anon, authenticated;
revoke execute on function public.submit_cbt_attempt_for_subjects(uuid, uuid, jsonb) from public, anon, authenticated;

comment on function public.get_cbt_questions_for_subjects(uuid, text[]) is
  'Legacy-shaped reader retained for compatibility; only approved, separately answer-verified, publication-verified questions are returned.';
comment on function public.get_cbt_attempt_paper(uuid) is
  'Owner-scoped legacy paper reader. Frozen papers fail closed if any selected question is no longer eligible.';

commit;
