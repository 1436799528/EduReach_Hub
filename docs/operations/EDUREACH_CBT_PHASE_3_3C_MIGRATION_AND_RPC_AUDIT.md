# EduReach CBT Phase 3.3C — Migration Integrity and RPC Dependency Audit

**Assessment date:** 2026-12-08  
**Scope:** repository/source audit on the current feature branch only. No database, staging, or production project was queried or changed. No migration was renamed, edited, applied, or marked as applied.

## Executive finding

**Migration history: unresolved; do not treat a clean Supabase CLI replay or hosted ledger reconciliation as proven.** The repository contains 14 SQL files under three repeated **8-digit date prefixes** (`20260903`, `20260919`, `20260920`). These are legacy date-style filenames, not 14-digit timestamp-version duplicates: there is no repeated 14-digit prefix in the checked-in migration inventory. The 8-digit groups have different names and distinct SQL bodies, and the repository intentionally classifies shared 8-digit prefixes as `shared` for its checklist. That convention is not evidence that Supabase CLI accepts them as a replayable history, nor that a ledger row can identify each file.

**Restricted-bank dependencies: incomplete for deployment.** The nine application-referenced RPCs are present only in non-deployable candidate SQL, not in `supabase/migrations/`. Their source contracts can be documented, but their presence in candidate files does not mean they exist in a database. The existing application paths fail closed in multiple cases when these objects are missing; candidate readiness is not equivalent to policy enforcement across every CBT route.

**Disposition:** make no migration rename/consolidation or database correction in this phase. Continue preserving the historical files and ledger. Reconcile source-to-ledger and CLI behavior on an isolated Supabase branch/project with a written file-by-file mapping before considering forward-only changes. Keep the restricted-bank candidates separate until all question-serving, publication, scoring, results, and admin operations are covered and reviewed.

## 1. Method and evidence boundary

Inspected the full 14-file shared-prefix inventory, relevant SQL definitions and filename order, `scripts/migration-checklist.ts`, `supabase/ci/production-validation.sql`, `docs/operations/SUPABASE_MIGRATION_HISTORY_RECONCILIATION.md`, the Phase 3.3B validation report, candidate SQL, server route call sites, schema-audit tests, and CBT Phase 3.1 security/lifecycle notes.

The repository-local checks previously recorded in Phase 3.3B are useful but have narrower scope than Supabase validation:

- PGlite replayed 113/113 checked-in SQL files in filename order with repository platform shims. This demonstrates that replay in that embedded/shimmed setup completed; it does **not** test the Supabase CLI, real Supabase roles/Auth/PostgREST, hosted history, or migration repair behavior.
- The generated checklist covers 113/113 files. It deliberately assigns the shared-prefix files a name-based rule and leaves one historical file unresolved. It does not write or validate a Supabase migration ledger.
- The repository schema audit records the nine RPC dependencies as candidate-only. No live function/catalog/grant inspection was done for this audit.
- The pre-existing reconciliation note records earlier remote-ledger divergence and specifically leaves `20260903_production_security_hardening.sql` unresolved. Its dated remote counts are historical observations, not a current ledger snapshot.

No Docker, Supabase startup/reset, SQL editor, staging, or production access was used or required.

## 2. Duplicate-prefix migration inventory and ordering

All prefixes below are the exact filename prefixes. The `8-digit` value is a date, not a unique timestamp. Filename order is also the current local replay/checklist order.

### `20260903` — six distinct policy/security changes

| Filename | SQL objects/behavior and relevant dependencies |
|---|---|
| `20260903_enable_staff_service_request_moderation.sql` | Replaces staff SELECT/UPDATE policies on `service_requests`; calls `public.is_staff(auth.uid())`. Depends on the base service-request table and staff predicate. |
| `20260903_harden_profile_and_submission_rls.sql` | Replaces profile insert/update policies and campus-post, past-question, resource and service-request submission policies. Depends on base tables and `is_staff`. |
| `20260903_production_security_hardening.sql` | Restricts `handle_new_student_profile()` execution; creates/indexes/RLS-protects `edureach_material_notes`; tightens service-request/campus-post policies; defines `get_campus_feed_profiles(uuid[])`; adjusts storage-object policies. Depends on the referenced profile/content/storage objects and helper routines. **This is the one unresolved history mapping called out by the reconciliation document; a similarly named ledger entry is explicitly not established as equivalent.** |
| `20260903_restrict_notification_creation_to_staff.sql` | Replaces notification insert policy using profile role values. Depends on `edureach_notifications`, `profiles`, and role data. |
| `20260903_restrict_profile_client_columns.sql` | Changes authenticated profile column-level UPDATE/INSERT grants. Depends on `profiles` and existing grant state. |
| `20260903_scope_past_questions_to_student_programme.sql` | Replaces approved-past-question SELECT policy using uploader, staff predicate, course/programme and profile relationships. Depends on those base tables and `is_staff`. |

The files have separate policy/table/function/grant targets; they are not duplicate copies. Their references are to pre-existing schema/helpers rather than to each other's newly created objects. Local filename order is deterministic; no intra-group prerequisite requires the current lexical order based on the SQL inspected. That does **not** establish which exact file contents were applied remotely.

### `20260919` — five files, including a create-then-drop auth handler sequence

| Filename | SQL objects/behavior and relevant dependencies |
|---|---|
| `20260919_admin_cbt_production_hardening.sql` | Creates `admin_audit_logs`, indexes and RLS; defines service-role `admin_audit_log(...)`; revokes direct browser access to question/attempt/answer writes. Depends on auth users, CBT objects and roles. |
| `20260919_auth_cbt_consistency_hardening.sql` | Defines `handle_new_user()` and installs/replaces `on_auth_user_created` on `auth.users`; removes the public question policy; adds one-in-progress attempt uniqueness. Depends on profiles, wallets, CBT tables and Supabase Auth. |
| `20260919_payment_idempotency.sql` | Creates RLS-protected `payment_events` plus provider-event/reference unique indexes. Separate payment schema work. |
| `20260919_production_hardening.sql` | Reasserts direct CBT write restrictions; replaces `get_cbt_result(uuid)` with an owner/submitted-result projection; adjusts service catalog fields/index and function ACLs. Depends on CBT tables/functions and service catalog. |
| `20260919_remove_redundant_auth_trigger.sql` | Drops `on_auth_user_created` and `handle_new_user()` created by the preceding `auth_cbt_consistency_hardening` file in filename order. Its comment names other canonical auth triggers. This is an actual inter-file ordering dependency, not redundant duplicate SQL. |

The current order means the legacy auth handler is created and then removed. The following date group’s `20260920_auth_and_profile_completion.sql` recreates/updates the handler function and profile columns/grants, but does not itself install the trigger. Other canonical auth triggers are mentioned by the removal file; whether every intended trigger is present in a specific deployment is a ledger/schema question, not inferred from this sequence.

`admin_audit_logs` is created at the first file in the local group and used by later application/candidate code; it is not dropped by the subsequent files. The production-hardening file relies on the baseline CBT tables/functions. The payment file is independent of the auth-handler create/drop pair.

### `20260920` — three distinct workflows/schema changes

| Filename | SQL objects/behavior and relevant dependencies |
|---|---|
| `20260920_auth_and_profile_completion.sql` | Adds profile completion/auth columns, replaces `handle_new_user()` and grants profile column updates. Depends on baseline `profiles`/`student_wallets`; it recreates the function after the prior group dropped it. |
| `20260920_production_student_workflows.sql` | Seeds/upserts service catalog rows and defines public service lookup plus legacy CBT start/question/submit RPCs, including caller ownership checks in submit. Depends on base service and CBT tables/functions. The legacy SQL shown here still chooses questions from the live exam bank and is not the later frozen-paper/V2 protocol. |
| `20260920_student_portal_data_backbone.sql` | Creates student saved items, notifications, CGPA, wallet transaction and security-event tables; trigger/helper and wallet-credit function; indexes, RLS and grants. Depends on profile/wallet objects and other base tables. |

No direct dependency between these three bodies was identified that makes the current order invalid; they are separate workstreams, with the auth profile file relying on existing profile/wallet schema. The student portal backbone's same-day position after the workflow file is just the repository's deterministic filename ordering, not evidence that all historical deployments followed that exact order.

## 3. Duplicate-prefix interpretation, rename/consolidation and ledger impact

The prefixes are **shared legacy dates**, not same-name/same-SQL conflicts. Existing reconciliation materials explicitly distinguish `shared` 8-digit versions from unique 14-digit versions. The checklist uses filename matching for shared entries because a single ledger version cannot vouch for all files. One `20260903` migration remains `unresolved`; the reconciliation document forbids treating a similarly named remote entry as equivalent without source comparison.

No rename, consolidation, or timestamp re-versioning is safe on the current evidence:

1. Changing filenames changes migration identity and can turn files that an environment previously recorded under different versions into apparently new pending migrations—or hide unapplied work.
2. Combining files changes the migration unit and can mask partial/historical application; ordering-sensitive `20260919` create/drop behavior must be preserved explicitly.
3. The repository checklist’s `8-digit` acceptance is a project parser convention. It is not a Supabase CLI guarantee.
4. Prior history-reconciliation guidance records substantial divergence between the repository and a dated remote ledger, and forbids direct ledger edits, guessed equivalence, reset/repair shortcuts, and production pushes before reconciliation.
5. PGlite's filename-order replay is not a CLI migration-version/ledger test.

**Smallest safe remediation now:** retain all 14 files byte-for-byte; do not edit the checklist to make the unresolved mapping pass; gather the current ledger read-only and compare each filename and SQL body with source/history on a disposable branch; run `supabase migration list`/clean `supabase db reset` (or current CLI equivalents) only against an isolated scratch project after confirming the exact CLI version and supported filename format; record output and per-file outcomes. If historical correction is needed, prepare a separately reviewed forward-only plan and backup/restore rehearsal. Never rewrite hosted history on inference.

## 4. Nine candidate-only RPC dependency matrix

“SQL candidate” below means source was found under `supabase/candidates/`; **no deployable migration defines these nine RPCs** in the inspected migration tree. The call contracts below are from source, not a claim that a database currently implements them.

| RPC | Application call site and contract | Candidate SQL / role boundary | Use/status and runtime consequence |
|---|---|---|---|
| `cbt_public_score_average()` | `server.ts` `GET /api/admin/analytics`; no arguments; scalar numeric average (or null when no matching submitted public-bank scores). A failed RPC is converted to `average_cbt_score: null` while other analytics continue. | `restricted_bank_results_candidate.sql`; SQL reads submitted attempts joined to banks explicitly classified `public`, rounds average to 2 decimals. Candidate revokes all then grants `EXECUTE` to `service_role`; server calls with server Supabase client after analytics capability authorization. | Server/admin analytics aggregate; not a legacy or V2 student entrypoint. Missing function degrades one metric rather than exposing the older all-bank average. Does not by itself secure other aggregate endpoints or prove the public classification model is installed. |
| `cbt_bank_candidate_access(p_exam uuid)` | Legacy subject route in `server.ts` (`/api/cbt/exams/:examId/subjects`), legacy progress read, and shared V2 helper; argument is exam UUID; expected scalar boolean. V2 chooses this for local-rehearsal/default mode; explicit multi-device mode chooses a different `cbt_v2_public_bank_access` RPC. | `restricted_bank_policy_foundation.sql`; `SECURITY DEFINER`, stable, empty search path. Returns false for unclassified/missing policy, true for public, or true for a restricted bank with authenticated caller's active assignment. Execute grant to `anon, authenticated`; no direct policy-table grant to browser roles. | Candidate-access predicate shared by legacy and local V2 gate, but not itself a paper reader or writer. Missing/error causes the route to fail closed/503 or deny. Multi-device access has a separate RPC and is not covered by this nine-item list. Candidate foundation warns that existing CBT RPCs and privileged routes are not all fenced merely by defining this predicate. |
| `question_import_bank_guard_ready()` | `src/server/question-import/routes.ts` commit endpoint; no arguments; expected boolean exactly `true`, probed before the guarded commit. Failure/non-true returns 503 and says no questions were saved. | `restricted_bank_admin_candidate.sql`; trivial `SELECT true`, `SECURITY DEFINER`, empty search path; execute granted only to `service_role`, revoked from public/anon/authenticated. | Publication-readiness sentinel only; not the authorization or publication guard. It guards against the HTTP route falling back to the old publisher when absent. Actual actor, explicit classification, transaction, publication eligibility and audit enforcement are in the candidate overload `commit_question_import(uuid,uuid)`, not in this nine-RPC sentinel. A stale/manual sentinel alone would not be safe evidence that the guarded overload is installed. |
| `cbt_bank_admin_inventory()` | `src/server/restrictedBanks/routes.ts` GET `/api/admin/cbt/banks`; no args; expects rows with bank metadata, visibility/release/released flags and counts. | `restricted_bank_admin_candidate.sql`; manager-only read of banks and policy/assignment/count data; `SECURITY DEFINER`, empty search path; execute authenticated, function checks `cbt_bank_is_manager()`. | Restricted-bank admin read. Route uses caller-scoped client and maps missing RPC to 503. No CBT protocol-specific read; does not publish or expose question text. |
| `cbt_bank_admin_candidates(p_exam uuid)` | GET `/api/admin/cbt/banks/:examId/candidates`; exam UUID; rows of candidate user ID/name, active/revoked status and assignment actor/timestamps. | `restricted_bank_admin_candidate.sql`; joins assignments to profiles, manager check; execute authenticated. | Restricted-bank admin only. Missing function prevents candidate roster; account identifiers/names are returned to authorized bank managers, not student CBT clients. |
| `cbt_bank_admin_history(p_exam uuid, p_limit integer default 50)` | GET `/api/admin/cbt/banks/:examId/history`; exam UUID and clamped 1–200 limit; rows containing audit ID/action/actor/time/metadata. | `restricted_bank_admin_candidate.sql`; queries `admin_audit_logs` for `entity_type='cbt_bank'`, manager check, execute authenticated. Depends on audit table and candidate triggers writing those records. | Restricted-bank admin audit read, not CBT result history. Missing function returns 503. If function exists without its candidate audit triggers/table contract, the endpoint may return empty/incomplete history or error; deployment requires dependency-order review. |
| `cbt_bank_classify(p_exam uuid, p_visibility text, p_release_at timestamptz default null)` | PATCH `/api/admin/cbt/banks/:examId/classification`; exam UUID, `public`/`restricted`, ISO timestamp or null; returns void/route responds `{ok,...}`. | `restricted_bank_policy_foundation.sql`; manager check; validates visibility and public/restricted release-time shape, locks exam row, refuses already classified banks, inserts initial policy; execute authenticated. | One-time administrative classification. Caller-scoped JWT plus application capability and database manager check. Missing RPC returns 503; failed validation/policy returns a route error. It does not recategorize existing banks or itself migrate existing CBT serving functions to enforce the policy. |
| `cbt_bank_set_release(p_exam uuid, p_release_at timestamptz)` | PATCH `/api/admin/cbt/banks/:examId/release`; exam UUID and release timestamptz; returns void/route responds `{ok,...}`. | `restricted_bank_policy_foundation.sql`; manager check; locks restricted bank policy, refuses absent/nonrestricted or already-released banks, requires future timestamp; execute authenticated. | Administrative embargo time adjustment, one-way once release has passed. Missing RPC returns 503. It affects correction-release predicate only when that candidate model is installed and called by result readers; it does not alter attempt timing/finalization. |
| `cbt_bank_admin_assign(p_exam uuid, p_candidate uuid, p_assign boolean)` | POST/DELETE `/api/admin/cbt/banks/:examId/candidates[/:candidateId]`; exam UUID, candidate UUID, true for assign/false for revoke; returns void. | `restricted_bank_admin_candidate.sql`; manager check, verifies candidate profile exists, delegates to `cbt_bank_assign` in foundation (which locks restricted policy and inserts/revokes assignment); execute authenticated. | Restricted-bank administrative assignment/revocation. Same SQL signature is used for both HTTP operations. Missing function returns 503; policy/account validation errors are surfaced as 400. Assignment only grants access if all protected readers/writers consistently enforce candidate access. |

### Candidate function dependency layering

- `cbt_bank_candidate_access`, classification, release, and underlying `cbt_bank_assign` live in `restricted_bank_policy_foundation.sql`; the underlying `cbt_bank_assign` is a helper, not one of the nine server-inventory RPCs.
- Admin inventory/candidate/history/assignment wrappers and `question_import_bank_guard_ready` are in `restricted_bank_admin_candidate.sql`; its header declares dependencies on policy foundation, readers and results candidates.
- `cbt_public_score_average` is in `restricted_bank_results_candidate.sql`; that file also rewrites selected legacy result functions, but explicitly does not cover all service-role routes, aggregate analytics, V2 replay/finalization, policy races, or content mutation/import paths.
- No equivalent is inferred from similar function names. In particular, the sentinel `question_import_bank_guard_ready()` is not equivalent to `question_import_atomic_ready()`, and `cbt_v2_public_bank_access` is not counted as `cbt_bank_candidate_access`.

## 5. Security and CBT compatibility assessment

| Required invariant | Audit result and remaining concern |
|---|---|
| Server-authoritative timing | The nine RPCs are not timing authorities. Candidate access and admin policy do not set/extend attempt deadlines. Preserve existing server timestamps and database expiry enforcement; no client-supplied time is justified by these additions. |
| Frozen papers | The candidate access predicate takes only an exam ID and does not read or mutate the stored question snapshot. Candidate readers/results wrap a subset of legacy paths, but the candidate result file explicitly leaves V2 replay/finalization unresolved. Ensure bank authorization is checked without replacing the attempt’s frozen question IDs with current bank contents. |
| Verified publication | The readiness sentinel is only a boolean probe. The candidate admin SQL provides a guarded publication overload with actor/classification checks and transaction, but there is no deployable migration here. The import route fails closed when readiness is absent. Preserve separate verification evidence, approval and official-key gates; do not treat “bank classified” or `true` sentinel as question verification. |
| Ownership | Candidate access is assignment-based; it is not a substitute for checking `attempt.user_id = auth.uid()`. Existing owner checks in legacy and V2 pathways must remain. Admin candidate IDs are permitted only in the authenticated, manager-checked admin assignment path. |
| Answer revision/idempotency | None of the nine RPCs handles answer revisions or operation idempotency. Preserve V2 operation keys/revision checks and legacy draft semantics. No new fallback path should bypass them. |
| Writer leases/takeover | No RPC here acquires, renews, or transfers a writer lease. Maintain V2 generation/request-key constraints and single active-writer enforcement; restricted-bank checks must be additive and run without silently weakening lease/takeover rules. |
| Server finalization/scoring | `cbt_public_score_average` is an aggregate read only. Candidate results SQL wraps selected legacy submission/result routines, but explicitly leaves V2 finalization/scoring and other server routes unresolved. Keep scoring/finalization server-side and based on frozen papers; do not substitute the aggregate or mutable exam-bank scoring. |
| Strict legacy/V2 separation | The shared bank predicate is an access-policy helper, not protocol dispatch. Keep legacy routes rejecting V2 attempts and V2 routes rejecting legacy attempts; no candidate RPC provides a cross-protocol fallback. Multi-device V2 calls a different access function, which must be separately verified. |
| RLS/grants and privilege | Candidate SQL uses execute grants and manager checks; candidate table grants are intentionally restrictive. This is source-only review, not validation of effective Supabase role inheritance, `auth.uid()`, `SECURITY DEFINER` ownership, PostgREST exposure, or service-role bypass. Do not broaden grants/RLS to make an endpoint pass. |

## 6. Remediation and exit criteria

### No isolated code/migration fix is justified in this audit

No safe, isolated production change can resolve either problem with current evidence: renaming historical migrations could alter ledger identity, while implementing any subset of the candidate RPCs could expose a partial bank policy or break the established CBT lifecycle. The existing readiness probes intentionally fail closed. Therefore this phase makes **no application-code, SQL migration, migration-history, grant, or RLS changes** beyond this audit report.

### Required next work before a database rollout decision

1. Preserve the existing 14 files and obtain a read-only current ledger inventory; reconcile every local file to source and ledger, with explicit disposition for `20260903_production_security_hardening.sql`.
2. On an isolated Supabase scratch project/branch, record CLI version and test filename parsing, `migration list`, clean reset/replay and exact failure/output. Separately compare schema, functions, policies, indexes, ownership, ACLs and role behavior. No ledger repair based on names or PGlite output.
3. If a version-normalization or ledger repair is needed, document a per-file mapping and owner-reviewed forward-only/backup/restore plan before changing anything. Do not rewrite already-applied migrations without establishing application status.
4. Review the restricted-bank candidate chain as a single security boundary, including every legacy question reader, service-role read, V2 question/start/replay/finalize/result path, import/publication path, classification/release lifecycle, role map, audit table and grants. Add focused regression/integration tests before promoting any candidate into deployable migrations.
5. Verify that question serving requires both explicit bank eligibility and verified publication; that authorization retains owner checks; and that answer revision/idempotency, leases/takeover, timing, frozen paper, server scoring and strict protocol routing remain intact.

**Status remains NO-GO for staging/rollout.** This report establishes repository source relationships and known gaps only; it is not Supabase CLI migration validation, live database validation, staging readiness, or approval to publish questions.
