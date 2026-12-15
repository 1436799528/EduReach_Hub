# AI Question-Solving Lifecycle — Phase 2 Validation

**Validation date:** 2026-12-08  
**Branch:** `arena/8b21224e-edureach-hub`  
**Decision:** **NO-GO for applying the candidate migration or enabling the AI workflow as production-ready.** Code-level checks passed, but required live local Supabase/RPC/storage/concurrency validation is blocked. Proceed only to the local Supabase validation checklist below.  
**Database state:** `20261208194000_ai_question_solver_and_completed_review.sql` remains unapplied. No staging or production access, migration, deployment, or publication was performed during validation.

## Scope and evidence

Reviewed `docs/operations/EDUREACH_AI_QUESTION_SOLVING_AGENT.md` and the solver, admin routes, candidate migration, result-review API/UI, private figure-serving route, and related tests. The guide's boundaries are consistent with the implementation inspected: model output remains a proposal; authorized human review is the only route to answer verification; publication and scoring remain separate; submitted attempts and saved answers are not rewritten by the solver; corrections to scored attempts belong on the existing audited regrade path.

Validation evidence collected in this worktree:

| Check | Result | What it establishes / does not establish |
|---|---|---|
| `npm test` | **Pass: 1,600 tests, 0 failures** | Includes the new AI solver/review cases. The SQL lifecycle test replays migrations using PGlite; this is not live Supabase validation. |
| `npm run typecheck` | **Pass** | TypeScript compilation for the current worktree. |
| Targeted ESLint on `pages/CbtResultsPage.tsx`, `src/server/aiQuestionSolverRoutes.ts`, and `tests/ai-question-solver.test.ts` | **Pass, no warnings** | The two result-page hook warnings are resolved without changing candidate behavior. `loadResult` is memoized with its route dependency and `studentId` uses a functional state update. |
| `npm run lint` | **Fail: one unrelated error** | `tests/e2e/cbt-v2-page-writer-mocked.spec.ts:13:59` reports `prefer-const` for `reviewMarks`; the full run also reports existing warnings across unrelated files. No unrelated file was changed to mask this. |
| `npm run migrations:checklist` | **Pass** | All 114 migrations in `supabase/migrations` are represented in the production validation checklist. This is a checklist audit, not migration execution. |
| Prettier check of the four changed implementation/test files | **Pass after formatting the review-route block** | Does not validate SQL behavior. |
| Local database tooling | **Blocked** | `docker`, `podman`, and Supabase CLI are not installed. No real local Supabase instance was available. |

## Question and explanation scenarios

The tests exercise the solver with deterministic mocked provider responses. They check request context, bounded structured-output validation, conflict signalling, ambiguity handling, and preservation of the `needsHumanReview` proposal state—not whether a model answer is academically correct.

- **Physics, ordinary MCQ:** mocked objective proposal compared with independently supplied verified/authoritative keys; disagreement is signalled.
- **Physics, calculation:** `F = ma` example checks that formula, substitutions, units, and explanation fields are preserved.
- **Mathematics:** representative algebra prompt is included in the provider request; a deliberately mocked conflict stays marked for human review.
- **Chemistry, Biology, English:** representative question text and subject are confirmed in the request context; mocked responses remain proposals.
- **English with missing passage / incomplete context:** mocked unresolved output is accepted only with ambiguity flags and no invented option.
- **Diagram/visual reference:** tests cover the opt-in boundary and actual-image-input requirement. They do not call a vision provider or validate its interpretation of a real diagram.
- **Malformed output:** invalid choices and incomplete structured reasoning are rejected before persistence.

No live AI provider was called. Mocked outputs are not evidence of correctness, explanation consistency across a real model, or authoritative-key accuracy. The official-key comparison route and imported-key source evidence were inspected, but not exercised end-to-end against a deployed service.

## Reviewer permissions, history, and scoring checks

The migration replay test directly exercises the candidate SQL in PGlite and verifies these code-level contracts:

- A submitted non-owner cannot access another user's result; an owner can access their submitted result; an active attempt is not returned by the review RPC.
- The review RPC follows frozen `question_ids`, includes unanswered slots, and withholds unverified keys and unreviewed explanations. A saved answer selection is returned without using the old browser answer cache as a fallback.
- The reviewer RPC checks the stored administrator role even when invoked with the `service_role`; direct `authenticated` execute is denied and `service_role` execute is granted in the replayed schema.
- A human approval verifies only through the authorized path; a second identical approval is idempotent and appends no second review event. A different final decision on that proposal is rejected.
- Repeating a hold is idempotent; hold followed by rejection preserves both events; repeating the rejection is idempotent; a conflicting action after rejection is rejected.
- An attempt to replace a verified key through another AI proposal is rejected. The saved attempt score remains unchanged by review actions.
- Direct null decision input is rejected rather than falling through to the hold branch.

Two defects found while exercising candidate behavior were corrected in the candidate branch: initial review responses now return the inserted ledger row's `id` (matching the ID returned for an idempotent retry), and SQL rejects a null decision explicitly. Both are covered by the PGlite replay test.

**Not demonstrated:** simultaneous transactions on a real Postgres/Supabase instance. PGlite checks here are sequential; the proposal-row and question-row locks are intended to serialize same-proposal and same-question reviews, but real concurrent transactions, lock waits, isolation behavior, and retry outcomes remain unverified. Append-only trigger behavior was exercised only through migration replay, not through a deployed Supabase role/policy setup.

## Student review, scoring, and historical attempts

Code inspection and replay checks support that the candidate secure review RPC is restricted to owner-owned submitted attempts and frozen question IDs; active-exam responses do not use the result-review endpoint; and the solver/reviewer migration contains no `UPDATE` to `cbt_answers` or `cbt_attempts`. The result API is designed to show a saved scorecard and mark secure review unavailable rather than disclose browser-cached answer breakdowns when the secure RPC fails. Marks and the saved score remain server sourced; the candidate flow does not silently recalculate prior scores.

The existing audited key-correction/regrade path was inspected as the only correction path for questions already referenced by submitted attempts. No correction or regrade was applied. Its real database audit trail, preview/apply behavior, affected-attempt calculations, and historical score updates were **not** separately exercised in this phase. Likewise, actual browser refresh/device persistence, owner-authorized private figure requests, cross-account storage denial, and candidate result-page rendering were not validated in a browser or against Supabase.

## Findings and unresolved risks

1. **Blocking validation gap — database not available.** Docker, Podman, and Supabase CLI are missing. PGlite replay is useful SQL-level evidence but is not a substitute for local Supabase, PostgREST, Auth claims, RLS, Storage, or service-role behavior. This is the reason for the NO-GO recommendation.
2. **Concurrency remains unproven.** Verify competing approval/correction/rejection requests on multiple real database sessions, including separate proposals for the same question. Do not infer successful serialization from sequential PGlite tests.
3. **End-to-end student persistence and private figures remain unproven.** The code uses server-side result retrieval and a private on-demand figure endpoint, but no browser or Supabase request verified persistence after refresh/on another device or denied figure access for another account.
4. **No live provider correctness review.** The AI cases use mocks. Provider output must remain editorial input; a person must independently verify the key and explanation. Vision is still opt-in and requires separate provider/data-policy approval.
5. **Regrade was inspected, not run.** A correction to a question tied to a submitted attempt must continue through the audited preview/apply workflow. Historical scores must not be changed as a side effect of AI review.
6. **Repository-wide lint is not green.** The targeted changed-file lint is clean, but `npm run lint` fails on the unrelated `prefer-const` error listed above; the full lint also reports existing warnings outside this lifecycle work.

No new defect was observed in the tested proposal/review and result-review contracts beyond the two candidate-RPC issues corrected during this validation. The items above are validation gaps, not claims that live database safeguards have passed.

## Required local Supabase migration/RPC checklist

Run this only in a disposable local Supabase environment after the missing tooling is installed. Keep the migration unapplied to staging/production during this checklist.

1. **Preflight:** confirm prerequisite migrations/schema exist for `question_verification_events`, imported-question evidence, `profiles`, `exam_questions`, `cbt_attempts.question_ids`, `cbt_answers`, verification columns/constraints, and the audited regrade workflow. Review the exact candidate migration and order. Take a local backup/snapshot.
2. **Apply locally:** apply `20261208194000_ai_question_solver_and_completed_review.sql` to a fresh local Supabase database. Capture migration output and verify no prerequisite or constraint changes were skipped. Run the schema audit.
3. **Function security:** inspect exact signatures and `search_path`; verify `get_cbt_result_review(uuid)` is executable by `authenticated` but not `anon`, and `admin_review_ai_question_solution(uuid,uuid,text,text,text,text)` is executable only by `service_role`. Verify the student function derives identity from `auth.uid()` and rejects null/foreign owners and non-submitted attempts. Verify a service-role call cannot bypass the stored reviewer role check by forging `p_actor`.
4. **Reviewer lifecycle:** create test users/roles and a non-imported, separately human-verified question with no submitted answers. Test approve, correction, hold, rejection, identical duplicate requests, and different final decisions. Confirm exactly one event for each idempotent action, distinct append-only events for hold then final decision, and correct actor/proposal linkage. Test null/invalid decisions, empty/oversize summaries, stale question timestamps, unavailable options, unverified wording, imported questions, and verified-key conflicts.
5. **Concurrent reviewer actions:** use two real database sessions and synchronized requests for the same proposal (same action and conflicting actions), then two proposals for the same question. Confirm locks serialize decisions, no duplicate final events are appended, and a verified key cannot be overwritten. Repeat after a transaction timeout/retry.
6. **Historical safeguards:** compare question key, `cbt_answers`, `cbt_attempts.score`, and saved correctness before/after each allowed and rejected review. Confirm AI review never changes submitted answers or scores. On a separate test case, exercise the existing audited regrade preview/apply path and verify its audit entries and before/after scores; do not run it as part of AI review.
7. **Student review:** with two authenticated users, query a submitted owner attempt, another user's attempt, an in-progress attempt, and an attempt whose frozen paper includes unanswered/pending questions. Confirm frozen ordering and selections, verified-key gating, explanation-event matching, no unverified key/explanation disclosure, and no active-exam answer exposure. Repeat after browser refresh and from a second browser/device session.
8. **Private figures:** verify an owner can request only a figure belonging to a question in their submitted frozen paper; another user, an active attempt, a question outside the frozen paper, and unauthenticated access must fail. Confirm no public storage URL is exposed and that the result UI handles unavailable figures safely.
9. **Routes and audit:** through the actual admin API, verify `cbt.manage`, rate limiting, reviewer identity, safe provider errors, duplicate response behavior, and audit records. Confirm retries do not create duplicate audit entries and failures are visible to operators.
10. **Browser and final evidence:** run targeted lifecycle browser tests, including no review during a live exam, submitted review states, filters, answer labels, refresh persistence, and no UI change to the in-progress candidate experience. Record Supabase version, migration logs, SQL/test output, and limitations in this report before changing the decision.

## Final recommendation

**NO-GO for migration application beyond a disposable local environment, production/staging use, or enabling model answers for candidates.** The current evidence is good code-level and PGlite replay coverage, not database-backed lifecycle validation. Reassess only after the local Supabase checklist—especially function grants, real concurrency, private figure authorization, persistence, and audited regrade separation—passes. AI output must remain unpublished and unverified until an authorized human reviewer completes the existing gates.
