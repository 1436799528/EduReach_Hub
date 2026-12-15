# EduReach CBT Phase 3.3 — Live Local Backend Validation

**Assessment date:** 2026-12-08 (UTC)  
**Branch:** `arena/8b21224e-edureach-hub`  
**Status:** **Blocked — no live backend/database lifecycle validation performed**

## Executive summary

The candidate-facing pre-exam instructions/confirmation step is implemented and fixture-backed browser checks show that visiting the instructions screen does not start an attempt, call the attempt-start endpoint, or display a timer. Explicit confirmation then sends the start request. The intended product invariant remains: the official countdown begins only after the server has created the attempt and returned its authoritative deadline.

This phase did **not** reach a real local Supabase Auth, PostgREST, or PostgreSQL stack. A fresh throwaway Supabase CLI project was initialized outside the repository, but `supabase start` stopped before services started because neither Docker nor Podman is installed/on `PATH`. Consequently there is no live persistence, RLS/authorization, cross-account, expiry, scoring, or browser-to-database evidence to report. Fixture responses and in-process lifecycle tests are useful coverage, but are not live database validation.

**Readiness recommendation: do not mark Phase 3.3 live validation complete and do not represent CBT as live-backend-validated.** Resume against a dedicated disposable local Supabase stack when its container runtime prerequisite is available, then execute the migration and rehearsal checks in the setup section below.

## Scope and safety

- Only synthetic exam/attempt/question data and synthetic browser identity were used.
- No production or staging database was targeted; no hosted migration, configuration, deployment, publication, or database write was performed.
- The CLI init/start attempt used a temporary directory under `/tmp`; it did not create a `supabase/` project directory in this repository.
- No candidate data or real credentials were used. Browser API/Auth requests in the walkthrough were intercepted by local Playwright fixtures.
- V2 remains opt-in. No authorization, question-verification/publication, lease, revision, idempotency, recovery, or legacy/V2 protocol fence was relaxed.
- Keyboard guidance is explicitly described in the UI as EduReach controls, not verified official examination mappings.

## Local prerequisites and attempt

### Environment observed

- Supabase CLI via `npx --yes supabase --version`: **3.6.0**.
- `supabase`, `docker`, `podman`, `psql`, and `pg_ctl` were not available as installed commands at the time of the check (the CLI was invoked through `npx`).
- No listeners were detected on local Supabase/Postgres ports `54321`, `54322`, or `6543`.
- Repository has no `supabase/config.toml`; it was not initialized in-place for this assessment.
- An isolated temporary project was initialized successfully with `CI=1 npx --yes supabase init`.
- Starting that project with `npx --yes supabase start` failed with the exact blocker:

  ```text
  failed to inspect container health: docker: command not found (podman also not found) — install Docker Desktop or Podman and ensure it is on PATH
  ```

No local Supabase services became healthy. No migrations or rehearsal scripts were run against a database.

### Safe continuation procedure

1. Provide Docker or Podman in the local test environment and verify the runtime is available to the same shell as the Supabase CLI.
2. Create a **dedicated disposable local project** (not a hosted project and not this repository's production/staging configuration) and start it with the Supabase CLI. Confirm Auth, PostgREST, and PostgreSQL health before continuing.
3. Apply the intended migrations only to that disposable local database; seed only synthetic candidate identities, synthetic verified/published test questions, and a controlled bank.
4. Run the repository's real-Supabase safety/rehearsal tooling only after inspecting its explicit target and safety acknowledgements. Use the existing rehearsal scripts with explicit loopback configuration; do not provide ambient hosted credentials or a hosted project reference.
5. Run authenticated browser lifecycle tests against that local stack. Verify persistent rows and ownership/RLS directly using separate synthetic candidate identities, including cross-account denial, resume/recovery, deadline enforcement, idempotent submission/scoring, and resulting state after reload.
6. Keep V2 checks opt-in and verify the existing legacy/V2 protocol fence and security invariants remain intact. Capture exact CLI, migration, query, and browser evidence before changing the readiness status in this report.

This continuation is a plan, not evidence that any of those steps has already passed.

## Product and lifecycle evidence

| Check | Result | Evidence boundary |
|---|---|---|
| Setup validation transitions to a distinct pre-exam instruction screen | Pass | Implemented in `pages/ExamSetupPage.tsx`; local UI state only |
| Opening instructions issues no attempt-start POST | Pass | Fixture-backed Playwright assertion |
| Opening instructions does not create an attempt or start a timer | Pass | Fixture-backed request journal and DOM assertions |
| Explicit confirmation then sends attempt start | Pass | Fixture-backed Playwright assertion; fixture returns a synthetic attempt |
| Countdown uses the server-created attempt/deadline in the active session | Fixture-only | Browser walkthrough checks timer appears after confirmation; server was stubbed |
| Attempt/answer/result persistence across actual PostgreSQL requests | **Not tested** | Backend unavailable |
| Supabase Auth, RLS, authorization and cross-candidate isolation | **Not tested live** | No Auth/PostgREST/Postgres stack started |
| Live expiry, resume, recovery, scoring and idempotency | **Not tested live** | No database-backed browser session |
| Official exam keyboard mapping | **Not claimed** | UI labels shortcuts as EduReach interface controls only |

### Synthetic lifecycle walkthrough

The synthetic walkthrough uses local API fixtures for exam catalogue/configuration, start, paper, answer draft, figure files, submission, and result. It verifies the candidate-facing path and interaction states but does not prove any of those endpoints or RPCs work against Supabase/PostgreSQL. In particular, a fixture's returned attempt and score are not persistence or scoring evidence.

## Automated test and build outcomes

### Passed checks

- `npm run typecheck` — passed.
- `git diff --check` — passed.
- Focused lifecycle/security/accessibility set: `tests/cbt-phase-3-1.test.ts`, `tests/cbt-v2-lifecycle-integration.test.ts`, `tests/cbt-cross-device-recovery.test.ts`, and `tests/a11y.test.ts` — **25 passed**. These are repository tests, not a live DB run.
- CBT bank/paper/deadline and fallback tests — **43 passed** across `tests/cbt-modes.test.ts`, `tests/cbt-paper-spec.test.ts`, `tests/cbt-submit-grace.test.ts`, and `tests/opportunities-fallback.test.ts`. These tests do not replace the missing database rehearsal.
- Analytics taxonomy test after recording `sessionMode` on the start event — **26 passed**. The new payload field identifies `practice`/`mock` separately from the exam-body/setup mode.
- Fixture-backed browser walkthrough — desktop Chromium and mobile Chromium: **2 passed**. It verifies no start request, attempt creation, or timer before confirmation, then follows the synthetic attempt through the session/result flow.
- E2E client build — passed without the prior CSS minifier warnings.
- Production `npm run build` — passed after the CSS repair, without CSS syntax warnings; it warned that the local build has no `VITE_SUPABASE_URL`/`VITE_SUPABASE_PUBLISHABLE_KEY` and uses fallbacks. This is expected in this isolated environment and means visitor submissions will not persist in that build; it is not evidence of configured backend connectivity.

### Full-suite and budget caveats

A complete `npm test` run executed **1,584 tests: 1,582 passed, 2 failed**. The two findings were:

1. Analytics taxonomy audit rejected the newly added `cbt_start.mode` payload key. This was corrected by naming the field `sessionMode`, declaring it in the analytics taxonomy and feature doc, and updating its tests. The focused analytics file now passes all 26 tests. The complete 1,584-test command was not rerun after this correction.
2. The existing repository performance budget fails on the current built assets: all-JavaScript gzip is **450.7 KB against a 450.0 KB budget** (83 chunks; lazy routes are excluded from the first-load critical path). `npx tsx scripts/perf-audit.ts` independently reproduces this single budget failure. The budget was not raised as a workaround.

The default build also reported five high-entropy-string findings as review-only. No credential was supplied to the build. The client-env fallback warning above remains applicable.

## CSS warning and screenshot investigation

- The E2E/production CSS minifier warning at `<stdin>:7440` came from orphaned declarations (`font-size`, `font-weight`, `color`) after the `.hub-global-compact .hub-sidebar` rule in `src/styles/ux5-product.css`. Those declarations are now scoped under `.hub-menu-label`, the adjacent rule later hidden at the narrow breakpoint. The E2E client rebuild now completes without the CSS syntax warnings.
- The full-page instructions screenshot is `test-results/cbt-phase-3-3-instructions.png`. It shows a dark, narrow rectangle over the fifth instruction. The toast list was empty; querying the rendered element stack at that document location returned the instructions section, not an app overlay. A viewport-only screenshot taken while scrolled to the same instructions is clean: `test-results/cbt-phase-3-3-instructions-viewport.png`. This makes a full-page screenshot/compositing artifact the likely cause; it is not observed in the viewport capture, though its underlying browser/compositor cause is not identified. Use the viewport capture for readable mobile evidence.
- The mobile screenshots also show the fixture's unavailable WAEC logo image/alt text. This fixture artifact is not evidence of the live logo asset's availability.

## Blockers and next acceptance criteria

Phase 3.3 remains incomplete until all of the following are demonstrated against an isolated, real local backend/database:

1. The disposable local Supabase stack starts and reports healthy Auth, PostgREST, and PostgreSQL services.
2. Intended migrations apply cleanly to that database; test data is wholly synthetic.
3. A real authenticated browser start creates exactly one persisted attempt only after confirmation; the official deadline originates from the server-created attempt.
4. Answers/review state and submissions persist and recover after reload/reconnect; expiry, scoring, and retries match server/database state.
5. Independent synthetic accounts cannot read, mutate, resume, or submit another account's attempt; direct unauthorized RPC/table access is denied.
6. Legacy/V2 protocol isolation and all question verification/publication gates remain intact; V2 is still opt-in.
7. The full suite is rerun after the analytics correction and the 0.7 KB gzip performance-budget overage is resolved or formally handled without weakening security/performance intent.
8. The mobile screenshot overlay is explained or clean viewport evidence is captured.

**Current conclusion:** implementation and fixture-backed lifecycle checks are encouraging, but live integration feasibility is **blocked by missing Docker/Podman**. Persistence/security readiness for Phase 3.3 is **not established**.
