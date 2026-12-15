# Full test-suite failure investigation

**Run date:** 2026-12-08. The fresh run initially reported **15 failures** (1,556 tests); after fixing migration/runbook bookkeeping, the latest full run reports **9 failures** (1,556 tests; 1,547 pass, 9 fail). The earlier session note said 14 failures; the observed run contained one more, so this report uses the actual TAP output rather than forcing the count to 14.

## Failures cleared during this investigation

| Test | Reason / file | Attribution | Fix status |
|---|---|---|---|
| `the procedure is documented, actionable and honest about its gaps` | `tests/backup-rehearsal.test.ts`; `docs/operations/BACKUP_AND_RESTORE.md` still described 102 migrations and an old schema fingerprint although replay applied 105. | Stale operational documentation, not a restore failure. The actual PGlite backup/restore rehearsal passed. | **Fixed:** refreshed the current migration/fingerprint figures; focused backup test now passes this assertion. |
| `every migration file in the repository is listed in the checklist` | `tests/migration-checklist.test.ts`; the generated block in `supabase/ci/production-validation.sql` omitted migration files. | Generated checklist drift (including the new OCR metadata migration). | **Fixed:** regenerated with `npm run migrations:checklist -- --write`; all 105 files are listed. |
| `the checklist fails when a migration is omitted from it` | Same generated checklist; the baseline already had unlisted migration files, so a simulated omission produced more than one finding. | Same checklist drift. | **Fixed:** checklist test passes after regeneration. |
| `the checklist fails when it lists a migration that no longer exists` | Same generated checklist drift caused the expected single simulated error to be accompanied by existing stale entries. | Same checklist drift. | **Fixed:** checklist test passes after regeneration. |
| `a stale generated checklist fails validation` | Same artifact did not match the repository migration set. | Same checklist drift. | **Fixed:** checklist test passes after regeneration. |
| `the migration checklist in the artifact matches the repository, and the runbook agrees` | `tests/prod-validate.test.ts`; the runbook still stated 102 migrations while the repository contained 105. | Stale production runbook after migration additions. | **Fixed:** updated `docs/operations/PRODUCTION_RUNBOOK.md`; focused test now passes. |

## Failures still present in the latest full run

| Test | Reason and relevant file(s) | Attribution | Fix status |
|---|---|---|---|
| `the static accessibility posture has no blocking findings` | `tests/a11y.test.ts`; `src/components/admin/AdminQuestionBankOverview.tsx:223–230` has eight table header `<th>` elements without `scope`. | Existing accessibility defect in the separate question-bank overview; unrelated to the OCR review UI. | **Open / not changed.** The user explicitly prohibited unrelated admin-card/layout work. |
| `the schema fingerprint counts what it claims to count` | `tests/backup-rehearsal.test.ts`; local PGlite replay has 78 public tables but only 73 with RLS enabled, so the test's “every public table has RLS” assertion fails. The same five tables appear in `tests/rls-posture.test.ts`: `cbt_subject_aliases`, `cbt_subject_groups`, `course_subject_requirements`, `exam_question_orphans`, `post_utme_institution_subjects`. | Pre-existing schema/RLS posture gaps from other migrations; the OCR migration adds no tables and does not alter these tables. | **Open / not changed.** Requires a separate schema-security review before deciding each table's RLS policy. |
| `pipeline publishes Tier 1, queues Tier 2 and rejects off-topic or duplicate items` | `tests/newsroom.test.ts:482`; deterministic test fixture says the ingestion clock is 2026-09-30, but `src/server/newsroom/pipeline.ts` calls the quality gate without using the injected clock. The article dated 2026-09-28 is judged 71 days old against the machine date and held for review, rather than auto-published. | Test clock is not propagated into the newsroom quality-gate path; unrelated to question import. | **Open / not changed.** |
| `a fully migrated database returns the discovery fields` | `tests/opportunities-fallback.test.ts:105`; the mock opportunity's `deadline` is `2026-11-30`, which is past the current 2026-12-08 test date, and the endpoint correctly excludes expired opportunities. | Stale test fixture date, not a discovery-column fallback regression. | **Open / not changed.** |
| `a database missing the discovery migration still serves the catalogue` | `tests/opportunities-fallback.test.ts:118`; same expired mock row is filtered out, so expected one item becomes zero. | Same stale test fixture date. | **Open / not changed.** |
| `a database missing provenance and eligibility falls back to the base columns` | `tests/opportunities-fallback.test.ts:132`; same expired mock row is filtered out, so expected one item becomes zero. | Same stale test fixture date. | **Open / not changed.** |
| `the repository passes its own budget when a build is present` | `tests/perf.test.ts:166`; an existing local `dist` build measures `critical-path: 223.2 KB` and `total-js: 438.7 KB`, exceeding the configured budgets. | Local build artifact/bundle size; not OCR extraction or database persistence. | **Open / not changed.** |
| `the release-sync query names the migrations production is missing, and passes once they land` | `tests/prod-validate.test.ts:401`; section 9 in `supabase/ci/production-validation.sql` does not name `20261129120000_authoritative_subject_catalogue.sql` in its release-sync check (the test stops at this first missing name). | Production migration-readiness artifact has not been kept in sync with the release migration set. | **Open / not changed.** No production migration was run. |
| `every public table is classified and the database matches the classification` | `tests/rls-posture.test.ts:64`; `scripts/rls-posture.ts` does not classify the same five RLS-disabled tables listed above. | Existing RLS classification/schema drift, unrelated to OCR code. | **Open / not changed.** |

## Verification of fixes

- `node --import tsx --test tests/migration-checklist.test.ts`: passed.
- Focused `tests/prod-validate.test.ts`: migration-count/runbook check passes; the separate release-sync test remains failing.
- Focused `tests/backup-rehearsal.test.ts`: documentation assertion passes; the RLS fingerprint assertion remains failing.
- Latest `npm test`: 1,547 pass, 9 fail. No production database or content writes were made.
