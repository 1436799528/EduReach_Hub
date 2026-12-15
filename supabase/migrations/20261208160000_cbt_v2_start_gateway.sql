-- Candidate only: authenticated entrypoint for opt-in multi-device v2 attempts.
-- Do not apply without migration-ledger reconciliation and staging validation.
begin;

-- The narrow V2 executor reads visibility only; clients receive no table grant.
grant select on public.cbt_bank_security to cbt_v2_executor;
create policy cbt_v2_executor_public_bank_visibility on public.cbt_bank_security
  for select to cbt_v2_executor using (true);

-- V2 rollout deliberately starts with public banks only. This narrow RPC
-- replaces the non-migration candidate access predicate used in local rehearsal.
create function public.cbt_v2_public_bank_access(p_exam uuid) returns boolean
language sql stable security definer
set search_path = ''
as $access$
  select auth.uid() is not null and exists (
    select 1 from public.cbt_bank_security
    where exam_id = p_exam and visibility = 'public'
  )
$access$;
alter function public.cbt_v2_public_bank_access(uuid) owner to cbt_v2_executor;
revoke all on function public.cbt_v2_public_bank_access(uuid) from public, anon, authenticated, service_role, cbt_v2_client;
grant execute on function public.cbt_v2_public_bank_access(uuid) to authenticated;

create function public.cbt_v2_start_gateway(
  p_exam_id uuid,
  p_subjects text[],
  p_question_count integer default null,
  p_duration_minutes integer default null,
  p_mode text default 'practice',
  p_programme text default null
) returns table(
  attempt_id uuid,
  started_at timestamptz,
  expires_at timestamptz,
  total_questions integer,
  mode text,
  duration_minutes integer,
  selected_subjects text[],
  subject_plan jsonb,
  resumed boolean,
  protocol text
)
language plpgsql
security definer
set search_path = ''
as $gateway$
declare
  v_user uuid := auth.uid();
  v_result record;
begin
  if v_user is null then raise exception 'Authentication required.'; end if;
  -- V2 rollout initially supports explicitly public banks only. Restricted
  -- assignment parity remains a separate prerequisite; fail closed rather than
  -- create an attempt whose paper the caller cannot retrieve.
  if not exists (
    select 1 from public.cbt_bank_security
    where exam_id = p_exam_id and visibility = 'public'
  ) then
    raise exception 'CBT bank is not available for this versioned session.';
  end if;
  select * into v_result
  from public.cbt_start_configured_internal(
    p_exam_id, p_subjects, p_question_count, p_duration_minutes, p_mode, p_programme, 'v2'
  );
  return query
  select v_result.attempt_id, v_result.started_at, v_result.expires_at,
         v_result.total_questions, v_result.mode, v_result.duration_minutes,
         v_result.selected_subjects, v_result.subject_plan, v_result.resumed,
         a.protocol
  from public.cbt_attempts a
  where a.id = v_result.attempt_id and a.user_id = v_user and a.protocol = 'v2';
end
$gateway$;

alter function public.cbt_v2_start_gateway(uuid,text[],integer,integer,text,text) owner to cbt_v2_executor;
revoke all on function public.cbt_v2_start_gateway(uuid,text[],integer,integer,text,text)
  from public, anon, authenticated, service_role, cbt_v2_client;
grant execute on function public.cbt_v2_start_gateway(uuid,text[],integer,integer,text,text) to authenticated;

comment on function public.cbt_v2_start_gateway(uuid,text[],integer,integer,text,text) is
  'Opt-in authenticated start/resume of protocol v2 attempts. Identity comes from auth.uid(); v2 remains server- and migration-gated.';

commit;
