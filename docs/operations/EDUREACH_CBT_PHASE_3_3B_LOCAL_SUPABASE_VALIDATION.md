# EduReach CBT Phase 3.3B — Local Supabase Validation

**Assessment date:** 2026-12-08 (UTC)  
**Branch:** `arena/8b21224e-edureach-hub`  
**Recommendation:** **NO-GO for staging.** The required real local Supabase services are unavailable in this sandbox. No live local API or actual Supabase database validation is claimed or performed.

## Executive summary

The environment diagnosis confirms that this workspace is a Debian 12 Linux sandbox, not a Windows host or WSL 2 distribution. Docker, Docker Compose, Podman, PostgreSQL client tools and a global Supabase CLI are absent from `PATH`; no Docker/Podman socket is available. No Supabase service ports are listening. Supabase CLI 3.6.0 can be invoked through `npx`, but the repository has no `supabase/config.toml`. The prior `supabase start` attempt failed before services launched with `docker: command not found (podman also not found)`.

Per the requested stop condition, no local Supabase startup, database reset, migration application, synthetic account creation, question publication, real API request or real-backend browser test was attempted in this phase. No system-level software was installed and no Windows configuration was changed. The available runtime cannot run Docker Desktop: this is not a Windows environment, and its host cannot be inspected from this sandbox. An external Windows host with WSL 2/Docker Desktop must be provisioned by the user/operator before the live portion can resume.

Independent local checks pass: PGlite replayed all 113 checked-in migration SQL files in filename order using repository platform shims; the static schema and RLS posture audits report no blocking findings; typecheck and the full unit/in-process suite pass. These checks are useful but **are not** Supabase CLI migration, Auth, PostgREST, or live database evidence. Static analysis also identified candidate-only database objects and migration-history concerns described below; these must be resolved before a clean Supabase reset can be treated as proven.

## 1. Environment diagnosis

| Component | Observed in this workspace | Assessment |
| --- | --- | --- |
| Operating environment | Debian GNU/Linux 12, x86_64, Linux kernel `6.1.158+`, host `e2b.local` | Linux sandbox; not Windows and no WSL/Microsoft kernel indicator found |
| Windows tools | `powershell.exe`, `cmd.exe`, `wsl.exe`/`wsl` not found | No Windows host control path is available here |
| Docker CLI / Compose | `docker`, `docker-compose` not found; `docker compose version` unavailable | No runtime CLI |
| Podman | Not found | No alternative runtime CLI |
| Docker/Podman socket | No socket at `/var/run/docker.sock`, `/run/docker.sock`, or `/run/podman/podman.sock` | No reachable container daemon |
| Supabase CLI | Not globally installed; `npx --yes supabase --version` returned **3.6.0** | CLI executable is available through `npx`, but a CLI alone does not supply the container runtime or local services |
| PostgreSQL utilities | `psql` and `pg_isready` not found | No local PostgreSQL client/service check available |
| Supabase project config | `supabase/config.toml` absent | This checkout is not initialized as a Supabase CLI project |
| Local service ports | `54321`, `54322`, `54323`, `6543` not listening | No local API, Postgres, Studio or pooler service |
| Local environment | `npm run env:check`: no project reference; URL, publishable key and service-role key absent | No local Supabase credentials/configuration; no `.env` values were used |

### Exact blocker and Windows feasibility

The immediate blocker is the missing container runtime/daemon, not a failed SQL statement or application endpoint. The previous isolated startup attempt recorded this error:

```text
failed to inspect container health: docker: command not found (podman also not found) — install Docker Desktop or Podman and ensure it is on PATH
```

The current execution environment is not Windows, exposes no WSL command or Windows shell, and has no Docker socket. Docker Desktop is a Windows application and cannot reasonably be installed or started inside this Debian sandbox. Whether the user's separate Windows machine supports it (Windows edition/build, virtualization availability, WSL 2 state, available resources and administrative policy) cannot be checked from here. No system installation or Windows/WSL configuration was attempted.

### Required host-side setup checklist

A user/operator with access and authorization to the Windows host must:

1. Verify that the Windows host supports WSL 2, hardware virtualization is enabled, and organizational policy permits Docker Desktop. Administrative approval may be required for Windows optional features or application installation.
2. In PowerShell, install/update WSL and an Ubuntu distribution if not already present, then verify the distro is WSL 2:

   ```powershell
   wsl --install -d Ubuntu
   wsl --update
   wsl --set-version Ubuntu 2
   wsl --list --verbose
   ```

   Do not repeat installation commands if the corresponding feature/distro is already configured; inspect first.
3. Install and launch Docker Desktop using the organization's approved installer. Choose the WSL 2-based engine and enable WSL integration for the distro that will hold/run the repository. Resolve any virtualization/admin prompts on the host; the agent did not change these settings.
4. In that same WSL distro and shell that will invoke Supabase, verify:

   ```sh
   docker version
   docker info
   docker compose version
   ```

   An alternative Podman setup is acceptable only if Podman and its daemon/socket are demonstrably reachable to the Supabase CLI from that shell.
5. Preserve the existing checkout and its uncommitted files. Once a runtime is available, review `git status --short`, initialize/review local Supabase configuration as described in [`EDUREACH_LOCAL_SUPABASE_SETUP.md`](EDUREACH_LOCAL_SUPABASE_SETUP.md), and continue only after confirming all Supabase endpoints are loopback-local. Do not run `supabase link`.

This checklist is a prerequisite, not an assertion that the user's Windows host is ready.

## 2. Local Supabase startup evidence

- **No startup was attempted in Phase 3.3B** after the fresh runtime check confirmed there is no Docker/Podman command or daemon. The earlier failed startup is quoted above; it did not start any service.
- No Auth, PostgREST, PostgreSQL or Supabase Studio endpoint responded because no service was present. No health probe was interpreted as a pass.
- No local URL or key was configured, and there was no local `.env`/credential material to use.
- The frontend's source intentionally constructs an inert unconfigured client when public values are absent. `isSupabaseConfigured` remains false in that state; the build guard warns that submissions will not persist. This fallback is an offline/preview safety path, not a local service and not successful connectivity.
- `EDUREACH_REQUIRE_CLIENT_ENV=1 npm run build` was run as a fail-closed configuration check. It stopped before Vite with the expected refusal because `VITE_SUPABASE_URL` and `VITE_SUPABASE_PUBLISHABLE_KEY` are absent. This check did not emit a configured build or contact Supabase.
- The earlier Phase 3.3A production build used the deliberate unconfigured fallback. It was not used for live API testing. No Phase 3.3B build was presented as a live-connected application build.

**Actual startup result:** blocked; zero local services healthy; no real local API calls.

## 3. Migration and database validation

### What was checked without a Supabase service

- `npm run migrations:checklist` passes and confirms all **113/113** migration files are listed in `supabase/ci/production-validation.sql`. This establishes checklist coverage only.
- `npm run schema:audit` reports, in filename order, 113 migrations, 82 created tables, 107 functions and 30 application-used tables; no hard reference failures or static object-order failures. It separately reports **23 deferred PL/pgSQL/runtime references**, **56 guarded dynamic-SQL statements** that its analyzer does not validate, and **9 candidate-only RPC objects** that are referenced by application code but are not created by deployable migrations:
  - `cbt_public_score_average`
  - `cbt_bank_candidate_access`
  - `question_import_bank_guard_ready`
  - `cbt_bank_admin_inventory`
  - `cbt_bank_admin_candidates`
  - `cbt_bank_admin_history`
  - `cbt_bank_classify`
  - `cbt_bank_set_release`
  - `cbt_bank_admin_assign`

  These are tracked as restricted-bank candidate dependencies; a clean stack that exercises those server paths needs the separately reviewed database work, not an assumption that candidate SQL is deployed.
- `npm run rls:audit` uses the repository's embedded **PGlite** PostgreSQL engine and platform shims. It replays all 113 migration files sequentially in memory and reports 79/79 public tables classified with **0 posture findings**. This is a substantial local SQL/replay check, but it does not create Supabase Auth, PostgREST, Supabase roles/extensions, a network API, or a durable database.
- Additional PGlite catalog inspection confirmed that `cbt_attempts`, `cbt_answers`, `cbt_v2_operations`, `cbt_v2_writing_sessions`, `exam_questions`, `question_import_items` and `question_verification_events` exist after that replay; RLS is enabled on these seven tables in the shimmed replay.

### Static schema/security observations from the PGlite replay

| Area | Observation in the shimmed PGlite replay | Boundary |
| --- | --- | --- |
| Attempt protocol and timing | `cbt_attempts.protocol` is constrained to `legacy`/`v2`; `started_at` is non-null and `expires_at` is nullable. Answer revision is non-negative. | Catalog/schema observation only; not a server-generated timestamp integration test |
| Frozen paper and answers | Attempt stores `question_ids`; `cbt_answers` has unique `(attempt_id, question_id)` and A-D answer check constraints. | No real attempt/answer row was created |
| V2 idempotency/revision | `cbt_v2_operations` primary key is `(attempt_id, operation_key)`, accepted revisions are non-negative, and outcomes are constrained to accepted/conflict. A unique index enforces one accepted answer per revision. | No HTTP retry/replay against Supabase |
| V2 writer leases | Writing-session uniqueness covers `(attempt_id, generation)` and `(attempt_id, request_key)`; a partial unique index enforces one active writer per attempt. | No multi-device API session was acquired |
| Client table access | The shimmed grants show no direct anon/authenticated table access to CBT answers, V2 operation/session records, questions or verification events. `cbt_attempts` has authenticated `SELECT` with an owner policy. The V2 executor has narrow DML grants on its tables; service-role access differs by table. | `platform-shims.sql` role model, not actual Supabase grants or JWT role mapping |
| RLS policies | Owner-scoped attempt/answer reads; executor-only policies on V2 tables/questions; explicit client-deny policy on `exam_questions`. | Static catalog; no cross-user Auth/PostgREST proof |
| Functions and ownership | The replay shows the V2 start gateway owned by `cbt_v2_executor`, the answer gateway by its narrow `cbt_v2_answer_gateway` role, and both are `SECURITY DEFINER` with empty `search_path`. Public/authenticated entrypoints are function grants, not direct client table writes. | Ownership/role attributes in the shimmed PostgreSQL instance only |
| Verification evidence | Verification events have constrained event types, a unique `(import_item_id, client_event_id)` key, timeline index and immutability trigger. In the replay, `service_role` has `SELECT`/`INSERT` but not `UPDATE`/`DELETE`. | Does not establish real Auth/admin identity or database trigger behavior on Supabase |
| Triggers | Replay registers attempt/protocol guards, calculator/review snapshots, question publication/import guards, held/rejected quarantine, and verification-event immutability/quarantine triggers. | DDL presence only; no actual local Supabase DML/trigger test |

The platform shim gives simulated roles their own permissions and attributes. It cannot validate Supabase's actual built-in role graph, `auth.uid()` JWT behavior, Auth/PostgREST role switching, extension availability, service-role bypass semantics, function ownership after Supabase provisioning, or network grants. The table above is **not** a live security sign-off.

### Migration order and gating concerns

The nine recent Phase 3.3 candidate migrations sort after the existing CBT migrations in this order:

1. `20261208120000_question_import_ocr_provenance.sql`
2. `20261208130000_question_import_human_review.sql`
3. `20261208140000_cbt_verified_question_serving.sql`
4. `20261208150000_question_verification_evidence.sql`
5. `20261208160000_cbt_v2_start_gateway.sql`
6. `20261208170000_question_import_authoritative_key_gate.sql`
7. `20261208180000_cbt_legacy_eligibility_fence.sql`
8. `20261208190000_cbt_question_hold_quarantine.sql`
9. `20261208193000_cbt_review_marks_calculator_snapshots.sql`

Their declared dependencies mostly follow that ordering. Several files explicitly say “candidate”, “local review required” or “intentionally unapplied”. In particular, `20261208160000_cbt_v2_start_gateway.sql` says not to apply without migration-ledger reconciliation and staging validation. Staging access is outside this task's authorization, so that stated gate is not satisfied here. No migration was applied or modified.

There are **14 files with duplicate short version prefixes** in the existing history: six beginning `20260903`, five beginning `20260919`, and three beginning `20260920`. PGlite sorts and replays filenames, while the Supabase CLI maintains migration versions/ledger semantics. The CLI is not available as a linked project here and was not run against a DB; therefore duplicate-version acceptance/ledger reconciliation remains **unverified and a real reset blocker until resolved**. The checklist's 113/113 result is not proof of a Supabase CLI migration ledger.

### Verified-question/publication gates (static DDL only)

The replayed migration definitions implement a fail-closed intended model:

- Subject availability, paper planning, and the legacy question readers filter to approved review status, verified answer status, and `approved_for_publication` question status.
- The publication trigger requires separate wording/answer verification identity and timestamps, a valid A-D correct option, and non-empty question/options.
- Imported question publication additionally checks the reviewed import item and current official-key evidence; event keys are append-only/idempotency-constrained.
- Hold/reject events quarantine a published imported question. Legacy and V2 paper-read/write paths check eligibility so a held question is not silently served/resumed.
- `exam_questions` is not directly granted to anon/authenticated in the replay; the question read route is intended to go through narrowly privileged functions.

No unverified/held/rejected/unpublished fixture was inserted into a real DB, and no API response was captured. These outcomes are not empirically verified on Supabase.

## 4. Real candidate workflow and API evidence

**No real workflow test was run.** With no local Supabase services, no local public URL/key, and no initialized local CLI config, the application could not authenticate against local Auth or issue authenticated CBT requests to local PostgREST/server routes.

| Requested workflow | Phase 3.3B result | Why |
| --- | --- | --- |
| Candidate signup/login and session restoration | Not run | Auth unavailable |
| Setup/instructions/confirmation and single start | Not run against live APIs | Prior browser test was fixture-backed only |
| Server-created attempt timestamps/deadline | Not verified | No local attempt row/API response |
| Frozen-paper consistency | Not verified against database | No persisted paper |
| Answer persistence/revision/reconnect | Not verified against database | No local API/DB |
| Multi-device writer lease/takeover | Not verified against database | No local API/DB |
| Idempotent answer retry | Not verified against database | Prior mocked browser tests only |
| Expiry/deadline rejection | Not verified against database | No service clock/attempt row |
| Submission/finalization/duplicate submit/scoring/result review | Not verified against database | No local gateway or persisted results |
| Cross-candidate denial | Not tested live | No real Auth JWTs or separate accounts |
| Unverified/held/rejected/unpublished exclusion | Static DDL reviewed; live API test not run | No synthetic bank/database |

Phase 3.3A evidence remains useful but is kept separate: 2 candidate walkthroughs and 32 V2 page-writer tests passed in Chromium using deterministic/intercepted CBT/Auth requests. They do not count as Phase 3.3B real-API or database tests.

## 5. Browser and accessibility status

A live-backend desktop/mobile run is **blocked**, so the Phase 3.3A fixture browser results are carry-forward evidence only, not a Phase 3.3B pass. The earlier fixture walkthrough inspected these viewports: **1440×900, 1366×768, 768×1024, and 390×844**, and reported no horizontal overflow in those checks. No current desktop/mobile session reached a local Supabase API.

The prior accessibility browser run reported **34 passed, 2 skipped** on desktop/mobile. The skipped tests were the candidate answer-option keyboard workflow because no exam content fixture was available in that accessibility spec. No local verified/published synthetic bank could be created in this phase; both remain skipped/unrun here. Static `npm run a11y:audit` still passes with 0 blocking and 11 informational notes, but it does not replace those browser or backend checks.

## 6. Performance, environment and security

### Performance

`npm run perf:audit` was rerun against the last successful production `dist/` from Phase 3.3A; no bundle source was changed during this phase. It reports **10/10** checks passing:

- All JavaScript chunks: **442.3 KB gzip / 450.0 KB budget**.
- Critical path: **222.9 KB gzip / 224.0 KB budget**.
- Entry chunk: 61.4 KB / 100 KB; Supabase client: 51.5 KB / 60 KB.

No new configured production build was emitted because the real local public URL and key are unavailable. The strict environment build check failed before Vite, as intended. The bundle figures are preserved Phase 3.3A measurements and do not demonstrate a live-connected build.

### Environment and secret handling

- `npm run env:check` reports no configured Supabase project reference and no URL, publishable key or service-role key.
- The normal build path's fallback is explicit and inert: source sets `isSupabaseConfigured` false unless both a URL and non-privileged public key exist, and uses clearly named unconfigured preview constants only so the client can render offline. The build warning says submissions will not persist. The explicit `EDUREACH_REQUIRE_CLIENT_ENV=1` build test refuses the missing configuration instead of emitting a configured build.
- No `.env` file or credential was added. No browser workflow was run against the fallback client and no fallback value was represented as a local Supabase endpoint.
- `npm run security:dist -- --verbose` scanned **141** files and found no credential pattern or server-only value. The five review-only entropy strings were individually classified:
  1. The newsroom queue's public, user-facing migration filename/path in an “apply migration” message.
  2–3. The duplicate public `id`/`slug` of the static 2026 NNPC/SNEPCo scholarship seed entry.
  4–5. Base64url alphabet/lookup constants in the Supabase JavaScript library used for token decoding/encoding.

  None is a credential, bearer token, service-role key, or private key. Their contexts are public UI text, a public content identifier and library constants. The scanner masked values in logs; no full opaque strings are copied into this report.
- `npm run security:scan` reports **1,309 tracked files** with no credential pattern or contract violation; its allowed entries are synthetic secrets/database URLs in security/rehearsal tests and harnesses, not real credentials.

## 7. Regression checks and outcomes

| Check | Phase 3.3B result | Evidence class |
| --- | --- | --- |
| `npm test` | **1,584 passed, 0 failed** | Unit/in-process/PGlite test suite; not live Supabase |
| `npm run typecheck` | Pass | Static TypeScript check |
| `npm run schema:audit` | No static hard/order failures; 9 candidate-only RPC dependencies | Static source/migration analysis |
| `npm run rls:audit` | 79/79 tables classified, 0 posture findings; all 113 migrations replayed in PGlite | In-memory PostgreSQL with Supabase platform shims, not a Supabase service |
| `npm run migrations:checklist` | 113/113 listed | Checklist only |
| `npm run analytics:audit` | Pass | Static contract audit |
| `npm run a11y:audit` | Pass; 0 blocking, 11 informational | Static accessibility audit |
| `npm run routes:check` | Pass; 90 paths and 12 prefixes | Static route check |
| `npm run security:dist -- --verbose` | Pass; 141 files, no credential pattern/server value; 5 entropy strings reviewed | Build artifact scan of existing unconfigured artifact |
| `npm run security:scan` | Pass; 1,309 tracked files, no unallowed pattern | Repository static security scan |
| `npm run perf:audit` | 10/10 pass at 442.3/450 KB total and 222.9/224 KB critical path | Existing production `dist/`; no new configured build |
| `EDUREACH_REQUIRE_CLIENT_ENV=1 npm run build` | **Expected refusal** before Vite because both public config variables are absent | Configuration guard; no bundle emitted by this command |
| Real local Supabase startup/API/DB tests | **Blocked / not run** | Container runtime and local project config/services absent |
| Real local desktop/mobile browser and DB workflows | **Blocked / not run** | No authenticated local backend target |
| Two answer-option keyboard browser cases | **Skipped/unrun** | No real local exam fixture; prior spec skip is not a pass |

## 8. Exact remaining blockers and continuation steps

1. Provision a usable Docker Desktop + WSL 2 host (or an authorized Linux Docker/Podman runtime) and make its daemon reachable from the shell running this checkout. This may require host administration; no system installation/configuration was performed.
2. Preserve the branch and all current uncommitted work. Review `git status --short`; the project currently lacks `supabase/config.toml`. Only after confirming runtime availability, follow the local-only initialization steps in [`EDUREACH_LOCAL_SUPABASE_SETUP.md`](EDUREACH_LOCAL_SUPABASE_SETUP.md). Do not link a hosted project.
3. Reconcile the three duplicate migration version prefixes (20260903, 20260919, 20260920) and confirm Supabase CLI migration ordering/ledger behavior without fabricating migration history. The RLS/PGlite replay is not a substitute for CLI reset.
4. Review/approve the candidate migration set and the `20261208160000` staging-validation prerequisite. Do not apply a migration contrary to its gate. Resolve the nine restricted-bank candidate-only RPC dependencies with a separately reviewed migration plan before testing those application routes.
5. Start the local disposable Supabase stack and independently verify healthy Auth, PostgREST, PostgreSQL and any required local services. Configure only local public values in the browser and the local service key server-side in ignored `.env`. Re-run the strict build with real local public values, then inspect the bundle to ensure no privileged key is included.
6. Apply migrations only to the positively identified disposable local DB after the history review; capture exact CLI output and independent catalog checks for tables, column types, constraints, indexes, RLS policies, triggers, function owners, `search_path`, ACLs and role memberships. Stop on any mismatch.
7. Create at least two synthetic Auth candidates, a local admin if necessary, and a wholly invented test bank. Do not publish real questions. Verify imported and manually created question paths remain closed until separate verification/evidence requirements are satisfied.
8. Run the repository's guarded real-Supabase rehearsal only after satisfying every precondition in [`CBT_REAL_SUPABASE_CHECKLIST.md`](CBT_REAL_SUPABASE_CHECKLIST.md). Keep all endpoint/DB credentials out of reports and shell transcripts.
9. Run an authenticated desktop/mobile application flow without CBT/Auth interception. Capture local request/response evidence and matching row/grant evidence for start/deadline, frozen paper, revisions/answers, resume, writer lease/takeover, retries, expiry, submit/scoring/result, cross-account denial and question eligibility. Run at 1440×900, 1366×768, 768×1024 and 390×844; execute the two keyboard accessibility cases against actual synthetic question content.
10. Re-run the configured production build, security scan, performance audit, full tests and typecheck; then stop Supabase and verify cleanup. Update this report only with results actually observed.

## 9. Readiness decision

**NO-GO for proceeding to staging.** Static audits and fixture/PGlite tests are encouraging but cannot establish real Auth/PostgREST behavior, database grants/RLS under Supabase roles, persisted CBT lifecycle, question publication controls, or real browser-to-database behavior. The immediate container-runtime blocker, unresolved migration version/history and candidate-only dependencies must be addressed before Phase 3.3B can pass. No staging or production system was accessed, modified, migrated, or used as a workaround.
