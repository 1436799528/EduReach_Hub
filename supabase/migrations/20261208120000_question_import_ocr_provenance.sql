-- Preserve OCR/segmentation provenance through the existing review and publish pipeline.
-- All additions are nullable/defaulted and non-destructive.
begin;

alter table public.question_imports
  add column if not exists extraction_diagnostics jsonb not null default '{}'::jsonb;

alter table public.question_import_items
  add column if not exists source_question_number text,
  add column if not exists extraction_diagnostics jsonb not null default '{}'::jsonb;

alter table public.exam_questions
  add column if not exists section_heading text,
  add column if not exists section_instruction text,
  add column if not exists answer_verification_status text not null default 'needs_review',
  add column if not exists verification_notes text,
  add column if not exists extraction_diagnostics jsonb not null default '{}'::jsonb;

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'exam_questions_answer_verification_status_check') then
    alter table public.exam_questions add constraint exam_questions_answer_verification_status_check
      check (answer_verification_status in ('verified', 'needs_review', 'conflicting', 'unanswered', 'unsupported_type'));
  end if;
end $$;

create or replace function public.finish_question_import(
  p_import_id uuid,
  p_items jsonb,
  p_warnings text[] default '{}'::text[]
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_import public.question_imports%rowtype;
  v_count integer;
begin
  select * into v_import from public.question_imports where id = p_import_id for update;
  if not found then raise exception 'Import not found.'; end if;
  if v_import.status <> 'processing' then
    raise exception 'This import is not being processed.';
  end if;
  if p_items is null or jsonb_typeof(p_items) <> 'array' then
    raise exception 'Extraction output must be a JSON array.';
  end if;

  -- A retry starts from a clean staging list, but only while nothing has been
  -- reviewed. Re-extraction would otherwise delete an administrator's edits and
  -- detach rows that are already in the live bank.
  if exists (
    select 1 from public.question_import_items
    where import_id = v_import.id
      and review_status <> 'pending'
  ) then
    raise exception 'This import already contains reviewed questions; start a new import instead.';
  end if;

  delete from public.question_import_items where import_id = v_import.id;

  insert into public.question_import_items(
    import_id, source_index, source_question_number, question_text, option_a, option_b, option_c,
    option_d, option_e, correct_option, explanation, passage, topic, raw_text,
    issues, duplicate_of, paper_instruction, section_heading, section_instruction,
    question_instruction, shared_passage, question_type, marks, answer_provenance,
    answer_verification_status, verification_notes, source_page, extraction_diagnostics
  )
  select
    v_import.id,
    (item ->> 'sourceIndex')::int,
    nullif(item ->> 'sourceQuestionNumber', ''),
    item ->> 'questionText',
    coalesce(item ->> 'optionA', ''),
    coalesce(item ->> 'optionB', ''),
    coalesce(item ->> 'optionC', ''),
    coalesce(item ->> 'optionD', ''),
    nullif(item ->> 'optionE', ''),
    nullif(item ->> 'correctOption', ''),
    nullif(item ->> 'explanation', ''),
    nullif(item ->> 'passage', ''),
    nullif(item ->> 'topic', ''),
    nullif(item ->> 'rawText', ''),
    coalesce(
      (select array_agg(issue.value) from jsonb_array_elements_text(coalesce(item -> 'issues', '[]'::jsonb)) as issue(value)),
      '{}'::text[]
    ),
    nullif(item ->> 'duplicateOf', '')::uuid,
    nullif(item ->> 'paperInstruction', ''),
    nullif(item ->> 'sectionHeading', ''),
    nullif(item ->> 'sectionInstruction', ''),
    nullif(item ->> 'questionInstruction', ''),
    nullif(item ->> 'sharedPassage', ''),
    coalesce(nullif(item ->> 'questionType', ''), 'mcq'),
    nullif(item ->> 'marks', '')::integer,
    coalesce(nullif(item ->> 'answerProvenance', ''), 'UNVERIFIED'),
    coalesce(nullif(item ->> 'answerVerificationStatus', ''), 'needs_review'),
    nullif(item ->> 'verificationNotes', ''),
    nullif(item ->> 'sourcePage', '')::integer,
    coalesce(item -> 'extractionDiagnostics', '{}'::jsonb)
  from jsonb_array_elements(p_items) as item;

  select count(*)::int into v_count from public.question_import_items where import_id = v_import.id;

  update public.question_imports
  set status = 'extracted',
      item_count = v_count,
      extraction_warnings = coalesce(p_warnings, '{}'::text[]),
      extraction_diagnostics = coalesce(p_items -> 0 -> 'importDiagnostics', '{}'::jsonb),
      extraction_error = null,
      updated_at = now()
  where id = v_import.id;

  return jsonb_build_object('items', v_count, 'status', 'extracted');
end;
$function$;

revoke execute on function public.finish_question_import(uuid, jsonb, text[]) from public, anon, authenticated;
grant execute on function public.finish_question_import(uuid, jsonb, text[]) to service_role;

create or replace function public.commit_question_import(p_import_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_import public.question_imports%rowtype;
  v_item public.question_import_items%rowtype;
  v_position integer;
  v_new_id uuid;
  v_inserted integer := 0;
  v_duplicates integer := 0;
  v_incomplete integer := 0;
  v_remaining integer;
begin
  select * into v_import from public.question_imports where id = p_import_id for update;
  if not found then raise exception 'Import not found.'; end if;
  if v_import.status not in ('extracted', 'completed') then
    raise exception 'This import is not ready to save.';
  end if;

  -- Two administrators can save two imports into the same bank at once. The
  -- unique (exam_id, position) constraint would turn that race into a failed
  -- save, so serialise position allocation per bank.
  perform pg_advisory_xact_lock(hashtext('cbt_bank:' || v_import.exam_id::text)::bigint);

  -- Lock review rows before validating or publishing. A concurrent review/edit
  -- must wait until this transaction commits and its conditional update will
  -- then see that the row is already imported. The import row lock also
  -- serializes processing and repeated publication of this import.
  perform 1 from public.question_import_items
  where import_id = v_import.id
  order by source_index
  for update;

  -- An approved batch is all-or-nothing. Never publish valid rows while other
  -- approved rows are malformed, even if a privileged caller bypasses the UI.
  if exists (
    select 1 from public.question_import_items i
    where i.import_id = v_import.id and i.review_status = 'approved' and i.question_id is null
      and (
        length(btrim(i.question_text)) < 8
        or nullif(btrim(i.option_a), '') is null
        or nullif(btrim(i.option_b), '') is null
        or nullif(btrim(i.option_c), '') is null
        or nullif(btrim(i.option_d), '') is null
        or nullif(btrim(coalesce(i.option_e, '')), '') is not null
        or nullif(btrim(coalesce(i.passage, '')), '') is not null
        or i.correct_option is null or i.correct_option not in ('A', 'B', 'C', 'D')
        or (select count(distinct lower(regexp_replace(btrim(choice), '\s+', ' ', 'g')))
            from unnest(array[i.option_a, i.option_b, i.option_c, i.option_d]) as choice) <> 4
      )
  ) then
    raise exception 'Approved questions contain invalid or incomplete items. Review them before saving.';
  end if;

  select coalesce(max(q.position), 0) into v_position
  from public.exam_questions q
  where q.exam_id = v_import.exam_id;

  for v_item in
    select * from public.question_import_items
    where import_id = v_import.id
      and review_status = 'approved'
      and question_id is null
    order by source_index
  loop
    if v_item.correct_option is null
       or btrim(v_item.question_text) = ''
       or btrim(v_item.option_a) = ''
       or btrim(v_item.option_b) = ''
       or btrim(v_item.option_c) = ''
       or btrim(v_item.option_d) = ''
       or nullif(btrim(coalesce(v_item.option_e, '')), '') is not null then
      v_incomplete := v_incomplete + 1;
      continue;
    end if;

    if exists (
      select 1 from public.exam_questions q
      where q.exam_id = v_import.exam_id
        and lower(regexp_replace(btrim(q.question_text), '\s+', ' ', 'g'))
          = lower(regexp_replace(btrim(v_item.question_text), '\s+', ' ', 'g'))
    ) then
      update public.question_import_items
      set review_status = 'rejected',
          issues = (
            select array_agg(distinct issue)
            from unnest(v_item.issues || array['Skipped: an identical question already exists in this bank.']) as issue
          ),
          updated_at = now()
      where id = v_item.id;
      v_duplicates := v_duplicates + 1;
      continue;
    end if;

    v_position := v_position + 1;
    insert into public.exam_questions(
      exam_id, subject, question_text, option_a, option_b, option_c, option_d,
      correct_option, explanation, marks, position, source_type, source_name,
      source_url, source_year, syllabus_topic, review_status, format_verified,
      response_type, import_id, document_bank_id, paper_instruction, section_heading,
      section_instruction, question_instruction, shared_passage, question_type,
      answer_provenance, answer_verification_status, verification_notes,
      source_page, source_question_number, extraction_diagnostics
    )
    values (
      v_import.exam_id,
      v_import.subject,
      btrim(v_item.question_text),
      btrim(v_item.option_a),
      btrim(v_item.option_b),
      btrim(v_item.option_c),
      btrim(v_item.option_d),
      v_item.correct_option,
      nullif(btrim(coalesce(v_item.explanation, '')), ''),
      coalesce(v_item.marks, 1),
      v_position,
      case when v_import.source_verified then 'official_past_question' else 'unverified' end,
      v_import.source_name,
      v_import.source_url,
      v_import.paper_year,
      nullif(btrim(coalesce(v_item.topic, '')), ''),
      'approved',
      false,
      'single_choice',
      v_import.id,
      v_import.document_bank_id,
      v_item.paper_instruction,
      v_item.section_heading,
      v_item.section_instruction,
      v_item.question_instruction,
      v_item.shared_passage,
      v_item.question_type,
      v_item.answer_provenance,
      v_item.answer_verification_status,
      v_item.verification_notes,
      v_item.source_page,
      v_item.source_question_number,
      v_item.extraction_diagnostics
    )
    returning id into v_new_id;

    update public.question_import_items
    set question_id = v_new_id,
        review_status = 'imported',
        updated_at = now()
    where id = v_item.id;
    v_inserted := v_inserted + 1;
  end loop;

  select count(*)::int into v_remaining
  from public.question_import_items
  where import_id = v_import.id and review_status in ('pending', 'approved');

  update public.question_imports
  set imported_count = (
        select count(*)::int from public.question_import_items
        where import_id = v_import.id and review_status = 'imported'
      ),
      approved_count = (
        select count(*)::int from public.question_import_items
        where import_id = v_import.id and review_status = 'approved'
      ),
      duplicate_count = (
        select count(*)::int from public.question_import_items
        where import_id = v_import.id and review_status = 'rejected'
          and exists (
            select 1 from unnest(issues) as issue
            where issue like 'Skipped: an identical question%'
          )
      ),
      status = case when v_remaining = 0 then 'completed' else 'extracted' end,
      completed_at = case when v_remaining = 0 then now() else completed_at end,
      updated_at = now()
  where id = v_import.id;

  return jsonb_build_object(
    'inserted', v_inserted,
    'duplicates', v_duplicates,
    'incomplete', v_incomplete,
    'remaining', v_remaining
  );
end;
$function$;

revoke execute on function public.commit_question_import(uuid) from public, anon, authenticated;
grant execute on function public.commit_question_import(uuid) to service_role;

commit;
