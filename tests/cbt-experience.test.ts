import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

// CBT-3/CBT-4/CBT-5: source-level contracts for the student experience that a
// unit test cannot render — the dedicated shell, the configured setup, the
// legacy redirect, the save-on-reconnect path and the delete confirmation.
//
// These assertions are deliberately about *behaviour expressed in code* (which
// route renders which page, which call persists an answer, which confirmations
// exist), not about markup or styling, so they do not break on a redesign that
// keeps the guarantees.

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const read = (path: string): string => readFileSync(join(root, path), 'utf8');

test('the examination hall is a dedicated route, not a page inside the site shell', () => {
  const routes = read('src/app/routes.tsx');
  assert.match(routes, /\/cbt\/session\//, 'the shell has its own route');
  assert.match(routes, /CbtSessionPage/, 'and its own component');

  const shell = read('pages/CbtSessionPage.tsx');
  assert.ok(!/HubLayout/.test(shell), 'the hall must not render the site header or navigation');
  assert.match(shell, /<SiteFooter \/>/, 'the compact legal footer stays reachable at the bottom of the hall');
  assert.match(shell, /er-exam-shell/, 'it owns a dedicated shell class');
  assert.match(shell, /End Test/, 'End Test is a distinct, named action');
  assert.match(shell, /Submit/, 'and Submit is separate from it');
});

test('legacy /cbt/practice cannot drop a student straight into a paper', () => {
  const routes = read('src/app/routes.tsx');
  assert.match(routes, /CbtPracticeEntryPage/, 'the legacy route is handled explicitly');
  const entry = read('pages/CbtPracticeEntryPage.tsx');
  assert.match(entry, /\/cbt\/setup\//, 'it redirects into the configured setup');
  assert.ok(!/startCbt\(/.test(entry), 'it must not start an attempt with whatever the URL carried');
});

test('the setup wizard configures from the real bank, never a static subject list', () => {
  const setup = read('pages/ExamSetupPage.tsx');
  assert.match(setup, /fetchCbtBank/, 'subject availability and limits come from the bank');
  assert.match(setup, /fetchCbtSubjectCatalog/, 'the grouped subject catalogue is read from the database when available');
  assert.match(setup, /questionCountOptions/, 'practice offers question counts the bank can serve');
  assert.match(setup, /effectiveDuration = Math\.max/, 'practice time is derived from the chosen question count');
  assert.doesNotMatch(setup, /practiceDurationOptions/, 'students do not choose a separate practice timer');
  assert.match(setup, /Subject group/, 'students can choose a subject group');
  assert.match(setup, /id="er-subject-group"/, 'subject groups use a dropdown');
  assert.match(setup, /jambSubjectsForGroup/, 'JAMB optional subjects are filtered by one of its three groups');
  assert.match(setup, /id=\{exam === 'jamb' \? 'er-jamb-subject' : 'er-optional-subject'\}/, 'every exam uses a single-subject dropdown');
  assert.doesNotMatch(setup, /questionCount\} available/, 'student-facing subject choices do not reveal bank inventory counts');
  assert.match(setup, /cannot be removed/, 'a compulsory subject is locked into the combination');
  assert.match(setup, /Use of English is compulsory for JAMB UTME/, 'JAMB practice and mock cannot start without English, and the student is told why');
  assert.match(setup, /role="group" aria-label="Available subjects"/, 'available subjects are shown in a labelled picker');
  assert.match(setup, /className="er-setup-subject-select"/, 'subjects are added one at a time from a dropdown');
  assert.match(setup, /addableSubjects\.map\(\(entry\) => \(/, 'selected subjects are excluded from the dropdown options');
  assert.match(setup, /er-selected-subjects/, 'chosen subjects are listed with their question counts');
  assert.match(setup, /fetchCbtExamsWithAvailability/, 'bank resolution sees question availability, not catalogue order');
  assert.match(setup, /practiceTrack/, 'the picker is filtered by the subject group the student chose');
  assert.match(setup, /governedCombination/, 'mock mode uses the selected subject combination');
  assert.match(setup, /mode === 'practice' && <>/, 'question and timer controls are practice-only');
  // UX-7: the explanatory three-step interstitial delayed the paper. The
  // honesty note stays beside the setup heading; the screen is the setup form.
  assert.doesNotMatch(setup, /How this CBT session works|guideItems/, 'no explanatory interstitial before the paper');
  assert.match(setup, /er-setup-note--hero/, 'the practice-environment note stays visible');
});

test('compulsory English is always selected and a missing bank pool blocks the start', () => {
  // WAEC, NECO and Post-UTME have no compulsory subject. Gating the Start
  // button on "no compulsory English" disabled the whole simulator for them.
  const setup = read('pages/ExamSetupPage.tsx');
  assert.match(setup, /const compulsoryMissing = Boolean\(bank\?\.rules\?\.compulsoryMissing\)/);
  assert.match(setup, /compulsoryKeys\.length > 0 && \(/);
  assert.match(setup, /!availability\.some\(\(entry\) => isEnglishSubject/);
  assert.match(setup, /compulsoryEntries\.push\(\{ subject: 'Use of English', questionCount: 0 \}\)/);
  assert.match(setup, /disabled=\{[^}]*compulsoryMissing/, 'the start gate uses the derived rule');
  assert.doesNotMatch(setup, /disabled=\{[^}]*!compulsoryEnglish/, 'other bodies are not blocked merely for having no compulsory subject');
});

test('answers are saved as they change, and a dropped connection is retried', () => {
  const shell = read('pages/CbtSessionPage.tsx');
  assert.match(shell, /saveConfiguredCbtDraft/, 'each answer reaches the server');
  assert.match(shell, /addEventListener\('online'/, 'a pending save is retried when the connection returns');
  assert.match(shell, /edureach-cbt-pending:/, 'pending answers survive a closed tab');
  assert.match(shell, /visibilitychange/, 'and are flushed when the tab is hidden');
});

test('authentication, service requests and CBT actions guard duplicate submissions synchronously', () => {
  const auth = read('pages/AuthPageV2.tsx');
  assert.match(auth, /const requestInFlight = useRef\(false\)/);
  assert.match(auth, /if \(requestInFlight\.current\) return;/, 'auth actions are locked before React can rerender');

  const service = read('pages/ServiceApplyPage.tsx');
  assert.match(service, /const submissionInFlight = useRef\(false\)/);
  assert.match(service, /if \(submissionInFlight\.current\) return;/, 'a repeated confirmation cannot create another request');

  const cbt = read('pages/CbtSessionPage.tsx');
  assert.match(cbt, /const sessionActionInFlight = useRef\(false\)/);
  assert.match(cbt, /if \(sessionActionInFlight\.current \|\| !attempt \|\| closed === 'submitted'\) return;/);
  assert.match(cbt, /if \(sessionActionInFlight\.current\) return;/, 'submit and end-test actions share one in-flight lock');
});

test('CBT subject results have a mobile card layout rather than a wide table', () => {
  const results = read('pages/CbtResultsPage.tsx');
  assert.match(results, /er-result-visible-subject-table/);
  assert.match(results, /er-result-mobile-subjects/);
  assert.match(results, /<dt>Questions<\/dt>/);
  assert.match(results, /<dt>Correct<\/dt>/);
  assert.match(read('pages/CbtResultsPage.css'), /\.er-result-visible-subject-table\s*>\s*table\s*\{\s*display:\s*none/);
});

test('destructive actions are confirmed and the server enforces them', () => {
  // The history panel that lived on the Practice page is gone with the
  // Practice-page rebuild; deletion is a Results-page action, not something a
  // student can trigger while choosing a simulator.
  const practice = read('pages/CbtPage.tsx');
  assert.doesNotMatch(practice, /deleteCbtAttempt|Delete this result/, 'Practice never offers to delete a record');

  const dashboard = read('pages/StudentDashboardV2.tsx');
  assert.match(dashboard, /await deleteCbtAttempt\(row\.id\)/, 'the dashboard calls the delete endpoint');
  assert.match(dashboard, /Delete this result\?/, 'and asks before deleting');
  assert.match(dashboard, /Keep<\/button>/, 'with a way out');

  const resultPage = read('pages/CbtResultsPage.tsx');
  // The trash control carries a visible "Delete result" label, so its
  // accessible name comes from the text (adding aria-label="Delete" would put
  // the visible label outside the accessible name and fail WCAG 2.5.3).
  assert.match(resultPage, /<Trash2[^>]*aria-hidden="true" \/> Delete result/, 'students can delete a saved practice result from a labelled trash control');
  assert.match(resultPage, /Keep result/, 'students can keep the saved result instead');
  assert.match(resultPage, /aria-label="Close delete confirmation"/, 'the result delete dialog has a corner close control');

  const dashboardSource = read('pages/StudentDashboardV2.tsx');
  assert.match(dashboardSource, /dashboard\/results\/\$\{encodeURIComponent\(row\.id\)\}/, 'dashboard review links pass the attempt id through the authenticated results route');

  const api = read('src/lib/api.ts');
  assert.match(api, /rpc\('get_cbt_result_review'/, 'configured result review uses the owner-scoped verified-key RPC');
  assert.match(api, /\.eq\('user_id', user\.id\)/, 'saved-score fallback is scoped to the authenticated owner');
  assert.doesNotMatch(api, /Number\(stored\.score\) === Number\(savedAttempt\.score\)/, 'configured accounts never disclose a browser-cached answer breakdown');
  assert.match(api, /attemptId\.startsWith\('guest-cbt-'/, 'guest scorecards can be deleted from local storage without an account');

  const migration = read('supabase/migrations/20261017123909_cbt_result_retention.sql');
  assert.match(migration, /where id = p_attempt_id and user_id = v_user/, 'deletion is scoped to the authenticated owner');
  assert.ok(migration.includes('delete from public.cbt_attempts where id = v_attempt.id'), 'the owned result and cascading answers are removed');
  assert.doesNotMatch(migration, /Only practice attempts can be deleted/, 'mock results can also be removed by their owner');

  const server = read('server.ts');
  assert.ok(server.includes("rpcSupabase.rpc('delete_cbt_attempt'"), 'the API calls the owner-scoped deletion function');
});

test('the timer is server-authoritative and cannot be reset by a refresh', () => {
  const shell = read('pages/CbtSessionPage.tsx');
  assert.match(shell, /serverTime/, 'the client offsets its clock against the server');
  assert.match(shell, /expiresAt/, 'remaining time is derived from the server expiry');
  assert.ok(!/setSeconds\(/.test(shell), 'no local countdown state can drift from the server');
  assert.match(shell, /Math\.max\(0,/, 'time is never displayed as negative');

  const migration = read('supabase/migrations/20261002120000_cbt_practice_and_mock_modes.sql');
  assert.match(migration, /v_minutes := greatest\(coalesce\(v_exam\.duration_minutes, 120\), 1\)/, 'a mock duration comes from the exam configuration');
  // A raise rolls back the RPC's status change. The server requests an
  // owner-scoped, database-timed expiry check after the exact domain refusal.
  assert.match(migration, /raise exception 'This CBT attempt has expired\.'/, 'a late save or submit is refused');
  const server = read('server.ts');
  assert.match(server, /async function expireCbtAttempt/, 'the server requests the expired transition');
  assert.match(server, /if \(isCbtExpiredError\(error\)\)\s*\{\s*await expireCbtAttempt\(rpcSupabase, req\.params\.attemptId\)/, 'the exact RPC refusal invokes the user-scoped check');
  const expiry = read('supabase/migrations/20261104120000_cbt_owner_expiry.sql');
  assert.match(expiry, /expires_at \+ public\.cbt_submit_grace\(\) <= v_now/, 'expiry must preserve the submission grace');
  assert.match(expiry, /v_now := clock_timestamp\(\)/, 'the deadline check uses time after the lock');
});

test('question positions and subjects are stated per question', () => {
  const shell = read('pages/CbtSessionPage.tsx');
  assert.match(shell, /Question \{index \+ 1\} of \{questions\.length\}/, 'the position is always visible');
  assert.match(shell, /er-exam-subject-pill/, 'and so is the subject');
  assert.match(shell, /er-exam-subject-tabs/, 'with subject tabs shown across the paper');
});

test('the offline strategy never replaces the page', () => {
  const banner = read('src/components/ConnectionBanner.tsx');
  assert.match(banner, /role="status"/, 'the strip is announced politely, not as an alert');
  assert.ok(!/window\.location\.reload|location\.href =/.test(banner), 'it never forces a navigation or reload');
  const layout = read('src/components/HubLayout.tsx');
  assert.match(layout, /ConnectionBanner/, 'the strip is mounted for the whole portal');

  const sw = read('public/sw.js');
  assert.ok(!/self\.location\.replace|offline\.html/.test(sw), 'the service worker does not hijack navigation to an offline page');
});
