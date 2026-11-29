import { COURSE_REQUIREMENTS, approvedSubjectsForExam } from '../lib/subjectCatalogue';

export type ExamSetupKey = 'jamb' | 'waec' | 'neco' | 'post-utme';

export type JambCourse = {
  name: string;
  department: 'Science' | 'Engineering' | 'Medicine & Health' | 'Arts & Humanities' | 'Social Science' | 'Commercial' | 'Education';
  subjects: string[];
};

/**
 * A transparent starting catalogue for the subject-combination wizard. JAMB
 * and institutions can change requirements, so the setup page always tells a
 * student to confirm the current brochure before registration.
 *
 * Derived from the canonical catalogue (`src/lib/subjectCatalogue.ts`):
 * every subject here is an approved JAMB subject. The legacy `CRS / IRS`
 * composite is resolved to Christian Religious Studies (Islamic Studies is
 * the alternative); `Literature in English` is the canonical
 * `Literature-in-English`.
 */
export const jambCourses: JambCourse[] = COURSE_REQUIREMENTS.map((course) => ({
  name: course.courseName,
  department: course.department as JambCourse['department'],
  subjects: [...course.requiredSubjects],
}));

export const jambDepartments = ['All departments', ...Array.from(new Set(jambCourses.map((course) => course.department)))];

const JAMB_APPROVED = new Set(approvedSubjectsForExam('JAMB').map((entry) => entry.canonicalName));

function jambOnly(names: string[]): string[] {
  return names.filter((name) => JAMB_APPROVED.has(name));
}

/**
 * Subject choices shown in the JAMB setup dropdowns. Grouped by interest
 * area from the 25 approved JAMB subjects only; it is not a claim that every
 * institution accepts every combination. The setup page keeps the official
 * brochure reminder visible and lets a student choose a different subject when
 * their current course guide requires it.
 */
export const jambSubjectCatalog: Record<JambCourse['department'], string[]> = {
  Science: jambOnly(['Use of English', 'Mathematics', 'Biology', 'Chemistry', 'Physics', 'Agriculture', 'Economics', 'Geography', 'Computer Studies', 'Physical and Health Education']),
  Engineering: jambOnly(['Use of English', 'Mathematics', 'Physics', 'Chemistry', 'Biology', 'Agriculture', 'Economics', 'Geography', 'Computer Studies']),
  'Medicine & Health': jambOnly(['Use of English', 'Biology', 'Chemistry', 'Physics', 'Mathematics', 'Agriculture', 'Economics']),
  'Arts & Humanities': jambOnly(['Use of English', 'Literature-in-English', 'Government', 'History', 'Economics', 'Geography', 'Christian Religious Studies', 'Islamic Studies', 'French', 'Arabic', 'Art', 'Music', 'Hausa', 'Igbo', 'Yoruba']),
  'Social Science': jambOnly(['Use of English', 'Mathematics', 'Economics', 'Government', 'Biology', 'Geography', 'History', 'Commerce', 'Literature-in-English']),
  Commercial: jambOnly(['Use of English', 'Mathematics', 'Economics', 'Commerce', 'Government', 'Geography', 'Principles of Accounts']),
  Education: jambOnly(['Use of English', 'Mathematics', 'Biology', 'Chemistry', 'Physics', 'Literature-in-English', 'Government', 'Economics', 'Agriculture', 'Christian Religious Studies', 'Islamic Studies']),
};

export type SecondarySubjectTrack = 'General' | 'Science' | 'Arts & Humanities' | 'Social Science' | 'Commercial' | 'Technical / Vocational';

/** Track filters are visible and fall back to the maintained general catalogue. */
export const secondarySubjectTracks: SecondarySubjectTrack[] = ['General', 'Science', 'Arts & Humanities', 'Social Science', 'Commercial', 'Technical / Vocational'];

function trackCatalogue(examBody: 'WAEC' | 'NECO'): Record<SecondarySubjectTrack, string[]> {
  const names = (group: 'SCIENCE' | 'ARTS' | 'COMMERCIAL' | 'SOCIAL_SCIENCE' | 'TECHNICAL' | 'VOCATIONAL' | 'GENERAL') =>
    approvedSubjectsForExam(examBody)
      .filter((entry) => entry.groups.includes(group))
      .map((entry) => entry.canonicalName);
  const general = names('GENERAL');
  return {
    General: general,
    Science: Array.from(new Set([...general, ...names('SCIENCE')])),
    'Arts & Humanities': Array.from(new Set([...general, ...names('ARTS')])),
    'Social Science': Array.from(new Set([...general, ...names('SOCIAL_SCIENCE'), ...names('ARTS').filter((name) => ['Government', 'Nigerian History', 'History'].includes(name))])),
    Commercial: Array.from(new Set([...general, ...names('COMMERCIAL')])),
    'Technical / Vocational': Array.from(new Set([...general, ...names('VOCATIONAL'), ...names('TECHNICAL')])),
  };
}

/** WAEC catalogue (2026–2027). WAEC and NECO are separate catalogues; never copy one into the other. */
export const waecSubjectCatalog: Record<SecondarySubjectTrack, string[]> = trackCatalogue('WAEC');

/** NECO catalogue (independent from WAEC). */
export const necoSubjectCatalog: Record<SecondarySubjectTrack, string[]> = trackCatalogue('NECO');

/**
 * Legacy shared secondary catalogue, kept for backwards compatibility.
 * It is the WAEC catalogue; NECO setup must use `necoSubjectCatalog`.
 */
export const secondarySubjectCatalog: Record<SecondarySubjectTrack, string[]> = waecSubjectCatalog;

export const waecSchoolSubjects = Array.from(new Set(Object.values(waecSubjectCatalog).flat()));
export const necoSchoolSubjects = Array.from(new Set(Object.values(necoSubjectCatalog).flat()));

export const secondarySchoolSubjects = waecSchoolSubjects;

export type PostUtmeSchool = {
  id: string;
  name: string;
  location: string;
  examLabel: string;
  subjects: string[];
  offersPostUtme: true;
};

/**
 * Schools in this starter catalogue are limited to institutions
 * with a Post-UTME practice profile. The list is an editable product data
 * source, not a claim that every school runs a screening exercise every year.
 */
export const postUtmeSchools: PostUtmeSchool[] = [
  { id: 'unilag', name: 'University of Lagos (UNILAG)', location: 'Lagos', examLabel: 'UNILAG Post-UTME practice', subjects: ['Use of English', 'Mathematics', 'General Knowledge'], offersPostUtme: true },
  { id: 'ui', name: 'University of Ibadan (UI)', location: 'Oyo', examLabel: 'UI Post-UTME practice', subjects: ['Use of English', 'Mathematics', 'General Studies'], offersPostUtme: true },
  { id: 'oau', name: 'Obafemi Awolowo University (OAU)', location: 'Osun', examLabel: 'OAU Post-UTME practice', subjects: ['Use of English', 'Mathematics', 'General Studies'], offersPostUtme: true },
  { id: 'uniben', name: 'University of Benin (UNIBEN)', location: 'Edo', examLabel: 'UNIBEN Post-UTME practice', subjects: ['Use of English', 'Mathematics', 'General Studies'], offersPostUtme: true },
  { id: 'unn', name: 'University of Nigeria, Nsukka (UNN)', location: 'Enugu', examLabel: 'UNN Post-UTME practice', subjects: ['Use of English', 'Mathematics', 'General Studies'], offersPostUtme: true },
  { id: 'abu', name: 'Ahmadu Bello University (ABU)', location: 'Kaduna', examLabel: 'ABU Post-UTME practice', subjects: ['Use of English', 'Mathematics', 'General Studies'], offersPostUtme: true },
  { id: 'futa', name: 'Federal University of Technology, Akure (FUTA)', location: 'Ondo', examLabel: 'FUTA Post-UTME practice', subjects: ['Use of English', 'Mathematics', 'Physics', 'Chemistry'], offersPostUtme: true },
  { id: 'lasu', name: 'Lagos State University (LASU)', location: 'Lagos', examLabel: 'LASU screening practice', subjects: ['Use of English', 'Mathematics', 'General Studies'], offersPostUtme: true },
  { id: 'unilorin', name: 'University of Ilorin (UNILORIN)', location: 'Kwara', examLabel: 'UNILORIN Post-UTME practice', subjects: ['Use of English', 'Mathematics', 'General Studies'], offersPostUtme: true },
  { id: 'delsu', name: 'Delta State University (DELSU)', location: 'Delta', examLabel: 'DELSU Post-UTME practice', subjects: ['Use of English', 'Mathematics', 'General Studies'], offersPostUtme: true },
];

export type PastQuestionRecord = {
  id: string;
  title: string;
  exam: 'JAMB' | 'WAEC' | 'NECO' | 'Post-UTME';
  school: string;
  year: string;
  subjects: string;
  description: string;
  href: string;
};

export const pastQuestionLibrary: PastQuestionRecord[] = [
  { id: 'jamb-utme-core', title: 'JAMB UTME Core Practice Bank', exam: 'JAMB', school: 'JAMB / UTME', year: 'Practice set', subjects: 'Use of English, Mathematics, Biology, Chemistry, Physics', description: 'Timed questions organised around common UTME subject combinations.', href: '/cbt/setup/jamb' },
  { id: 'waec-ssce-core', title: 'WAEC SSCE Revision Bank', exam: 'WAEC', school: 'WAEC', year: 'Practice set', subjects: 'English, Mathematics and elective subjects', description: 'Choose the nine subjects you are preparing before opening the practice hall.', href: '/cbt/setup/waec' },
  { id: 'neco-ssce-core', title: 'NECO SSCE Revision Bank', exam: 'NECO', school: 'NECO', year: 'Practice set', subjects: 'English, Mathematics and elective subjects', description: 'Build a nine-subject NECO practice plan and revise at your pace.', href: '/cbt/setup/neco' },
  ...postUtmeSchools.map((school) => ({
    id: `post-utme-${school.id}`,
    title: school.examLabel,
    exam: 'Post-UTME' as const,
    school: school.name,
    year: 'Practice set',
    subjects: school.subjects.join(', '),
    description: `School-focused aptitude practice for ${school.location} applicants.`,
    href: `/cbt/setup/post-utme?school=${school.id}`,
  })),
];

export type AdmissionMethodProfile = {
  id: string;
  school: string;
  method: string;
  explanation: string;
  formula: '50-50' | '60-40' | '70-30' | 'jamb-only' | 'points';
  officialReminder: string;
};

export const admissionMethodProfiles: AdmissionMethodProfile[] = [
  { id: 'unilag', school: 'University of Lagos (UNILAG)', method: 'Institution-published screening aggregate', explanation: 'Use the current UNILAG screening notice for its exact UTME, O-Level and screening inputs. This calculator provides a planning estimate only.', formula: '50-50', officialReminder: 'Confirm the current UNILAG admission and screening brochure before relying on a score.' },
  { id: 'ui', school: 'University of Ibadan (UI)', method: 'Post-UTME screening aggregate', explanation: 'UI applicants should follow the university screening notice and the course-specific requirements. Do not assume a generic 50/50 formula is official.', formula: '60-40', officialReminder: 'Check the current UI admission portal for the active session’s weighting and cut-offs.' },
  { id: 'oau', school: 'Obafemi Awolowo University (OAU)', method: 'UTME plus institution screening profile', explanation: 'OAU admission planning should combine the current UTME threshold, screening requirements and course competitiveness.', formula: '60-40', officialReminder: 'Verify OAU’s current screening instructions and departmental requirements.' },
  { id: 'abu', school: 'Ahmadu Bello University (ABU)', method: 'UTME / screening requirements', explanation: 'Use ABU’s active admission notice to confirm whether screening scores, O-Level points or other checks apply to your programme.', formula: '70-30', officialReminder: 'Confirm the current ABU admission guide before submitting an application.' },
  { id: 'lasu', school: 'Lagos State University (LASU)', method: 'Screening and aggregate planning', explanation: 'LASU requirements can vary by programme and admission cycle. Use this estimate to compare scenarios, not as an official score.', formula: '50-50', officialReminder: 'Confirm LASU’s current screening formula and programme cut-off.' },
  { id: 'custom', school: 'My school is not listed', method: 'Enter the published method', explanation: 'Select the closest planning model, then replace it with the weights and requirements in your institution’s current admission notice.', formula: '50-50', officialReminder: 'The institution’s official portal and brochure always take priority.' },
];

/**
 * Study-material records are route cards, not document claims.
 *
 * There are no third-party document links (Scribd was removed entirely on
 * 2026-09-27): each record either routes into the first-party CBT practice
 * (`cbtHref`) or into EduReach's own material-request channel. When an admin
 * publishes real question content in the CBT catalogue, students reach it
 * without leaving EduReach.
 */
export type StudyMaterialRecord = {
  id: string;
  title: string;
  exam: PastQuestionRecord['exam'];
  school: string;
  /**
   * What actually exists for this record. `practice-only` means the CBT bank is
   * the real resource; `on-request` means no document is published and the
   * student can ask EduReach for one. Neither claims a PDF exists.
   */
  availability: 'practice-only' | 'on-request';
  subjects: string;
  description: string;
  cbtHref?: string;
};

export const studyMaterialLibrary: StudyMaterialRecord[] = [
  {
    id: 'materials-jamb-utme',
    title: 'JAMB UTME Past Questions & Study Materials',
    exam: 'JAMB',
    school: 'JAMB / UTME',
    availability: 'on-request',
    subjects: 'Use of English, Mathematics, Biology, Chemistry and Physics',
    description: 'Timed JAMB practice is available now. Request document materials through EduReach while the library is being configured.',
    cbtHref: '/cbt/setup/jamb',
  },
  {
    id: 'materials-waec-ssce',
    title: 'WAEC SSCE Past Questions & Study Materials',
    exam: 'WAEC',
    school: 'WAEC',
    availability: 'on-request',
    subjects: 'English, Mathematics and elective subjects',
    description: 'Timed practice is available now. Request document materials through EduReach while the library is being configured.',
    cbtHref: '/cbt/setup/waec',
  },
  {
    id: 'materials-neco-ssce',
    title: 'NECO SSCE Past Questions & Study Materials',
    exam: 'NECO',
    school: 'NECO',
    availability: 'on-request',
    subjects: 'English, Mathematics and elective subjects',
    description: 'Timed practice is available now. Request document materials through EduReach while the library is being configured.',
    cbtHref: '/cbt/setup/neco',
  },
  ...postUtmeSchools.map((school) => ({
    id: `materials-${school.id}`,
    title: `${school.name} Past Questions & Materials`,
    exam: 'Post-UTME' as const,
    school: school.name,
    availability: 'on-request' as const,
    subjects: school.subjects.join(', '),
    description: `Timed practice is available now. Request ${school.name} document materials through EduReach and confirm the current school notice before relying on any paper.`,
    cbtHref: school.offersPostUtme ? `/cbt/setup/post-utme?school=${school.id}` : undefined,
  })),
];
