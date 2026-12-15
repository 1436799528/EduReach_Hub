-- Human-assisted OCR review, source regions and append-only correction provenance.
-- This migration is intentionally separate from the pending OCR provenance
-- migration; neither migration is applied by this task.
begin;

alter table public.question_import_items
  add column if not exists source_region jsonb,
  add column if not exists diagram_regions jsonb not null default '[]'::jsonb,
  add column if not exists original_ocr_extraction jsonb not null default '{}'::jsonb,
  add column if not exists corrected_question_text text,
  add column if not exists correction_history jsonb not null default '[]'::jsonb,
  add column if not exists is_manual_transcription boolean not null default false,
  add column if not exists question_verification_status text not null default 'ocr_extracted',
  add column if not exists question_verified_by uuid,
  add column if not exists question_verified_at timestamptz,
  add column if not exists answer_verified_by uuid,
  add column if not exists answer_verified_at timestamptz;

alter table public.exam_questions
  add column if not exists source_region jsonb,
  add column if not exists diagram_regions jsonb not null default '[]'::jsonb,
  add column if not exists original_ocr_extraction jsonb not null default '{}'::jsonb,
  add column if not exists corrected_question_text text,
  add column if not exists correction_history jsonb not null default '[]'::jsonb,
  add column if not exists is_manual_transcription boolean not null default false,
  add column if not exists question_verification_status text not null default 'approved_for_publication',
  add column if not exists question_verified_by uuid,
  add column if not exists question_verified_at timestamptz,
  add column if not exists answer_verified_by uuid,
  add column if not exists answer_verified_at timestamptz;

update public.question_import_items
set original_ocr_extraction = jsonb_build_object(
      'questionText', question_text,
      'optionA', option_a,
      'optionB', option_b,
      'optionC', option_c,
      'optionD', option_d,
      'optionE', option_e,
      'correctOption', correct_option,
      'rawText', raw_text
    )
where original_ocr_extraction = '{}'::jsonb
  and coalesce(is_manual_transcription, false) = false;

update public.exam_questions
set original_ocr_extraction = jsonb_build_object(
      'questionText', question_text,
      'optionA', option_a,
      'optionB', option_b,
      'optionC', option_c,
      'optionD', option_d,
      'rawText', question_text
    )
where original_ocr_extraction = '{}'::jsonb;

alter table public.question_import_items
  drop constraint if exists question_import_items_question_verification_status_check,
  add constraint question_import_items_question_verification_status_check
    check (question_verification_status in ('ocr_extracted', 'needs_correction', 'manual_transcription_pending', 'human_verified', 'approved_for_publication')),
  add constraint question_import_items_correction_history_array_check
    check (jsonb_typeof(correction_history) = 'array'),
  add constraint question_import_items_diagram_regions_array_check
    check (jsonb_typeof(diagram_regions) = 'array');

alter table public.exam_questions
  drop constraint if exists exam_questions_question_verification_status_check,
  add constraint exam_questions_question_verification_status_check
    check (question_verification_status in ('ocr_extracted', 'needs_correction', 'manual_transcription_pending', 'human_verified', 'approved_for_publication')),
  add constraint exam_questions_correction_history_array_check
    check (jsonb_typeof(correction_history) = 'array'),
  add constraint exam_questions_diagram_regions_array_check
    check (jsonb_typeof(diagram_regions) = 'array');

create index if not exists question_import_items_source_number_idx
  on public.question_import_items (import_id, source_page, source_question_number)
  where source_question_number is not null;

create or replace function public.count_manual_question_import_item()
returns trigger
language plpgsql
set search_path = ''
as $function$
begin
  if new.is_manual_transcription then
    update public.question_imports set item_count = item_count + 1, updated_at = now() where id = new.import_id;
  end if;
  return new;
end;
$function$;
create trigger question_import_manual_item_count
  after insert on public.question_import_items
  for each row execute function public.count_manual_question_import_item();

create or replace function public.capture_question_import_original_ocr()
returns trigger
language plpgsql
set search_path = ''
as $function$
declare
  i integer;
begin
  if tg_op = 'INSERT' then
    if coalesce(new.extraction_diagnostics -> 'originalOcrExtraction', '{}'::jsonb) <> '{}'::jsonb
       and new.original_ocr_extraction = '{}'::jsonb then
      new.original_ocr_extraction := new.extraction_diagnostics -> 'originalOcrExtraction';
    end if;
    if jsonb_typeof(new.extraction_diagnostics -> 'sourceRegion') = 'object' and new.source_region is null then
      new.source_region := new.extraction_diagnostics -> 'sourceRegion';
    end if;
    if jsonb_typeof(new.extraction_diagnostics -> 'diagramRegions') = 'array'
       and new.diagram_regions = '[]'::jsonb then
      new.diagram_regions := new.extraction_diagnostics -> 'diagramRegions';
    end if;
    if coalesce((new.extraction_diagnostics ->> 'isManualTranscription')::boolean, false) then
      new.is_manual_transcription := true;
      new.question_verification_status := 'manual_transcription_pending';
    end if;
  else
    if new.original_ocr_extraction <> old.original_ocr_extraction then
      raise exception 'Original OCR extraction is immutable.';
    end if;
    if jsonb_array_length(new.correction_history) < jsonb_array_length(old.correction_history) then
      raise exception 'Correction history is append-only.';
    end if;
    for i in 0..jsonb_array_length(old.correction_history) - 1 loop
      if new.correction_history -> i <> old.correction_history -> i then
        raise exception 'Correction history is append-only.';
      end if;
    end loop;
  end if;
  return new;
end;
$function$;

create trigger question_import_item_original_ocr
before insert or update of original_ocr_extraction, correction_history, extraction_diagnostics
on public.question_import_items
for each row execute function public.capture_question_import_original_ocr();

create or replace function public.guard_question_import_item_verification()
returns trigger
language plpgsql
set search_path = ''
as $function$
begin
  if new.question_verification_status = 'human_verified' and
     (new.question_verified_by is null or new.question_verified_at is null) then
    raise exception 'Human verification must record the administrator and timestamp.';
  end if;
  if new.answer_verification_status = 'verified' and
     (new.answer_verified_by is null or new.answer_verified_at is null) then
    raise exception 'Answer verification must record the administrator and timestamp.';
  end if;
  if new.review_status = 'approved' then
    if new.question_verification_status <> 'human_verified' then
      raise exception 'Question text must be human verified before approval.';
    end if;
    if new.answer_verification_status <> 'verified' or new.correct_option is null then
      raise exception 'The answer must be verified separately before publication approval.';
    end if;
    if length(btrim(coalesce(new.question_text, ''))) < 8
       or nullif(btrim(new.option_a), '') is null
       or nullif(btrim(new.option_b), '') is null
       or nullif(btrim(new.option_c), '') is null
       or nullif(btrim(new.option_d), '') is null
       or nullif(btrim(coalesce(new.option_e, '')), '') is not null then
      raise exception 'Question text and exactly four nonblank options are required before approval.';
    end if;
    if coalesce((new.extraction_diagnostics ->> 'visualReference')::boolean, false)
       and jsonb_array_length(new.diagram_regions) = 0 then
      raise exception 'A diagram-dependent question needs an explicitly attached diagram region before approval.';
    end if;
    new.question_verification_status := 'approved_for_publication';
  elsif new.question_verification_status = 'approved_for_publication'
        and new.review_status not in ('approved', 'imported') then
    raise exception 'Publication verification status is set only when the item is approved or published.';
  end if;
  return new;
end;
$function$;

create trigger question_import_item_verification_guard
before insert or update of review_status, question_verification_status, answer_verification_status,
  question_text, option_a, option_b, option_c, option_d, option_e, correct_option,
  source_region, diagram_regions
on public.question_import_items
for each row execute function public.guard_question_import_item_verification();

create or replace function public.guard_imported_exam_question_verification()
returns trigger
language plpgsql
set search_path = ''
as $function$
begin
  if new.import_id is not null then
    if new.review_status <> 'approved' or new.question_verification_status <> 'approved_for_publication' then
      raise exception 'Only approved and human-verified import questions may enter the live bank.';
    end if;
    if new.answer_verification_status <> 'verified' or new.correct_option is null then
      raise exception 'An unverified answer cannot enter the live question bank.';
    end if;
    if length(btrim(new.question_text)) < 8
       or nullif(btrim(new.option_a), '') is null
       or nullif(btrim(new.option_b), '') is null
       or nullif(btrim(new.option_c), '') is null
       or nullif(btrim(new.option_d), '') is null then
      raise exception 'Imported questions require complete text and exactly four options.';
    end if;
  end if;
  return new;
end;
$function$;

create trigger imported_exam_question_verification_guard
before insert or update of import_id, review_status, question_verification_status, answer_verification_status,
  question_text, option_a, option_b, option_c, option_d, correct_option
on public.exam_questions
for each row execute function public.guard_imported_exam_question_verification();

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
  perform pg_advisory_xact_lock(hashtext('cbt_bank:' || v_import.exam_id::text)::bigint);
  perform 1 from public.question_import_items
  where import_id = v_import.id order by source_index for update;

  if exists (
    select 1 from public.question_import_items i
    where i.import_id = v_import.id and i.review_status = 'approved' and i.question_id is null
      and (
        i.question_verification_status <> 'approved_for_publication'
        or i.answer_verification_status <> 'verified'
        or i.question_verified_by is null
        or i.answer_verified_by is null
        or length(btrim(i.question_text)) < 8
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
    raise exception 'Approved questions require verified wording, a separately verified answer, and exactly four complete options.';
  end if;

  select coalesce(max(q.position), 0) into v_position
  from public.exam_questions q where q.exam_id = v_import.exam_id;

  for v_item in
    select * from public.question_import_items
    where import_id = v_import.id and review_status = 'approved' and question_id is null
    order by source_index
  loop
    if v_item.correct_option is null
       or btrim(v_item.question_text) = ''
       or btrim(v_item.option_a) = '' or btrim(v_item.option_b) = ''
       or btrim(v_item.option_c) = '' or btrim(v_item.option_d) = ''
       or nullif(btrim(coalesce(v_item.option_e, '')), '') is not null
       or v_item.question_verification_status <> 'approved_for_publication'
       or v_item.answer_verification_status <> 'verified' then
      v_incomplete := v_incomplete + 1;
      continue;
    end if;

    -- Same wording is a warning, not a discard rule. Different source editions
    -- can legitimately repeat stems, so retain the candidate and surface the
    -- possible duplicate to the administrator.
    if exists (
      select 1 from public.exam_questions q
      where q.exam_id = v_import.exam_id
        and lower(regexp_replace(btrim(q.question_text), '\s+', ' ', 'g'))
          = lower(regexp_replace(btrim(v_item.question_text), '\s+', ' ', 'g'))
    ) then
      v_duplicates := v_duplicates + 1;
      update public.question_import_items
      set issues = array(select distinct issue from unnest(issues || array['Potential duplicate wording retained for administrator review; it was not automatically discarded.']) as issue),
          updated_at = now()
      where id = v_item.id;
    end if;

    v_position := v_position + 1;
    insert into public.exam_questions(
      exam_id, subject, question_text, option_a, option_b, option_c, option_d,
      correct_option, explanation, marks, position, source_type, source_name,
      source_url, source_year, syllabus_topic, review_status, format_verified,
      response_type, import_id, document_bank_id, paper_instruction, section_heading,
      section_instruction, question_instruction, shared_passage, question_type,
      answer_provenance, answer_verification_status, verification_notes,
      source_page, source_question_number, extraction_diagnostics,
      source_region, diagram_regions, original_ocr_extraction, corrected_question_text,
      correction_history, is_manual_transcription, question_verification_status,
      question_verified_by, question_verified_at, answer_verified_by, answer_verified_at
    )
    values (
      v_import.exam_id, v_import.subject, btrim(v_item.question_text),
      btrim(v_item.option_a), btrim(v_item.option_b), btrim(v_item.option_c), btrim(v_item.option_d),
      v_item.correct_option, nullif(btrim(coalesce(v_item.explanation, '')), ''), coalesce(v_item.marks, 1),
      v_position, case when v_import.source_verified then 'official_past_question' else 'unverified' end,
      v_import.source_name, v_import.source_url, v_import.paper_year,
      nullif(btrim(coalesce(v_item.topic, '')), ''), 'approved', false, 'single_choice',
      v_import.id, v_import.document_bank_id, v_item.paper_instruction, v_item.section_heading,
      v_item.section_instruction, v_item.question_instruction, v_item.shared_passage, v_item.question_type,
      v_item.answer_provenance, v_item.answer_verification_status, v_item.verification_notes,
      v_item.source_page, v_item.source_question_number, v_item.extraction_diagnostics,
      v_item.source_region, v_item.diagram_regions, v_item.original_ocr_extraction,
      v_item.corrected_question_text, v_item.correction_history, v_item.is_manual_transcription,
      'approved_for_publication', v_item.question_verified_by, v_item.question_verified_at,
      v_item.answer_verified_by, v_item.answer_verified_at
    ) returning id into v_new_id;

    update public.question_import_items
    set question_id = v_new_id, review_status = 'imported', updated_at = now()
    where id = v_item.id;
    v_inserted := v_inserted + 1;
  end loop;

  select count(*)::int into v_remaining
  from public.question_import_items where import_id = v_import.id and review_status in ('pending', 'approved');

  update public.question_imports
  set imported_count = (select count(*)::int from public.question_import_items where import_id = v_import.id and review_status = 'imported'),
      approved_count = (select count(*)::int from public.question_import_items where import_id = v_import.id and review_status = 'approved'),
      duplicate_count = (select count(*)::int from public.question_import_items where import_id = v_import.id and review_status = 'imported' and (duplicate_of is not null or exists (select 1 from unnest(issues) as issue where issue like 'Potential duplicate wording%'))),
      status = case when v_remaining = 0 then 'completed' else 'extracted' end,
      completed_at = case when v_remaining = 0 then now() else completed_at end,
      updated_at = now()
  where id = v_import.id;

  return jsonb_build_object('inserted', v_inserted, 'duplicates', v_duplicates, 'incomplete', v_incomplete, 'remaining', v_remaining);
end;
$function$;
revoke execute on function public.commit_question_import(uuid) from public, anon, authenticated;
grant execute on function public.commit_question_import(uuid) to service_role;

comment on column public.question_import_items.original_ocr_extraction is
  'Immutable first-pass text/options captured before administrator edits; separate from corrected live fields.';
comment on column public.question_import_items.source_region is
  'Normalized page rectangle from OCR word bounding boxes or an explicit administrator selection; null when not known.';
comment on column public.question_import_items.question_verification_status is
  'Question text/layout verification, independent of answer_verification_status and review_status.';

commit;
