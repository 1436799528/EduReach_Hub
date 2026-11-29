-- Intelligent Past Question Ingestion, Answer Provenance & Simulator Traceability
-- Extends question_imports, question_import_items, and exam_questions non-destructively.

begin;

alter table public.question_imports
  add column if not exists document_bank_id uuid references public.document_bank(id) on delete set null,
  add column if not exists document_type text not null default 'question_paper',
  add column if not exists exam_session text,
  add column if not exists paper_number text,
  add column if not exists detected_metadata jsonb not null default '{}'::jsonb,
  add column if not exists linked_import_id uuid references public.question_imports(id) on delete set null;

do $$
begin
  if not exists (
    select 1 from pg_constraint where conname = 'question_imports_document_type_check'
  ) then
    alter table public.question_imports
      add constraint question_imports_document_type_check
      check (document_type in ('question_paper', 'answer_key', 'marking_scheme', 'question_bank'));
  end if;
end $$;

alter table public.question_import_items
  add column if not exists paper_instruction text,
  add column if not exists section_heading text,
  add column if not exists section_instruction text,
  add column if not exists question_instruction text,
  add column if not exists shared_passage text,
  add column if not exists parent_question_number text,
  add column if not exists question_type text not null default 'mcq',
  add column if not exists marks integer,
  add column if not exists answer_provenance text not null default 'UNVERIFIED',
  add column if not exists answer_verification_status text not null default 'needs_review',
  add column if not exists verification_notes text,
  add column if not exists source_page integer;

do $$
begin
  if not exists (
    select 1 from pg_constraint where conname = 'question_import_items_question_type_check'
  ) then
    alter table public.question_import_items
      add constraint question_import_items_question_type_check
      check (question_type in ('mcq', 'numerical', 'short_answer', 'theory', 'comprehension'));
  end if;
  if not exists (
    select 1 from pg_constraint where conname = 'question_import_items_answer_provenance_check'
  ) then
    alter table public.question_import_items
      add constraint question_import_items_answer_provenance_check
      check (answer_provenance in ('OFFICIAL_KEY', 'AI_GENERATED', 'HUMAN_VERIFIED', 'UNVERIFIED'));
  end if;
  if not exists (
    select 1 from pg_constraint where conname = 'question_import_items_verification_status_check'
  ) then
    alter table public.question_import_items
      add constraint question_import_items_verification_status_check
      check (answer_verification_status in ('verified', 'needs_review', 'conflicting', 'unanswered', 'unsupported_type'));
  end if;
end $$;

alter table public.exam_questions
  add column if not exists document_bank_id uuid references public.document_bank(id) on delete set null,
  add column if not exists paper_instruction text,
  add column if not exists section_instruction text,
  add column if not exists question_instruction text,
  add column if not exists shared_passage text,
  add column if not exists question_type text not null default 'mcq',
  add column if not exists answer_provenance text not null default 'UNVERIFIED',
  add column if not exists source_page integer,
  add column if not exists source_question_number text;

commit;
