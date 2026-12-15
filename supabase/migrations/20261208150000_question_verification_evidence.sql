-- Local review required. Append-only, admin-only verification evidence for
-- staged questions. No question is imported or published by this migration.
begin;

create table if not exists public.question_verification_events (
  id uuid primary key default gen_random_uuid(),
  import_item_id uuid not null references public.question_import_items(id) on delete restrict,
  event_type text not null check (event_type in (
    'source_checked', 'ai_solved', 'ai_cross_checked', 'human_reviewed',
    'official_key_verified', 'held', 'rejected'
  )),
  actor_type text not null check (actor_type in ('ai', 'administrator', 'system')),
  actor_id uuid,
  evidence jsonb not null check (jsonb_typeof(evidence) = 'object'),
  client_event_id uuid not null,
  created_at timestamptz not null default clock_timestamp(),
  unique (import_item_id, client_event_id),
  check (
    (event_type in ('human_reviewed', 'official_key_verified', 'held', 'rejected')
      and actor_type = 'administrator' and actor_id is not null)
    or
    (event_type in ('ai_solved', 'ai_cross_checked') and actor_type = 'ai' and actor_id is null)
    or
    (event_type = 'source_checked' and actor_type in ('ai', 'administrator', 'system'))
  ),
  check (
    event_type <> 'source_checked'
    or (
      evidence ? 'source_reference'
      and evidence ? 'question_text_checked'
      and evidence ? 'options_checked'
      and evidence ->> 'question_text_checked' = 'true'
      and evidence ->> 'options_checked' = 'true'
    )
  ),
  check (
    event_type not in ('ai_solved', 'ai_cross_checked')
    or (
      evidence ? 'principle'
      and evidence ? 'derivation'
      and evidence ? 'formulae_calculations_units'
      and evidence ? 'option_reasoning'
      and evidence ? 'ambiguity'
      and evidence ? 'assumptions'
      and evidence ? 'practical_cross_check'
    )
  ),
  check (
    event_type <> 'ai_cross_checked'
    or (evidence ? 'cross_check_method' and evidence ? 'cross_check_result')
  ),
  check (
    event_type <> 'official_key_verified'
    or (
      evidence ? 'key_source'
      and evidence ? 'key_locator'
      and evidence ->> 'source_identity_confirmed' = 'true'
    )
  ),
  check (
    event_type not in ('held', 'rejected')
    or nullif(btrim(evidence ->> 'reason'), '') is not null
  )
);

create index if not exists question_verification_events_item_timeline_idx
  on public.question_verification_events (import_item_id, created_at desc, id desc);

alter table public.question_verification_events enable row level security;
revoke all on public.question_verification_events from public, anon, authenticated, service_role;
grant select, insert on public.question_verification_events to service_role;

create or replace function public.question_verification_events_immutable()
returns trigger
language plpgsql
set search_path = ''
as $function$
begin
  raise exception 'Question verification evidence is append-only.';
end;
$function$;

create trigger question_verification_events_immutable
before update or delete on public.question_verification_events
for each row execute function public.question_verification_events_immutable();

create trigger question_verification_events_no_truncate
before truncate on public.question_verification_events
for each statement execute function public.question_verification_events_immutable();

-- A recorded hold/rejection cannot be bypassed by setting the older review
-- column to approved. A newer administrator human_reviewed event is required
-- to clear the hold; AI events alone never do so.
create or replace function public.guard_question_import_hold()
returns trigger
language plpgsql
set search_path = ''
as $function$
declare
  v_latest_hold_at timestamptz;
begin
  if new.review_status = 'approved' and old.review_status is distinct from 'approved' then
    select created_at into v_latest_hold_at
    from public.question_verification_events
    where import_item_id = old.id
      and event_type in ('held', 'rejected')
    order by created_at desc, id desc
    limit 1;
    if v_latest_hold_at is not null and not exists (
      select 1
      from public.question_verification_events
      where import_item_id = old.id
        and event_type = 'human_reviewed'
        and created_at > v_latest_hold_at
    ) then
      raise exception 'A held or rejected question requires a subsequent human review before approval.';
    end if;
  end if;
  return new;
end;
$function$;

create trigger question_import_hold_guard
before update of review_status on public.question_import_items
for each row execute function public.guard_question_import_hold();

comment on table public.question_verification_events is
  'Append-only evidence for source checks, AI answer work, independent cross-checks, human review, official-key verification, holds and rejections. AI events cannot satisfy human/official verification.';

commit;
