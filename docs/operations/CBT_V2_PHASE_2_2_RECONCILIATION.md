# CBT V2 Phase 2.2 — Staging Reconciliation & Validation Report

**Assessment date:** 2026-12-08 (UTC)
**Target:** Supabase staging project `EduReach-Hub-Staging` (`kilkvajanoesqtzclsrs`, `eu-central-1`)
**Recommendation:** **NOT READY for authenticated end-to-end CBT validation or V2 staging rollout.**
**Scope boundary:** Read-only hosted inspection and local source review only. No staging or production writes/configuration changes, no question publication, no V2 enablement, no test attempts, no load test, and no deploy were performed.

## Executive summary

The hosted Supabase project is reported `ACTIVE_HEALTHY`; auth, DB, and REST health checks each returned healthy. That is service availability, not CBT readiness. The migration history is materially unreconciled: the hosted ledger contains seven entries, while the repository has 109 migration files, and **none of the seven targeted local CBT migrations appears in the hosted ledger**. At the same time, live CBT V2 tables, roles, and some V2 functions do exist. The ledger therefore cannot be treated as a complete or reliable description of the live schema, and the observed objects cannot be attributed to those local files from this evidence.

The staging auth configuration has a concrete callback problem: its Site URL is `http://localhost:3000` and its redirect allow-list is empty. The app constructs OAuth and password-reset callback URLs from the browser's current origin (login and `/reset-password` respectively), so a hosted staging origin is not currently reflected in this configuration. The actual frontend staging hostname was not established; no callback URL has been guessed or added. Email auth is enabled, signup is enabled, and phone auth is disabled. No user session, JWT, password reset, or authenticated RPC was exercised.

Staging exposes session and answer gateways, but the targeted inventory did not find a V2 start or finalize gateway. Both observed gateways are security-definer functions with an empty search path and authenticated execute permission, but their owner is `postgres`, whereas the reviewed local session-gateway migration assigns ownership to `cbt_v2_executor`. The observed finalize-related leased/core functions are not exposed to authenticated callers, and there is no `cbt_v2_finalize_gateway` in the targeted inventory. This is not sufficient evidence of a complete, least-privilege running lifecycle.

No authenticated browser recovery workflow, 100/500/1,000-student k6 run, or simulator-side figure rendering was executed. Existing local automated tests and build results are reported separately below; they do not substitute for those live validations.

## Evidence and method

- Read-only Supabase queries were run against the named staging project for the migration ledger, CBT function definitions/owners/privileges, roles, schema/RLS, and auth configuration. Project metadata and auth/DB/REST health were also retrieved.
- Local SQL was inspected for the seven CBT migrations in scope. The repository contains 109 files under `supabase/migrations/`.
- Local auth call sites were inspected in `src/lib/authProviders.ts` and `pages/AuthPageV2.tsx`.
- Existing local readiness/load-test/figure-audit documents and the current uncommitted workspace were preserved. No unrelated file was changed.
- This is a targeted, not exhaustive, schema dump: all 109 local migrations were **not** fully compared object-by-object to staging. Connector query results are snapshots, not a verified migration replay or live client test.

## Migration reconciliation

| Local migration | Local intent (reviewed from SQL) | Hosted ledger | Related live evidence | Reconciliation result |
|---|---|---|---|---|
| `20261107120000_cbt_attempt_protocol_fence.sql` | Protocol fence, non-login V2 roles, protected V2 attempt/answer lifecycle and internal start boundary | **Absent** | `cbt_v2_executor` and `cbt_v2_client` roles exist; related CBT functions/tables are present | Objects alone do not prove this migration ran or that its complete guards/grants match. |
| `20261107130000_cbt_v2_server_lifecycle.sql` | Server-owned lifecycle/core answer and finalize routines | **Absent** | Core and leased routines were found in targeted function inventory | Function presence is not proof of matching source, triggers, grants, or ledger execution. |
| `20261107140000_cbt_v2_answer_gateway.sql` | Initial authenticated answer gateway and dedicated non-login role | **Absent** | `cbt_v2_answer_gateway` role exists; live answer gateway has a different seven-argument leased signature | Hosted object shape differs from this initial gateway's five-argument signature; the subsequent session migration may intentionally replace it, but hosted history is not established. |
| `20261107150000_cbt_single_writing_session.sql` | Writing-session table, lease-aware answer path, session gateway; closes unleased entry points | **Absent** | `cbt_v2_writing_sessions`, `cbt_v2_session_gateway`, and leased answer routines exist | Broadly related objects exist, but source/ownership/grants and all safeguards were not proven equivalent. Session gateway owner differs from local expected owner. |
| `20261114120000_cbt_v2_finalize_gateway.sql` | Authenticated, lease-aware finalize boundary | **Absent** | No `cbt_v2_finalize_gateway` appeared in the targeted function inventory; leased/core finalize routines exist but authenticated execute is false | Finalization gateway is an explicit blocker. |
| `20261208140000_cbt_verified_question_serving.sql` | Only serve published questions after separate wording/answer verification | **Absent** | This query set did not fully inventory the relevant question columns, publication trigger, or serving-function definition | Cannot establish that verified-question controls are installed or enforced in staging. |
| `20261208160000_cbt_v2_start_gateway.sql` | Authenticated V2 start boundary, public-bank-only check and executor-owned helper/gateway | **Absent** | No `cbt_v2_start_gateway` or `cbt_v2_public_bank_access` appeared; `cbt_start_configured_internal` exists | Start gateway appears absent; its internal routine being present does not provide the missing authenticated boundary. |

The hosted migration ledger returned exactly these seven rows: `20261111112338`, `20261111114802`, `20261117093002`, `20261117093004`, `20261119120000`, `20261119121000`, `20261123094716` (the latter names relate to staging SQL tooling, institution intelligence/catalogue and question reports). None matches the seven local CBT versions above. This does **not** establish that every other one of the 109 local migrations is absent; a full reconciliation is still required.

**Important:** Do not repair this by inserting migration ledger rows. Do not replay or force these files against hosted objects until each object's definition, dependencies, ownership, grants, RLS, triggers, and data effects have been diffed and a migration path/recovery plan approved. Some local SQL deliberately fails if roles already exist; local migrations also drop/rename functions and create guards. Treating the ledger as a checklist and replaying blindly could damage existing staging objects or data.

## Live schema and gateway/security observations

### Verified by read-only query

- `cbt_attempts`, `cbt_v2_operations`, and `cbt_v2_writing_sessions` exist and have RLS enabled (not forced). Executor policies were observed on the V2 tables; an authenticated owner-read policy was observed on `cbt_attempts`.
- `cbt_v2_executor`, `cbt_v2_client`, and `cbt_v2_answer_gateway` exist, are `NOLOGIN`, and do not have `BYPASSRLS`. The inspected role-membership results showed `postgres` memberships and no `authenticated` membership.
- `cbt_v2_session_gateway(uuid,uuid,boolean)` and `cbt_v2_answer_gateway(uuid,uuid,integer,bigint,uuid,uuid,bigint)` are security-definer, have an empty search path, and are executable by `authenticated`. Both are owned by `postgres` in the observed catalog snapshot.
- The session gateway checks `auth.uid()`, locks and owner-scopes the attempt, verifies V2 protocol/active status/deadline, supports idempotent request-key resume/takeover, and returns stored draft answers. The answer gateway checks `auth.uid()` and delegates to the leased writer with the authenticated identity.
- Inspected internal core/leased answer and finalize routines do not grant execute to `authenticated`. A finalize gateway was not found. The internal leased answer routine is executable by `cbt_v2_answer_gateway` in the observed grants.
- `cbt_bank_candidate_access(uuid)` is a security-definer with an empty search path and is executable by both `anon` and `authenticated`. Its body returns a visibility/assignment predicate, including whether a bank is public. That anonymous grant is broader than the local start migration's authenticated-only public-bank helper and should receive explicit security review. No exploit or data-access test was performed.
- Other inspected CBT security-definer routines also use an empty search path. This finding does not cover every function in the database.

### Differences and unresolved checks

- The local session migration assigns the session gateway to `cbt_v2_executor`; staging shows owner `postgres`. The local finalize gateway is also specified as executor-owned, but no such staging gateway was found. Owner differences materially change the security-definer execution context and need an approved, source-based review—not an ad hoc ownership change.
- The staging answer gateway matches a later leased signature, not the earlier initial gateway file. Exact current definition was retrieved, but the source migration responsible for it is absent from the ledger. Determine its provenance and whether this is intentional before any migration action.
- The local V2 start gateway is absent from the targeted inventory. Do not infer V2 creation is safely available from presence of `cbt_start_configured_internal` or from the session/answer endpoints.
- No full catalog comparison was run for all tables, columns, constraints, indexes, triggers, policies, function ACLs, owners, role grants/memberships, or function bodies. No direct REST/RPC call was made.

## Auth, callback and JWT findings

**Verified staging auth configuration:** Site URL `http://localhost:3000`; redirect allow-list empty; JWT expiry 3,600 seconds; email auth enabled; phone auth disabled; signup enabled; email auto-confirm disabled; refresh-token rotation enabled; reuse interval 10 seconds. Supabase auth service health was healthy.

**Local app behavior:** Google OAuth redirects to `${window.location.origin}/login?next=...`; password recovery redirects to `${window.location.origin}/reset-password`. The app expects to handle a recovery event and update the user's password. These are origin-derived, not hardcoded staging callback URLs.

**Diagnosis:** the localhost Site URL/empty allow-list do not configure a hosted staging callback, so password recovery (and potentially OAuth callback validation) is not staging-ready. This is the observed configuration mismatch; it is not a successful reproduction of a user-facing auth error. No OAuth provider is enabled in the returned configuration, and phone auth is off, so those paths are not currently available according to this snapshot. There is no evidence here that the JWT secret/signing keys are wrong; no token was obtained or decoded. The 3,600-second expiry is a configuration value, not a validated JWT/session behavior result.

**Correction status: not changed.** The staging frontend's approved hostname was not established by these checks; a Vercel project/deployment result for a separate backend did not prove the CBT frontend origin. Do not invent a callback. Before updating auth settings, confirm the exact staging app domain and intended callback paths with the staging owner, record the current config, then request explicit authorization. Candidate config scope (only after that confirmation): set Site URL to the actual staging app origin and allow only required exact origin/path redirects used by the deployed app, including `/reset-password` and the OAuth return path. Keep provider/signup/JWT settings unchanged unless separately approved. Recovery plan: retain the full current auth config snapshot and restore the prior Site URL and allow-list through the approved Supabase configuration process if sign-in/recovery regresses; verify reset and callback flows using a designated staging test account. No auth update was invoked.

## Browser-based CBT recovery validation

**Result: NOT RUN.** No real staging identity/JWT or authenticated browser session was available/used in this phase, and the staging start/finalize endpoints are not reconciled. No candidate attempt was created or changed. The local recovery implementation (`src/lib/cbtCrossDeviceRecovery.ts`, `src/lib/useCbtPageWriter.ts`, and `pages/CbtSessionPage.tsx`) and existing tests are not evidence of a successful hosted browser workflow.

Required after blockers are resolved: use an approved staging-only test account and disposable/public test bank, exercise start, answer autosave, browser/device switch, resume/takeover and stale-writer rejection, deadline/grace behavior, finalization and result reload; capture request IDs/outcomes and confirm persisted state without using real student data. Do not run until migration/gateway/auth readiness is established and the staging owner authorizes the test data/session.

## k6 cohort testing

**Result: NOT RUN.** k6 was unavailable in the workspace per prior environment check. No 100, 500, or 1,000 virtual-student cohort was executed; there are no latency, error-rate, throughput, or resource measurements to report. The local driver and planned procedure are `scripts/load/k6/cbt-v2-lifecycle.js` and `docs/operations/CBT_V2_LOAD_TEST_PLAN.md`.

A future controlled run needs k6 installed/available, isolated staging-only seeded identities and test attempts, explicit rate/ramp/duration and stop thresholds, a clean-data/recovery plan, monitoring agreed with the staging owner, and verified start/answer/finalize flows first. Never point this load driver at production. The presence of a driver or plan is not a test result.

## Figure rendering check (Q7, Q20, Q39, Q40, Q50)

**Result: simulator render NOT RUN.** Four documentary crops exist under `docs/question-import/figures/`: Q7, Q20, shared Q39/Q40, and Q50. They are not attached to staging question records, and the source-crop audit (`docs/question-import/physics-figure-asset-audit.md`) does not establish how a student simulator renders them. No desktop, tablet, or mobile browser screenshot or readability assessment was produced. The Q7 enlarged candidate is an upscale, not additional source detail.

After verified questions/assets are approved and connected in a safe test environment, render these question numbers in the actual student simulator at representative desktop, tablet, and mobile widths. Record viewport/device, image scaling/cropping, labels/contrast/readability and screenshots. Do not publish these questions as part of this reconciliation.

## Existing local validation (not live Phase 2.2 evidence)

Prior recorded results in the workspace/session: full local test suite **1,575 passed, 0 failed**; typecheck passed; latest recorded build succeeded (1,937 modules), with warnings for missing local Supabase URL/publishable-key environment, CSS minifier syntax, and five review-only high-entropy strings; `npm audit` reported **0 vulnerabilities**. These results support local code quality only. No tests/build were rerun for this report, and none proves hosted authentication, database migration parity, browser recovery, load capacity, or figure rendering.

## Remaining blockers and recommended sequence

1. **Freeze staging changes** until a complete read-only baseline is captured. Export definitions for all CBT and question-serving objects: columns/defaults/constraints, indexes, triggers, RLS/force-RLS/policies, function source/owner/ACL, role membership and relevant grants. Diff against all applicable local migrations, not only the seven listed here. Identify the source/provenance for existing live objects.
2. **Resolve migration-history discrepancy safely.** Produce an object-by-object reconciliation and decide a forward-only, reviewed change set. Do not backfill ledger rows, blindly replay SQL, drop/recreate hosted objects, overwrite functions, or alter data to imitate local state. Before a proposed change, document exact SQL/config change, expected effect, affected objects/data, pre-change export/backup, validation, and recovery/forward-fix plan; obtain explicit authorization.
3. **Review/repair auth through the approved process only after the actual staging frontend origin is confirmed.** Current localhost Site URL and empty allow-list are not suitable evidence for hosted callbacks. Snapshot before change and retain the rollback values.
4. **Establish complete gateway boundary**: start, answer, finalize, authenticated identity propagation, lease/revision/idempotency checks, owner/security-definer semantics, least-privilege execute grants, public/restricted bank policy, RLS and question verification. No V2 enablement until these match reviewed source and pass negative/positive RPC tests.
5. **Run an authenticated, disposable browser recovery test** only after steps 1–4 and test-account/data authorization. Preserve state/result evidence without touching real student records.
6. **Run controlled 100/500/1,000 cohort load tests** only after successful single-user lifecycle validation and approved isolation/stop conditions.
7. **Render the five requested question numbers** in actual desktop/tablet/mobile simulator viewports once approved test-bank figures are connected; retain evidence and report any legibility failures.

### Final readiness decision

**Staging readiness: NO-GO.** The observed migration-ledger gap, missing start/finalize gateways, owner divergence, unconfirmed callback origin, and absence of live browser/load/render evidence are unresolved blockers. Healthy Supabase services and passing local tests do not offset them. No staging modifications were made because no exact safe reconciliation/config change and recovery plan could be established from the available read-only evidence, and explicit change authorization is required. Production remains completely out of scope.
