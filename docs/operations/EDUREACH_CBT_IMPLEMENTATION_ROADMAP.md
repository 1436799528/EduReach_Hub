# EduReach Hub CBT engine — implementation roadmap

**Date:** 2026-12-08  
**Branch:** `arena/8b21224e-edureach-hub`  
**Status:** Planning only; this document applies no hosted changes and grants no deployment authority.

## Guiding decision

Build on `ExamSetupPage`, `CbtSessionPage`, current configured legacy flows, and the opt-in V2 lifecycle. Do not replace the engine wholesale. First resolve protocol/target readiness and write a versioned examination-rules contract; then close the specified UI/content/accessibility gaps; then prove reliability and capacity in disposable staging. Keep V2 opt-in until its target-specific gates pass.

## Phase 0 — complete references, ownership and acceptance baseline

**Purpose:** turn the specification into an approved, auditable requirements baseline before implementation.

### Interface and product
- Review the supplied public 2026 Training Manual, 2024 Examination Manual and CBT Centre Requirements. Record source version, page/section, applicable workflow/control and any differences; do not copy branding/assets or assert official affiliation.
- Product/design/accessibility owners approve the candidate lifecycle, exact shortcut mapping, instruction copy, identity fields, mobile policy and exam-type boundaries.
- Validate current JAMB-format assumptions (including question count, duration and subject quotas) against the correct source and obtain an authoritative configuration owner.

### Backend/database/security
- Complete target-specific migration/ledger/object/owner/grant/RLS reconciliation from the existing Phase 2.3 prerequisite. Confirm exact migration order and duplicate prefixes independently before any hosted write.
- Define versioned `exam_rules` configuration: effective version, mode, subject combination/quotas, total questions, duration, expiry/grace, randomization, calculator policy, item/media types, answer changes, result release and history retention. Freeze rules version and derived values into each attempt.
- Decide supported legacy V1 active-attempt policy and sunset boundary. A legacy attempt must remain on its stored protocol; no silent conversion or V2 fallback.

### Performance and tests
- Define expected SLOs and stop conditions before any load run: per-operation and lifecycle p50/p95/p99, throughput, request/error rates, persistence/replay correctness, DB connection/pool metrics, CPU and query latency.
- Identify approved disposable environment, synthetic identities/bank, operator, test window, telemetry and synthetic-data cleanup authority. No production load.

**Exit gate:** approved requirements traceability, accessible manual review, rules schema/design, target migration reconciliation plan, SLO/stop criteria and disposable-environment authorization. **No-go** if any is missing.

## Phase 1 — database and backend contract, least privilege first

**Scope:** no UI rollout until the server contract is coherent.

- Rehearse the reviewed migration sequence in isolated local PostgreSQL/PGlite and a separately authorized disposable staging target. Never replay blindly against populated staging/production.
- Implement/version the rules source and attempt snapshot using additive, reviewed schema changes. Preserve current server-authoritative planning and frozen-paper IDs/order.
- Preserve and validate verified-only publication/serving, source/key evidence, quarantine behavior, bank visibility and result-release embargoes. No bypass for sample content.
- Route by the persisted protocol. Verify start/resume, paper read, state, answer, lease/takeover, recovery and finalize function signatures, owners, fixed search paths, grants, RLS and expected PostgREST role claims.
- Ensure answer operations are owner/question/attempt scoped, payload-bound idempotent and revision-checked; stale writes conflict; finalization is atomic and duplicate replay returns the stored result.
- Add passage/group/media references to a governed question/paper schema. Images must be immutable/reviewed and authorized with paper access; include alt text/source metadata and safe rendition constraints. Define scorer behavior per supported response type before adding renderers.
- Add calculator permission and policy to the rule snapshot; default disabled until a rule explicitly enables it. Define any offline/review-state persistence requirement.

**Acceptance tests:** positive and negative integration tests for roles, owners, protocols, publication status, answer evidence, attempt deadline, exact replay, mutated operation-key payload, stale revisions, duplicate finalize, locked/frozen paper and result embargo.

**Exit gate:** independent security review of target object diff, grants/RLS/JWT identity, rules snapshot and all server-side acceptance tests; no unknown protocol path.

## Phase 2 — interface and accessibility, scoped to CBT routes

**Reuse:** existing setup wizard, exam hall, palette, save/recovery status and design system. Do not redesign unrelated pages.

- Add a pre-start instructions and subject-confirmation gate. Clearly show the selected rules snapshot (subjects, counts, time, calculator, save behavior, review state, expiry/submission behavior). Starting must be an explicit separate confirmation.
- Add exact keyboard behavior from the approved manual/spec: A/B/C/D selection, N/P navigation, context-safe arrows, S opens submit confirmation, R cancels only a cancellable request, Y confirms only in the active dialog. Add visible shortcut help and button alternatives.
- Harden keyboard handling: ignore editable/contenteditable controls, modifier combinations, dialogs unless explicitly handled, native option/radio operations and assistive-technology/browser commands. Maintain focus, prevent default only for handled shortcuts, announce answer/save/selection changes.
- Render server-authorized passages, question-group context, diagrams/images and alternative text; do not crop or scale away source labels. Missing assets get an accessible error and never mutate answer state.
- Gate calculator from the frozen rules; label permitted operations. Preserve responsive layout and existing EduReach Hub primary/accent colors.
- Decide mark-for-review durability. Either sync it safely through the server contract or plainly disclose local-only/device-specific behavior. Never mix mark state with scoring.
- Make pending/saved/conflict/expired/submitted state distinguishable by text/icon/semantics, not color alone. Keep recovery export/import explicit and preserve unresolved source records.

**Acceptance tests:** unit/component tests for shortcuts and editable focus, dialog state, live announcements, answer state, subject switching, passage/image rendering, calculator policy, unanswered warning and submit dialog. E2E at desktop/tablet/mobile sizes; keyboard-only and screen-reader review.

**Exit gate:** no blocker a11y defects; responsive CBT-route acceptance; correct behavior under both stored protocols; no change to unrelated application pages.

## Phase 3 — browser/device reliability and recovery

- Run real-browser start/resume/refresh, server deadline clock skew/sleep, offline/reconnect, save uncertainty, stale conflict and duplicate retry scenarios.
- Exercise same-browser multi-tab coordination and different-device takeover/revocation with two isolated test identities/devices.
- Transfer a recovery package between independent browsers/devices; verify wrong account, attempt, paper, corrupt/oversize input, replay, changed-base rebase, already recovered, expired attempt, IndexedDB unavailable/quota and interrupted export/import.
- Confirm no unresolved journal row is dropped on account switch, logout, refresh, takeover or server error. Verify confirmed submission clears/retires local state only after server confirmation.
- Verify duplicate/unknown submission outcome recovery and that finalization never scores a stale client snapshot.

**Exit gate:** repeatable browser evidence, exact persisted revision/results and no lost/duplicated answers in the authorized test matrix; recovery UX accepted by product/accessibility owners.

## Phase 4 — staged load and database utilization validation

**Preparation:** only after Phases 0–3 and staging gates pass. Use approved disposable staging and unique synthetic users, never production or real candidates. Follow `docs/operations/CBT_V2_LOAD_TEST_PLAN.md` and independently verify target identity before starting.

Run separate cohorts of 100, 500 and 1,000 concurrent simulated candidates. Do not run cohorts concurrently; use independent/resettable synthetic datasets. Test the complete lifecycle: start/resume, paper/state, answer, duplicate operation replay, answer persistence read-back, finalization, duplicate-finalize replay and end-state integrity.

For each cohort report:
- p50/p95/p99 for start, state, answer, finalize and complete lifecycle.
- Request and completed-candidate throughput.
- HTTP/status failure rate, timeouts, rate limits and incomplete lifecycle count.
- Exact accepted/replayed/conflicted operation counts, saved answer count, duplicate attempt/result count, scoring consistency.
- Peak/average database connections, pool wait, CPU, query latency and storage/lock signals from approved telemetry.
- Test environment, app commit, migration snapshot, test-driver version, run timestamps, cohort size, deviations, stop events and cleanup reference.

Stop immediately on wrong/uncertain target, non-synthetic identity/data, unexpected protocol/auth behavior, integrity mismatch, threshold breach or DB resource limit proximity. Preserve evidence and follow the separately approved cleanup plan. Do not infer 500/1,000-user outcomes from a smaller run.

**Exit gate:** each cohort independently meets approved SLO/stop criteria and has reconciled server/database integrity evidence. Missing telemetry or unverified synthetic-only assumptions means not passed.

## Phase 5 — controlled rollout and legacy coexistence

- Enable only on the approved environment with explicit rollout authorization and feature flag, after the deployed migration/schema/role fingerprint matches the reviewed target.
- Start with staff/synthetic candidates and limited canary cohort; monitor protocol errors, answer queue, conflict/replay rates, deadline/finalize outcomes, DB pool and support reports.
- Confirm rollback means safe application/configuration gating or forward repair, not destructive deletion of attempts or frozen question data. Preserve in-progress attempts on their stored protocol.
- Expand only after the observation window and acceptance thresholds pass. Maintain V1 support only for declared legacy active attempts, with a documented retirement date and no mixed writes.
- Do not publish question content as part of a software rollout. Question verification and import approval remain separate controlled workflows.

## Workstream separation and dependencies

| Workstream | Main deliverables | Dependencies | Release gate |
|---|---|---|---|
| Interface | Instructions/confirmation, complete shortcuts, accessible responses, passage/image display, calculator gating, review state, responsive layouts | Phase 0 approved UX; Phase 1 API/paper schema | UI/E2E/a11y acceptance across supported viewports |
| Backend | Frozen rules snapshot, protocol-specific start/read/write/finalize, media authorization, operation/idempotency contract, recovery boundary | Phase 0 rules and target reconciliation | Owner/protocol/deadline/replay/concurrency integration tests |
| Database | Versioned rules and attempt snapshot, passage/media references as required, eligible serving, audit/review evidence, indexes/constraints | Independently reviewed migration sequence | Isolated rehearsal, schema/role diff and target approval |
| Security | Least privilege, fixed `search_path`, owner/RLS/JWT checks, no protocol fallback, question proof/embargo, threat-model review | Backend/database object inventory | Independent negative testing; explicit target sign-off |
| Performance | k6 100/500/1,000 lifecycle, SLOs, DB connection/query telemetry, integrity reconciliation | Single-user/browser/security gates; disposable staging | Per-cohort measured report; no production tests |
| Operations | backup/recovery, rollout/feature flag, V1 coexistence, monitoring/support/cleanup | All prior gates | Named operator approvals and tested forward recovery |

## Current blockers (known)

- The three official PDF references could not be retrieved in the audit environment; exact JAMB workflow/control mapping remains unverified.
- Existing Phase 2 reports mark V2 staging readiness as NO-GO based on prior read-only observations of migration provenance, gateways/roles and auth configuration. Reconcile afresh before any authorized staging change; this roadmap does not perform that inspection or authorize writes.
- No real browser cross-device recovery run or 100/500/1,000-candidate load result exists. The prepared k6 script is a test plan/driver, not measured evidence.
- The current student payload does not carry passage/image content; calculator permissions and review-marker sync are incomplete.
- Existing local uncommitted work is extensive. Any future implementation must preserve it, remain on the current branch and avoid staging/production changes without separate explicit approval.

## Stop/go rule

**Current disposition: NO-GO for staging/production enablement and load tests.** Documentation and local code inspection do not satisfy target reconciliation, manual review, authorization or performance gates. This roadmap proposes no production/staging migration, question publication, deployment, commit, push or merge.
