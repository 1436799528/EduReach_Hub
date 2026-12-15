# EduReach CBT Phase 3.2 — Browser Validation and Examination Fidelity

**Date:** 2026-12-08  
**Branch:** `arena/8b21224e-edureach-hub`  
**Prior phase:** `EDUREACH_CBT_PHASE_3_1_IMPLEMENTATION_REPORT.md`  
**Outcome:** Real Chromium browser validation of the candidate-facing application completed with isolated synthetic test data. Browser/server/database integration against a real local Supabase/Postgres stack was not available; this is not staging or production readiness evidence.

## Browser and test environment

- The repository already uses **Playwright 1.63.0** (`@playwright/test`), with `playwright.config.ts`, desktop Chromium, Pixel 7 emulation, and CI setup in `.github/workflows/production-checks.yml`. CI installs Chromium and WebKit with `npx playwright install --with-deps chromium webkit`. Puppeteer packages exist only transitively; no Puppeteer-based test suite was found.
- The expected Playwright browser cache and system browser binaries were absent. The least disruptive local option was to install **`@sparticuz/chromium@153.0.0` into `/tmp/edureach-cbt-browser` only** (no `package.json` or lockfile change for browser installation). It supplied Chromium **153.0.8010.0**, matching Playwright's expected Chromium 153 revision. Its bundled Amazon Linux shared libraries were unpacked to `/tmp/al2023/lib`; tests used `PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH=/tmp/chromium` and `LD_LIBRARY_PATH=/tmp/al2023/lib`.
- The actual built EduReach React application was loaded in real headless Chromium. The end-to-end walkthrough used a synthetic authenticated candidate and intercepted CBT/Supabase HTTP endpoints with deterministic local fixtures. **No production accounts, production data, published questions, or hosted database were used.** There was no local Supabase CLI, Docker/Podman, Postgres service, or corresponding environment configuration available, so the app's real database/API integration was not exercised by the browser walkthrough.
- A first combined browser run used a configured e2e bundle while older mock tests seeded the unconfigured Supabase storage key. That mismatch caused **46 of 52 cases** (the timer and V2 mock cases) to fail before their CBT screens loaded. The mobile walkthrough also exposed a test-only assumption that the calculator label text is visible at mobile widths; the accessible disabled-button/title assertion replaced it and the walkthrough then passed on both projects. The desktop walkthrough and four JAMB subject tests passed in the first run. The existing V2/timer suites were rerun against the unconfigured build matching their fixtures; the initial mismatched run is not counted as a product pass.

## Candidate walkthrough

`tests/e2e/cbt-phase-3-2-walkthrough.spec.ts` exercises the real setup, hall, and results pages. It ran successfully in both configured-browser projects:

- Desktop Chromium: **1 passed**.
- Mobile Chromium (Pixel 7 emulation): **1 passed**.

Walkthrough coverage included:

1. A synthetic authenticated session (`candidate@phase32.example.test`); no real login service was contacted.
2. WAEC practice setup, available bank resolution, selection of five subjects, and start request verification.
3. Setup's practice disclaimer and bank calculator-permission text.
4. Examination screen, server-supplied timer, subject tabs, A–D answer selection, previous/next controls, and direct question navigation.
5. Review marker creation, removal, re-creation, and persistence after refresh.
6. Answer persistence and restoration after refresh; the frozen paper returned to the saved question context and the previously saved answer remained selected.
7. Question navigator, switching subjects, shared passage rendering, and repeated passage use by two questions.
8. Submission confirmation, final submission request, and rendered result summary (**8 of 9 correct; 89/100**).

There is **no separate pre-exam instruction screen** in the current flow. The setup page shows a practice disclaimer and the exam page provides shortcut instructions. The walkthrough verified those available instructions; it did not treat the missing interstitial as present.

### Controlled question content

The fixture supplied nine non-published questions through the candidate paper payload:

- ordinary MCQ and a long prompt;
- synthetic mathematics graph;
- synthetic physics force diagram;
- synthetic chemistry apparatus illustration;
- synthetic biology cell diagram;
- a biology figure URL intentionally returning 404;
- two questions sharing the same controlled reading passage.

The student UI displayed the long content, passage, figure alt text/captions and all question options. The missing asset rendered the fallback message instead of a broken-image placeholder. A 640×360 synthetic graph retained its 16:9 rendered ratio at all four target viewport sizes, with its right edge inside the viewport. This tests the rendering contract using controlled artwork, not examination questions or editorially verified figures.

## Viewport results and screenshots

The walk-through executed overflow checks at **1440×900**, **1366×768**, **768×1024**, and **390×844**. The timer, question text and controls were present; no accidental document-level horizontal overflow was detected (the measured `scrollWidth` was no more than `innerWidth + 1`). The graph's natural and rendered dimensions retained its aspect ratio and fit within the viewport. Subject navigation, answer choices, passage, figure fallback and submit controls remained operable during the walkthrough. The mobile screenshot shows the disabled calculator state and fallback figure; answer choices below the fixed action bar remained reachable by scrolling and were exercised by the test.

Screenshots are local Playwright artifacts in ignored `test-results/` (not checked in):

- [Setup](../../test-results/cbt-phase-3-2-setup.png)
- [Desktop hall — missing-figure fallback, 1440×900](../../test-results/cbt-phase-3-2-desktop-1440x900.png)
- [Laptop hall — missing-figure fallback, 1366×768](../../test-results/cbt-phase-3-2-laptop-1366x768.png)
- [Tablet hall — missing-figure fallback, 768×1024](../../test-results/cbt-phase-3-2-tablet-768x1024.png)
- [Mobile hall — missing-figure fallback, 390×844](../../test-results/cbt-phase-3-2-mobile-390x844.png)
- [Figure rendering at desktop](../../test-results/cbt-phase-3-2-figure-desktop-1440x900.png)
- [Figure rendering at laptop](../../test-results/cbt-phase-3-2-figure-laptop-1366x768.png)
- [Figure rendering at tablet](../../test-results/cbt-phase-3-2-figure-tablet-768x1024.png)
- [Figure rendering at mobile](../../test-results/cbt-phase-3-2-figure-mobile-390x844.png)

## Reliability findings

- Existing real-browser CBT timer and V2 page-writer suites passed on desktop and mobile: **46/46 total** (23 per project). This includes countdown ticks and expiry behavior, device-clock skew, refresh/background timing, V2 answer persistence, lost/uncertain network responses, bounded retries, duplicate operation replay, IndexedDB recovery, takeover/revision conflicts, leased review marks, submission finalization, and session isolation between tabs.
- Focused server/lifecycle tests passed, including deadline rejection, idempotent operation/review handling, submission scoring from accepted server state, and a cross-student denial assertion. These are test-harness results, not a browser request against a live local database.
- The walkthrough's timer/deadline and write/submit endpoints were synthetic fixture responses. Thus **server-authoritative deadline enforcement, expired attempt rejection by the deployed route, real API authorization/no question leakage, and server-side idempotency were not re-proven end-to-end in a real backend/browser session**. Cross-candidate access remains covered only by existing automated server/lifecycle tests in this run.
- V2 remains opt-in. The real-page V2 browser suite used simulated API responses; no hosted V2 setting was enabled.

## Defects corrected

1. **Saved local CBT score rendered as 0/0.** The submit response cache contained top-level legacy score fields, while the results page reads the normalized `attempt` summary. The local cache now retains the original response fields and also stores `attempt.id`, `score`, `correct_answers`, and `total_questions`. The browser walkthrough caught and verified the fix by asserting the resulting 8/9 and 89/100 display.
2. **V2 review-marker browser assertion was ambiguous.** Once a question was marked, both the toggle and the question navigator matched the same accessible name. The test now uses an exact accessible-name match; product UI behavior was not changed.

No other product redesign or unrelated UI change was made in this phase.

## Regression and build results

Fresh results from this phase:

- Browser walkthrough — **2/2 passed** (desktop and mobile projects), including all four explicitly sized viewports in each run.
- CBT V2 writer + countdown suites — **46/46 passed** across desktop Chromium and Pixel 7 emulation.
- Browser axe/accessibility suite — **34 passed, 2 skipped** across desktop and mobile. The skipped test requires a CBT fixture page not installed by that accessibility suite.
- JAMB subject selection browser tests — **4 passed** across desktop and mobile in the configured fixture run.
- Focused CBT contract/V2 lifecycle/recovery/accessibility Node tests — **25/25 passed**: `node --import tsx --test tests/cbt-phase-3-1.test.ts tests/cbt-v2-lifecycle-integration.test.ts tests/cbt-cross-device-recovery.test.ts tests/a11y.test.ts`.
- Full Node test suite — **1,584 passed, 0 failed**: `npm test`.
- `npm run typecheck` — passed (freshly rerun after the browser-test updates).
- `npm run build` — passed. The local fallback build warned that `VITE_SUPABASE_URL` and `VITE_SUPABASE_PUBLISHABLE_KEY` are unset, reported the existing CSS minifier warning and five high-entropy string review warnings; the secret scan passed. Visitor submissions will not persist in this unconfigured fallback build.
- `git diff --check` — passed.

No Firefox, headed-browser, WebKit, actual-device, or networked local-database tests were run.

## Remaining blockers and recommendation

- Provide a disposable local Supabase/Postgres-backed test environment (or approved isolated local service harness) to exercise the real start/paper/answer/submit/result API routes and authorization from Chromium, including cross-candidate question isolation and deadline/idempotency enforcement. Do not substitute a hosted or production environment.
- Decide whether an explicit pre-exam instruction/confirmation screen is required; the current setup disclaimer and in-session guidance are not a separate instruction screen.
- Keep V2 opt-in and do not apply candidate migrations or publish fixture content until separate schema, security, and operational readiness gates pass.
- Browser layouts and content rendered successfully in the tested Chromium configurations, but the API fixture boundary prevents declaring the complete server-backed candidate workflow verified.

**Readiness recommendation:** Phase 3.2 materially improves browser confidence and validates the real student interface, responsive layout, rendering, refresh recovery, submission UI and result display. It is **not a staging- or production-readiness sign-off**. Proceed to a separately authorized local server/database integration validation before making any staging recommendation. No hosted database writes, migration, configuration change, question publication, or deployment occurred. No commit, push, or merge was made.
