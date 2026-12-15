-- Local forward-only hold/rejection enforcement. An append-only hold or
-- rejection event quarantines its already-published question from future and
-- resumed papers. The frozen V2 paper remains immutable, but writes are denied
-- once a selected question is quarantined. No hosted application is performed.
-- Depends on the local authoritative-key and legacy-fence candidates.
begin;

create or replace function public.guard_imported_exam_question_verification()
returns trigger
language plpgsql
set search_path = ''
as $function$
begin
  if new.import_id is not null then
    if new.review_status = 'approved' then
      if new.question_verification_status <> 'approved_for_publication'
         or new.answer_verification_status <> 'verified'
         or new.correct_option is null then
        raise exception 'Only separately verified import questions may enter the live bank.';
      end if;
      if not exists (
        select 1
        from public.question_import_items i
        where i.import_id = new.import_id
          and i.review_status in ('approved', 'imported')
          and i.question_verification_status = 'approved_for_publication'
          and i.answer_verification_status = 'verified'
          and i.correct_option = new.correct_option
          and btrim(i.question_text) = new.question_text
          and btrim(i.option_a) = new.option_a and btrim(i.option_b) = new.option_b
          and btrim(i.option_c) = new.option_c and btrim(i.option_d) = new.option_d
          and public.has_current_official_key_evidence(
            i.id, i.correct_option, i.answer_verified_by, i.answer_verified_at
          )
      ) then
        raise exception 'Imported bank publication requires a matching reviewed item and current official-key evidence.';
      end if;
    elsif tg_op = 'INSERT' then
      raise exception 'Imported questions can enter the live bank only through verified publication.';
    elsif (to_jsonb(new) - 'review_status' - 'updated_at') is distinct from
          (to_jsonb(old) - 'review_status' - 'updated_at') then
      raise exception 'An imported question cannot be edited outside its verified review workflow.';
    end if;
  end if;
  return new;
end;
$function$;

create or replace function public.quarantine_held_import_question()
returns trigger
language plpgsql
security definer
set search_path = ''
as $function$
begin
  if new.event_type in ('held', 'rejected') then
    update public.exam_questions q
    set review_status = case when new.event_type = 'held' then 'needs_review' else 'rejected' end,
        updated_at = clock_timestamp()
    from public.question_import_items i
    where i.id = new.import_item_id
      and q.id = i.question_id
      and q.import_id = i.import_id
      and q.review_status = 'approved';
  end if;
  return new;
end;
$function$;

create trigger question_verification_event_quarantine
  after insert on public.question_verification_events
  for each row execute function public.quarantine_held_import_question();

-- V2 papers remain frozen, but a safe publication-status demotion is not a
-- content mutation. Allow quarantine to take effect; all other edits/deletes
-- to a question referenced by a V2 attempt remain blocked.
create or replace function public.cbt_protocol_question_guard()
returns trigger
language plpgsql
security definer
set search_path = ''
as $function$
begin
  perform pg_advisory_xact_lock(hashtextextended('cbt-paper:' || old.exam_id::text, 0));
  if exists (
    select 1 from public.cbt_attempts a
    where a.protocol = 'v2'
      and (old.id = any(a.question_ids)
        or exists (select 1 from public.cbt_answers ans where ans.attempt_id = a.id and ans.question_id = old.id))
  ) then
    if tg_op = 'UPDATE'
       and old.review_status = 'approved'
       and new.review_status in ('needs_review', 'rejected')
       and new.id = old.id and new.exam_id = old.exam_id
       and new.subject = old.subject and new.question_text = old.question_text
       and new.option_a = old.option_a and new.option_b = old.option_b
       and new.option_c = old.option_c and new.option_d = old.option_d
       and new.correct_option = old.correct_option
       and new.answer_verification_status = old.answer_verification_status
       and new.question_verification_status = old.question_verification_status
       and new.answer_verified_by is not distinct from old.answer_verified_by
       and new.answer_verified_at is not distinct from old.answer_verified_at
       and new.question_verified_by is not distinct from old.question_verified_by
       and new.question_verified_at is not distinct from old.question_verified_at
       and new.import_id is not distinct from old.import_id then
      return new;
    end if;
    raise exception 'Question is referenced by a v2 CBT attempt.';
  end if;
  if tg_op = 'DELETE' then return old; end if;
  return new;
end;
$function$;

create or replace function public.cbt_v2_draft_valid(p_draft jsonb, p_questions uuid[], p_exam uuid)
returns boolean
language sql
stable
set search_path = ''
as $function$
  select case when p_draft is null or jsonb_typeof(p_draft) <> 'object'
                    or coalesce(cardinality(p_questions), 0) = 0 then false
  else
    (select count(distinct qid) = cardinality(p_questions) from unnest(p_questions) slot(qid))
    and not exists (
      select 1
      from unnest(p_questions) slot(qid)
      left join public.exam_questions q
        on q.id = slot.qid and q.exam_id = p_exam
       and q.review_status = 'approved'
       and q.answer_verification_status = 'verified'
       and q.question_verification_status = 'approved_for_publication'
      where q.id is null
    )
    and not exists (
      select 1 from jsonb_each(p_draft) entry(k,v)
      where case when k ~ '^[1-9][0-9]{0,8}$' then k::integer > cardinality(p_questions) else true end
        or jsonb_typeof(v) <> 'number' or v::text !~ '^[0-3]$'
    )
  end
$function$;

revoke all on function public.cbt_v2_draft_valid(jsonb, uuid[], uuid) from public, anon, authenticated, service_role;
grant execute on function public.cbt_v2_draft_valid(jsonb, uuid[], uuid) to cbt_v2_executor;

commit;
