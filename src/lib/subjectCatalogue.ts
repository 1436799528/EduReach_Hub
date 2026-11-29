/**
 * Examination subject catalogue — the single TypeScript authority for
 * JAMB / WAEC / NECO / Post-UTME subjects.
 *
 * Examination bodies are completely separate contexts: a subject existing in
 * JAMB does not make it a WAEC or NECO subject. Each body has its own
 * canonical records, aliases, groups and approval state. Post-UTME has no
 * national list at all — it is institution-specific (see
 * POST_UTME_INSTITUTION_SUBJECTS and the `post_utme_institution_subjects`
 * table).
 *
 * This module is pure (no I/O) so the simulator, the admin import pipeline,
 * course guidance and unit tests all resolve subjects through the same
 * functions. The database mirrors it: `cbt_subject_catalog` (canonical
 * rows), `cbt_subject_aliases`, `cbt_subject_groups`,
 * `course_subject_requirements` and `post_utme_institution_subjects`, with
 * `resolve_canonical_subject()` / `admin_subject_catalogue_audit()` as the
 * SQL counterparts. Slug keys (`canonicalKey`) are the join between the two:
 * `slugify()` here must stay byte-identical to `cbt_subject_slug()` in SQL.
 *
 * Approved + empty bank is a valid state (`BANK_EMPTY`): a subject is never
 * removed merely because it has zero questions.
 */

export type ExamBody = 'JAMB' | 'WAEC' | 'NECO' | 'POST-UTME';

export type SubjectGroup =
  | 'SCIENCE'
  | 'ARTS'
  | 'COMMERCIAL'
  | 'SOCIAL_SCIENCE'
  | 'TECHNICAL'
  | 'VOCATIONAL'
  | 'GENERAL'
  | 'OTHER';

export const SUBJECT_GROUPS: SubjectGroup[] = [
  'SCIENCE',
  'ARTS',
  'COMMERCIAL',
  'SOCIAL_SCIENCE',
  'TECHNICAL',
  'VOCATIONAL',
  'GENERAL',
  'OTHER',
];

/** Legacy `cbt_subject_catalog.subject_group` values, kept for backwards compatibility. */
export type LegacySubjectGroup = 'Science' | 'Arts' | 'Commercial' | 'Technical & Vocational';

export const LEGACY_GROUP_MAP: Record<SubjectGroup, LegacySubjectGroup> = {
  SCIENCE: 'Science',
  ARTS: 'Arts',
  COMMERCIAL: 'Commercial',
  SOCIAL_SCIENCE: 'Arts',
  TECHNICAL: 'Technical & Vocational',
  VOCATIONAL: 'Technical & Vocational',
  GENERAL: 'Science',
  OTHER: 'Science',
};

export type VerificationStatus = 'verified' | 'review' | 'future' | 'deprecated';

export type CanonicalSubject = {
  examBody: ExamBody;
  canonicalName: string;
  canonicalKey: string;
  groups: SubjectGroup[];
  compulsory: boolean;
  aliases: string[];
  verification: VerificationStatus;
  /** Approved for the current examination year (2026–2027 configuration). */
  approved: boolean;
  /** Active in the catalogue (selectable / importable). Future and review subjects are inactive. */
  active: boolean;
  effectiveFromYear?: number;
  source: string;
  notes?: string;
};

/** Slugify — must match `public.cbt_subject_slug()` in SQL exactly. */
export function slugify(value: string): string {
  return String(value || '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

function subject(
  examBody: ExamBody,
  canonicalName: string,
  groups: SubjectGroup[],
  options: Partial<CanonicalSubject> & { source: string } = { source: '' },
): CanonicalSubject {
  return {
    examBody,
    canonicalName,
    canonicalKey: slugify(canonicalName),
    groups,
    compulsory: options.compulsory ?? false,
    aliases: options.aliases ?? [],
    verification: options.verification ?? 'verified',
    approved: options.approved ?? true,
    active: options.active ?? true,
    effectiveFromYear: options.effectiveFromYear,
    source: options.source,
    notes: options.notes,
  };
}

const JAMB_SOURCE = 'JAMB UTME approved subject list (25 subjects, 2025/2026 registration exercise)';
const WAEC_SOURCE = 'WAEC WASSCE entry regulations / subject structure for 2026–2027 examinations';
const NECO_SOURCE = 'NECO SSCE examination timetable and subject regulations (2026)';

/* ------------------------------------------------------------------ */
/* JAMB — 25 approved UTME subjects (authoritative list).              */
/* ------------------------------------------------------------------ */

export const JAMB_SUBJECTS: CanonicalSubject[] = [
  subject('JAMB', 'Agriculture', ['SCIENCE'], {
    source: JAMB_SOURCE,
    aliases: ['Agricultural Science', 'Agriculture Science'],
    notes: 'JAMB brochure name is Agriculture; Agricultural Science is the common import/search variant.',
  }),
  subject('JAMB', 'Arabic', ['ARTS'], { source: JAMB_SOURCE }),
  subject('JAMB', 'Art', ['ARTS'], {
    source: JAMB_SOURCE,
    aliases: ['Visual Art', 'Visual Arts', 'Fine Art'],
    notes: 'Art is the JAMB subject; Visual Art / Fine Art spellings resolve here within JAMB only.',
  }),
  subject('JAMB', 'Biology', ['SCIENCE'], { source: JAMB_SOURCE }),
  subject('JAMB', 'Chemistry', ['SCIENCE'], { source: JAMB_SOURCE }),
  subject('JAMB', 'Christian Religious Studies', ['ARTS'], {
    source: JAMB_SOURCE,
    aliases: ['CRS', 'CRK', 'Christian Religious Knowledge'],
  }),
  subject('JAMB', 'Commerce', ['COMMERCIAL'], { source: JAMB_SOURCE }),
  subject('JAMB', 'Computer Studies', ['SCIENCE', 'TECHNICAL'], {
    source: JAMB_SOURCE,
    aliases: ['Computer', 'Computer Science'],
    notes: 'Computer Studies is the JAMB subject (added 2025/2026); Computer is a short import variant.',
  }),
  subject('JAMB', 'Economics', ['COMMERCIAL', 'SOCIAL_SCIENCE'], { source: JAMB_SOURCE }),
  subject('JAMB', 'French', ['ARTS'], { source: JAMB_SOURCE }),
  subject('JAMB', 'Geography', ['SCIENCE', 'SOCIAL_SCIENCE'], { source: JAMB_SOURCE }),
  subject('JAMB', 'Government', ['ARTS', 'SOCIAL_SCIENCE', 'COMMERCIAL'], { source: JAMB_SOURCE }),
  subject('JAMB', 'Hausa', ['ARTS'], { source: JAMB_SOURCE }),
  subject('JAMB', 'History', ['ARTS', 'SOCIAL_SCIENCE'], { source: JAMB_SOURCE }),
  subject('JAMB', 'Home Economics', ['SCIENCE', 'VOCATIONAL'], { source: JAMB_SOURCE }),
  subject('JAMB', 'Igbo', ['ARTS'], { source: JAMB_SOURCE }),
  subject('JAMB', 'Islamic Studies', ['ARTS'], {
    source: JAMB_SOURCE,
    aliases: ['IRS', 'IRK', 'Islamic Religious Studies', 'Islamic Religious Knowledge'],
  }),
  subject('JAMB', 'Literature-in-English', ['ARTS'], {
    source: JAMB_SOURCE,
    aliases: ['Literature in English', 'Literature in English Language', 'Literature'],
  }),
  subject('JAMB', 'Mathematics', ['SCIENCE'], {
    source: JAMB_SOURCE,
    aliases: ['Maths', 'General Mathematics'],
  }),
  subject('JAMB', 'Music', ['ARTS'], { source: JAMB_SOURCE }),
  subject('JAMB', 'Physics', ['SCIENCE'], { source: JAMB_SOURCE }),
  subject('JAMB', 'Physical and Health Education', ['SCIENCE'], {
    source: JAMB_SOURCE,
    aliases: ['PHE', 'Physical Health Education', 'Physical Education'],
    notes: 'Single JAMB subject (added 2025/2026). Must not be split into unrelated subjects.',
  }),
  subject('JAMB', 'Principles of Accounts', ['COMMERCIAL'], {
    source: JAMB_SOURCE,
    aliases: ['Principles of Accounting', 'Principles of Account', 'Principles of Accounts'],
  }),
  subject('JAMB', 'Use of English', ['GENERAL'], {
    source: JAMB_SOURCE,
    compulsory: true,
    aliases: ['English', 'English Language'],
    notes: 'Compulsory for every JAMB candidate. English / English Language are JAMB-context aliases only; they are not separate JAMB subjects.',
  }),
  subject('JAMB', 'Yoruba', ['ARTS'], { source: JAMB_SOURCE }),
];

/** JAMB names seen in legacy data that are NOT approved JAMB subjects. */
export const JAMB_INVALID: CanonicalSubject[] = [
  subject('JAMB', 'Civic Education', ['GENERAL'], {
    source: JAMB_SOURCE,
    verification: 'deprecated',
    approved: false,
    active: false,
    notes: 'Not a JAMB UTME subject. Historical catalogue row; deactivated, questions quarantined, never silently remapped.',
  }),
  subject('JAMB', 'Further Mathematics', ['SCIENCE'], {
    source: JAMB_SOURCE,
    verification: 'deprecated',
    approved: false,
    active: false,
    notes: 'Not a JAMB UTME subject (WAEC/NECO subject).',
  }),
  subject('JAMB', 'Data Processing', ['TECHNICAL'], {
    source: JAMB_SOURCE,
    verification: 'deprecated',
    approved: false,
    active: false,
    notes: 'Not a JAMB UTME subject (WAEC/NECO subject).',
  }),
  subject('JAMB', 'Financial Accounting', ['COMMERCIAL'], {
    source: JAMB_SOURCE,
    verification: 'deprecated',
    approved: false,
    active: false,
    notes: 'Not a JAMB UTME subject. Do not silently remap to Principles of Accounts; reject with reason.',
  }),
  subject('JAMB', 'Marketing', ['COMMERCIAL'], {
    source: JAMB_SOURCE,
    verification: 'deprecated',
    approved: false,
    active: false,
    notes: 'Not a JAMB UTME subject (WAEC/NECO subject).',
  }),
  subject('JAMB', 'Business Studies', ['COMMERCIAL'], {
    source: JAMB_SOURCE,
    verification: 'deprecated',
    approved: false,
    active: false,
    notes: 'Not a JAMB UTME subject.',
  }),
  subject('JAMB', 'Basic Science', ['SCIENCE'], {
    source: JAMB_SOURCE,
    verification: 'deprecated',
    approved: false,
    active: false,
    notes: 'Not a JAMB UTME subject.',
  }),
  subject('JAMB', 'General Knowledge in Art', ['ARTS'], {
    source: JAMB_SOURCE,
    verification: 'deprecated',
    approved: false,
    active: false,
    notes: 'Not a JAMB UTME subject.',
  }),
  subject('JAMB', 'Cultural and Creative Arts', ['ARTS'], {
    source: JAMB_SOURCE,
    verification: 'deprecated',
    approved: false,
    active: false,
    notes: 'Not a JAMB UTME subject.',
  }),
  subject('JAMB', 'Store Keeping', ['COMMERCIAL'], {
    source: JAMB_SOURCE,
    verification: 'deprecated',
    approved: false,
    active: false,
    notes: 'Not a JAMB UTME subject.',
  }),
  subject('JAMB', 'CRS / IRS', ['ARTS'], {
    source: JAMB_SOURCE,
    verification: 'deprecated',
    approved: false,
    active: false,
    notes: 'Composite pseudo-subject from course guidance. Candidates choose Christian Religious Studies OR Islamic Studies; never a single subject.',
  }),
];

/* ------------------------------------------------------------------ */
/* WAEC — independent catalogue (2026–2027 configuration).             */
/* ------------------------------------------------------------------ */

export const WAEC_SUBJECTS: CanonicalSubject[] = [
  // Core (compulsory in 2026–2027: English Language + General Mathematics + one trade subject).
  subject('WAEC', 'English Language', ['GENERAL'], {
    source: WAEC_SOURCE,
    compulsory: true,
    aliases: ['English', 'Use of English'],
    notes: 'WAEC core subject. Use of English resolves here ONLY in WAEC import context; it is not a WAEC canonical name and must never be created as a WAEC subject.',
  }),
  subject('WAEC', 'General Mathematics', ['GENERAL'], {
    source: WAEC_SOURCE,
    compulsory: true,
    aliases: ['Mathematics', 'General Maths', 'Maths'],
  }),
  // Science / related.
  subject('WAEC', 'Biology', ['SCIENCE'], { source: WAEC_SOURCE }),
  subject('WAEC', 'Chemistry', ['SCIENCE'], { source: WAEC_SOURCE }),
  subject('WAEC', 'Physics', ['SCIENCE'], { source: WAEC_SOURCE }),
  subject('WAEC', 'Agricultural Science', ['SCIENCE'], {
    source: WAEC_SOURCE,
    aliases: ['Agriculture'],
  }),
  subject('WAEC', 'Further Mathematics', ['SCIENCE'], { source: WAEC_SOURCE }),
  subject('WAEC', 'Physical Education', ['SCIENCE'], { source: WAEC_SOURCE }),
  subject('WAEC', 'Health Education', ['SCIENCE'], { source: WAEC_SOURCE }),
  subject('WAEC', 'Foods & Nutrition', ['SCIENCE'], {
    source: WAEC_SOURCE,
    aliases: ['Foods and Nutrition', 'Food and Nutrition'],
  }),
  subject('WAEC', 'Geography', ['SCIENCE', 'SOCIAL_SCIENCE'], { source: WAEC_SOURCE }),
  subject('WAEC', 'Technical Drawing', ['SCIENCE', 'TECHNICAL'], { source: WAEC_SOURCE }),
  subject('WAEC', 'Computer Studies', ['SCIENCE', 'TECHNICAL'], { source: WAEC_SOURCE }),
  // Humanities / Arts.
  subject('WAEC', 'Nigerian History', ['ARTS'], {
    source: WAEC_SOURCE,
    aliases: ['History'],
    notes: 'WAEC subject is Nigerian History (distinct from JAMB History). History resolves here only in WAEC context.',
  }),
  subject('WAEC', 'Government', ['ARTS', 'SOCIAL_SCIENCE'], { source: WAEC_SOURCE }),
  subject('WAEC', 'Christian Religious Studies', ['ARTS'], {
    source: WAEC_SOURCE,
    aliases: ['CRS', 'CRK', 'Christian Religious Knowledge'],
  }),
  subject('WAEC', 'Islamic Studies', ['ARTS'], {
    source: WAEC_SOURCE,
    aliases: ['IRS', 'IRK', 'Islamic Religious Studies', 'Islamic Religious Knowledge'],
  }),
  subject('WAEC', 'Hausa', ['ARTS'], { source: WAEC_SOURCE }),
  subject('WAEC', 'Igbo', ['ARTS'], { source: WAEC_SOURCE }),
  subject('WAEC', 'Yoruba', ['ARTS'], { source: WAEC_SOURCE }),
  subject('WAEC', 'French', ['ARTS'], { source: WAEC_SOURCE }),
  subject('WAEC', 'Arabic', ['ARTS'], { source: WAEC_SOURCE }),
  subject('WAEC', 'Visual Art', ['ARTS'], {
    source: WAEC_SOURCE,
    aliases: ['Visual Arts', 'Fine Art'],
  }),
  subject('WAEC', 'Music', ['ARTS'], { source: WAEC_SOURCE }),
  subject('WAEC', 'Literature-in-English', ['ARTS'], {
    source: WAEC_SOURCE,
    aliases: ['Literature in English', 'Literature in English Language', 'Literature'],
  }),
  subject('WAEC', 'Home Management', ['ARTS'], { source: WAEC_SOURCE }),
  subject('WAEC', 'Catering Craft', ['ARTS', 'VOCATIONAL'], {
    source: WAEC_SOURCE,
    aliases: ['Catering Craft Practice'],
  }),
  // Business.
  subject('WAEC', 'Accounting', ['COMMERCIAL'], {
    source: WAEC_SOURCE,
    aliases: ['Financial Accounting'],
    notes: 'WAEC subject is Accounting; Financial Accounting resolves here only in WAEC context (NECO canonical is Financial Accounting).',
  }),
  subject('WAEC', 'Commerce', ['COMMERCIAL'], { source: WAEC_SOURCE }),
  subject('WAEC', 'Marketing', ['COMMERCIAL'], { source: WAEC_SOURCE }),
  subject('WAEC', 'Economics', ['COMMERCIAL', 'SOCIAL_SCIENCE'], { source: WAEC_SOURCE }),
  // Trade / vocational — the six streamlined WAEC trade subjects (2026–2027).
  subject('WAEC', 'Solar Photovoltaic Installation and Maintenance', ['VOCATIONAL'], {
    source: WAEC_SOURCE,
    aliases: ['Solar Photovoltaic Installation & Maintenance'],
  }),
  subject('WAEC', 'Fashion Design and Garment Making', ['VOCATIONAL'], {
    source: WAEC_SOURCE,
    aliases: ['Fashion Design & Garment Making', 'Garment Making'],
  }),
  subject('WAEC', 'Livestock Farming', ['VOCATIONAL'], {
    source: WAEC_SOURCE,
    aliases: ['Animal Husbandry'],
  }),
  subject('WAEC', 'Beauty and Cosmetology', ['VOCATIONAL'], {
    source: WAEC_SOURCE,
    aliases: ['Beauty & Cosmetology', 'Cosmetology'],
  }),
  subject('WAEC', 'Computer Hardware and GSM Repairs', ['VOCATIONAL', 'TECHNICAL'], {
    source: WAEC_SOURCE,
    aliases: ['Computer Hardware and GSM Repair', 'GSM Phone Repairs'],
  }),
  subject('WAEC', 'Horticulture and Crop Production', ['VOCATIONAL'], { source: WAEC_SOURCE }),
];

/** WAEC subjects that must NOT be active in 2026–2027 (future core + superseded/legacy). */
export const WAEC_FUTURE_AND_REVIEW: CanonicalSubject[] = [
  subject('WAEC', 'Citizenship and Heritage Studies', ['GENERAL'], {
    source: WAEC_SOURCE,
    verification: 'future',
    approved: false,
    active: false,
    effectiveFromYear: 2028,
    aliases: ['Citizenship Studies', 'Citizenship and Heritage Studies Education'],
    notes: 'Future WAEC core subject. Curriculum/syllabus still being developed; not examined until 2028. Must not be activated prematurely.',
  }),
  subject('WAEC', 'Digital Technologies', ['GENERAL', 'TECHNICAL'], {
    source: WAEC_SOURCE,
    verification: 'future',
    approved: false,
    active: false,
    effectiveFromYear: 2028,
    aliases: ['Digital Technology'],
    notes: 'Future WAEC core subject; not examined until 2028.',
  }),
  subject('WAEC', 'Civic Education', ['GENERAL'], {
    source: WAEC_SOURCE,
    verification: 'review',
    approved: false,
    active: false,
    notes: 'Superseded by Citizenship and Heritage Studies in the 2026 structure. Flagged for review; do not treat as approved without a verified current source.',
  }),
  subject('WAEC', 'Office Practice', ['COMMERCIAL'], {
    source: WAEC_SOURCE,
    verification: 'review',
    approved: false,
    active: false,
    notes: 'Appears in legacy WAEC combinations. Not in the verified 2026–2027 subject list; flagged for review.',
  }),
  // Legacy trade subjects (pre-streamlining). Retained as review rows so
  // historical questions are quarantined visibly, never silently approved.
  ...[
    'Auto Mechanics',
    'Auto Electrical Work',
    'Automobile Parts Merchandising',
    'Blocklaying and Concrete Work',
    'Bookkeeping',
    'Carpentry and Joinery',
    'Data Processing',
    'Dyeing and Bleaching',
    'Electrical Installation and Maintenance',
    'Fisheries',
    'Furniture Making',
    'Leather Goods Manufacturing',
    'Metal Work',
    'Painting and Decorating',
    'Photography',
    'Plumbing and Pipe Fitting',
    'Printing Craft Practice',
    'Radio, Television and Electrical Work',
    'Salesmanship',
    'Upholstery',
    'Welding and Fabrication',
    'Insurance',
  ].map((name) =>
    subject('WAEC', name, ['VOCATIONAL'], {
      source: WAEC_SOURCE,
      verification: 'review',
      approved: false,
      active: false,
      notes: 'Legacy WAEC trade subject (pre-streamlining). Not among the six current trade subjects; flagged for review before any activation.',
    }),
  ),
];

/* ------------------------------------------------------------------ */
/* NECO — independent catalogue (not a WAEC clone).                    */
/* ------------------------------------------------------------------ */

export const NECO_SUBJECTS: CanonicalSubject[] = [
  subject('NECO', 'English Language', ['GENERAL'], {
    source: NECO_SOURCE,
    compulsory: true,
    aliases: ['English', 'Use of English'],
    notes: 'NECO core subject. Use of English resolves here only in NECO import context.',
  }),
  subject('NECO', 'General Mathematics', ['GENERAL'], {
    source: NECO_SOURCE,
    compulsory: true,
    aliases: ['Mathematics', 'General Maths', 'Maths'],
  }),
  subject('NECO', 'Biology', ['SCIENCE'], { source: NECO_SOURCE }),
  subject('NECO', 'Chemistry', ['SCIENCE'], { source: NECO_SOURCE }),
  subject('NECO', 'Physics', ['SCIENCE'], { source: NECO_SOURCE }),
  subject('NECO', 'Agricultural Science', ['SCIENCE'], {
    source: NECO_SOURCE,
    aliases: ['Agriculture'],
  }),
  subject('NECO', 'Computer Studies', ['SCIENCE', 'TECHNICAL'], { source: NECO_SOURCE }),
  subject('NECO', 'Further Mathematics', ['SCIENCE'], { source: NECO_SOURCE }),
  subject('NECO', 'Geography', ['SCIENCE', 'SOCIAL_SCIENCE'], { source: NECO_SOURCE }),
  subject('NECO', 'Health Education', ['SCIENCE'], {
    source: NECO_SOURCE,
    aliases: ['Health Science'],
  }),
  subject('NECO', 'Physical Education', ['SCIENCE'], { source: NECO_SOURCE }),
  subject('NECO', 'Foods & Nutrition', ['SCIENCE'], {
    source: NECO_SOURCE,
    aliases: ['Foods and Nutrition', 'Food and Nutrition'],
  }),
  subject('NECO', 'Home Management', ['ARTS'], { source: NECO_SOURCE }),
  subject('NECO', 'Technical Drawing', ['SCIENCE', 'TECHNICAL'], { source: NECO_SOURCE }),
  subject('NECO', 'Christian Religious Studies', ['ARTS'], {
    source: NECO_SOURCE,
    aliases: ['CRS', 'CRK', 'Christian Religious Knowledge'],
  }),
  subject('NECO', 'Islamic Studies', ['ARTS'], {
    source: NECO_SOURCE,
    aliases: ['IRS', 'IRK', 'Islamic Religious Studies', 'Islamic Religious Knowledge'],
  }),
  subject('NECO', 'Government', ['ARTS', 'SOCIAL_SCIENCE'], { source: NECO_SOURCE }),
  subject('NECO', 'Nigerian History', ['ARTS'], {
    source: NECO_SOURCE,
    aliases: ['History'],
  }),
  subject('NECO', 'Literature-in-English', ['ARTS'], {
    source: NECO_SOURCE,
    aliases: ['Literature in English', 'Literature in English Language', 'Literature'],
  }),
  subject('NECO', 'Hausa', ['ARTS'], { source: NECO_SOURCE }),
  subject('NECO', 'Igbo', ['ARTS'], { source: NECO_SOURCE }),
  subject('NECO', 'Yoruba', ['ARTS'], { source: NECO_SOURCE }),
  subject('NECO', 'Arabic', ['ARTS'], { source: NECO_SOURCE }),
  subject('NECO', 'French', ['ARTS'], { source: NECO_SOURCE }),
  subject('NECO', 'Visual Arts', ['ARTS'], {
    source: NECO_SOURCE,
    aliases: ['Visual Art', 'Fine Art'],
    notes: 'NECO canonical is Visual Arts (plural), distinct from WAEC Visual Art.',
  }),
  subject('NECO', 'Music', ['ARTS'], { source: NECO_SOURCE }),
  subject('NECO', 'Economics', ['COMMERCIAL', 'SOCIAL_SCIENCE'], { source: NECO_SOURCE }),
  subject('NECO', 'Commerce', ['COMMERCIAL'], { source: NECO_SOURCE }),
  subject('NECO', 'Financial Accounting', ['COMMERCIAL'], {
    source: NECO_SOURCE,
    aliases: ['Accounting'],
    notes: 'NECO canonical is Financial Accounting, distinct from WAEC Accounting.',
  }),
  subject('NECO', 'Insurance', ['COMMERCIAL'], { source: NECO_SOURCE }),
  subject('NECO', 'Store Management', ['COMMERCIAL'], {
    source: NECO_SOURCE,
    aliases: ['Store Keeping'],
  }),
  subject('NECO', 'Auto Parts Merchandising', ['VOCATIONAL'], {
    source: NECO_SOURCE,
    aliases: ['Automobile Parts Merchandising'],
  }),
  subject('NECO', 'Electronics', ['VOCATIONAL', 'TECHNICAL'], {
    source: NECO_SOURCE,
    aliases: ['Basic Electronics'],
  }),
  subject('NECO', 'Basic Electricity', ['VOCATIONAL', 'TECHNICAL'], { source: NECO_SOURCE }),
  subject('NECO', 'Metalwork', ['VOCATIONAL'], {
    source: NECO_SOURCE,
    aliases: ['Metal Work'],
  }),
  subject('NECO', 'Woodwork', ['VOCATIONAL'], {
    source: NECO_SOURCE,
    aliases: ['Machine Woodworking', 'Carpentry and Joinery'],
  }),
  // Additional subjects explicitly confirmed by the NECO 2026 timetable/guides.
  subject('NECO', 'Civic Education', ['GENERAL'], { source: NECO_SOURCE }),
  subject('NECO', 'Marketing', ['COMMERCIAL'], { source: NECO_SOURCE }),
  subject('NECO', 'Office Practice', ['COMMERCIAL'], { source: NECO_SOURCE }),
  subject('NECO', 'History', ['ARTS'], { source: NECO_SOURCE }),
  subject('NECO', 'Animal Husbandry', ['VOCATIONAL'], { source: NECO_SOURCE }),
  subject('NECO', 'Data Processing', ['TECHNICAL'], { source: NECO_SOURCE }),
  subject('NECO', 'Building Construction', ['VOCATIONAL'], { source: NECO_SOURCE }),
  subject('NECO', 'Auto Mechanics', ['VOCATIONAL'], { source: NECO_SOURCE }),
  subject('NECO', 'Electrical Installation and Maintenance', ['VOCATIONAL'], { source: NECO_SOURCE }),
  subject('NECO', 'Garment Making', ['VOCATIONAL'], { source: NECO_SOURCE }),
];

/** NECO names seen in legacy data that cannot be verified as approved. */
export const NECO_REVIEW: CanonicalSubject[] = [
  subject('NECO', 'Basic Science', ['SCIENCE'], {
    source: NECO_SOURCE,
    verification: 'review',
    approved: false,
    active: false,
    notes: 'Not confirmed in the current NECO SSCE subject list; flagged for review.',
  }),
  subject('NECO', 'Basic Technology', ['TECHNICAL'], {
    source: NECO_SOURCE,
    verification: 'review',
    approved: false,
    active: false,
    notes: 'Not confirmed in the current NECO SSCE subject list; flagged for review.',
  }),
  subject('NECO', 'Computer Science', ['SCIENCE', 'TECHNICAL'], {
    source: NECO_SOURCE,
    verification: 'review',
    approved: false,
    active: false,
    notes: 'NECO subject is Computer Studies. Computer Science is not silently remapped; flagged for review.',
  }),
  subject('NECO', 'General Knowledge in Art', ['ARTS'], {
    source: NECO_SOURCE,
    verification: 'review',
    approved: false,
    active: false,
    notes: 'Not confirmed in the current NECO SSCE subject list; flagged for review.',
  }),
  subject('NECO', 'Cultural and Creative Arts', ['ARTS'], {
    source: NECO_SOURCE,
    verification: 'review',
    approved: false,
    active: false,
    notes: 'Not confirmed in the current NECO SSCE subject list; flagged for review.',
  }),
  subject('NECO', 'Business Studies', ['COMMERCIAL'], {
    source: NECO_SOURCE,
    verification: 'review',
    approved: false,
    active: false,
    notes: 'Not confirmed in the current NECO SSCE subject list; flagged for review.',
  }),
  subject('NECO', 'Bookkeeping', ['COMMERCIAL'], {
    source: NECO_SOURCE,
    verification: 'review',
    approved: false,
    active: false,
    notes: 'Not confirmed in the current NECO SSCE subject list; flagged for review.',
  }),
  subject('NECO', 'Salesmanship', ['COMMERCIAL'], {
    source: NECO_SOURCE,
    verification: 'review',
    approved: false,
    active: false,
    notes: 'Not confirmed in the current NECO SSCE subject list; flagged for review.',
  }),
  subject('NECO', 'Entrepreneurship', ['COMMERCIAL'], {
    source: NECO_SOURCE,
    verification: 'review',
    approved: false,
    active: false,
    notes: 'Not confirmed in the current NECO SSCE subject list; flagged for review.',
  }),
  subject('NECO', 'Use of English', ['GENERAL'], {
    source: NECO_SOURCE,
    verification: 'deprecated',
    approved: false,
    active: false,
    notes: 'JAMB name. NECO canonical is English Language; Use of English is an import alias only, never a separate NECO subject.',
  }),
];

export const ALL_SUBJECTS: CanonicalSubject[] = [
  ...JAMB_SUBJECTS,
  ...JAMB_INVALID,
  ...WAEC_SUBJECTS,
  ...WAEC_FUTURE_AND_REVIEW,
  ...NECO_SUBJECTS,
  ...NECO_REVIEW,
];

export const SUBJECT_CATALOGUE = ALL_SUBJECTS;

export function subjectsForExam(examBody: ExamBody): CanonicalSubject[] {
  return ALL_SUBJECTS.filter((entry) => entry.examBody === examBody);
}

export function approvedSubjectsForExam(examBody: ExamBody): CanonicalSubject[] {
  return subjectsForExam(examBody).filter((entry) => entry.approved && entry.active);
}

export function subjectsForGroup(examBody: ExamBody, group: SubjectGroup): CanonicalSubject[] {
  return approvedSubjectsForExam(examBody).filter((entry) => entry.groups.includes(group));
}

export type ResolveResult =
  | { status: 'canonical'; subject: CanonicalSubject; viaAlias: false }
  | { status: 'alias'; subject: CanonicalSubject; viaAlias: true }
  | { status: 'invalid'; subject: CanonicalSubject; reason: string }
  | { status: 'unknown'; reason: string };

/**
 * Resolve a raw subject label (search, CSV/Excel/PDF import, admin editing,
 * simulator selection) to its canonical record within one examination body.
 * Aliases never create duplicate subjects. Ambiguous or unapproved names are
 * never silently remapped.
 */
export function resolveSubject(examBody: ExamBody, raw: string): ResolveResult {
  const key = slugify(raw);
  if (!key) return { status: 'unknown', reason: 'Subject is empty.' };
  const entries = subjectsForExam(examBody);
  const canonical = entries.find((entry) => entry.canonicalKey === key);
  if (canonical) {
    if (canonical.approved && canonical.active) {
      return { status: 'canonical', subject: canonical, viaAlias: false };
    }
    return {
      status: 'invalid',
      subject: canonical,
      reason:
        canonical.verification === 'future'
          ? `"${canonical.canonicalName}" is a future ${examBody} subject (from ${canonical.effectiveFromYear ?? 'a later year'}) and is not approved in the current catalogue.`
          : `"${canonical.canonicalName}" is not an approved ${examBody} subject in the current catalogue.`,
    };
  }
  const aliased = entries.find((entry) => entry.aliases.some((alias) => slugify(alias) === key));
  if (aliased) {
    if (aliased.approved && aliased.active) {
      return { status: 'alias', subject: aliased, viaAlias: true };
    }
    return {
      status: 'invalid',
      subject: aliased,
      reason: `"${raw.trim()}" is not an approved ${examBody} subject in the current catalogue.`,
    };
  }
  // Cross-exam hint: the name is a real subject, but for a different body.
  const other = ALL_SUBJECTS.find(
    (entry) =>
      entry.examBody !== examBody &&
      entry.approved &&
      (entry.canonicalKey === key || entry.aliases.some((alias) => slugify(alias) === key)),
  );
  if (other) {
    return {
      status: 'invalid',
      subject: other,
      reason: `"${raw.trim()}" is not an approved ${examBody} subject in the current catalogue. It is a ${other.examBody} subject ("${other.canonicalName}").`,
    };
  }
  return {
    status: 'unknown',
    reason: `"${raw.trim()}" is not a recognised ${examBody} subject. Choose an approved ${examBody} subject or add it to the catalogue first.`,
  };
}

export function isApprovedForExam(examBody: ExamBody, raw: string): boolean {
  const result = resolveSubject(examBody, raw);
  return result.status === 'canonical' || result.status === 'alias';
}

/**
 * Import validation: raw subject → alias normalisation → canonical subject →
 * exam-body validation → approve / reject. Rejection always carries a clear,
 * actionable reason; nothing is silently assigned to another subject.
 */
export function validateSubjectForImport(
  examBody: ExamBody,
  raw: string,
): { ok: true; canonicalName: string; canonicalKey: string; viaAlias: boolean } | { ok: false; error: string } {
  const result = resolveSubject(examBody, raw);
  if (result.status === 'canonical' || result.status === 'alias') {
    return {
      ok: true,
      canonicalName: result.subject.canonicalName,
      canonicalKey: result.subject.canonicalKey,
      viaAlias: result.viaAlias,
    };
  }
  if (result.status === 'invalid') {
    // Give the exact wording the task requires for the classic mistake.
    if (examBody !== 'JAMB' && slugify(raw) === 'use-of-english') {
      return { ok: false, error: `"Use of English" is not an approved ${examBody} subject in the current catalogue. Use "${examBody === 'WAEC' || examBody === 'NECO' ? 'English Language' : 'the institution-approved subject'}" instead.` };
    }
    return { ok: false, error: result.reason };
  }
  return { ok: false, error: result.reason };
}

/* ------------------------------------------------------------------ */
/* Course / department subject mapping (JAMB requirements).            */
/* ------------------------------------------------------------------ */

export type CourseRequirement = {
  courseName: string;
  department: string;
  facultyField: string;
  academicGroup: SubjectGroup | 'ENGINEERING' | 'MEDICINE' | 'EDUCATION';
  examBody: 'JAMB';
  requiredSubjects: string[];
  notes?: string;
};

const CRS_OR_IRS_NOTE = 'Candidates choose Christian Religious Studies OR Islamic Studies (listed as Christian Religious Studies).';

export const COURSE_REQUIREMENTS: CourseRequirement[] = [
  { courseName: 'Medicine and Surgery', department: 'Medicine & Health', facultyField: 'Medicine', academicGroup: 'MEDICINE', examBody: 'JAMB', requiredSubjects: ['Use of English', 'Biology', 'Chemistry', 'Physics'] },
  { courseName: 'Nursing Science', department: 'Medicine & Health', facultyField: 'Medicine', academicGroup: 'MEDICINE', examBody: 'JAMB', requiredSubjects: ['Use of English', 'Biology', 'Chemistry', 'Physics'] },
  { courseName: 'Medical Laboratory Science', department: 'Medicine & Health', facultyField: 'Medicine', academicGroup: 'MEDICINE', examBody: 'JAMB', requiredSubjects: ['Use of English', 'Biology', 'Chemistry', 'Physics'] },
  { courseName: 'Pharmacy', department: 'Medicine & Health', facultyField: 'Medicine', academicGroup: 'MEDICINE', examBody: 'JAMB', requiredSubjects: ['Use of English', 'Biology', 'Chemistry', 'Physics'] },
  { courseName: 'Biochemistry', department: 'Science', facultyField: 'Science', academicGroup: 'SCIENCE', examBody: 'JAMB', requiredSubjects: ['Use of English', 'Biology', 'Chemistry', 'Physics'] },
  { courseName: 'Microbiology', department: 'Science', facultyField: 'Science', academicGroup: 'SCIENCE', examBody: 'JAMB', requiredSubjects: ['Use of English', 'Biology', 'Chemistry', 'Physics'] },
  { courseName: 'Physics', department: 'Science', facultyField: 'Science', academicGroup: 'SCIENCE', examBody: 'JAMB', requiredSubjects: ['Use of English', 'Mathematics', 'Physics', 'Chemistry'] },
  { courseName: 'Chemistry', department: 'Science', facultyField: 'Science', academicGroup: 'SCIENCE', examBody: 'JAMB', requiredSubjects: ['Use of English', 'Mathematics', 'Chemistry', 'Physics'] },
  { courseName: 'Mathematics', department: 'Science', facultyField: 'Science', academicGroup: 'SCIENCE', examBody: 'JAMB', requiredSubjects: ['Use of English', 'Mathematics', 'Physics', 'Chemistry'] },
  { courseName: 'Computer Science', department: 'Science', facultyField: 'Science', academicGroup: 'SCIENCE', examBody: 'JAMB', requiredSubjects: ['Use of English', 'Mathematics', 'Physics', 'Chemistry'], notes: 'Computer Studies is an approved alternative third subject where the institution requires it.' },
  { courseName: 'Statistics', department: 'Science', facultyField: 'Science', academicGroup: 'SCIENCE', examBody: 'JAMB', requiredSubjects: ['Use of English', 'Mathematics', 'Physics', 'Economics'] },
  { courseName: 'Civil Engineering', department: 'Engineering', facultyField: 'Engineering', academicGroup: 'ENGINEERING', examBody: 'JAMB', requiredSubjects: ['Use of English', 'Mathematics', 'Physics', 'Chemistry'] },
  { courseName: 'Electrical / Electronics Engineering', department: 'Engineering', facultyField: 'Engineering', academicGroup: 'ENGINEERING', examBody: 'JAMB', requiredSubjects: ['Use of English', 'Mathematics', 'Physics', 'Chemistry'] },
  { courseName: 'Mechanical Engineering', department: 'Engineering', facultyField: 'Engineering', academicGroup: 'ENGINEERING', examBody: 'JAMB', requiredSubjects: ['Use of English', 'Mathematics', 'Physics', 'Chemistry'] },
  { courseName: 'Chemical Engineering', department: 'Engineering', facultyField: 'Engineering', academicGroup: 'ENGINEERING', examBody: 'JAMB', requiredSubjects: ['Use of English', 'Mathematics', 'Physics', 'Chemistry'] },
  { courseName: 'Architecture', department: 'Engineering', facultyField: 'Engineering', academicGroup: 'ENGINEERING', examBody: 'JAMB', requiredSubjects: ['Use of English', 'Mathematics', 'Physics', 'Chemistry'] },
  { courseName: 'Accounting', department: 'Commercial', facultyField: 'Management Sciences', academicGroup: 'COMMERCIAL', examBody: 'JAMB', requiredSubjects: ['Use of English', 'Mathematics', 'Economics', 'Government'], notes: 'Principles of Accounts may be required by some institutions in place of Government; confirm the current brochure.' },
  { courseName: 'Business Administration', department: 'Commercial', facultyField: 'Management Sciences', academicGroup: 'COMMERCIAL', examBody: 'JAMB', requiredSubjects: ['Use of English', 'Mathematics', 'Economics', 'Government'] },
  { courseName: 'Banking and Finance', department: 'Commercial', facultyField: 'Management Sciences', academicGroup: 'COMMERCIAL', examBody: 'JAMB', requiredSubjects: ['Use of English', 'Mathematics', 'Economics', 'Government'] },
  { courseName: 'Marketing', department: 'Commercial', facultyField: 'Management Sciences', academicGroup: 'COMMERCIAL', examBody: 'JAMB', requiredSubjects: ['Use of English', 'Mathematics', 'Economics', 'Commerce'] },
  { courseName: 'Economics', department: 'Social Science', facultyField: 'Social Sciences', academicGroup: 'SOCIAL_SCIENCE', examBody: 'JAMB', requiredSubjects: ['Use of English', 'Mathematics', 'Economics', 'Government'] },
  { courseName: 'Political Science', department: 'Social Science', facultyField: 'Social Sciences', academicGroup: 'SOCIAL_SCIENCE', examBody: 'JAMB', requiredSubjects: ['Use of English', 'Government', 'Economics', 'History'] },
  { courseName: 'Mass Communication', department: 'Social Science', facultyField: 'Social Sciences', academicGroup: 'SOCIAL_SCIENCE', examBody: 'JAMB', requiredSubjects: ['Use of English', 'Literature-in-English', 'Government', 'Economics'] },
  { courseName: 'Psychology', department: 'Social Science', facultyField: 'Social Sciences', academicGroup: 'SOCIAL_SCIENCE', examBody: 'JAMB', requiredSubjects: ['Use of English', 'Biology', 'Economics', 'Government'] },
  { courseName: 'Sociology', department: 'Social Science', facultyField: 'Social Sciences', academicGroup: 'SOCIAL_SCIENCE', examBody: 'JAMB', requiredSubjects: ['Use of English', 'Government', 'Economics', 'Biology'] },
  { courseName: 'Law', department: 'Arts & Humanities', facultyField: 'Law', academicGroup: 'ARTS', examBody: 'JAMB', requiredSubjects: ['Use of English', 'Literature-in-English', 'Government', 'Christian Religious Studies'], notes: CRS_OR_IRS_NOTE },
  { courseName: 'English and Literary Studies', department: 'Arts & Humanities', facultyField: 'Arts', academicGroup: 'ARTS', examBody: 'JAMB', requiredSubjects: ['Use of English', 'Literature-in-English', 'Government', 'Christian Religious Studies'], notes: CRS_OR_IRS_NOTE },
  { courseName: 'History and International Studies', department: 'Arts & Humanities', facultyField: 'Arts', academicGroup: 'ARTS', examBody: 'JAMB', requiredSubjects: ['Use of English', 'History', 'Government', 'Literature-in-English'] },
  { courseName: 'Theatre and Film Studies', department: 'Arts & Humanities', facultyField: 'Arts', academicGroup: 'ARTS', examBody: 'JAMB', requiredSubjects: ['Use of English', 'Literature-in-English', 'Government', 'Christian Religious Studies'], notes: CRS_OR_IRS_NOTE },
  { courseName: 'Education and Biology', department: 'Education', facultyField: 'Education', academicGroup: 'EDUCATION', examBody: 'JAMB', requiredSubjects: ['Use of English', 'Biology', 'Chemistry', 'Physics'] },
  { courseName: 'Education and English', department: 'Education', facultyField: 'Education', academicGroup: 'EDUCATION', examBody: 'JAMB', requiredSubjects: ['Use of English', 'Literature-in-English', 'Government', 'Christian Religious Studies'], notes: CRS_OR_IRS_NOTE },
  { courseName: 'Business Education', department: 'Education', facultyField: 'Education', academicGroup: 'EDUCATION', examBody: 'JAMB', requiredSubjects: ['Use of English', 'Mathematics', 'Economics', 'Government'] },
];

/** Every required subject in every course mapping must be an approved JAMB subject. */
export function validateCourseRequirements(): Array<{ courseName: string; subject: string; error: string }> {
  const problems: Array<{ courseName: string; subject: string; error: string }> = [];
  for (const course of COURSE_REQUIREMENTS) {
    for (const required of course.requiredSubjects) {
      const result = validateSubjectForImport('JAMB', required);
      if (!result.ok) problems.push({ courseName: course.courseName, subject: required, error: result.error });
    }
  }
  return problems;
}

/* ------------------------------------------------------------------ */
/* Post-UTME — institution-specific (no national list).                */
/* ------------------------------------------------------------------ */

export type PostUtmeInstitutionSubjects = {
  institutionKey: string;
  institutionName: string;
  subjects: string[];
  notes?: string;
};

/**
 * Starter institution configurations. These mirror the institutions the
 * platform already offers Post-UTME practice for. They are per-institution
 * practice subjects, not a national catalogue: each institution's list is
 * independent, and the database table `post_utme_institution_subjects` is
 * authoritative once configured. Institutions without a row here have no
 * approved Post-UTME subjects and must not be offered as configured.
 */
export const POST_UTME_INSTITUTION_SUBJECTS: PostUtmeInstitutionSubjects[] = [
  { institutionKey: 'unilag', institutionName: 'University of Lagos (UNILAG)', subjects: ['Use of English', 'Mathematics', 'General Knowledge'] },
  { institutionKey: 'ui', institutionName: 'University of Ibadan (UI)', subjects: ['Use of English', 'Mathematics', 'General Studies'] },
  { institutionKey: 'oau', institutionName: 'Obafemi Awolowo University (OAU)', subjects: ['Use of English', 'Mathematics', 'General Studies'] },
  { institutionKey: 'uniben', institutionName: 'University of Benin (UNIBEN)', subjects: ['Use of English', 'Mathematics', 'General Studies'] },
  { institutionKey: 'unn', institutionName: 'University of Nigeria, Nsukka (UNN)', subjects: ['Use of English', 'Mathematics', 'General Studies'] },
  { institutionKey: 'abu', institutionName: 'Ahmadu Bello University (ABU)', subjects: ['Use of English', 'Mathematics', 'General Studies'] },
  { institutionKey: 'futa', institutionName: 'Federal University of Technology, Akure (FUTA)', subjects: ['Use of English', 'Mathematics', 'Physics', 'Chemistry'] },
  { institutionKey: 'lasu', institutionName: 'Lagos State University (LASU)', subjects: ['Use of English', 'Mathematics', 'General Studies'] },
  { institutionKey: 'unilorin', institutionName: 'University of Ilorin (UNILORIN)', subjects: ['Use of English', 'Mathematics', 'General Studies'] },
  { institutionKey: 'delsu', institutionName: 'Delta State University (DELSU)', subjects: ['Use of English', 'Mathematics', 'General Studies'] },
];

export function isPostUtmeSubjectApproved(institutionKey: string, raw: string): boolean {
  const institution = POST_UTME_INSTITUTION_SUBJECTS.find((entry) => entry.institutionKey === institutionKey);
  if (!institution) return false;
  const key = slugify(raw);
  return institution.subjects.some((name) => slugify(name) === key);
}

/** Audit status for one catalogue row given its live question count. */
export function auditStatus(entry: CanonicalSubject, questionCount: number): 'READY' | 'BANK_EMPTY' | 'INVALID' | 'FUTURE' | 'REVIEW' {
  if (!entry.approved || !entry.active) {
    if (entry.verification === 'future') return 'FUTURE';
    if (entry.verification === 'review') return 'REVIEW';
    return 'INVALID';
  }
  return questionCount > 0 ? 'READY' : 'BANK_EMPTY';
}
