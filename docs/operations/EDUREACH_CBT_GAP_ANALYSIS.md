# EduReach Hub CBT engine — existing-system gap analysis

**Date:** 2026-12-08  
**Branch:** `arena/8b21224e-edureach-hub`  
**Purpose:** Describe what is already implemented, what is partial/missing, and what must be proven before expanding the experience. This is an audit, not authorization to deploy or change hosted resources.

## Executive assessment

EduReach Hub already has a substantial CBT product: a bank-backed setup wizard; server-side configuration and paper planning; a dedicated exam hall with timer, answer controls, subject tabs and question palette; server draft/scoring flows; and a newer opt-in V2 lifecycle with revisions, idempotency, a single writing lease, local operation journal and explicit recovery-package handling. Rebuilding these systems would be wasteful and could remove important protections.

The important gap is that the codebase contains **two protocol generations and two levels of assurance**. Legacy configured sessions remain in the application path unless V2 is explicitly enabled. V2 has deeper write/recovery protections, but it is opt-in and the V2 database migrations/candidates are local-only; previous project reports document unresolved hosted schema/role/auth discrepancies. Local PGlite tests are not a substitute for deployed Postgres/PostgREST or real browser/device validation.

The current hall does not yet implement the requested full shortcut set (`N/P/R/S/Y`), lacks passage/image fields in the student question payload, makes review marks browser-local, and opens a calculator without exam-specific permission configuration. No credible 100/500/1,000-user performance numbers exist. Therefore the engine is a strong existing foundation, not a verified, JAMB-equivalent high-stakes examination product.

## What exists today

| Area | Existing implementation and evidence | Assessment |
|---|---|---|
| Candidate entry | Authenticated user context is shown in the hall using a display name/initials. Setup resolves real CBT banks and availability. Routes include configured setup and dedicated `/cbt/session/:attemptId`. | Works for app identity; no separate high-stakes candidate-ID verification/check-in workflow is evident. |
| Setup and subject rules | `pages/ExamSetupPage.tsx`, `src/lib/cbt-config.ts`, bank APIs and `start_cbt_attempt_configured` expose practice/mock selection, bank-backed subject availability, question limits, compulsory JAMB English, subject plan and server validation. JAMB assumptions in source include 180/120 and English 60 plus three 40-question subjects. | Substantial and configurable by bank in part. Needs authoritative config versioning and independent manual confirmation before representing official format. |
| Attempt/paper creation | Configured database start plans and freezes question IDs, subject allocation, mode and time; server provides attempt details. V2 start gateway is implemented as a local candidate and server chooses it when the V2 mode flag is set. Protocol discriminator is checked; the app does not intentionally fall back after a V2 start failure. | Strong local foundation. V2 flag/deployed schema compatibility is a release gate. |
| Question eligibility | Existing verified-serving migrations and the latest local Phase 2.4 candidates gate question reads/publication; latest candidates require official-key evidence, eligibility-filter legacy readers and quarantine held/rejected imported questions. | Stronger locally; candidate migration chain is not hosted proof. Existing material requires real review/evidence. |
| Question navigation | `pages/CbtSessionPage.tsx` groups question rows by subject, supports subject tabs, Previous/Next, numbered palette, current/answered/unanswered/review visual states and navigation state persistence. | Core navigation works. Keyboard shortcut coverage is incomplete; responsive and assistive-technology acceptance needs a full viewport/browser matrix. |
| Answer selection | Current item type is single-choice; UI has option controls and clear-answer action. V2 queues operations with operation UUID, expected revision and frozen question identity; the legacy path saves configured drafts. | Core choice/change/clear exists. Student payload exposes only text and options, not passage/media metadata. |
| Answer persistence | Legacy path debounces draft writes, maintains pending local state, flushes on visibility/network events and performs recovery reconciliation. V2 uses IndexedDB journal, durable operation keys, server revision, lease/generation, same-key retry, conflict handling and save-state UI. | Significant reliability work exists. Legacy does not equal V2's lease/idempotency boundary. Browser storage failure and real disconnect recovery remain unproven in a real browser. |
| Timer/expiry | Client computes countdown from `expiresAt` and server-time offset, recalculates rather than decrementing accumulated ticks, and handles skew/suspended tabs. Database functions enforce expiry and configured grace; local browser tests exercise skew, refresh/suspension and expiry. | Server-authoritative design exists. Must validate real runtime clock/grace boundary and state transitions per protocol/target. |
| Submission/scoring | Legacy configured submit and V2 finalize score frozen questions/server-accepted answers; V2 finalization uses revision, lease, operation identity and stored result replay. Submission dialogs and unanswered warnings exist. | Core flow exists. Different protocol paths need release-level consolidation and real gateway/duplicate-submission tests. |
| Results | `pages/CbtResultsPage.tsx`, result/history APIs and owner-scoped database functions show score and breakdown; restricted-bank candidate work applies embargo/release rules. | Existing practice results work. Result disclosure depends on bank policy; end-to-end hosted release behavior is unverified. |
| Recovery / multi-device | Legacy has account-scoped browser/local journal and reconciliation. V2 includes single active writing session, takeover/revocation, IndexedDB journal, Web Locks/BroadcastChannel coordination, and a bounded manual export/import recovery package that is checked against account, attempt and frozen paper. | Good design and deterministic local tests. Real two-device/file transfer, browser quota and complete user-facing recovery have not been exercised end-to-end. |
| Database security | Owner-scoped procedures, RLS, protocol fences and isolated V2 roles/gateways are represented in migrations and local tests. Recent Phase 2.4 candidates add verified-only readers/publication hold enforcement. | Local test evidence exists; effective deployed function owners, grants, JWT identity and RLS still need target reconciliation. Earlier Phase 2.1 read-only staging report documented missing configured start/finalize RPCs and role/ledger drift; this report does not refresh that hosted snapshot. |
| Performance/concurrency | V2 serializes attempt mutations/revisions, deduplicates operation keys, permits one active writing lease and has synthetic race/lifecycle tests. A k6 lifecycle driver and 100/500/1,000-user plan exist. | Correctness mechanisms are present locally; no load test was run and no p50/p95/p99, throughput, failure rate or DB utilization result exists. |

## Confirmed gaps and defects

### P0 — release/security blockers

1. **V2 is not proven as the deployed protocol.** The server gates V2 behind configuration and local candidate migrations. Previous Phase 2.1 read-only inspection recorded staging schema/ledger/gateway ownership and auth configuration differences; no refresh was performed for this audit. Do not infer current hosted state from local tests.
2. **No production/staging evidence for end-to-end authorization.** No current authenticated browser run established `auth.uid()` through the deployed server/PostgREST/gateway chain, role ownership, grants, owner isolation or negative-case behavior.
3. **No measured performance or DB capacity.** k6 is prepared but unexecuted. Connection utilization and throughput at 100/500/1,000 concurrent candidates are unknown; local unit-test speed says nothing about hosted capacity.
4. **Question/media model is incomplete for the requested rich CBT content.** `CbtQuestionPayload` in `src/lib/api.ts` is `position`, `subject`, `id`, `text`, `options`; the hall renders those fields and has no question-level passage/image/figure payload. Admin preview/image helpers are not an authorized student delivery path. Passage/image questions cannot be accepted as supported until the schema/API/scorer/security/rendering path is designed and tested.
5. **Exam rules are not uniformly governed/versioned.** Some rules are DB-backed (limits, mock question count/quotas, duration), but shared UI code also contains JAMB constants and policy assumptions. A future rule change must be configuration-versioned and frozen to the attempt; currently the audit did not establish a complete versioned ruleset contract.

### P1 — requested product behaviors absent or incomplete

1. **Keyboard map is incomplete.** Current hall supports `1–4`, `A–D`, left/right arrows and `M` mark. It does not implement requested `N`/`P` question navigation or `R`/`S`/`Y` submission/cancel/confirm controls. The current listener only excludes `INPUT`, `TEXTAREA` and `SELECT`; it does not explicitly guard `[contenteditable]`, modifier keys, or every interactive/assistive-technology context. This is a confirmed source-level accessibility/interference risk.
2. **Question media and passage rendering are absent from the hall contract.** No student-rendered image/figure with alternative text, passage grouping or image scaling behavior was found in the question payload/component. Source preview is an admin function, not exam content delivery.
3. **Calculator is not rule-gated.** `pages/CbtSessionPage.tsx` presents a calculator action and renders `ScientificCalculator` without a visible exam/subject permission check. Product policy must clarify whether that calculator is permitted, what functions are allowed, and whether any exam type disables it.
4. **Review markers are local-only.** The hall comment explicitly says mark-for-review is stored per attempt in browser local storage and does not participate in the server protocol. It may not travel to a replacement device and is not an authoritative state. UI should disclose this or a server-sync design should be approved.
5. **The formal instructions/confirmation lifecycle is incomplete.** The setup wizard summarizes practice/mock configuration, but the audit found no distinct pre-timer exam instructions-and-confirmation gate containing complete timer, answer, calculator, media and submission rules before the attempt starts.
6. **Candidate identity/check-in is basic.** Authenticated account name/initials are displayed; no examination-day candidate photo/ID verification, invigilator check-in, or venue workflow was found. These should not be added unless product scope and privacy requirements explicitly call for them.
7. **Keyboard arrow behavior needs context handling.** Existing left/right global handler can navigate questions while focus is not an input/textarea/select. It does not explicitly protect contenteditable/option widgets or all native/screen-reader interactions; requested up/down/passage-scroll behavior is not defined in the current hall.
8. **Mobile acceptance is not established.** CSS contains narrow-screen adjustments, but the audit did not run viewport E2E across desktop/tablet/mobile or assistive technology. Responsive CSS is not evidence of usable exam operation at each size.

### P2 — operational/quality gaps

1. **Reference-specific workflow verification pending.** The three supplied JAMB PDF URLs could not be fetched in this environment. No page-accurate manual comparison was performed; no exact keyboard control is claimed as manual-verified. Review accessible versions and record section/page mapping before acceptance.
2. **No real browser/device reliability exercise.** Existing mocked Playwright and deterministic queue/DB tests are useful but do not validate physical multi-device transfer, IndexedDB loss/quota, captive portal/network interruption, focus behavior or full recovery UX.
3. **No comparative protocol retirement plan.** Legacy code remains to support existing V1 attempts. A safe retirement/compatibility plan must specify which active attempts can remain on V1, how long to support them, and how to avoid mixed protocol writes.
4. **No formal operations telemetry acceptance.** There is a prepared load plan, but no evidence package with latency percentiles, exact persistence/replay counts, DB connection peak/pool wait, failure rate or stop-threshold review.
5. **No confirmed real-image fidelity test.** The current renderer has no image delivery path. Existing document/source-image audits do not verify the candidate simulator renderer at thumbnail/responsive scale.

## Confirmed safe behaviors to preserve

- Do not fall back to static/local questions when an authorized server paper is unavailable.
- Preserve explicit protocol discriminator and reject a mismatched or unclassifiable attempt.
- Preserve frozen question IDs/order and server-owned start/deadline; do not replan on resume.
- Preserve append-only key evidence, verified-only publication/serving and hold quarantine candidates; never bypass them to make fixtures or content appear.
- Preserve V2 revision checking, operation-key payload binding, leased write session, stale/conflict behavior, owner checks and submission barrier.
- Preserve recovery journals until acknowledged or explicitly resolved; never overwrite newer server answers with an unreviewed whole snapshot.
- Preserve restricted-bank scoring/key embargo and release rules.
- Preserve the existing shell/card design and primary/accent direction; scope any UI changes to exam routes only.

## Validation evidence and limits

This audit turn was documentation/code inspection only; it ran **no tests, build, lint, browser session, hosted query, migration, deployment or load run**. The repository's existing evidence includes unit/source tests, PGlite lifecycle/security tests, mocked Playwright specs and the prepared k6 plan. The previous turn's local full-suite result was 1,578 passed, 0 failed, 1 skipped; this is inherited prior-run evidence, not a fresh run for this audit. Previous reports explicitly state real browser/device recovery and 100/500/1,000 concurrency tests were not run. The full CI matrix and live staging validation are not claimed.

The official PDFs were attempted via the provided links but were not retrievable in the current workspace; treat all manual-specific feature mapping as pending review.

## Overall disposition

**Keep and extend, do not rewrite.** Continue with spec-driven, limited UI and backend changes only after resolving existing local-vs-hosted V2 prerequisites. V2 staging/production use remains **NO-GO** until migration provenance, target roles/grants/auth, question verification, complete browser/device tests and controlled load evidence are independently reviewed.
