import { createCanvas } from '@napi-rs/canvas';
import { expect, test, type Page } from '@playwright/test';

// Full candidate-facing workflow in a real Chromium page. The candidate app,
// routing, accessibility tree, IndexedDB/localStorage, and rendering are real;
// only identity and CBT API responses are isolated local fixtures. No hosted
// account, published bank, or production database is involved.
const examId = 'phase-32-local-bank';
const attemptId = 'guest-cbt-phase-32-walkthrough';
const accountId = '11111111-1111-4111-8111-111111111111';
const subjects = ['Mathematics', 'Physics', 'Chemistry', 'Biology', 'Use of English'];
const passage = 'A controlled reading passage shared by two questions. '.repeat(35);
const questionIds = Array.from({ length: 9 }, (_, index) => `33333333-3333-4333-8333-${String(index + 1).padStart(12, '0')}`);
const figureCanvas = createCanvas(640, 360);
const figureContext = figureCanvas.getContext('2d');
figureContext.fillStyle = '#f8fafc'; figureContext.fillRect(0, 0, 640, 360);
figureContext.strokeStyle = '#174A3A'; figureContext.lineWidth = 8;
figureContext.beginPath(); figureContext.moveTo(60, 300); figureContext.lineTo(580, 60); figureContext.stroke();
figureContext.fillStyle = '#B14933'; figureContext.font = 'bold 26px sans-serif'; figureContext.fillText('SYNTHETIC TEST FIGURE', 80, 70);
const png = figureCanvas.toBuffer('image/png');
const questions = [
  { position: 1, subject: 'Mathematics', id: questionIds[0], text: 'Ordinary multiple-choice item: what is 2 + 2?', options: ['Four', 'Three', 'Five', 'Six'] },
  { position: 2, subject: 'Mathematics', id: questionIds[1], text: `Long-form controlled prompt: ${'Read each condition carefully and select the best-supported conclusion. '.repeat(18)}`, options: ['Long answer A', 'Long answer B', 'Long answer C', 'Long answer D'] },
  { position: 3, subject: 'Mathematics', id: questionIds[2], text: 'Use the graph to identify the point where the plotted line crosses the vertical axis.', options: ['At zero', 'At one', 'At two', 'At three'], figures: [{ url: `/api/cbt/attempts/${attemptId}/questions/${questionIds[2]}/figures/0`, altText: 'Synthetic mathematics graph with an ascending line crossing the vertical axis at one.', caption: 'Controlled mathematics graph' }] },
  { position: 4, subject: 'Physics', id: questionIds[3], text: 'In the controlled force diagram, which direction is shown by the resultant?', options: ['Up', 'Down', 'Left', 'Right'], figures: [{ url: `/api/cbt/attempts/${attemptId}/questions/${questionIds[3]}/figures/0`, altText: 'Synthetic physics diagram showing two forces and a rightward resultant.', caption: 'Controlled physics diagram' }] },
  { position: 5, subject: 'Chemistry', id: questionIds[4], text: 'Which labelled part of the controlled apparatus illustration is heated?', options: ['A', 'B', 'C', 'D'], figures: [{ url: `/api/cbt/attempts/${attemptId}/questions/${questionIds[4]}/figures/0`, altText: 'Synthetic chemistry illustration of a labelled heating apparatus.', caption: 'Controlled chemistry illustration' }] },
  { position: 6, subject: 'Biology', id: questionIds[5], text: 'Which structure is identified in the controlled biology diagram?', options: ['Cell wall', 'Nucleus', 'Vacuole', 'Chloroplast'], figures: [{ url: `/api/cbt/attempts/${attemptId}/questions/${questionIds[5]}/figures/0`, altText: 'Synthetic biology cell diagram with the nucleus highlighted.', caption: 'Controlled biology diagram' }] },
  { position: 7, subject: 'Biology', id: questionIds[6], text: 'This test item references a figure whose asset is deliberately unavailable.', options: ['Option A', 'Option B', 'Option C', 'Option D'], figures: [{ url: `/api/cbt/attempts/${attemptId}/questions/${questionIds[6]}/figures/0`, altText: 'A deliberately unavailable synthetic biology figure.', caption: 'Missing-asset fallback fixture' }] },
  { position: 8, subject: 'Use of English', id: questionIds[7], text: 'According to the shared passage, what is the first question testing?', options: ['Shared context', 'A separate topic', 'A figure', 'A calculation'], sharedPassage: passage },
  { position: 9, subject: 'Use of English', id: questionIds[8], text: 'According to the same shared passage, what should the reader compare?', options: ['The two stated observations', 'Two unrelated diagrams', 'The answer labels', 'The timer'], sharedPassage: passage },
];
const plan = [
  { subject: 'Mathematics', questions: 3, first: 1, last: 3 },
  { subject: 'Physics', questions: 1, first: 4, last: 4 },
  { subject: 'Chemistry', questions: 1, first: 5, last: 5 },
  { subject: 'Biology', questions: 2, first: 6, last: 7 },
  { subject: 'Use of English', questions: 2, first: 8, last: 9 },
];

async function installCandidate(page: Page) {
  // build:e2e-client uses the local-only Supabase URL http://127.0.0.1:54321.
  // Its auth cache is synthetic and all requests to it are intercepted below.
  await page.addInitScript((id) => {
    localStorage.setItem('sb-127-auth-token', JSON.stringify({
      access_token: 'phase-32-synthetic-token', refresh_token: 'phase-32-synthetic-refresh',
      expires_at: Math.floor(Date.now() / 1000) + 3600, expires_in: 3600, token_type: 'bearer',
      user: { id, aud: 'authenticated', email: 'candidate@phase32.example.test', app_metadata: {}, user_metadata: { full_name: 'Local CBT Candidate' } },
    }));
    localStorage.setItem('edureach-privacy-preferences-v1', JSON.stringify({ necessary: true, analytics: false, version: 1 }));
  }, accountId);
  await page.route('**/127.0.0.1:54321/**', (route) => {
    if (new URL(route.request().url()).pathname === '/rest/v1/cbt_subject_catalog') {
      return route.fulfill({ json: subjects.map((subject) => ({ subject_name: subject, subject_group: 'Science' })) });
    }
    return route.fulfill({ json: [] });
  });

  let savedAnswers: Record<string, number> = {};
  let currentIndex = 0;
  let submitCount = 0;
  let startBody: Record<string, unknown> | null = null;
  const attempts = [] as Array<{ method: string; path: string; body?: unknown }>;
  await page.route('**/api/cbt/**', async (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    const method = request.method();
    const body = method !== 'GET' ? request.postDataJSON() : undefined;
    attempts.push({ method, path, body });

    if (path === '/api/cbt/exams') {
      return route.fulfill({ json: { items: [{ id: examId, title: 'Phase 3.2 Local Test Bank', exam_body: 'WAEC', subject: 'Multiple subjects', description: 'Synthetic non-published rehearsal content', duration_minutes: 10, question_count: 45, subject_count: subjects.length, subjects: subjects.map((subject) => ({ subject, questionCount: 9 })) }] } });
    }
    if (path === `/api/cbt/exams/${examId}/subjects`) {
      return route.fulfill({ json: {
        exam: { id: examId, title: 'Phase 3.2 Local Test Bank', examBody: 'WAEC', subject: 'Multiple subjects', description: 'Synthetic non-published rehearsal content', defaultDurationMinutes: 10, calculatorAllowed: false },
        subjects: subjects.map((subject) => ({ subject, questionCount: 9 })), totalQuestions: 45,
        limits: { minQuestions: 5, maxQuestions: 100, minMinutes: 5, maxMinutes: 240, maxSubjects: 9 },
        mock: { questionCount: null, subjectQuota: null, durationMinutes: null },
        rules: { compulsorySubjects: [], minSubjects: 1, maxSubjects: 9 },
      } });
    }
    if (path === `/api/cbt/exams/${examId}/attempts` && method === 'POST') {
      startBody = body as Record<string, unknown>;
      return route.fulfill({ json: { attempt: { id: attemptId, examId, status: 'in_progress', startedAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 600_000).toISOString(), mode: 'practice', durationMinutes: 10, calculatorAllowed: false, programme: null, subjects, plan, totalQuestions: questions.length, questionIndex: 0, savedAnswers: {}, exam: { id: examId, title: 'Phase 3.2 Local Test Bank', examBody: 'WAEC', subject: 'Multiple subjects' } } } });
    }
    if (path === `/api/cbt/attempts/${attemptId}/paper`) {
      return route.fulfill({ json: {
        protocol: { version: 1 }, serverTime: new Date().toISOString(),
        attempt: { id: attemptId, examId, status: 'in_progress', startedAt: new Date(Date.now() - 3000).toISOString(), expiresAt: new Date(Date.now() + 600_000).toISOString(), mode: 'practice', durationMinutes: 10, calculatorAllowed: false, programme: null, subjects, plan, totalQuestions: questions.length, questionIndex: currentIndex, savedAnswers, exam: { id: examId, title: 'Phase 3.2 Local Test Bank', examBody: 'WAEC', subject: 'Multiple subjects' } },
        questions,
      } });
    }
    if (path.includes('/figures/')) {
      if (path.includes(questionIds[6])) return route.fulfill({ status: 404, json: { error: 'Synthetic missing asset' } });
      return route.fulfill({ status: 200, contentType: 'image/png', body: png });
    }
    if (path === `/api/cbt/attempts/${attemptId}/draft` && method === 'PATCH') {
      const data = body as { answers?: Record<string, number>; questionIndex?: number };
      savedAnswers = { ...(data.answers || {}) };
      currentIndex = data.questionIndex ?? currentIndex;
      return route.fulfill({ json: { saved: true, serverTime: new Date().toISOString() } });
    }
    if (path === `/api/cbt/attempts/${attemptId}/submit` && method === 'POST') {
      submitCount += 1;
      const data = body as { answers?: Record<string, number> };
      return route.fulfill({ json: { attemptId, score: 88.9, correctAnswers: 8, totalQuestions: questions.length, breakdown: questions.map((question) => ({ question: question.position, subject: question.subject, selected: data.answers?.[question.position] ?? null, correct: 0, explanation: 'Controlled local fixture only' })) } });
    }
    return route.fulfill({ status: 404, json: { error: 'Unexpected isolated test request', path, method } });
  });

  return {
    attempts,
    get startBody() { return startBody; },
    get savedAnswers() { return savedAnswers; },
    get submitCount() { return submitCount; },
  };
}

async function selectedQuestion(page: Page, text: string) {
  await expect(page.getByRole('heading', { level: 1, name: text })).toBeVisible();
}

async function selectAnswer(page: Page, index = 0) {
  await page.getByRole('radiogroup', { name: 'Answer options' }).getByRole('radio').nth(index).click();
}

async function openNavigator(page: Page) {
  const toggle = page.getByRole('button', { name: 'Toggle question navigator' });
  await toggle.click();
  await expect(page.getByRole('complementary', { name: 'Question navigator' })).toBeVisible();
}

test('local candidate walks through configured setup, frozen paper, recovery, content, and result', async ({ page }) => {
  test.skip(process.env.PLAYWRIGHT_JAMB_UI !== '1', 'Run with the isolated mocked JAMB UI build.');
  test.setTimeout(120_000);
  const fixture = await installCandidate(page);
  await page.goto('/cbt/setup/waec');
  await expect(page.getByRole('heading', { name: 'Set up your WAEC practice or mock' })).toBeVisible();
  await expect(page.getByText('Practice environment. Check the official instructions for your exam year.')).toBeVisible();
  await page.screenshot({ path: 'test-results/cbt-phase-3-2-setup.png', fullPage: true });

  const add = page.getByRole('combobox', { name: 'Add a subject' });
  for (const subject of ['Chemistry', 'Biology', 'Use of English']) {
    await add.selectOption({ label: subject });
  }
  await expect(page.getByRole('list', { name: 'Selected subjects' })).toContainText('Use of English');
  await page.getByRole('button', { name: 'Start practice' }).click();
  await expect(page.getByRole('heading', { name: 'Examination instructions' })).toBeVisible();
  await expect(page.getByText('Opening this screen has not started your examination or countdown.')).toBeVisible();
  await expect(page.getByText('Mathematics, Physics, Chemistry, Biology, Use of English')).toBeVisible();
  await expect(page.getByText(/These are EduReach interface controls, not verified official examination mappings/)).toBeVisible();
  expect(fixture.startBody).toBeNull();
  expect(fixture.attempts.some((entry) => entry.path.endsWith('/attempts') && entry.method === 'POST')).toBe(false);
  await expect(page.locator('.er-exam-timer')).toHaveCount(0);

  // Refreshing the unconfirmed instruction route returns to setup without
  // creating an attempt; reconfigure explicitly to continue the test.
  await page.reload();
  await expect(page.getByRole('heading', { name: 'Set up your WAEC practice or mock' })).toBeVisible();
  expect(fixture.startBody).toBeNull();
  expect(fixture.attempts.some((entry) => entry.path.endsWith('/attempts') && entry.method === 'POST')).toBe(false);
  await expect(page.locator('.er-exam-timer')).toHaveCount(0);
  for (const subject of ['Chemistry', 'Biology', 'Use of English']) {
    await add.selectOption({ label: subject });
  }
  await page.getByRole('button', { name: 'Start practice' }).click();
  await expect(page.getByRole('heading', { name: 'Examination instructions' })).toBeVisible();
  await expect(page.getByText('Mathematics, Physics, Chemistry, Biology, Use of English')).toBeVisible();
  await page.getByRole('button', { name: 'Back to setup' }).click();
  await expect(page.getByRole('heading', { name: 'Set up your WAEC practice or mock' })).toBeVisible();
  expect(fixture.startBody).toBeNull();
  expect(fixture.attempts.some((entry) => entry.path.endsWith('/attempts') && entry.method === 'POST')).toBe(false);
  await expect(page.locator('.er-exam-timer')).toHaveCount(0);
  await page.getByRole('button', { name: 'Start practice' }).click();
  await expect(page.getByRole('heading', { name: 'Examination instructions' })).toBeVisible();

  // Move to the blank right gutter so Chromium does not capture a native
  // hover tooltip over the instructions in the full-page evidence.
  await page.mouse.move(388, 300);
  await page.waitForTimeout(1000);
  // Native title bubbles are browser chrome rather than app UI; clear them from
  // screenshot-only DOM state so they cannot cover the instruction copy.
  await page.locator('[title]').evaluateAll((nodes) => nodes.forEach((node) => node.removeAttribute('title')));
  await page.evaluate(() => window.scrollTo(0, 900));
  await page.screenshot({ path: 'test-results/cbt-phase-3-3-instructions-viewport.png' });
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.screenshot({ path: 'test-results/cbt-phase-3-3-instructions.png', fullPage: true });
  expect(fixture.startBody).toBeNull();
  expect(fixture.attempts.some((entry) => entry.path.endsWith('/attempts') && entry.method === 'POST')).toBe(false);
  await expect(page.locator('.er-exam-timer')).toHaveCount(0);
  const confirmStart = page.getByRole('button', { name: 'I have read the instructions — start examination' });
  // Dispatch two clicks in the same task to exercise the synchronous ref guard,
  // not only the later disabled-button render.
  await confirmStart.evaluate((button) => {
    button.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
    button.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
  });
  await expect(page.getByRole('heading', { name: questions[0].text })).toBeVisible();
  expect(fixture.startBody).toMatchObject({ mode: 'practice', subjects: expect.arrayContaining(['Mathematics', 'Physics', 'Chemistry', 'Biology', 'Use of English']) });
  expect(fixture.startBody).not.toHaveProperty('startedAt');
  expect(fixture.startBody).not.toHaveProperty('expiresAt');
  expect(fixture.attempts.filter((entry) => entry.path.endsWith('/attempts') && entry.method === 'POST')).toHaveLength(1);

  // The confirmed start enters the active attempt, where the in-session
  // keyboard guidance and server-authoritative timer are inspected.
  await expect(page.locator('[aria-label="Keyboard shortcut instructions"]')).toBeVisible();
  await expect(page.locator('.er-exam-timer b')).toBeVisible();
  const calculatorUnavailable = page.getByRole('button', { name: 'Calculator unavailable for this examination' });
  await expect(calculatorUnavailable).toBeDisabled();
  await expect(calculatorUnavailable).toHaveAttribute('title', 'Calculator not permitted by examination settings');
  await selectAnswer(page, 0);
  await expect.poll(() => fixture.savedAnswers['1']).toBe(0);

  // Marker creation, removal, and re-creation in this legacy session.
  const mark = page.getByRole('button', { name: 'Mark for review', exact: true });
  await mark.click();
  await expect(page.getByRole('button', { name: 'Marked for review', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await page.getByRole('button', { name: 'Marked for review', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Mark for review', exact: true })).toHaveAttribute('aria-pressed', 'false');
  await page.getByRole('button', { name: 'Mark for review', exact: true }).click();

  await page.getByRole('button', { name: 'Next', exact: true }).click();
  await selectedQuestion(page, questions[1].text);
  await page.getByRole('button', { name: 'Previous question' }).click();
  await selectedQuestion(page, questions[0].text);
  await expect(page.getByRole('radiogroup', { name: 'Answer options' }).getByRole('radio').nth(0)).toHaveAttribute('aria-checked', 'true');
  await page.getByRole('button', { name: 'Next', exact: true }).click();
  await page.getByRole('button', { name: 'Next', exact: true }).click();
  await selectedQuestion(page, questions[2].text);
  await expect(page.getByRole('img', { name: /Synthetic mathematics graph/ })).toBeVisible();
  await expect(page.getByText('Controlled mathematics graph')).toBeVisible();
  await expect(page.getByText('Open larger figure view', { exact: true })).toBeVisible();

  await openNavigator(page);
  await page.getByRole('button', { name: /Question 1 of 1 in Chemistry/ }).click();
  await selectedQuestion(page, questions[4].text);
  await expect(page.getByRole('img', { name: /Synthetic chemistry illustration/ })).toBeVisible();
  await page.getByRole('tab', { name: /Biology/ }).click();
  await selectedQuestion(page, questions[5].text);
  await expect(page.getByRole('img', { name: /Synthetic biology cell diagram/ })).toBeVisible();
  await page.getByRole('button', { name: 'Next', exact: true }).click();
  await selectedQuestion(page, questions[6].text);
  await expect(page.getByRole('status').filter({ hasText: /This figure could not be loaded/ })).toBeVisible();

  // Layout checks/screenshot evidence at all four requested device sizes.
  for (const viewport of [
    { name: 'desktop-1440x900', width: 1440, height: 900 },
    { name: 'laptop-1366x768', width: 1366, height: 768 },
    { name: 'tablet-768x1024', width: 768, height: 1024 },
    { name: 'mobile-390x844', width: 390, height: 844 },
  ]) {
    await page.setViewportSize({ width: viewport.width, height: viewport.height });
    await expect(page.getByRole('heading', { level: 1, name: questions[6].text })).toBeVisible();
    await expect(page.locator('.er-exam-timer b')).toBeVisible();
    const metrics = await page.evaluate(() => ({ width: innerWidth, scrollWidth: document.documentElement.scrollWidth }));
    expect(metrics.scrollWidth, `${viewport.name} horizontal overflow (${metrics.scrollWidth}px > ${metrics.width}px)`).toBeLessThanOrEqual(metrics.width + 1);
    await page.screenshot({ path: `test-results/cbt-phase-3-2-${viewport.name}.png`, fullPage: true });
  }

  await page.reload();
  await selectedQuestion(page, questions[6].text);
  expect(fixture.attempts.filter((entry) => entry.path.endsWith('/attempts') && entry.method === 'POST')).toHaveLength(1);
  await openNavigator(page);
  await page.getByRole('button', { name: /Question 1 of 3 in Mathematics/ }).click();
  await selectedQuestion(page, questions[0].text);
  await expect(page.getByRole('button', { name: 'Marked for review', exact: true })).toHaveAttribute('aria-pressed', 'true');
  expect(fixture.savedAnswers['1']).toBe(0);
  await openNavigator(page);
  await page.getByRole('button', { name: /Question 2 of 2 in Biology/ }).click();
  await selectedQuestion(page, questions[6].text);
  await page.getByRole('tab', { name: /Use of English/ }).click();
  await selectedQuestion(page, questions[7].text);
  await expect(page.getByRole('region', { name: 'Shared reading passage' })).toContainText('A controlled reading passage shared by two questions.');
  await expect(page.getByRole('region', { name: 'Shared reading passage' })).toHaveCSS('max-width', /.+/);
  await expect(page.getByRole('button', { name: 'Next', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Next', exact: true }).click();
  await selectedQuestion(page, questions[8].text);
  await expect(page.getByRole('region', { name: 'Shared reading passage' })).toContainText('A controlled reading passage shared by two questions.');

  // Confirm a real 16:9 figure retains its intrinsic ratio and fits each requested viewport.
  await openNavigator(page);
  await page.getByRole('button', { name: /Question 3 of 3 in Mathematics/ }).click();
  await selectedQuestion(page, questions[2].text);
  const graph = page.getByRole('img', { name: /Synthetic mathematics graph/ });
  await expect.poll(() => graph.evaluate((image: HTMLImageElement) => image.naturalWidth)).toBe(640);
  for (const viewport of [
    { name: 'desktop-1440x900', width: 1440, height: 900 },
    { name: 'laptop-1366x768', width: 1366, height: 768 },
    { name: 'tablet-768x1024', width: 768, height: 1024 },
    { name: 'mobile-390x844', width: 390, height: 844 },
  ]) {
    await page.setViewportSize({ width: viewport.width, height: viewport.height });
    const dimensions = await graph.evaluate((image: HTMLImageElement) => {
      const rect = image.getBoundingClientRect();
      return { naturalWidth: image.naturalWidth, naturalHeight: image.naturalHeight, width: rect.width, height: rect.height, right: rect.right, viewport: innerWidth };
    });
    expect(dimensions.naturalWidth).toBe(640);
    expect(dimensions.naturalHeight).toBe(360);
    expect(Math.abs(dimensions.width / dimensions.height - 640 / 360)).toBeLessThan(0.01);
    expect(dimensions.right).toBeLessThanOrEqual(dimensions.viewport + 1);
    await page.screenshot({ path: `test-results/cbt-phase-3-2-figure-${viewport.name}.png`, fullPage: true });
  }

  // Finish through answer selection, submit confirmation, and saved result route.
  // Palette numbers restart per subject (JAMB-style), so each stop names
  // its own subject: [subject, number within subject, subject total],
  // visited in reverse global paper order.
  const paletteStops: Array<[string, number, number]> = [
    ['Use of English', 2, 2],
    ['Use of English', 1, 2],
    ['Biology', 2, 2],
    ['Biology', 1, 2],
    ['Chemistry', 1, 1],
    ['Physics', 1, 1],
    ['Mathematics', 3, 3],
    ['Mathematics', 2, 3],
    ['Mathematics', 1, 3],
  ];
  for (const [subject, number, total] of paletteStops) {
    await openNavigator(page);
    await page.getByRole('button', { name: new RegExp(`Question ${number} of ${total} in ${subject}`) }).click();
    await selectAnswer(page, 0);
  }
  await openNavigator(page);
  await page.getByRole('button', { name: /Question 2 of 2 in Use of English/ }).click();
  await page.getByRole('button', { name: 'Submit Examination', exact: true }).click();
  const confirmation = page.getByRole('dialog', { name: 'Submit examination?' });
  await expect(confirmation).toBeVisible();
  await confirmation.getByRole('button', { name: 'Submit Examination', exact: true }).click();
  await expect(page).toHaveURL(new RegExp(`/cbt/results/${attemptId}$`));
  await expect(page.getByText('8 of 9 questions correct.')).toBeVisible();
  await expect(page.getByText('89/100', { exact: true })).toBeVisible();
  expect(fixture.submitCount).toBe(1);
});
