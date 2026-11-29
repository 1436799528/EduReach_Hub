import test from 'node:test';
import assert from 'node:assert/strict';
import {
  detectDocumentMetadata,
  generateAiAnswerProposal,
  processAiBatch,
  resolveAiProviderConfig,
  segmentQuestionsWithContext,
  verifyAnswerAgainstKey,
} from '../src/server/question-import/intelligentIngest';

test('ING-1: Detects JAMB Mathematics metadata and preserves paper/question instructions', () => {
  const sample = `
JAMB UTME 2024
Mathematics
INSTRUCTIONS: Answer all questions.
1. Calculate the angle of elevation. Give your answer correct to the nearest minute.
A. 30 deg
B. 45 deg
C. 60 deg
D. 90 deg
ANSWER: B
  `;
  const meta = detectDocumentMetadata(sample, 'jamb-maths-2024.pdf');
  assert.equal(meta.examBody, 'JAMB');
  assert.equal(meta.subject, 'Mathematics');
  assert.equal(meta.year, 2024);

  const items = segmentQuestionsWithContext(sample);
  assert.equal(items.length, 1);
  assert.equal(items[0].paperInstruction, 'INSTRUCTIONS: Answer all questions.');
  assert.equal(items[0].correctOption, 'B');
  assert.equal(items[0].answerProvenance, 'OFFICIAL_KEY');
  assert.equal(items[0].answerVerificationStatus, 'verified');
});

test('ING-2: Preserves shared comprehension passage and section instructions', () => {
  const sample = `
WAEC WASSCE 2023
English Language
SECTION A
INSTRUCTIONS: Read the passage carefully and answer the questions that follow.
PASSAGE 1
The rapid growth of solar microgrids in rural Nigeria has transformed local clinics.
1. What is the main topic of the passage?
A. Wind energy
B. Solar microgrids
C. Hydro power
D. Fossil fuels
2. Who benefited from the transformation?
A. Rural clinics
B. Urban malls
C. Airports
D. Banks
  `;
  const meta = detectDocumentMetadata(sample);
  assert.equal(meta.examBody, 'WAEC');
  assert.equal(meta.subject, 'English Language');

  const items = segmentQuestionsWithContext(sample);
  assert.equal(items.length, 2);
  assert.equal(items[0].sectionHeading, 'SECTION A');
  assert.match(items[0].sectionInstruction || '', /Read the passage carefully/);
  assert.match(items[0].sharedPassage || '', /solar microgrids/i);
  assert.equal(items[0].sharedPassage, items[1].sharedPassage);
  assert.equal(items[0].answerVerificationStatus, 'unanswered');
});

test('ING-3: Preserves theory questions without converting them to fake MCQs', () => {
  const sample = `
NECO 2024
Physics
SECTION B
1. Explain the principle of conservation of linear momentum. [5 marks]
  `;
  const items = segmentQuestionsWithContext(sample);
  assert.equal(items.length, 1);
  assert.equal(items[0].questionType, 'theory');
  assert.equal(items[0].marks, 5);

  const verified = verifyAnswerAgainstKey(items[0], new Map());
  assert.equal(verified.answerVerificationStatus, 'unsupported_type');
});

test('ING-4: Detects conflicting official answer keys instead of silently overwriting', () => {
  const sample = `
1. What is 2 + 2?
A. 3
B. 4
C. 5
D. 6
ANSWER: A
  `;
  const items = segmentQuestionsWithContext(sample);
  const keyMap = new Map([['1', { answer: 'B', explanation: '2 + 2 = 4' }]]);
  const checked = verifyAnswerAgainstKey(items[0], keyMap);
  assert.equal(checked.answerVerificationStatus, 'conflicting');
  assert.match(checked.verificationNotes || '', /Conflict/);
});

test('ING-5: Processes 30-question paper across batches without capping at 25 and skips already-answered items on retry', async () => {
  const lines = ['JAMB UTME 2024', 'Mathematics'];
  for (let i = 1; i <= 30; i += 1) {
    lines.push(`${i}. Question ${i}?`);
    lines.push('A. 1');
    lines.push('B. 2');
    lines.push('C. 3');
    lines.push('D. 4');
  }
  const items = segmentQuestionsWithContext(lines.join('\n'));
  assert.equal(items.length, 30);

  let calls = 0;
  const summary = await processAiBatch(items, 'JAMB', 'Mathematics', 10, async (item) => {
    calls += 1;
    return {
      ...item,
      correctOption: 'B',
      explanation: 'Step-by-step solution.',
      answerProvenance: 'AI_GENERATED',
      answerVerificationStatus: 'needs_review',
    };
  });

  assert.equal(summary.total, 30);
  assert.equal(summary.aiGeneratedCount, 30);
  assert.equal(summary.pendingCount, 0);
  assert.equal(calls, 30);

  // Retry should skip all 30 already-processed items
  let retryCalls = 0;
  await processAiBatch(summary.items, 'JAMB', 'Mathematics', 10, async (item) => {
    retryCalls += 1;
    return item;
  });
  assert.equal(retryCalls, 0);
});

test('ING-6: DeepSeek is default provider and does not require OPENAI_API_KEY', () => {
  const prevProvider = process.env.AI_PROVIDER;
  const prevOpenAi = process.env.OPENAI_API_KEY;
  delete process.env.AI_PROVIDER;
  delete process.env.OPENAI_API_KEY;
  const cfg = resolveAiProviderConfig();
  assert.equal(cfg.provider, 'deepseek');
  assert.equal(cfg.model, 'deepseek-flash');
  assert.equal(cfg.baseUrl, 'https://api.deepseek.com');
  if (prevProvider !== undefined) process.env.AI_PROVIDER = prevProvider;
  if (prevOpenAi !== undefined) process.env.OPENAI_API_KEY = prevOpenAi;
});

test('ING-7: DeepSeek proposal sets AI_GENERATED + needs_review and never HUMAN_VERIFIED', async () => {
  const prevKey = process.env.DEEPSEEK_API_KEY;
  process.env.DEEPSEEK_API_KEY = 'sk-test-mock';
  const [item] = segmentQuestionsWithContext('1. 2 + 2 = ?\nA. 3\nB. 4\nC. 5\nD. 6');
  const mockFetch = (async () =>
    new Response(
      JSON.stringify({
        choices: [{ message: { content: JSON.stringify({ correctOption: 'B', explanation: '2 + 2 equals 4.' }) } }],
      }),
      { status: 200 },
    )) as unknown as typeof fetch;

  const res = await generateAiAnswerProposal(item, 'JAMB', 'Mathematics', mockFetch);
  assert.equal(res.correctOption, 'B');
  assert.equal(res.answerProvenance, 'AI_GENERATED');
  assert.equal(res.answerVerificationStatus, 'needs_review');
  if (prevKey !== undefined) process.env.DEEPSEEK_API_KEY = prevKey;
  else delete process.env.DEEPSEEK_API_KEY;
});

test('ING-8: Missing DeepSeek API key leaves item UNVERIFIED safely', async () => {
  const prevKey = process.env.DEEPSEEK_API_KEY;
  delete process.env.DEEPSEEK_API_KEY;
  const [item] = segmentQuestionsWithContext('1. 2 + 2 = ?\nA. 3\nB. 4\nC. 5\nD. 6');
  const res = await generateAiAnswerProposal(item, 'JAMB', 'Mathematics');
  assert.equal(res.answerProvenance, 'UNVERIFIED');
  assert.equal(res.answerVerificationStatus, 'unanswered');
  if (prevKey !== undefined) process.env.DEEPSEEK_API_KEY = prevKey;
});

test('ING-9: Permanent 401/402 does not retry; 429 retries and malformed JSON falls back safely', async () => {
  const prevKey = process.env.DEEPSEEK_API_KEY;
  process.env.DEEPSEEK_API_KEY = 'sk-test-mock';
  const [item] = segmentQuestionsWithContext('1. 2 + 2 = ?\nA. 3\nB. 4\nC. 5\nD. 6');

  let authCalls = 0;
  const authRes = await generateAiAnswerProposal(item, 'JAMB', 'Mathematics', (async () => {
    authCalls += 1;
    return new Response('Unauthorized', { status: 401 });
  }) as unknown as typeof fetch);
  assert.equal(authCalls, 1);
  assert.match(authRes.verificationNotes || '', /401/);

  let rateCalls = 0;
  const rateRes = await generateAiAnswerProposal(item, 'JAMB', 'Mathematics', (async () => {
    rateCalls += 1;
    if (rateCalls === 1) return new Response('Rate limit', { status: 429 });
    return new Response(JSON.stringify({ choices: [{ message: { content: 'not-json' } }] }), { status: 200 });
  }) as unknown as typeof fetch);
  assert.equal(rateCalls, 3);
  assert.equal(rateRes.answerProvenance, 'UNVERIFIED');

  if (prevKey !== undefined) process.env.DEEPSEEK_API_KEY = prevKey;
  else delete process.env.DEEPSEEK_API_KEY;
});
