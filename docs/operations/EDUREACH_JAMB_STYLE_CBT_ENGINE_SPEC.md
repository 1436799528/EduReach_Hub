# EduReach Hub CBT Engine — functional specification

**Status:** Audit/specification baseline; implementation changes not authorized by this document.  
**Date:** 2026-12-08  
**Product identity:** Independent EduReach Hub examination software. It is not an official JAMB product and must not use JAMB proprietary code, marks or protected UI assets.

## 1. Purpose and design principles

Define a reliable, accessible, configurable examination experience informed by publicly documented CBT workflows, while preserving EduReach Hub's existing implementation and visual identity.

1. The server is authoritative for identity, eligibility, protocol, paper, time, answer revision, submission and score.
2. The client presents the current frozen paper, captures candidate intent, makes persistence state visible, and never invents a fallback paper or score.
3. A disconnected or replaced device must not silently overwrite newer server work. Recovery is explicit and reviewable.
4. Examination-specific rules belong to governed configuration, not UI constants or request parameters trusted without server validation.
5. Review/mark state is distinct from an answer. Unanswered questions remain unanswered unless the candidate chooses an option.
6. Security and accessibility are acceptance requirements, not post-launch polish.
7. Candidate-facing screens use EduReach Hub's established components and colors (`#174A3A` primary, `#B14933` accent). Do not reproduce JAMB branding or protected visual assets.

## 2. Candidate lifecycle

### 2.1 Identification and eligibility

- Require a valid authenticated candidate session for registered examination attempts. Resolve candidate display details from the authenticated account/profile; do not trust a client-supplied candidate ID.
- Show only the minimum necessary identity on the hall screen (for example, name and a masked/non-sensitive identifier where product policy requires it). Do not expose email, phone, or internal database IDs by default.
- The API confirms account status, exam access, attempt ownership, question-bank visibility and protocol before returning an attempt or paper.
- An attempt ID is not a bearer credential. Every read/write checks the authenticated owner and the attempt's stored protocol.
- A guest/public practice mode, if retained, must be a distinct explicitly scoped product path with no restricted-bank access or cross-account recovery.

### 2.2 Instructions and subject selection

- Before a timed attempt starts, show an instructions/confirmation screen with: exam/mode, selected subjects, question total, duration, answer/save behavior, navigation, calculator rules, review/mark semantics, submission/expiry behavior, and whether the practice is scored.
- Provide an accessible subject-selection step backed by the selected bank's availability and server-sourced rules. Show selected subjects, allocations and totals, with a clear edit and confirm action.
- Enforce the exam's configured compulsory and allowed subject combination on the server at start. For JAMB UTME, the current EduReach implementation requires Use of English and limits the combination to four; this is existing product policy and must be verified against the applicable manual/config before release, not treated as universal for other bodies.
- Confirmation must be a distinct action from starting the timer. Display the exact paper and the server-confirmed start/deadline once created.

### 2.3 Start, resume and protocol identity

- A start request supplies only allowed candidate choices (exam, selected subjects, practice/mock mode and bounded practice size). The server derives authoritative paper rules, start time, duration and expiry.
- The start transaction chooses and freezes question IDs, subject allocation, mode, timer, protocol and attempt owner atomically. A retry with the same valid configuration resumes the same eligible in-progress attempt rather than creating duplicate attempts.
- The response carries a stored protocol discriminator. Every subsequent operation uses only that protocol. Unknown, missing, unsupported or mismatched protocol is a visible fail-closed error; never fall back between legacy and V2.
- A resume must confirm the attempt is still active and the frozen paper remains deliverable. It must not re-plan or extend the deadline.

### 2.4 Examination workspace

The hall presents:

- Candidate identity (minimal), exam/mode, selected subject tabs, server-derived timer and clear network/save status.
- One current question at a time, numbered question navigation, previous/next, answer options, review marker, answered/unanswered state, and a submission control.
- Subject tabs that preserve each question's position and answer when switching. In a multi-subject paper, the palette and progress labels identify the question's subject.
- A question palette with distinct non-colour indicators for current, answered, unanswered, marked-for-review, and answered-plus-marked. It remains keyboard and screen-reader operable.
- A calculator only when the active exam configuration permits it. Calculator availability and allowed operations must be explicit in instructions; client-side calculator presence must not imply permission.
- A persistence indicator with meaningful states such as saved, saving, pending/offline, conflict/review required, and unavailable. Do not say “saved” until the server acknowledges the write.
- Responsive layouts for supported desktop, laptop and tablet widths, with a separately tested mobile fallback if mobile attempts are permitted. Preserve readable question text, accessible option targets, visible focus, sticky timer/header behavior and palette access.

### 2.5 Question content and media

- Render validated plain/rich content with safe formatting, mathematical notation where supported, passage blocks and referenced figures/images with captions/alternative text.
- Passage groups must preserve shared passage context while candidates navigate their dependent questions. The paper snapshot identifies group membership and order.
- Image delivery must be authorized with the paper, use immutable/source-reviewed assets, constrain dimensions without destructive cropping, and keep meaningful labels legible at target viewports. Missing/unsafe assets fail visibly and must not alter answer state.
- Each question has a supported response schema. Current four-option objective questions are the default for the existing simulator; other item types require separate model, renderer, scorer and accessibility approval.

### 2.6 Navigation, answers and review

- Answer selection is single-choice for the current objective type. A candidate may change or clear an answer while the attempt is active; the latest server-accepted revision is the scored answer.
- Moving between questions or subjects does not submit an answer implicitly. Navigation state may be locally cached, but the server paper order is authoritative.
- Mark-for-review is separate from the answer and may persist locally or server-side under a declared product rule. If only local, disclose that it may not follow a device change; never use mark state in scoring.
- Conflicting local/server answers are shown with their revision/context and require an explicit candidate choice. No stale whole-paper snapshot may silently replace newer server answers.

### 2.7 Timer, expiry and submission

- Display remaining time computed from the immutable server expiry and server-time offset. Browser clock, visibility throttling, refresh, device sleep or client inputs cannot extend or shorten the authoritative deadline.
- At expiry, stop accepting new answer writes according to the configured deadline/grace policy. Server-side expiry and any submission grace are explicitly configured per exam type. The server—not the UI—decides whether a request is on time.
- Manual submission presents a confirmation step showing unanswered and marked counts. Candidate may cancel the request before final confirmation. An explicit second confirmation is required where configured.
- Finalization is atomic and idempotent: same operation identity/payload replays the stored result; a different or stale request returns conflict/closed/expired without duplicate scoring or result rows.
- Finalization scores the stored frozen paper and accepted server answer state. Client-provided answers, score, correct count, key or explanation never determine the result.
- If the network fails with an unknown submission outcome, show “checking/uncertain” and retry with the same operation identity. Do not create a new attempt, erase recovery data or claim success until the server confirms.
- Expiry auto-finalization follows the same server boundary and idempotency guarantees. Clearly distinguish a stored/graded expiry result from a failed or unconfirmed submission.

### 2.8 Results

- Show server-returned score and totals, exam/mode, subjects and per-subject breakdown only after confirmed submission.
- Respect question-bank classification and configured result-release policy: no restricted score, answer key, explanation or correctness detail may be disclosed before its authorized release time.
- History is owner-scoped. A candidate can resume only active attempts and review only authorized results. Deleted practice/history behavior remains separate from immutable submitted mock/exam records where policy requires retention.

## 3. Keyboard and assistive-technology controls

Shortcuts are a convenience, never the only way to operate the exam. Show a compact help panel and accessible button alternatives. Use `event.key` consistently; ignore shortcuts when a modal is open, modifier keys are held, focus is in an editable control, or the target is content-editable. Do not steal browser/screen-reader commands. Prevent default only for a shortcut the exam actually handles.

| Key | Intended action | Guard/behavior |
|---|---|---|
| `A`, `B`, `C`, `D` | Select the corresponding option | Only when that option exists and focus is not in text entry or a control that owns the key. Announce selection and save state. |
| `N` | Next question | No wrap by default; boundary is a no-op with an announced state. |
| `P` | Previous question | No wrap by default. |
| `ArrowRight` / `ArrowLeft` | Next / previous question | Respect focused subject tabs and radio-group semantics; do not hijack arrows inside controls. |
| `ArrowUp` / `ArrowDown` | Move through answer choices or scroll passage/content as context requires | Native control behavior takes priority. Never globally suppress scrolling. |
| `S` | Open submission request/confirmation | Does not submit immediately; respect unanswered warning and server-save checks. |
| `R` | Cancel/return from an open submission request where cancellation is still allowed | Does not undo a completed server submission; no action outside an appropriate confirmation state. |
| `Y` | Confirm the currently focused submission dialog | Only within that dialog, with explicit confirmation label and no pending/conflicted answer state. |
| `Escape` | Close a cancellable modal or calculator | Must not imply exam cancellation or submission. |

The exact `R/S/Y` mnemonic mapping must be checked against the cited public manuals and agreed with usability/accessibility testing. Controls should be configurable/announced where a screen reader or browser convention conflicts. Do not bind shortcuts to characters typed into inputs, textareas, select elements, `[contenteditable]`, or assistive-technology widgets.

## 4. Configurable examination rules

Rule sources are governed server-side records keyed by exam body, exam type, mode, and version/effective date. Client configuration is for display only. Configuration changes after attempt creation do not change that attempt.

| Rule | Required configuration and validation |
|---|---|
| Subject combination | Allowed/compulsory subjects, min/max number, aliases/canonical IDs, per-subject quotas and whether combinations vary by programme. |
| Question count | Practice min/max; fixed mock/exam total; subject quotas; sufficient eligible bank capacity; no silent partial paper. |
| Duration | Default and permitted range, timer start event, expiry rule, submission grace, pause/resume policy (default no pause unless explicitly approved). |
| Randomization | Question order and option order policy, deterministic frozen seed/order per attempt, constraints for passage/group questions and item exposure. |
| Content delivery | Item type, passage/group IDs, image/diagram references, source/verification state, alt text and permitted media formats. |
| Calculator | Allowed/forbidden, calculator class/functions, availability by subject/section and whether physical devices are allowed. |
| Answer changes | Whether candidates can clear/change, accepted operation protocol, revision/locking behavior and cutoff time. |
| Review | Mark-for-review support, persistence scope, whether review state is per device or server-synced. |
| Unanswered | Whether unanswered is allowed, warnings at submit, scoring treatment (normally no credit), and no automatic answer selection. |
| Submission | Manual confirmation steps, minimum state prerequisites, duplicate handling, result release policy and post-submit immutability. |
| Automatic expiry | Server deadline, grace, auto-finalize policy, missing-network behavior, late-request response and audit event. |
| Security/eligibility | Allowed bank visibility, question publication/review/evidence thresholds, candidate access and role/ownership boundaries. |

Current JAMB-like practice constants in the client (including the documented-in-code 180 questions/120 minutes and English/other-subject quota assumptions) are not sufficient as a universal source. Load authoritative values from the selected exam's approved server configuration and validate them against the applicable public manuals before use.

## 5. Server/API contract

### Start and read

- Authenticate and authorize candidate; validate configuration against governed server rules and current eligible bank inventory.
- Create/resume an attempt transactionally and atomically freeze protocol, start/deadline, duration, question IDs/order, subject plan and mode.
- Return only authorized, published, approved and separately answer-verified questions, including permitted passage/media fields.
- Every paper/state/result read is owner-scoped and protocol-specific; unknown protocol fails closed.

### Answer operation

- Request includes attempt ID, question ID, selected option or explicit clear, expected server revision, operation UUID and V2 writing-session lease/generation where V2 is active.
- The database verifies the authenticated owner, active protocol/status/deadline/lease, question membership and response bounds. One operation key is bound to exactly one normalized payload.
- The attempt row/revision is serialized for conflicting writes; same-key/same-payload retries replay, same-key/different-payload rejects, stale revision conflicts and does not overwrite accepted newer work.
- No score, answer key, correct flag or explanation is returned by restricted/unreleased operations.

### Finalize

- Finalize uses the stored answer state and frozen paper only. It verifies owner, protocol, active writing session/lease, deadline/grace, expected revision, unanswered policy and operation identity.
- Scoring and state transition commit atomically. Repeated identical finalize returns the stored result; stale/different finalize conflicts; only one final result exists.
- The transition makes subsequent answer writes impossible and yields a durable, owner-scoped result.

### Protocol isolation

- The existing V1/legacy behavior is not assumed safe merely because the V2 code exists. Gate rollout explicitly; route each attempt by its stored protocol, never by a fresh environment flag alone.
- A V2 attempt must not use legacy draft/submit/abandon/delete/paper functions unless a reviewed protocol adapter expressly allows a read-only compatibility operation.
- Migration owner, `SECURITY DEFINER` search path, grants, RLS and effective PostgREST roles must be checked against the approved target-specific design before enablement.

## 6. Reliability and operational acceptance

- Browser journal writes are scoped to account and attempt, preserve operation identity, and retain unresolved work until server acknowledgement or explicit candidate review.
- Device takeover revokes the prior writing lease; prior-device pending work is not automatically trusted. Recovery packages are bounded, validated against account/attempt/frozen paper, and import only after fresh server-state review.
- Refresh/reopen fetches authoritative paper/state and preserves the original deadline. No unverified local paper fallback is allowed.
- Browser storage loss/quota/private-mode failures produce clear warnings and must not falsely signal durable save. Recovery export/import remains available where supported.
- Measure per-operation and full lifecycle p50/p95/p99, throughput, HTTP/error rate, exact answer persistence, duplicate replay, and DB connections/pool waits/CPU/query latency.
- Load cohorts of 100, 500 and 1,000 simulated candidates must run only against explicitly approved disposable staging after single-user security/browser acceptance. Never load-test production. Existing `docs/operations/CBT_V2_LOAD_TEST_PLAN.md` is a plan, not performance evidence.

## 7. Acceptance tests

At minimum, an approved implementation must test:

- Complete start → instructions/confirmation → frozen paper → save → review → submit → server result and history.
- Rule configuration and invalid subject/count/duration/quota failures; compulsory English enforcement only where configured.
- Question/subject navigation, keyboard controls and focus/text-entry non-interference.
- Answer choose/change/clear, local/server acknowledgement states, offline/reconnect, stale conflict and idempotent retry.
- Passage group, image/figure fidelity, missing asset, alt text and all supported item types.
- Server clock skew, refresh/sleep, expiry boundary, grace, auto-finalization and network failure at finalization.
- Confirmation cancel/confirm, unanswered warnings, duplicate submission and exact server-side scoring.
- Browser refresh, same-account tab coordination, another-device takeover, recovery export/import/rebase, wrong account/paper, IndexedDB failure/quota and account switching.
- Cross-student IDs, wrong protocol, restricted/unpublished/unverified questions, unauthorized function/table access, replay payload mutation and disabled/stale lease.
- Responsive browser coverage at declared desktop, tablet and mobile viewport sizes, keyboard-only navigation and representative screen-reader checks.
- Staged 100/500/1,000 concurrent cohorts with results and DB utilization evidence; no extrapolation from unit tests.

## 8. Reference and validation note

The supplied public reference set is:

- JAMB 2026 Training Manual: <https://jamb.gov.ng/PDFs/2026/2026%20TRAINING%20MANUAL%20%20final.pdf>
- JAMB 2024 Examination Manual: <https://www.jamb.gov.ng/PDFs/2024/2024_EXAMINATION_MANUAL%28updated%29.pdf>
- JAMB CBT Centre Requirements: <https://www.jamb.gov.ng/PDFs/cbt_requirements.pdf>

The documents were not retrievable from this workspace during the current audit. Therefore no manual-specific claim or exact shortcut mapping is represented here as independently verified. Before implementation sign-off, an operator must review the accessible public documents, record page/section references for each adopted workflow/control, resolve any differences by manual version, and verify applicable legal/policy guidance. This is a functional reference only; EduReach Hub must remain independently implemented and clearly unaffiliated.
