import test from 'node:test';
import assert from 'node:assert/strict';
import {
  approvedSubjectsForExam,
  auditStatus,
  COURSE_REQUIREMENTS,
  POST_UTME_INSTITUTION_SUBJECTS,
  SUBJECT_CATALOGUE,
  validateSubjectForImport,
} from '../src/lib/subjectCatalogue';
import { compulsoryCanonicalKeys, jambSubjectsForGroup, normalizeSubjectForExam } from '../src/lib/cbt-config';
import { validateImportSubject } from '../src/server/question-import/validate';

const OFFICIAL_25_JAMB = [
  'Agriculture',
  'Arabic',
  'Art',
  'Biology',
  'Chemistry',
  'Christian Religious Studies',
  'Commerce',
  'Economics',
  'French',
  'Geography',
  'Government',
  'Hausa',
  'History',
  'Home Economics',
  'Igbo',
  'Islamic Studies',
  'Literature-in-English',
  'Mathematics',
  'Music',
  'Physics',
  'Principles of Accounts',
  'Use of English',
  'Yoruba',
  'Computer Studies',
  'Physical and Health Education',
];

test('CAT-1: JAMB has exactly the 25 official approved subjects and no unapproved active', () => {
  const approved = approvedSubjectsForExam('JAMB');
  assert.equal(approved.length, 25);
  const names = new Set(approved.map((s) => s.canonicalName));
  for (const official of OFFICIAL_25_JAMB) {
    assert.ok(names.has(official), `Missing official JAMB subject: ${official}`);
  }
  const activeUnapproved = SUBJECT_CATALOGUE.filter((s) => s.examBody === 'JAMB' && s.active && !s.approved);
  assert.equal(activeUnapproved.length, 0);
});

test('CAT-2: WAEC and NECO are independent and do not include Use of English', () => {
  const waec = approvedSubjectsForExam('WAEC');
  const neco = approvedSubjectsForExam('NECO');
  assert.ok(waec.some((s) => s.canonicalName === 'English Language'));
  assert.ok(neco.some((s) => s.canonicalName === 'English Language'));
  assert.equal(waec.some((s) => s.canonicalName === 'Use of English'), false);
  assert.equal(neco.some((s) => s.canonicalName === 'Use of English'), false);
  // Future WAEC subjects are not prematurely active
  const futureWaec = SUBJECT_CATALOGUE.filter((s) => s.examBody === 'WAEC' && !s.approved && !s.active);
  assert.ok(futureWaec.length > 0);
  for (const f of futureWaec) {
    assert.equal(f.active, false);
    assert.equal(f.approved, false);
  }
});

test('CAT-3: Unverified NECO subjects are flagged and not automatically approved', () => {
  const unverifiedNeco = SUBJECT_CATALOGUE.filter((s) => s.examBody === 'NECO' && !s.approved);
  assert.ok(unverifiedNeco.length > 0);
  for (const u of unverifiedNeco) {
    assert.equal(u.approved, false);
  }
});

test('CAT-4: Multi-group subjects do not produce duplicate canonical records', () => {
  const jambEcon = SUBJECT_CATALOGUE.filter((s) => s.examBody === 'JAMB' && s.canonicalKey === 'economics');
  assert.equal(jambEcon.length, 1);
  assert.ok(jambEcon[0].groups.includes('COMMERCIAL'));
  assert.ok(jambEcon[0].groups.includes('SOCIAL_SCIENCE'));
});

test('CAT-5: Every course requirement resolves to valid approved JAMB canonical subjects', () => {
  assert.ok(COURSE_REQUIREMENTS.length >= 20);
  for (const course of COURSE_REQUIREMENTS) {
    for (const subj of course.requiredSubjects) {
      const res = validateSubjectForImport('JAMB', subj);
      assert.ok(res.ok, `Course ${course.courseName} subject ${subj} not approved: ${res.ok ? '' : res.error}`);
    }
  }
});

test('IMP-CAT-1: Import validation accepts canonical + aliases and rejects wrong-exam or unknown subjects', () => {
  const okCanonical = validateImportSubject('JAMB', 'Physics');
  assert.equal(okCanonical.ok, true);
  if (okCanonical.ok) assert.equal(okCanonical.canonicalName, 'Physics');

  const okAlias = validateImportSubject('JAMB', 'Principles of Accounting');
  assert.equal(okAlias.ok, true);
  if (okAlias.ok) assert.equal(okAlias.canonicalName, 'Principles of Accounts');

  const wrongExam = validateSubjectForImport('JAMB', 'Civic Education');
  assert.equal(wrongExam.ok, false);

  const unknown = validateImportSubject('JAMB', 'Quantum Astrobiology');
  assert.equal(unknown.ok, false);
});

test('SIM-CAT-1: Approved subject with 0 questions is BANK_EMPTY, not INVALID', () => {
  const physics = approvedSubjectsForExam('JAMB').find((s) => s.canonicalName === 'Physics');
  assert.ok(physics);
  assert.equal(auditStatus(physics, 0), 'BANK_EMPTY');
  assert.equal(auditStatus(physics, 120), 'READY');
});

test('SIM-CAT-2: Compulsory rules and Post-UTME institution configs are exam-specific', () => {
  assert.deepEqual(compulsoryCanonicalKeys('JAMB'), ['use-of-english']);
  assert.deepEqual(compulsoryCanonicalKeys('WAEC'), []);
  assert.deepEqual(compulsoryCanonicalKeys('NECO'), []);
  assert.equal(normalizeSubjectForExam('English', 'JAMB'), 'use-of-english');
  assert.equal(normalizeSubjectForExam('English', 'WAEC'), 'english-language');

  const filtered = jambSubjectsForGroup('Science', [
    { subject_name: 'Physics', subject_group: 'Science' },
    { subject_name: 'Civic Education', subject_group: 'Science' },
    { subject_name: 'Use of English', subject_group: 'Science' },
  ]);
  assert.ok(filtered.includes('Physics'));
  assert.ok(!filtered.includes('Civic Education'));

  assert.ok(POST_UTME_INSTITUTION_SUBJECTS.length >= 10);
});
