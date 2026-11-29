import test from 'node:test';
import assert from 'node:assert/strict';
import {
  detectDocumentMetadata,
  processAiBatch,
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
