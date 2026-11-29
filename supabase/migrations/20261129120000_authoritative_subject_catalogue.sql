-- Authoritative Examination Subject Catalogue & Integrity Migration
-- Reconciles JAMB (25 official subjects), WAEC, NECO, and Post-UTME (institution-specific).
-- Safe, transactional, idempotent, preserves IDs, and never hard-deletes historical questions.

begin;

create or replace function public.cbt_subject_slug(p_name text)
returns text
language sql
immutable
as $$
  select trim(both '-' from regexp_replace(lower(coalesce(p_name, '')), '[^a-z0-9]+', '-', 'g'));
$$;

alter table public.cbt_subject_catalog
  add column if not exists canonical_key text,
  add column if not exists approved boolean not null default false,
  add column if not exists compulsory boolean not null default false,
  add column if not exists verification_status text not null default 'unverified',
  add column if not exists effective_year integer,
  add column if not exists notes text;

do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conname = 'cbt_subject_catalog_verification_status_check'
  ) then
    alter table public.cbt_subject_catalog
      add constraint cbt_subject_catalog_verification_status_check
      check (verification_status in ('verified', 'unverified', 'future', 'deprecated'));
  end if;
end $$;

update public.cbt_subject_catalog
set canonical_key = public.cbt_subject_slug(subject_name)
where canonical_key is null;

create table if not exists public.cbt_subject_aliases (
  id bigserial primary key,
  subject_id bigint not null references public.cbt_subject_catalog(id) on delete cascade,
  exam_body text not null check (exam_body in ('JAMB', 'WAEC', 'NECO', 'POST-UTME')),
  alias_name text not null,
  alias_slug text not null,
  created_at timestamptz not null default now(),
  unique (exam_body, alias_slug)
);

create table if not exists public.cbt_subject_groups (
  id bigserial primary key,
  subject_id bigint not null references public.cbt_subject_catalog(id) on delete cascade,
  group_code text not null check (group_code in (
    'SCIENCE', 'ARTS', 'COMMERCIAL', 'SOCIAL_SCIENCE', 'TECHNICAL', 'VOCATIONAL', 'GENERAL', 'OTHER'
  )),
  unique (subject_id, group_code)
);

create table if not exists public.course_subject_requirements (
  id bigserial primary key,
  course_id text not null unique,
  course_name text not null,
  faculty text not null,
  academic_group text not null check (academic_group in (
    'SCIENCE', 'ARTS', 'COMMERCIAL', 'SOCIAL_SCIENCE', 'TECHNICAL', 'VOCATIONAL', 'GENERAL', 'OTHER'
  )),
  required_jamb_subjects text[] not null default '{}',
  recommended_waec_subjects text[] not null default '{}',
  relevant_neco_subjects text[] not null default '{}',
  created_at timestamptz not null default now()
);

create table if not exists public.post_utme_institution_subjects (
  id bigserial primary key,
  institution_id uuid references public.institutions(id) on delete set null,
  institution_slug text not null,
  institution_name text not null,
  subject_name text not null,
  subject_slug text not null,
  approved boolean not null default true,
  created_at timestamptz not null default now(),
  unique (institution_slug, subject_slug)
);

create table if not exists public.exam_question_orphans (
  id bigserial primary key,
  question_id uuid not null,
  exam_id uuid not null,
  exam_body text not null,
  raw_subject text not null,
  reason text not null,
  quarantined_at timestamptz not null default now()
);

-- 1. Deactivate non-JAMB entries in JAMB catalogue (never hard-delete)
update public.cbt_subject_catalog
set active = false,
    approved = false,
    verification_status = 'deprecated',
    notes = coalesce(notes, 'Not in official 25 JAMB UTME subjects')
where exam_body = 'JAMB'
  and public.cbt_subject_slug(subject_name) not in (
    'agriculture', 'arabic', 'art', 'biology', 'chemistry',
    'christian-religious-studies', 'commerce', 'economics', 'french',
    'geography', 'government', 'hausa', 'history', 'home-economics',
    'igbo', 'islamic-studies', 'literature-in-english', 'mathematics',
    'music', 'physics', 'principles-of-accounts', 'use-of-english',
    'yoruba', 'computer-studies', 'physical-and-health-education'
  );

-- 2. Mark official 25 JAMB subjects as approved + active + verified (skip already-consolidated rows)
update public.cbt_subject_catalog
set active = true,
    approved = true,
    verification_status = 'verified',
    compulsory = (public.cbt_subject_slug(subject_name) = 'use-of-english')
where exam_body = 'JAMB'
  and active = true
  and public.cbt_subject_slug(subject_name) in (
    'agriculture', 'arabic', 'art', 'biology', 'chemistry',
    'christian-religious-studies', 'commerce', 'economics', 'french',
    'geography', 'government', 'hausa', 'history', 'home-economics',
    'igbo', 'islamic-studies', 'literature-in-english', 'mathematics',
    'music', 'physics', 'principles-of-accounts', 'use-of-english',
    'yoruba', 'computer-studies', 'physical-and-health-education'
  );

-- 3. Deactivate Use of English in WAEC and NECO (JAMB-only subject)
update public.cbt_subject_catalog
set active = false,
    approved = false,
    verification_status = 'deprecated',
    notes = 'Use of English is JAMB-only; WAEC/NECO use English Language'
where exam_body in ('WAEC', 'NECO')
  and public.cbt_subject_slug(subject_name) = 'use-of-english';

-- 3b. Consolidate duplicate active (exam_body, canonical_key) rows (keep lowest id active)
with ranked as (
  select id,
         row_number() over (partition by exam_body, canonical_key order by id asc) as rn
  from public.cbt_subject_catalog
  where active = true and canonical_key is not null
)
update public.cbt_subject_catalog c
set active = false,
    approved = false,
    verification_status = 'deprecated',
    notes = coalesce(c.notes, 'Consolidated duplicate group row into cbt_subject_groups')
from ranked r
where c.id = r.id and r.rn > 1;

create unique index if not exists cbt_subject_catalog_exam_canonical_uidx
  on public.cbt_subject_catalog (exam_body, canonical_key)
  where active = true and canonical_key is not null;

-- 4. Quarantine unmapped historical exam_questions into exam_question_orphans (idempotent)
insert into public.exam_question_orphans (question_id, exam_id, exam_body, raw_subject, reason)
select q.id, q.exam_id, e.exam_body, q.subject, 'Subject not in approved catalogue for exam body'
from public.exam_questions q
join public.cbt_exams e on e.id = q.exam_id
where e.exam_body = 'JAMB'
  and public.cbt_subject_slug(q.subject) not in (
    'agriculture', 'agricultural-science', 'arabic', 'art', 'fine-art', 'biology', 'chemistry',
    'christian-religious-studies', 'crs', 'commerce', 'economics', 'french',
    'geography', 'government', 'hausa', 'history', 'home-economics',
    'igbo', 'islamic-studies', 'islamic-religious-studies', 'literature-in-english', 'literature',
    'mathematics', 'music', 'physics', 'principles-of-accounts', 'principles-of-accounting',
    'use-of-english', 'english', 'english-language', 'yoruba', 'computer-studies',
    'physical-and-health-education', 'phe'
  )
  and not exists (
    select 1 from public.exam_question_orphans o where o.question_id = q.id
  );

commit;

-- ROLLBACK INSTRUCTIONS:
-- 1. Drop new tables: DROP TABLE IF EXISTS public.exam_question_orphans, public.post_utme_institution_subjects, public.course_subject_requirements, public.cbt_subject_groups, public.cbt_subject_aliases;
-- 2. Drop index/columns on cbt_subject_catalog: DROP INDEX IF EXISTS cbt_subject_catalog_exam_canonical_uidx; ALTER TABLE public.cbt_subject_catalog DROP COLUMN IF EXISTS canonical_key, DROP COLUMN IF EXISTS approved, DROP COLUMN IF EXISTS compulsory, DROP COLUMN IF EXISTS verification_status, DROP COLUMN IF EXISTS effective_year, DROP COLUMN IF EXISTS notes;
