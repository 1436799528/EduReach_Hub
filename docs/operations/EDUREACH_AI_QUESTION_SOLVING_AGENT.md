# EduReach AI Question-Solving Agent and Student Answer Review

**Status:** Implemented in the working branch; migration is a local candidate and has not been applied to any database. No staging/production validation, deployment, publication, commit, or push was performed.

## Purpose and boundaries

The agent proposes worked answers for existing CBT bank questions. It is an editorial aid, not a question publisher, answer-key authority, or scoring engine. The existing CBT question bank, answer-verification state, append-only `question_verification_events` ledger, frozen `cbt_attempts.question_ids`, saved `cbt_answers`, and server-authoritative scoring remain the source of truth.

Every model result is persisted as an AI event (`actor_type = 'ai'`, no actor identity) with `needs_human_review: true`. The agent does not update the key, explanation, answer-verification fields, attempt answers, or scores. Review actions append administrator events. The reviewer operation is a service-only atomic RPC, capability-gated by `cbt.manage` at the API, and separately checks the stored staff role. It cannot overwrite a verified key. An imported question that has not completed the existing source/official-key verification process cannot be promoted through this AI review screen.

## Architecture and flow

- `src/server/aiQuestionSolver.ts` — server-only provider client, bounded JSON schema validation, available-option validation, detailed structured reasoning, ambiguity support, comparison to separately supplied verified answer and authoritative key, and always-unverified result semantics. It uses `resolveAiProviderConfig` from the existing question-import AI provider module; there is no second key/configuration system.
- `src/server/aiQuestionSolverRoutes.ts` — `cbt.manage` endpoints to list questions by exact bank/subject, inspect append-only proposal events, solve one question, and record human decisions. Requests are rate-limited by the `adminAiSolve` rule. The UI runs a batch sequentially (at most 100 per click) to avoid a burst of expensive model calls; server subject listing is bounded to 500 rows.
- `src/components/admin/AIQuestionSolverPanel.tsx`, `src/lib/aiQuestionSolverApi.ts`, and `pages/AdminCbtPage.tsx` — one-question, selected-question, and exact-subject batch controls; per-item progress; proposal, comparison and concern display; approve/correct/reject/hold/retry; and CSV export of unresolved, disputed, and held latest outcomes.
- `supabase/migrations/20261208194000_ai_question_solver_and_completed_review.sql` — additive event support for bank questions, owner-scoped completed review RPC, and a service-role-only human review RPC. This migration changes no live database unless an operator separately applies it.
- `pages/CbtResultsPage.tsx` and `src/lib/api.ts` — owner result review using the new secure RPC. It renders the frozen attempt paper, saved selection, server-sourced marks, and only a separately human-verified answer/explanation. The old browser-cached breakdown is deliberately not used to disclose configured-account answers. If the secure review RPC is unavailable, the saved scorecard remains visible but question review is explicitly unavailable.
- `server.ts` serves reviewed PDF crops only to the authenticated owner of a submitted V2 attempt whose frozen `question_ids` contain that question. Figures are rendered on demand from the private `past-questions` storage object and are not given a public URL.

The review RPC includes every ID in the frozen paper (including unanswered slots), left-joins persisted selections, orders by frozen-paper ordinality, and checks `auth.uid()` ownership and `status = 'submitted'`. It never reads or returns AI proposal answers to students. It withholds keys unless the current question has `answer_verification_status = 'verified'`, a human verifier, and a verification timestamp. An explanation is returned only from a still-current human-review approval event tied to the verified key; a legacy or unreviewed explanation is withheld. An unverified answer is labelled pending, not “wrong”.

## Answer review and historical results

Human answer review is allowed only when the question wording is separately human-verified. Answer verification never changes publication status; existing publication gates still decide whether students can receive the question. A new non-imported question may receive a verified key only if no submitted answer rows already reference it. An existing verified key may be approved for its matching proposal, but this operation cannot change it. A disagreement, submitted attempt, or attempted correction of a verified key is rejected with instructions to use the existing audited key-correction/regrade path. Imported material must first pass its existing source and official-key evidence gate.

Do not update `correct_option` directly to resolve a dispute. For a legitimate correction, use the existing CBT regrade preview and apply workflow. That process identifies affected submissions, previews score changes, derives outcomes from persisted selected answers, and records the audit trail. This agent introduces no regrade logic and does not mutate historical scores.

The student flow remains post-submission only. Existing live exam serving and scoring routes are untouched. Legacy/local guest result handling remains distinct; no V2 answer-key fallback from browser storage has been added.

## Visual questions

The solver recognizes common visual references. It may fetch up to three editor-recorded normalized regions from the private imported PDF and provide bounded image crops only to the configured server-side provider. If the source/crop is unavailable, or `AI_QUESTION_SOLVER_VISION_ENABLED=true` is not explicitly set, the route appends an `ai_unresolved` event and does not ask the model to guess from absent context. Vision remains disabled by default. Enable it only after separately confirming the selected provider/model supports the existing OpenAI-compatible `image_url` payload, data-URI image input and applicable data handling requirements. The student review figure is a separate owner-authorized on-demand crop endpoint.

## Provider configuration and controls

Reuse the existing server-only settings (`AI_PROVIDER`, provider API key, model, base URL, token cap and timeout). Never put provider credentials in `VITE_*` or return them to browser code. The example environment file documents the opt-in vision switch. Provider errors and malformed output do not change the question; the admin can retry. Structured outputs are bounded, parsed and validated before append. The agent asks for principle, derivation, formula/calculation/units, option reasoning, assumptions, practical cross-check, explanation and ambiguity flags. Ambiguity can be recorded without an answer guess.

The append-only ledger stores the model/provider and generated timestamp, proposal, explanation, structured reasoning, comparison values, ambiguity, question timestamp, and reviewer decision reference. Review decisions require a non-empty summary. Question edits after proposal generation invalidate approval of that stale proposal. Supabase service credentials remain server-only; the student RPC is authenticated and owner-scoped.

## Schema and migration notes

Apply `20261208194000_ai_question_solver_and_completed_review.sql` only after reviewing migration order and dependencies against the target environment. It assumes the local question-import evidence schema, `profiles`, CBT attempt columns including `question_ids`, and question-verification columns/constraints are present. It:

1. Allows one verification event to reference either a staged import item or a bank question (never both), with question-scoped idempotency/timeline indexes.
2. Adds a distinct AI-unresolved event type while retaining AI event structure and actor constraints.
3. Creates `get_cbt_result_review(uuid)`, authenticated-only and submitted-owner-only.
4. Creates `admin_review_ai_question_solution(...)`, executable only by `service_role`, with human role validation and no verified-key overwrite.

The ledger's append-only trigger is preserved. No table for duplicate answers, a shadow score, or alternate question bank has been added. There is no SQL function that changes historical attempts in this migration.

## Tests and verification

`tests/ai-question-solver.test.ts` covers, including a PGlite replay of the local migration and direct RPC calls:

- correct MCQ proposal, verified-answer/official-key conflicts and server-only credentials;
- calculation reasoning with formula/substitution/units and theory/free-response text;
- ambiguous/defective question output without an invented option;
- visual-reference behavior when vision is disabled;
- invalid option and incomplete structured response rejection;
- submitted-owner/frozen-paper review and key withholding;
- human-review guards for verified keys, imported questions and submitted attempts;
- configured result review avoiding browser-cached answer-key fallback and showing review states/figures.

The test is a local unit/security-contract suite: it does not prove live Supabase RLS, SQL execution, storage authorization, provider vision compatibility, real provider correctness, or end-to-end rendering. Run `npm run typecheck`, targeted ESLint, and `node --import tsx --test tests/ai-question-solver.test.ts` after edits. The migration has not been applied or validated against a database in this task.

## Limitations and operator checklist

- AI explanations can be incorrect, incomplete, or biased; only an authorized human review can make a question's answer verified.
- Vision support is opt-in and provider-dependent; inaccessible or unreviewed figures remain unresolved.
- The admin question list and proposal history are bounded (500 questions / 2,000 events per request); batch solving is bounded to 100 questions per run and rate-limited. Large banks may need more targeted pagination before broader operational use.
- The solver does not automatically resolve official-source disputes, key corrections, attempt regrades, or answer verification for imported papers.
- Review UI uses the currently verified answer with the persisted server scoring outcome. When an answer is corrected, operators must finish the existing regrade workflow before asserting a revised score.
- Before enabling in a deployment: review/apply prerequisite migrations in order; validate RPC signatures and permissions on a non-production database; verify private storage/crop behavior and provider data policy; run automated tests and browser tests; confirm admin reviewer capability; and test answer-pending, conflict, hold/retry, submitted-attempt regrade and cross-device result cases. Do not expose or enable model output during a live exam.
