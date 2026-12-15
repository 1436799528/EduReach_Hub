-- Local review required. This migration is intentionally unapplied.
-- Student-facing question availability and paper selection are fail-closed:
-- only separately answer-verified, human-approved questions are eligible.
-- No legacy row is auto-certified. Existing unverified rows will disappear
-- from new papers/catalogue until reviewed through the authorized workflow.
-- Depends on the local candidate verification columns from 20261208120000 and
-- 20261208130000; do not apply out of order or in production without review.
begin;

create or replace function public.cbt_subject_availability(p_exam_id uuid)
returns table(subject text, question_count integer)
language sql
stable security definer
set search_path to ''
as $function$
  select (mode() within group (order by trim(q.subject))) as subject,
         count(*)::int as question_count
  from public.exam_questions q
  join public.cbt_exams e on e.id = q.exam_id and e.is_active = true
  where q.exam_id = p_exam_id
    and trim(q.subject) <> ''
    and q.review_status = 'approved'
    and q.answer_verification_status = 'verified'
    and q.question_verification_status = 'approved_for_publication'
  group by public.cbt_subject_key(q.subject)
  order by 1;
$function$;


-- Prevent any publication route from bypassing separate wording and answer
-- verification. The approval route must record both identities and timestamps.
create or replace function public.guard_verified_question_publication()
returns trigger
language plpgsql
set search_path = ''
as $function$
begin
  if new.review_status = 'approved' and (
    new.question_verification_status <> 'approved_for_publication'
    or new.question_verified_by is null
    or new.question_verified_at is null
    or new.answer_verification_status <> 'verified'
    or new.answer_verified_by is null
    or new.answer_verified_at is null
    or new.correct_option is null
    or new.correct_option not in ('A', 'B', 'C', 'D')
    or new.question_text is null
    or length(btrim(new.question_text)) < 8
    or nullif(btrim(new.option_a), '') is null
    or nullif(btrim(new.option_b), '') is null
    or nullif(btrim(new.option_c), '') is null
    or nullif(btrim(new.option_d), '') is null
  ) then
    raise exception 'Question publication requires separately verified wording and answer.';
  end if;
  return new;
end;
$function$;

drop trigger if exists verified_question_publication_guard on public.exam_questions;
create trigger verified_question_publication_guard
before insert or update of review_status, question_verification_status,
  question_verified_by, question_verified_at, answer_verification_status,
  answer_verified_by, answer_verified_at, correct_option, question_text,
  option_a, option_b, option_c, option_d
on public.exam_questions
for each row execute function public.guard_verified_question_publication();

create or replace function public.plan_cbt_paper(
  p_exam_id uuid,
  p_subjects text[],
  p_total integer,
  p_quota jsonb default '{}'::jsonb
)
returns uuid[]
language plpgsql
stable security definer
set search_path to ''
as $function$
declare
  v_subjects text[] := '{}'::text[];
  v_available integer[] := '{}'::integer[];
  v_quota integer[] := '{}'::integer[];
  v_grand integer := 0;
  v_target integer;
  v_assigned integer := 0;
  v_index integer;
  v_best integer;
  v_best_ratio numeric;
  v_ratio numeric;
  v_desired integer;
  v_ids uuid[] := '{}'::uuid[];
  v_slot integer;
  v_take integer;
begin
  select coalesce(array_agg(pool.subject_key order by pool.subject_order), '{}'::text[]),
         coalesce(array_agg(pool.available order by pool.subject_order), '{}'::integer[])
    into v_subjects, v_available
  from (
    select requested.subject_key, min(requested.subject_order)::int as subject_order,
           count(distinct q.id)::int as available
    from (
      select public.cbt_subject_key(u.value) as subject_key, u.ordinality as subject_order
      from unnest(coalesce(p_subjects, '{}'::text[])) with ordinality as u(value, ordinality)
      where trim(u.value) <> ''
    ) requested
    join public.exam_questions q
      on q.exam_id = p_exam_id
     and public.cbt_subject_key(q.subject) = requested.subject_key
     and q.review_status = 'approved'
     and q.answer_verification_status = 'verified'
     and q.question_verification_status = 'approved_for_publication'
    group by requested.subject_key
  ) pool;

  if coalesce(array_length(v_subjects, 1), 0) = 0 then
    return '{}'::uuid[];
  end if;

  select coalesce(sum(value), 0) into v_grand from unnest(v_available) as value;
  if v_grand = 0 then
    return '{}'::uuid[];
  end if;

  v_target := least(greatest(coalesce(p_total, v_grand), 0), v_grand);
  v_quota := array_fill(0, array[array_length(v_available, 1)])::integer[];

  -- Explicit quotas first.
  if p_quota is not null and p_quota <> '{}'::jsonb then
    for v_index in 1 .. array_length(v_subjects, 1) loop
      v_desired := coalesce(
        nullif(p_quota ->> v_subjects[v_index], '')::int,
        nullif(p_quota ->> 'other', '')::int,
        0
      );
      v_quota[v_index] := least(greatest(v_desired, 0), v_available[v_index], v_target);
    end loop;
    select coalesce(sum(value), 0) into v_assigned from unnest(v_quota) as value;
    -- A quota map larger than the requested paper is trimmed from the end so
    -- the result never exceeds p_total.
    if v_assigned > v_target then
      for v_index in reverse array_length(v_quota, 1) .. 1 loop
        exit when v_assigned <= v_target;
        v_take := least(v_quota[v_index], v_assigned - v_target);
        v_quota[v_index] := v_quota[v_index] - v_take;
        v_assigned := v_assigned - v_take;
      end loop;
    end if;
  end if;

  -- One question per selected subject before any subject takes a second, so a
  -- small paper still covers the student's whole combination.
  if v_assigned = 0 and v_target >= array_length(v_available, 1) then
    for v_index in 1 .. array_length(v_available, 1) loop
      v_quota[v_index] := least(v_available[v_index], 1);
      v_assigned := v_assigned + v_quota[v_index];
    end loop;
  end if;

  -- Fill the remainder by lowest quota-to-pool ratio, as before.
  while v_assigned < v_target loop
    v_best := null;
    v_best_ratio := null;
    for v_index in 1 .. array_length(v_available, 1) loop
      if v_quota[v_index] < v_available[v_index] then
        v_ratio := v_quota[v_index]::numeric / v_available[v_index]::numeric;
        if v_best is null or v_ratio < v_best_ratio then
          v_best := v_index;
          v_best_ratio := v_ratio;
        end if;
      end if;
    end loop;
    exit when v_best is null;
    v_quota[v_best] := v_quota[v_best] + 1;
    v_assigned := v_assigned + 1;
  end loop;

  for v_slot in 1 .. array_length(v_subjects, 1) loop
    v_take := v_quota[v_slot];
    if v_take > 0 then
      v_ids := v_ids || array(
        select q.id
        from public.exam_questions q
        where q.exam_id = p_exam_id
          and public.cbt_subject_key(q.subject) = v_subjects[v_slot]
          and q.review_status = 'approved'
     and q.answer_verification_status = 'verified'
     and q.question_verification_status = 'approved_for_publication'
        order by q.position, q.id
        limit v_take
      );
    end if;
  end loop;

  return v_ids;
end;
$function$;

comment on function public.cbt_subject_availability(uuid) is
  'Returns only questions with approved wording and separately verified answers.';

commit;
