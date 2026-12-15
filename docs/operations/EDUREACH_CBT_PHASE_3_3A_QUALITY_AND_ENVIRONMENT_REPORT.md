# EduReach CBT Phase 3.3A — Quality and Environment Report

**Assessment date:** 2026-12-08 (UTC)  
**Branch:** `arena/8b21224e-edureach-hub`  
**Scope:** Resolve the JavaScript gzip budget overage without removing CBT functionality, altering examination behavior, weakening accessibility, or upgrading unrelated dependencies; rerun quality gates; document the candidate start flow and remaining real-backend work.  
**Outcome:** Quality/budget gates pass, and fixture-backed desktop/mobile browser flows pass. **Real local Supabase/Auth/PostgreSQL validation remains blocked and has not been performed.**

## Executive summary

The initial production bundle exceeded the all-JavaScript compressed budget by 0.7 KB: **450.7 KB vs 450.0 KB**. The final locked-dependency production build measures **442.3 KB gzip** across all chunks, with a **222.9 KB gzip critical path** against a 224.0 KB limit. The existing budget was not raised. CBT code, exam limits, deadline semantics, access controls, and accessibility behavior were not removed to reach the target.

The final full Node test suite passed **1,584/1,584**. Focused analytics/CBT lifecycle/accessibility tests passed **58/58**; analytics and static accessibility audits passed; the 113-file migration checklist passed; typecheck and whitespace validation passed. Chromium was made available temporarily without adding a project dependency. Candidate walkthrough tests passed on desktop and mobile (**2/2**); V2 lifecycle/page-writer browser tests passed on desktop and mobile (**32/32**); browser axe/accessibility tests passed **34**, with **2 intentionally skipped** because no real exam question fixture was configured for those cases.

The browser tests use local deterministic API fixtures for CBT/Auth calls. They verify the UI and request lifecycle, not actual Supabase persistence or RLS. Docker and Podman are absent in this environment, the repository has no `supabase/config.toml`, and the earlier `supabase start` attempt stopped before a service could start. No migrations were applied to a database, and no live backend check passed. Do **not** report Phase 3.3A as backend-validated.

## Bundle budget investigation and result

### Fix approach

- Kept the project’s production minification/compression strategy and explicit React/Supabase/admin chunk boundaries.
- Added a specific allowlist of Lucide icons known to be consumed only by route-lazy pages and grouped only those imports into the shared lazy icon chunk. Icons used by the initial/static route graph remain outside that chunk, preserving the first-load critical-path budget.
- Retained the existing build-only Terser passes; no CBT screen or behavior was stripped. `drop_console` is already a build compression setting and error logging was explicitly retained.
- Did not increase any budget, change exam configuration/timing/scoring, weaken accessibility checks, or perform an unrelated dependency upgrade.
- Tested and rejected broader icon grouping: it reduced aggregate bytes but pushed critical-path gzip to **227.9 KB** against 224.0 KB. Recursive lazy-icon grouping also missed the all-chunk limit (**450.8 KB**). The narrow, explicit route-lazy group was retained instead.

### Final production measurements

`npm run build` followed by `npm run perf:audit` (locked dependencies):

| Metric | Final | Budget | Result |
| --- | ---: | ---: | --- |
| All JavaScript chunks, gzip | **442.3 KB** | 450.0 KB | Pass |
| Critical path, gzip | **222.9 KB** | 224.0 KB | Pass |
| Entry chunk, gzip | 61.4 KB | 100.0 KB | Pass |
| Supabase client chunk, gzip | 51.5 KB | 60.0 KB | Pass |
| CSS bundle, gzip | 49.0 KB | 51.0 KB | Pass |
| Performance audit checks | **10/10** | 10 | Pass |

The final total is 8.4 KB below budget and 9.1 KB lower than the 450.7 KB over-budget baseline. The build also reported no credential pattern/server-only value in 140 published files. It did report that `VITE_SUPABASE_URL` and `VITE_SUPABASE_PUBLISHABLE_KEY` were absent, so safe fallback values were used, and it listed five high-entropy strings as review-only warnings. This was an unconfigured local build, **not** proof of backend connectivity.

## Candidate start and timer audit

### Implementation reviewed

1. Setup validation prepares a configuration and changes local UI state to an instruction screen. It does not call the server start API.
2. The instructions state that opening the screen has not started the examination or countdown. The selected exam/session details are displayed before the explicit confirmation control.
3. Only `confirmStartSession()` calls `startConfiguredCbt()`. A synchronous `startRequestInFlight` ref is checked and set before the async request begins, closing the same-event-loop double-dispatch window before React can render the disabled state. The button is also rendered as in-flight while the request is pending.
4. The start request contains mode/subjects/configuration, not client-authored `startedAt` or `expiresAt`. The application uses the returned server-created attempt and its deadline. The active session clock is derived from server `expiresAt`, with server time used to resynchronize the client clock; the clock does not run on the instruction screen.
5. Confirmation failure returns the candidate to an actionable error state and releases the in-flight guard. A successful response navigates into the returned attempt. Existing legacy recovery initialization remains in place.

### Browser observations (deterministic local fixtures)

- Opening instructions issues no attempt-start POST, creates no attempt, and displays no exam timer.
- Refreshing before confirmation returns to setup without a start request or timer. Returning to setup from the instruction screen also makes no start request. The candidate must explicitly configure and confirm again.
- Two click events dispatched in the same task result in exactly one attempt-start POST. The request omits client-supplied `startedAt` and `expiresAt`; the test fixture returns those fields in the synthetic server response.
- After confirmation, the active attempt shows the timer. Refreshing the active attempt resumes the same synthetic attempt; the request journal remains at one start POST, and the test sees its saved answer and review marker after reload.
- Desktop and mobile walkthroughs both pass. These are real Chromium page/render/accessibility-tree/IndexedDB browser checks, but CBT/Auth HTTP calls are intercepted. They do **not** establish that a live server assigned a deadline or wrote an attempt to PostgreSQL.

### What remains unproven about the start flow

The fixture walkthrough deliberately cannot prove server authority, durable attempt uniqueness, live Postgres persistence, real Auth/JWT behavior, RLS, or actual deadline enforcement. A real local Supabase run must observe the created attempt row, server-generated start/deadline fields, no row before confirmation, and exactly one row after rapid repeated confirmation. It must also verify refresh/resume against database state rather than fixture state.

## Fresh quality and regression results

| Gate | Result | Evidence boundary / note |
| --- | --- | --- |
| `npm run typecheck` | Pass | TypeScript compile; no database implication |
| `git diff --check` | Pass | Whitespace/conflict-marker hygiene |
| Focused analytics + CBT lifecycle/start/client/cross-device + static a11y selection | **58 passed, 0 failed** | Unit/in-process and source-level evidence |
| `npm run analytics:audit` | Pass | 11 declared events, call sites and metadata align; retention plan is 90 days |
| `npm run a11y:audit` | Pass | 0 blocking findings, 11 informational notes; focus indicators attributed |
| Browser axe/accessibility (`tests/e2e/a11y.spec.ts`, desktop + mobile) | **34 passed, 2 skipped** | Skips are question-option keyboard cases requiring an exam fixture; they are not passes |
| CBT pre-start walkthrough (`cbt-phase-3-2-walkthrough.spec.ts`) | **2 passed** (desktop + mobile) | Deterministic local fixture for Auth/API; no live backend |
| CBT V2 page-writer/lifecycle browser tests | **32 passed** (desktop + mobile) | Deterministic local mocks/fixtures; validates client lifecycle, not real Supabase |
| Combined focused browser set | **34 passed** | 2 candidate walkthrough + 32 V2 tests |
| `npm test` | **1,584 passed, 0 failed** | Full unit/in-process suite; does not make fixture-backed tests live DB evidence |
| Production `npm run build` | Pass | No local Supabase public env configured; fallback warning and 5 review-only high-entropy warnings remain |
| `npm run perf:audit` | **10/10 passed** | Exact bundle measurements above |
| `npm run migrations:checklist` | Pass; **113/113** files listed | Checklist coverage only; no migration was applied to a live/local DB |

A preliminary full-suite attempt ran while the E2E client build was still in `dist/` and its bundle-budget test correctly rejected those non-production assets. That result was treated as an invalid gate setup, not a product pass/failure. The production build was then rebuilt and the complete suite rerun against it; the final result above is **1,584 passed, 0 failed**.

### Browser setup notes

A temporary Chromium binary was downloaded/extracted outside the repository, and Playwright was pointed at it with `PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH`; its runtime libraries were supplied through `LD_LIBRARY_PATH`. No browser package was added to `package.json`/`package-lock.json`. The normal Playwright-bundled browser was absent in this environment. Candidate walkthrough build requires its existing local fixture switch (`PLAYWRIGHT_JAMB_UI=1`); V2 mocked tests use the standard E2E build. One exploratory attempt used the wrong E2E build mode and failed because the exam fixture was not configured; the correctly configured reruns above passed. There is no outstanding browser-executable blocker for these focused tests.

## Environment status and evidence limits

- A temporary Supabase CLI project was initialized outside the repository during investigation. `supabase start` stopped before starting services because neither Docker nor Podman was available/on `PATH`.
- This repository still has no `supabase/config.toml`; the CLI has not been initialized in this checkout. The setup guide explains that initialization alone does not start any service.
- No local Auth, PostgREST, or PostgreSQL listener was available; no migration, database seed, live RLS check, authenticated real-browser run, or database lifecycle rehearsal occurred.
- No staging or production environment was touched, linked, migrated, or queried for this task.
- Browser, unit, accessibility, typecheck, build, and migration-listing evidence in this report must not be described as live backend/database validation.

## Exact next steps for real local backend validation

1. **Make the runtime available.** Install/start Docker Desktop with WSL 2 integration (or Docker Engine on Linux/macOS). From the same shell that will run the CLI, verify `docker version` and `docker info` succeed. Do not retry `supabase start` until that prerequisite changes.
2. **Create/review local CLI configuration.** From the repository root, inspect `git status --short`, then run `npx --yes supabase init` because `supabase/config.toml` is absent. Review the generated config and ensure it retains all existing migration files. Do not link a hosted project.
3. **Start and confirm the disposable local stack.** Run `npx --yes supabase start` and `npx --yes supabase status`. Verify local loopback API/DB endpoints and healthy Auth, PostgREST and PostgreSQL services. Check service health separately; initialization is not evidence of service startup.
4. **Preflight migration history.** Run `npm run migrations:checklist` (113 files listed), review duplicate-version/name history under `docs/operations/SUPABASE_MIGRATION_HISTORY_RECONCILIATION.md`, and stop on any unresolved collision. Only after independently confirming the target is the disposable local project, run `npx --yes supabase db reset`. Do not use `--linked`, `db push`, or `migration repair`; stop and reconcile any CLI failure rather than manufacturing ledger rows.
5. **Configure local app secrets privately.** Copy `.env.example` to ignored `.env`; set the local API origin and local public/anon key under the browser variables. If required for server routes, set the local service-role key only as `SUPABASE_SERVICE_ROLE_KEY`. Never use hosted keys or put a service key in a `VITE_*` variable. Verify the populated file remains ignored.
6. **Create only synthetic test data.** Use reserved synthetic `@example.invalid` accounts (at least two candidate identities), a local-only administrator if needed, and invented, clearly marked question content. Use a local mail sink/disabled outbound email. Verify/publish only the synthetic bank needed for the test. The repository has no seed file, so a successful reset does not create a playable bank.
7. **Run the reviewed real-Supabase rehearsal.** Complete every disposable-target, system-identity, migration-ledger, backup/rollback and acknowledgement gate in [`CBT_REAL_SUPABASE_CHECKLIST.md`](CBT_REAL_SUPABASE_CHECKLIST.md), then run its exact `env -i` command against the local loopback API and direct local PostgreSQL connection. Keep credentials in private environment variables; never place actual values in reports or command history. Record output with secrets redacted and separately verify the resulting rows/grants.
8. **Run a real authenticated browser flow without CBT/Auth route interception.** Use Chromium against the local app/backend and the synthetic identities. Assert: no attempt row before instructions/confirmation; repeated confirmation creates exactly one row; `started_at`/deadline are server-generated; the timer is absent while reading and follows the persisted server deadline after start; refresh resumes the same attempt without extending/resetting it; answer/review state persists; expiry, submission, scoring and retry/idempotency reflect DB state; the second candidate cannot read/write/resume/submit the first candidate's attempt. Keep the existing fixture-backed walkthrough labeled as such.
9. **Capture and review evidence.** Record CLI version, local-only service health, exact migration outcome, synthetic account/bank identifiers (not secrets), relevant row/grant queries, browser assertions, and any cleanup. Keep hosted environments untouched. Update readiness only after the real run succeeds and independent review confirms target isolation and cleanup.
10. **Stop the stack.** Run `npx --yes supabase stop`; verify services stopped. Preserve or reset local data only after confirming the CLI target is still the disposable local stack. Remove local secrets from `.env` when no longer needed.

These are required future steps, **not work performed or evidence obtained in this assessment**. The local setup details are in [`EDUREACH_LOCAL_SUPABASE_SETUP.md`](EDUREACH_LOCAL_SUPABASE_SETUP.md).

## Readiness conclusion

**Quality/performance gate:** passed for the measured local production build. **Fixture-backed browser gate:** passed on desktop and mobile. **Accessibility gate:** static audit passed; browser axe passed with two documented exam-fixture skips. **Live backend/database gate:** blocked and not run because container runtime and local Supabase configuration/services were unavailable. Phase 3.3A may be reported as having completed local code-quality and fixture-browser checks, but must remain **pending real local Supabase validation** until the evidence in the next-steps section is collected.
