# CBT V2 Phase 2.4 — Question publication, eligibility and quarantine security audit

**Status: LOCAL CANDIDATE ONLY — staging and production are NO-GO.**  
**Date:** 2026-12-08  
**Branch:** `arena/8b21224e-edureach-hub`

## Executive summary

Phase 2.4 adds a local candidate enforcement chain around imported question publication and CBT question eligibility. The changes make imported-question publication depend on append-only official-key evidence, constrain legacy question readers and frozen-paper reads to eligible verified questions, and quarantine a question when it is held or rejected. The V2 frozen-question exception is restricted to status demotion while preserving the immutable question content and answer fields referenced by an existing attempt.

The focused regression suites and complete repository test suite now pass locally. This is evidence about the checked-out code and local PostgreSQL/PGlite replay only. It is **not** evidence that the migrations are safe against either hosted database, that real source papers or answer keys have been verified, or that production authorization and runtime behavior match the local harness.

No hosted database migration, auth/configuration change, deployment, or hosted validation was performed. Do not apply these candidates or enable rollout based on this report.

## Scope reviewed

The three Phase 2.4 forward-only SQL candidates are:

- `supabase/migrations/20261208170000_question_import_authoritative_key_gate.sql` — requires matching official-key verification evidence for an imported question to be approved for publication; a direct-row default remains `ocr_extracted` rather than implicitly trusted.
- `supabase/migrations/20261208180000_cbt_legacy_eligibility_fence.sql` — limits legacy subject readers, paper planning/loading and frozen-paper reads to eligible questions, and removes authenticated access to obsolete legacy starter/scorer paths that can bypass configured frozen-paper semantics.
- `supabase/migrations/20261208190000_cbt_question_hold_quarantine.sql` — demotes held/rejected published content from availability and blocks serving; permits only the narrowly scoped status change on a referenced V2 question while protecting its immutable content and answer fields.

Related application and regression changes include `src/server/question-import/routes.ts`, `server.ts`, and tests in `tests/question-import.test.ts`, `tests/cbt-modes.test.ts`, `tests/cbt-v2-lifecycle-integration.test.ts`, `tests/cbt-v2-start-gateway.test.ts`, and `tests/restricted-bank-policy-candidate.test.ts`. The production-validation migration ledger/checklist and local backup/recovery documentation were refreshed to reflect the current local migration inventory. Earlier phase candidates and other pre-existing working-tree edits are not re-certified by this phase report.

## Security properties exercised locally

1. **Publication gate:** import approval and database publication require human/key review states and append-only `official_key_verified` evidence bound to the staged question and answer option. The test evidence is synthetic test data, not a real official key or independent verification.
2. **Eligibility/read path:** held, rejected, pending, unpublished and answer-evidence-deficient records are excluded from reader/availability/planning results. The legacy start/scoring routes no longer provide an authenticated bypass to the configured frozen-paper path.
3. **Frozen-paper hold behavior:** a V2 attempt referencing a question does not continue to expose that question after it is held; writes/finalization are denied. The reference-protection exception is limited to review-status demotion and verifies immutable fields rather than allowing question/answer replacement.
4. **Operator/test isolation:** synthetic V2 attempt cleanup uses the executor role and removes test attempts before restoring shared fixtures. Restricted-bank score fixtures now have isolated attempts; the classification/assignment fixtures explicitly seed reviewed status instead of relying on unverified defaults.
5. **Failure response:** frozen-paper ineligibility is translated to HTTP 409 with review-required messaging rather than surfacing as a SQL error.

These properties were tested via repository tests and migration replay. They do not establish external answer-key authenticity, source-document provenance, or correctness of existing production bank content.

## Validation record

All commands below ran locally on the current working branch on 2026-12-08.

| Check | Result |
|---|---:|
| `node --import tsx --test tests/cbt-v2-lifecycle-integration.test.ts tests/cbt-modes.test.ts tests/question-import.test.ts` | **40/40 passed** |
| `node --import tsx --test tests/restricted-bank-policy-candidate.test.ts` | **28/28 passed** |
| `node --import tsx --test tests/prod-validate.test.ts tests/migration-checklist.test.ts tests/backup-rehearsal.test.ts` | **44/44 passed** |
| `npm run backup:rehearsal -- --json` | **Passed:** 112 migrations replayed; backup 6,458,660 bytes (6,307.3 KB); restore matched 79 tables, 1,118 columns, 96 policies and 74 RLS-enabled tables; seeded rows, RLS behavior and a database function survived restore. |
| `npm test` | **1,578 passed, 0 failed, 1 skipped; 1,579 total** |
| `git diff --check` | **Passed** |

The migration checklist generator rewrote `supabase/ci/production-validation.sql` for the 112 local migration files. The release-sync regression now includes the three new local candidate filenames. This confirms the local artifact’s consistency; it does not imply that the hosted migration ledger contains or should apply them.

No separate `npm run ci`, TypeScript-only, lint, build, browser E2E, load test, staging test or production test is claimed by this report. The full test suite is not a substitute for those checks or hosted validation.

## Residual risks and required gates

- **No hosted evidence:** hosted staging and production schemas, migration ledgers, grants, RLS, PostgREST role/JWT behavior, Auth, and deployment state were not validated in this phase.
- **Migration ordering and drift:** reconcile every file and duplicate version prefix against the target ledger and schema before proposing an application sequence. Do not use a blind `supabase db push`, reset, or replay against a populated project.
- **Existing content:** these gates do not certify or automatically repair historic questions. Determine the eligible/reviewed state of existing content and the operational effect of quarantine before rollout; do not treat a synthetic fixture as review evidence.
- **Official-key evidence:** production evidence must be generated by an authorized human process against a confirmed source and matching question/answer. Synthetic test evidence cannot authorize publication.
- **Compatibility and rollout:** verify application/migration ordering, legacy callers, frozen attempts, and the intended behavior for held questions with a disposable staging target. Exercise reader, planner, paper-load, draft, resume, submit and finalize boundaries using real authenticated roles.
- **Recovery:** obtain a target-specific backup and rollback/recovery plan reviewed independently. Prefer forward repair; destructive rollback of referenced V2 data is not proven safe.
- **Authorization:** staging and production remain **NO-GO** until the Phase 2.3 recovery prerequisites, migration reconciliation, independent review, explicit deployment authorization, and successful target-specific validation are complete.

## Decision

**Do not stage or deploy Phase 2.4 candidates.** Keep them local for review. The next permitted action is a read-only target reconciliation and independent migration/security review; any hosted write requires separate explicit authorization after those gates are satisfied.
