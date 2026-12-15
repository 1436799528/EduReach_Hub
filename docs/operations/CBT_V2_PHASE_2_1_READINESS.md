# CBT V2 Phase 2.1 — protocol and staging readiness report

**Assessment date:** 2026-12-08  
**Branch:** `arena/8b21224e-edureach-hub`  
**Scope:** local implementation, test evidence, and read-only inspection of the connected staging project. This is not a production-readiness approval. No migration was applied; no production flag/configuration was changed.

## Implemented and tested

- V2 configured start/resume now chooses the V2 start gateway whenever a V2 mode is explicitly configured, and requires the returned stored discriminator to be `v2`; an unconfirmed start does not fall back to legacy. The start response reports the active V2 scope. Existing-paper loading uses the stored discriminator and refuses unclassifiable attempts.
- Added owned-attempt protocol lookup and V2 rejection on legacy submit, draft, abandon, delete, paper, and progress routes. V2 state/session/answer/finalize routes retain authenticated user-scoped gateway calls; V2 does not pass through legacy answer or submit RPCs.
- Added PGlite-backed candidate-lifecycle integration coverage for configured start/resume and unchanged deadline, session retry, takeover/revocation, simultaneous revision races, duplicate/stale operations, lease-gated scoring, duplicate/repeated submissions, cross-student denial, and expired answer writes. Rejected paths are asserted.
- Added a bounded JSON recovery-file utility and CBT-page export/import/review controls. Exports contain only device-local pending operations and do not alter the original IndexedDB journal. Import requires the same account, attempt and ordered frozen paper; it refreshes server state, checks the authoritative deadline, shows current server answer/revision, and requires explicit confirmation to rebase a stale item as a new answer. Exact retries preserve operation identity; changed-base recovery uses a new identity. A missing/unknown server deadline fails closed. The original deadline is never modified by client recovery.
- Added package tests for account/paper mismatch, malformed/oversized files, pending-only export and preservation of old-device pending rows. Existing queue/sealing tests cover unknown responses, offline retry with the same key, stale conflicts, and blocking submission while local work is pending.
- Added a V2 lifecycle k6 driver and a safe 100/500/1,000-student staging plan in `scripts/load/k6/cbt-v2-lifecycle.js` and `docs/operations/CBT_V2_LOAD_TEST_PLAN.md`.
- Audited the four supplied Physics figure crops. The result is in `docs/question-import/physics-figure-asset-audit.md`; all remain documentary only and all affected questions remain held from publication.

## Implemented but not fully tested

- The browser recovery UI and IndexedDB-to-server rebase flow have not been run end-to-end in a real browser or across two physical devices. Unit tests cover package parsing and local queue invariants, not actual file download/upload UX, browser persistence/quota behavior, or file transfer between independent device stores.
- The `k6` script passed ESLint but has not run; k6 is unavailable in this workspace. Its percentiles/thresholds are configured target criteria, not observed performance.
- A production build succeeded locally, but the build did not use real client Supabase deployment configuration. It reported missing local client env keys plus pre-existing CSS-minifier and high-entropy review warnings.

## Validation evidence

- `npm run typecheck` — passed after code changes.
- Focused V2/recovery/client suite — 41 tests passed across the lifecycle, start gateway, answer queue, local submission seal, coordinator and recovery-package cases.
- Full `npm test` — **1,575 passed, 0 failed, 0 skipped** on the final full-suite run. A previous full run exposed three authorization-fixture failures after adding protocol lookup; the route’s legacy behavior and synthetic fixture were corrected, and the final full suite passed.
- `npm run build` — passed (Vite transformed 1,937 modules; server bundle and 404 output completed). Warnings: local client Supabase env values missing, one CSS minifier warning, five review-only high-entropy strings.
- Targeted ESLint on edited server/UI/recovery/test and k6 paths — zero errors; 12 warnings remain, including existing React-hook warnings and unrelated `any` warnings in `server.ts`.
- `npm audit` after safe dependency lockfile updates — zero reported vulnerabilities. No package advisories remain in the current lockfile audit; this is not runtime/deployment verification.
- `npm run migrations:checklist` — all 109 repository migration files are listed. The local PGlite migration/replay tests passed in the full suite. These results do not establish the hosted ledger state.

## Staging results and security findings (read-only)

The connected project was identified as **EduReach-Hub-Staging** (`kilkvajanoesqtzclsrs`, `eu-central-1`). A fresh connector health check reported auth, database and REST all `ACTIVE_HEALTHY`. This is service health only, not V2 readiness.

Read-only hosted database inspection found:

- `cbt_attempts.protocol` exists; RLS is enabled on `cbt_attempts`, `cbt_v2_operations`, and `cbt_v2_writing_sessions`.
- `cbt_attempts` has an authenticated owner-read policy (`auth.uid() = user_id`) and an executor policy. The operations and writing-session tables have executor-only policies; no end-user table policy was shown. RLS is enabled but not forced on these tables.
- The ledger query returned no matching CBT migration records. The recent ledger rows ended at `20261123094716` (`question_reports`), while this branch includes later candidate migrations. Existing V2 objects without corresponding CBT ledger evidence make hosted migration provenance/order unresolved.
- Hosted functions included `cbt_v2_session_gateway`, `cbt_v2_answer_gateway`, `cbt_candidate_answer_leased`, and `cbt_candidate_finalize_leased`, plus `cbt_v2_transition`. The configured `cbt_v2_start_gateway` and `cbt_v2_finalize_gateway` were absent from the read-only function inventory. Therefore the hosted project cannot run the complete V2 lifecycle expected by this branch.
- Those hosted gateway/internal functions were owned by `postgres`, not the dedicated non-login executor/gateway roles specified by the candidate migration chain. Public/anon/service-role execute was false for the wrappers; authenticated execute was true for session and answer wrappers. This privilege snapshot is not enough to certify the live function bodies or effective security-definer boundary. Resolve migration provenance and owner/grant drift before any staging rollout.
- Staging auth settings reported `site_url=http://localhost:3000`, an empty redirect allow-list, signup enabled, email enabled with autoconfirm disabled, JWT expiry 3,600 seconds, and refresh-token rotation enabled at the top-level field. The local URL/empty redirect allow-list can break staging auth redirects and must be corrected through the authorized staging workflow before browser testing. No user credentials were used and no staging JWT was minted or tested, so actual `auth.uid()` claim propagation through the hosted HTTP gateway remains unverified.

No hosted DDL, DML, migration, configuration, key, or auth setting was changed. No migration-list connector call was repeated after its earlier PostgreSQL password-auth failure; the above ledger evidence came from a read-only SQL inspection instead.

## Load-test results / missing tooling

**No 100-, 500-, or 1,000-student load run was performed.** `k6`, `psql`, `postgres`, and `docker` are not installed in the workspace. Staging is also not ready: the configured V2 start/finalize RPCs are absent and migration ownership/ledger evidence is unresolved. There are no measured p50/p95/p99 values, throughput, DB connection peak, error rate, answer-persistence count, or duplicate-submission result. Do not quote targets from the k6 script as results.

## Physics figure audit

The crops map to Q7 (page 4), Q20 (page 6), Q39 and Q40 (one shared page-8 image), and Q50 (page 9). They preserve the source diagrams/labels and are unmodified. Their 290–350 px source widths and small symbols are legible at native size but not certified at thumbnail or responsive simulator scale. The student CBT renderer does not serve these assets; there is no student responsive rendering result to report. Q7's 1,160 × 660 detail file is a 4× enlarged version of the 290 × 165 crop and adds no source information; it looks blurrier and must not replace the native asset. Keep the original crop and source-page zoom. No Physics question was published.

## Blockers before staging or production enablement

1. Reconcile the hosted migration ledger against exact repository filenames/order and investigate the live gateway owner/grant drift. Do not apply migrations until the target is confirmed disposable and an explicit reviewed rollout is authorized.
2. Add/verify the missing configured start and finalize gateways in the correct staging migration sequence, then rerun hosted privilege/RLS probes and valid-user JWT claim tests.
3. Fix staging auth `site_url`/redirect allow-list through the approved staging process; validate auth redirects and claim propagation without production credentials.
4. Add browser-level tests for V2 page start/resume, offline/reconnect, device takeover, recovery export/import, stale rebase, expired deadline, pending-answer submit rejection, repeated submit, responsive UI and account switching.
5. Run the documented 100/500/1,000 synthetic-student cohorts only after staging gates pass; collect server/database connection telemetry and validate exact persistence/duplicate counts.
6. Add a supported question-figure attachment/render path and test source fidelity/responsive display before any Physics import; independently verify all answer keys.

**Status:** V2 remains opt-in and not release-ready. No production-readiness claim is supported by the current evidence.
