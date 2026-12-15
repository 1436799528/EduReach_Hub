import { ArrowRight, BookOpen, Calculator, Clock3, Info, Lock, RotateCcw, ShieldCheck, X } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import HubLayout from '../src/components/HubLayout';
import CardIdentityMark from '../src/components/CardIdentityMark';
import { ErrorState, InlineNotice, LoadingState } from '../src/components/AsyncState';
import WaveLoader from '../src/components/WaveLoader';
import {
  jambSubjectCatalog,
  secondarySubjectCatalog,
  secondarySchoolSubjects,
  type ExamSetupKey,
} from '../src/data/examPreparation';
import { fetchCbtBank, fetchCbtExams, fetchCbtExamsWithAvailability, fetchCbtSubjectCatalog, fetchPastQuestionResources, startConfiguredCbt, trackEvent, type CbtBankPayload, type CbtSubjectCatalogEntry, type PastQuestionResource } from '../src/lib/api';
import { useAuth } from '../src/lib/auth';
import { usePendingPhase } from '../src/lib/usePendingPhase';
import { isSupabaseConfigured } from '../src/lib/supabase';
import { fetchPostUtmeDirectory, type PostUtmeSchool } from '../src/lib/institutions/repository';
import { userFacingError } from '../lib/errors';
import { navigateInApp } from '../src/lib/navigation';
import { readCbtRecoveryJournal, writeCbtRecoveryJournal } from '../src/lib/cbtRecoveryJournal';
import './ExamSetupPage.css';
import {
  DEFAULT_CBT_LIMITS,
  compulsorySubjectKeys,
  describeSession,
  durationForQuestionCount,
  isEnglishSubject,
  mockCombinationError,
  mockDurationMinutes,
  mockPaperError,
  mockPaperFor,
  jambSubjectsForGroup,
  normalizeSubject,
  paperStandardFor,
  previewPlan,
  questionCountOptions,
  resolveSetupExam,
  subjectLimitFor,
  validateSession,
  type CatalogExam,
  type CbtMode,
} from '../src/lib/cbt-config';

type SetupCopy = {
  eyebrow: string;
  title: string;
  intro: string;
  duration: string;
  logo: string;
};

// `duration` is only the unconfigured-local-preview label. When a backend is
// configured the setup page shows the exam's real configured default duration
// from the CBT catalogue - never a hard-coded time.
const setupCopy: Record<ExamSetupKey, SetupCopy> = {
  jamb: {
    eyebrow: 'Practice or mock',
    title: 'Set up your JAMB practice or mock',
    intro: 'Choose four subjects, including Use of English, and how many questions you want. Time follows the exam pace.',
    duration: 'Practice session',
    logo: '/icons/brands/jamb.png',
  },
  waec: {
    eyebrow: 'Practice or mock',
    title: 'Set up your WAEC practice or mock',
    intro: 'Choose a subject bank for objective practice. Paper structure varies by subject.',
    duration: 'Practice session',
    logo: '/icons/brands/waec.png',
  },
  neco: {
    eyebrow: 'Practice or mock',
    title: 'Set up your NECO practice or mock',
    intro: 'Choose a subject bank for practice. Paper structure varies by subject.',
    duration: 'Practice session',
    logo: '/icons/brands/neco.png',
  },
  'post-utme': {
    eyebrow: 'Practice or mock',
    title: 'Set up your Post-UTME practice or mock',
    intro: 'Practise your school’s screening subjects, or run a timed mock from its published subject list.',
    duration: 'Practice session',
    logo: '/icons/brands/jamb.png',
  },
};

export default function ExamSetupPage({ exam }: { exam: ExamSetupKey }) {
  const copy = setupCopy[exam];
  const { user } = useAuth();

  const [postUtmeInstitutions, setPostUtmeInstitutions] = useState<PostUtmeSchool[]>([]);
  const [postUtmeInstitutionId, setPostUtmeInstitutionId] = useState(() => new URLSearchParams(window.location.search).get('school') || '');
  const [postUtmePapers, setPostUtmePapers] = useState<PastQuestionResource[]>([]);
  const [postUtmePapersLoading, setPostUtmePapersLoading] = useState(false);
  const [targetExam, setTargetExam] = useState<CatalogExam | null>(null);
  const [catalogLoading, setCatalogLoading] = useState(true);
  const [catalogError, setCatalogError] = useState<unknown>(null);
  const [bank, setBank] = useState<CbtBankPayload | null>(null);
  const [bankError, setBankError] = useState<unknown>(null);
  const [databaseSubjects, setDatabaseSubjects] = useState<CbtSubjectCatalogEntry[]>([]);
  const [mode, setMode] = useState<CbtMode>(() => (new URLSearchParams(window.location.search).get('mode') === 'mock' ? 'mock' : 'practice'));

  // Practice configuration - the student's own session.
  const [practiceSubjects, setPracticeSubjects] = useState<string[]>([]);
  const [questionCount, setQuestionCount] = useState<number | null>(null);
  const [practiceTrack, setPracticeTrack] = useState<'General' | 'Science' | 'Commercial' | 'Arts' | 'Arts & Humanities' | 'Technical / Vocational'>(() => exam === 'jamb' ? 'Science' : 'General');

  const [submitting, setSubmitting] = useState(false);
  const [formError, setFormError] = useState('');
  const [instructionConfig, setInstructionConfig] = useState<Parameters<typeof startConfiguredCbt>[0] | null>(null);

  // UI-2: the screen only claims to be loading while something is genuinely in
  // flight, and it stops claiming it when the request settles or fails.
  const catalogPhase = usePendingPhase(catalogLoading);
  const bankLoading = Boolean(targetExam) && bank === null && bankError === null;
  const bankPhase = usePendingPhase(bankLoading);
  const startPhase = usePendingPhase(submitting);
  const setupWait = catalogLoading ? catalogPhase : bankPhase;

  const limits = bank?.limits || DEFAULT_CBT_LIMITS;
  const availability = bank?.subjects || [];
  // The bank's own exam body is authoritative; the route segment is the
  // fallback while the catalogue is still loading.
  const examBody = bank?.exam.examBody ?? exam;

  const loadBank = useCallback(async (examId: string) => {
    setBankError(null);
    setBank(null);
    try {
      const payload = await fetchCbtBank(examId);
      setBank(payload);
      return payload;
    } catch (error) {
      setBankError(error);
      return null;
    }
  }, []);

  const resolveCatalogAndBank = useCallback(async () => {
    setCatalogLoading(true);
    setCatalogError(null);
    try {
      const params = new URLSearchParams(window.location.search);
      const requestedId = params.get('exam');
      // Availability-aware catalogue (GET /api/cbt/exams): resolution needs
      // per-bank question/subject counts to deterministically pick a
      // startable bank instead of trusting row order. Local preview keeps
      // the direct-query fallback catalogue.
      const exams = (isSupabaseConfigured
        ? await fetchCbtExamsWithAvailability()
        : await fetchCbtExams());
      let eligibleExams = exams;
      if (exam === 'post-utme') {
        // A failed directory read must not take the whole setup screen with it.
        // An empty list is the honest state - no school can be served right
        // now - and the student keeps the instructions, the subject picker and
        // the rest of the page. It also keeps the rejection out of the console:
        // this was the only uncaught error the promoted browser coverage found.
        const schools = await fetchPostUtmeDirectory().catch(() => [] as PostUtmeSchool[]);
        // A school is only offered as a choice when EduReach can actually
        // serve it: either its published screening is paper-based and its
        // papers are listed below, or a real POST-UTME question bank exists
        // for this institution. Advertising a school with no bank would send
        // a student to a setup screen that cannot start.
        const playable = schools.filter((school) => (
          school.method === 'handwritten'
          || exams.some((item) => String(item.exam_body).toUpperCase() === 'POST-UTME' && item.institution_id === school.id)
        ));
        setPostUtmeInstitutions(playable);
        const selectedId = postUtmeInstitutionId && playable.some((school) => school.id === postUtmeInstitutionId)
          ? postUtmeInstitutionId
          : (params.get('school') && playable.some((school) => school.id === params.get('school')) ? params.get('school')! : playable[0]?.id || '');
        if (selectedId !== postUtmeInstitutionId) setPostUtmeInstitutionId(selectedId);
        const selectedSchool = playable.find((school) => school.id === selectedId);
        if (!selectedSchool) {
          setTargetExam(null); setBank(null); setPostUtmePapers([]);
          return;
        }
        if (selectedSchool.method === 'handwritten') {
          setTargetExam(null); setBank(null); setPostUtmePapersLoading(true);
          try {
            const library = await fetchPastQuestionResources({ exam: 'POST-UTME', institution: selectedSchool.id });
            setPostUtmePapers(library.items);
          } finally { setPostUtmePapersLoading(false); }
          return;
        }
        setPostUtmePapers([]);
        eligibleExams = exams.filter((item) => String(item.exam_body).toUpperCase() === 'POST-UTME' && item.institution_id === selectedSchool.id);
      }
      const resolved = resolveSetupExam(eligibleExams, exam, requestedId);
      setTargetExam(resolved);
      if (resolved) await loadBank(resolved.id);
    } catch (error) {
      setCatalogError(error);
    } finally {
      setCatalogLoading(false);
    }
  }, [exam, loadBank, postUtmeInstitutionId]);

  useEffect(() => { void resolveCatalogAndBank(); }, [resolveCatalogAndBank]);

  useEffect(() => {
    let current = true;
    const body = exam === 'post-utme' ? 'POST-UTME' : exam.toUpperCase();
    void fetchCbtSubjectCatalog(body)
      .then((items) => { if (current) setDatabaseSubjects(items); })
      .catch(() => { if (current) setDatabaseSubjects([]); });
    return () => { current = false; };
  }, [exam]);

  useEffect(() => {
    // AN-1: which exam bodies reach the setup wizard - the step before any
    // attempt starts, which is where a funnel loses people.
    trackEvent('cbt_setup_view', { metadata: { mode: exam } });
  }, [exam]);

  // The subject list is the bank's real content, so a student can never
  // configure a paper the bank cannot serve. When the bank loads, preselect a
  // sensible default rather than an empty form, and honour a `subjects` wish
  // passed by a deep link (for example from past questions) when the bank has
  // those subjects.
  //
  // A selection belongs to the bank it was made in. Switching bank (the
  // Post-UTME school selector does this) must not carry subjects across: the new
  // bank may not hold them, and the wizard would then argue with itself.
  const selectionBank = useRef<string | null>(null);
  const startRequestInFlight = useRef(false);
  useEffect(() => {
    if (!bank) return;
    const bankId = bank?.exam.id || '';
    const changedBank = selectionBank.current !== bankId;
    selectionBank.current = bankId;
    setPracticeSubjects((current) => {
      if (current.length && !changedBank) return current;
      const requested = (new URLSearchParams(window.location.search).get('subjects') || '')
        .split(/[|,;]/)
        .map((value) => value.trim())
        .filter(Boolean);
      const matched = requested.filter((subject) => availability.some(
        (entry) => normalizeSubject(entry.subject) === normalizeSubject(subject),
      )).map((subject) => availability.find((entry) => normalizeSubject(entry.subject) === normalizeSubject(subject))?.subject || subject);
      // The bank's own rule wins over the route segment: a deep link that
      // resolves a JAMB bank on another setup path must still pin its
      // compulsory subject.
      const compulsory = bank?.rules?.compulsorySubjects?.length
        ? bank.rules.compulsorySubjects.map(normalizeSubject)
        : compulsorySubjectKeys(examBody);
      const defaultSubjects = matched.length ? matched : (compulsory.length ? [] : availability.slice(0, Math.min(2, availability.length)).map((entry) => entry.subject));
      // Only bodies with a compulsory subject (JAMB: Use of English) have it
      // pinned into the default selection; other bodies start from the
      // student's own choice, never from JAMB's rules.
      const compulsoryEntries = availability.filter((entry) => compulsory.includes(normalizeSubject(entry.subject)));
      if (exam === 'jamb' && !compulsoryEntries.length) compulsoryEntries.push({ subject: 'Use of English', questionCount: 0 });
      const withCompulsory = [
        ...compulsoryEntries.map((entry) => entry.subject),
        ...defaultSubjects.filter((subject) => !compulsoryEntries.some((entry) => normalizeSubject(entry.subject) === normalizeSubject(subject))),
      ];
      const unique = Array.from(new Map(withCompulsory.map((subject) => [normalizeSubject(subject), subject])).values());
      return unique.slice(0, subjectLimitFor(examBody, limits));
    });
    setQuestionCount((current) => (changedBank ? null : current) ?? Math.min(20, bank?.totalQuestions || 20));
  }, [availability, bank, exam, limits]);

  // ---- Derived practice configuration ---------------------------------
  const selectedAvailability = useMemo(
    () => availability.filter((entry) => practiceSubjects.some((subject) => normalizeSubject(subject) === normalizeSubject(entry.subject))),
    [availability, practiceSubjects],
  );
  const selectedBankTotal = selectedAvailability.reduce((sum, entry) => sum + entry.questionCount, 0);
  const countChoices = useMemo(() => questionCountOptions(selectedBankTotal || bank?.totalQuestions || 0, limits), [selectedBankTotal, bank, limits]);
  const effectiveCount = questionCount && countChoices.includes(questionCount) ? questionCount : countChoices[countChoices.length - 1] ?? limits.minQuestions;
  // The question count determines the time allocation; no separate timer choice
  // is shown. The pace comes from the bank's own paper standard (JAMB 180
  // questions in 120 minutes), which is the same row the server reads, so the
  // number on screen is the number the attempt will enforce.
  const practiceStandard = useMemo(() => {
    if (bank) {
      if (examBody === 'JAMB') return paperStandardFor(examBody);
      const questions = Number(bank.mock?.questionCount) || 0;
      return questions > 0
        ? { questions, minutes: mockDurationMinutes(bank.exam.defaultDurationMinutes, examBody) }
        : null;
    }
    return paperStandardFor(examBody);
  }, [bank, examBody]);
  const effectiveDuration = Math.max(limits.minMinutes, Math.min(
    limits.maxMinutes,
    durationForQuestionCount(effectiveCount, {
      standard: practiceStandard,
      defaultMinutes: bank?.exam.defaultDurationMinutes,
      limits,
    }),
  ));
  // Server rules win; the exam-key rule is the offline/older-API fallback.
  // For WAEC/NECO/Post-UTME this is null - English is selectable, never forced.
  const compulsoryEnglish = bank?.rules?.compulsorySubjects?.[0]
    ?? (compulsorySubjectKeys(exam).length ? availability.find((entry) => isEnglishSubject(entry.subject))?.subject || (exam === 'jamb' ? 'Use of English' : null) : null);
  const compulsoryKeys = useMemo(
    () => (bank?.rules?.compulsorySubjects?.length
      ? bank.rules.compulsorySubjects.map(normalizeSubject)
      : compulsorySubjectKeys(exam)),
    [bank, exam],
  );
  const isCompulsorySubject = useCallback(
    (subject: string) => compulsoryKeys.includes(normalizeSubject(subject)),
    [compulsoryKeys],
  );
  // A missing compulsory subject blocks the start only when this examination
  // actually has one. Gating on `!compulsoryEnglish` alone disabled the Start
  // button for WAEC, NECO and Post-UTME, where no subject is compulsory.
  const compulsoryMissing = Boolean(bank?.rules?.compulsoryMissing)
    || (compulsoryKeys.length > 0 && (
      !compulsoryEnglish
      || !availability.some((entry) => isEnglishSubject(entry.subject) && entry.questionCount > 0)
    ));
  const trackSubjectNames = useMemo(() => {
    if (exam === 'jamb') {
      const names = jambSubjectsForGroup(practiceTrack === 'Arts' ? 'Arts' : practiceTrack as 'Science' | 'Commercial' | 'Arts', databaseSubjects);
      return new Set(names.map(normalizeSubject));
    }
    if (practiceTrack === 'General') return null;
    const secondary = secondarySubjectCatalog[practiceTrack as keyof typeof secondarySubjectCatalog] || [];
    const jamb = practiceTrack === 'Science'
      ? [...jambSubjectCatalog.Science, ...jambSubjectCatalog.Engineering, ...jambSubjectCatalog['Medicine & Health'], ...jambSubjectCatalog.Education]
      : practiceTrack === 'Commercial'
        ? [...jambSubjectCatalog.Commercial, ...jambSubjectCatalog['Social Science']]
        : practiceTrack === 'Technical / Vocational'
          ? []
          : [...jambSubjectCatalog['Arts & Humanities'], ...jambSubjectCatalog['Social Science']];
    const vocational = practiceTrack === 'Technical / Vocational' ? secondarySubjectCatalog['Technical / Vocational'] : [];
    const databaseGroup = practiceTrack === 'Arts & Humanities'
      ? 'Arts'
      : practiceTrack === 'Technical / Vocational'
        ? 'Technical & Vocational'
        : practiceTrack;
    const databaseNames = databaseSubjects
      .filter((entry) => entry.subject_group === databaseGroup)
      .map((entry) => entry.subject_name);
    return new Set([...secondary, ...jamb, ...vocational, ...databaseNames].map(normalizeSubject));
  }, [exam, practiceTrack, databaseSubjects]);
  // A subject the static catalogues do not know (Post-UTME "General
  // Knowledge", for example) must not disappear because of a group filter:
  // the filter is a convenience, not a way to hide a bank the student can use.
  const knownSubjectKeys = useMemo(() => new Set([
    ...Object.values(secondarySubjectCatalog).flat(),
    ...Object.values(jambSubjectCatalog).flat(),
    ...databaseSubjects.map((entry) => entry.subject_name),
  ].map(normalizeSubject)), [databaseSubjects]);
  // The group filter narrows the available list only; it never changes an
  // existing selection. Compulsory subjects stay visible in every group so a
  // required subject can always be re-added.
  const catalogueNames = useMemo(() => {
    const bankNames = availability.map((entry) => entry.subject);
    const jambNames = Object.values(jambSubjectCatalog).flat();
    const names = exam === 'jamb'
      ? jambNames
      : exam === 'waec' || exam === 'neco'
        ? secondarySchoolSubjects
        : [...secondarySchoolSubjects, ...jambNames, 'General Knowledge', 'General Studies'];
    const databaseNames = databaseSubjects.map((entry) => entry.subject_name);
    return Array.from(new Map([...databaseNames, ...names, ...bankNames].map((name) => [normalizeSubject(name), name])).values());
  }, [availability, databaseSubjects, exam]);
  // The catalogue lists recognised subjects even when this particular bank
  // has no approved questions yet. Such subjects stay visible but cannot be
  // selected until the bank has content. Never expose the bank's question count.
  const subjectPickerAvailability = useMemo(() => catalogueNames.map((subject) => {
    const available = availability.find((entry) => normalizeSubject(entry.subject) === normalizeSubject(subject));
    return { subject: available?.subject || subject, questionCount: available?.questionCount || 0 };
  }), [availability, catalogueNames]);
  const visiblePracticeAvailability = subjectPickerAvailability.filter((entry) => {
    const key = normalizeSubject(entry.subject);
    if (exam === 'jamb') return trackSubjectNames?.has(key) || isCompulsorySubject(entry.subject);
    return !trackSubjectNames
      || trackSubjectNames.has(key)
      || isCompulsorySubject(entry.subject)
      || !knownSubjectKeys.has(key);
  });
  const addableSubjects = visiblePracticeAvailability.filter(
    (entry) => !practiceSubjects.some((subject) => normalizeSubject(subject) === normalizeSubject(entry.subject)),
  );
  const practicePlan = useMemo(() => previewPlan(selectedAvailability, effectiveCount), [selectedAvailability, effectiveCount]);
  const subjectLimit = subjectLimitFor(examBody, limits);
  const slotsLeft = Math.max(0, subjectLimit - practiceSubjects.length);

  // ---- Derived mock combination ---------------------------------------
  // Both modes use the same available subject picker. A mock simply lets the system
  // determine the question count and standard duration from the selected subjects.
  const governedCombination = useMemo(() => mode === 'mock' ? practiceSubjects : [], [mode, practiceSubjects]);

  const coverage = useMemo(() => governedCombination.map((subject) => {
    const entry = availability.find((item) => normalizeSubject(item.subject) === normalizeSubject(subject));
    return { subject, questionCount: entry?.questionCount ?? 0 };
  }), [governedCombination, availability]);
  const uncovered = coverage.filter((entry) => entry.questionCount === 0);
  const mockBankTotal = coverage.reduce((sum, entry) => sum + entry.questionCount, 0);
  // The paper a mock must reproduce comes from the bank (JAMB: 180 questions,
  // 60 English + 40 from each other subject). A bank with no fixed paper uses
  // its own questions up to the session cap.
  const mockPaper = useMemo(
    () => mockPaperFor(examBody, bank ? bank.mock ?? { questionCount: null, subjectQuota: null } : undefined),
    [examBody, bank],
  );
  const mockCount = mockPaper ? mockPaper.questions : Math.min(mockBankTotal, limits.maxQuestions);
  // Two separate reasons a mock cannot start: the governed combination, and a
  // bank too shallow to fill the paper. The database refuses both; the wizard
  // says which one applies before the button is pressed.
  const mockRuleError = mockCombinationError(governedCombination, examBody);
  const mockCoverageError = mockPaperError(governedCombination, coverage, mockPaper);
  const mockBlockReason = mockRuleError || mockCoverageError;

  function addPracticeSubject(subject: string) {
    setFormError('');
    setPracticeSubjects((current) => {
      if (current.some((item) => normalizeSubject(item) === normalizeSubject(subject))) return current;
      const subjectLimit = subjectLimitFor(examBody, limits);
      if (current.length >= subjectLimit) {
        setFormError(`You have reached the ${subjectLimit}-subject limit for this exam. Remove a subject before adding another.`);
        return current;
      }
      return [...current, subject];
    });
  }

  function removePracticeSubject(subject: string) {
    setFormError('');
    // A compulsory subject (JAMB's Use of English) is never removable; every
    // other subject - including English in WAEC/NECO/Post-UTME - is.
    if (isCompulsorySubject(subject)) return;
    setPracticeSubjects((current) => current.filter((item) => normalizeSubject(item) !== normalizeSubject(subject)));
  }

  async function startSession() {
    if (!targetExam) return;
    const subjects = mode === 'practice' ? practiceSubjects : governedCombination.filter(Boolean);
    const combinationError = mode === 'mock' ? mockCombinationError(subjects, examBody) : null;
    if (combinationError) {
      setFormError(combinationError);
      return;
    }
    if (mode === 'mock') {
      const paperError = mockPaperError(subjects, coverage, mockPaper);
      if (paperError) {
        setFormError(paperError);
        return;
      }
    }
    if (compulsoryMissing) {
      setFormError('Use of English is compulsory for JAMB UTME, but this question bank has no English questions available. Choose another bank.');
      return;
    }
    const config = {
      mode,
      subjects,
      questionCount: mode === 'practice' ? effectiveCount : mockCount,
      durationMinutes: mode === 'practice' ? effectiveDuration : mockDurationMinutes(bank?.exam.defaultDurationMinutes, examBody),
    };

    // The same subject cap the picker applies, so client validation cannot
    // disagree with the server's exam-body rules.
    const localError = validateSession(
      config,
      availability,
      { ...limits, maxSubjects: subjectLimitFor(examBody, limits) },
      compulsoryKeys,
    );
    if (localError) {
      setFormError(localError);
      return;
    }
    if (mode === 'mock' && uncovered.length) {
      setFormError(`This bank has no questions for: ${uncovered.map((entry) => entry.subject).join(', ')}. Remove those subjects or choose a different bank.`);
      return;
    }

    // This is a local screen transition only. Do not call the server start RPC
    // or create the timed attempt until the candidate confirms the instructions.
    setFormError('');
    setInstructionConfig({
      examId: targetExam.id,
      mode,
      subjects,
      questionCount: config.questionCount,
      durationMinutes: mode === 'practice' ? config.durationMinutes : null,
      programme: exam === 'post-utme' ? selectedPostUtmeInstitution?.name ?? null : null,
    });
  }

  async function confirmStartSession() {
    if (!instructionConfig || startRequestInFlight.current) return;
    // The ref closes the same-tick double-dispatch window before React can
    // render the disabled button; one confirmation can issue only one start.
    startRequestInFlight.current = true;
    setSubmitting(true);
    setFormError('');
    try {
      const started = await startConfiguredCbt(instructionConfig);
      trackEvent('cbt_start', { metadata: { examId: instructionConfig.examId, examTitle: targetExam?.title || '', sessionMode: instructionConfig.mode } });
      // The server creates the attempt and authoritative deadline only now,
      // after explicit confirmation. Keep legacy recovery initialization intact.
      if (started.paper?.protocol?.version === 1 && user?.id) {
        const accountId = user.id;
        const attemptId = started.id;
        const paper = started.paper;
        void (async () => {
          try {
            const current = await readCbtRecoveryJournal(accountId, attemptId);
            await writeCbtRecoveryJournal({ accountId, attemptId, revision: current?.revision ?? 0 }, {
              paper: { attempt: paper.attempt, questions: paper.questions },
              confirmedAnswers: paper.attempt.savedAnswers ?? {},
              currentIndex: paper.attempt.questionIndex || 0,
            });
          } catch {
            // The hall loads the paper itself.
          }
        })();
      }
      const params = new URLSearchParams();
      if (started.resumed) params.set('resumed', '1');
      const query = params.toString();
      navigateInApp(`/cbt/session/${encodeURIComponent(started.id)}${query ? `?${query}` : ''}`);
    } catch (error) {
      setFormError(userFacingError(error, 'This session could not be started. Please try again.'));
    } finally {
      startRequestInFlight.current = false;
      setSubmitting(false);
    }
  }

  const activePlan = mode === 'practice'
    ? practicePlan
    : previewPlan(coverage, mockCount, mockPaper?.subjectQuota);
  const summaryLines = describeSession(
    {
      mode,
      subjects: mode === 'practice' ? practiceSubjects : governedCombination,
      questionCount: mode === 'practice' ? effectiveCount : mockCount,
      durationMinutes: mode === 'practice' ? effectiveDuration : mockDurationMinutes(bank?.exam.defaultDurationMinutes, examBody),
    },
    activePlan,
  );

  const defaultMinutes = bank?.exam.defaultDurationMinutes ?? null;
  const selectedPostUtmeInstitution = postUtmeInstitutions.find((school) => school.id === postUtmeInstitutionId) || null;
  const catalogEmpty = catalogLoading === false && !targetExam && !catalogError && !(exam === 'post-utme' && selectedPostUtmeInstitution?.method === 'handwritten');

  return (
    <HubLayout>
      <div className="hub-page" style={{ padding: '22px 0 64px' }}>
        <div className="hub-container hub-narrow er-setup-container">
          <section className="er-setup-hero">
            <div className="er-setup-hero-mark"><img src={copy.logo} alt={`${exam.toUpperCase()} logo`} width={48} height={48} decoding="async" /></div>
            <div>
              <span className="hub-eyebrow">{instructionConfig ? 'Ready to begin' : copy.eyebrow}</span>
              <h1>{instructionConfig ? 'Before you begin' : copy.title}</h1>
              <p>{instructionConfig
                ? `Review the details for ${targetExam?.title || 'this examination'}. Your attempt and server-authoritative countdown begin only after you confirm below.`
                : copy.intro}</p>
              {!instructionConfig && <>
                <span className="er-setup-duration"><Clock3 size={14} /> {defaultMinutes ? `${targetExam?.title || 'This bank'} · standard time ${defaultMinutes} minutes` : copy.duration}</span>
                {bank && <span className="er-setup-duration">Calculator {bank.exam.calculatorAllowed ? 'permitted' : 'not permitted'} by this bank’s server settings; confirmed again when the attempt starts.</span>}
                <p className="er-setup-note er-setup-note--hero"><ShieldCheck size={15} /> Practice environment. Check the official instructions for your exam year.</p>
              </>}
            </div>
          </section>

          {exam === 'post-utme' && (
            <section className="er-setup-panel" aria-labelledby="post-utme-school-title">
              <div className="er-setup-section-heading">
                <div><span className="hub-eyebrow">Institution-specific screening</span><h2 id="post-utme-school-title">Choose your school</h2></div>
                <BookOpen size={22} aria-hidden="true" />
              </div>
              <p>Only schools with a verified screening method are listed.</p>
              <div className="er-setup-field">
                <label htmlFor="post-utme-school">Participating institution</label>
                <select id="post-utme-school" className="er-setup-school-select" value={postUtmeInstitutionId} onChange={(event) => {
                  const id = event.target.value;
                  setPostUtmeInstitutionId(id);
                  const params = new URLSearchParams(window.location.search);
                  if (id) params.set('school', id); else params.delete('school');
                  window.history.replaceState({}, '', `/cbt/setup/post-utme${params.toString() ? `?${params.toString()}` : ''}`);
                  setFormError('');
                }}>
                  <option value="">Select a verified school…</option>
                  {postUtmeInstitutions.map((school) => <option key={school.id} value={school.id}>{school.name}{school.acronym ? ` (${school.acronym})` : ''}{school.state ? ` · ${school.state}` : ''}</option>)}
                </select>
              </div>
              {!catalogLoading && postUtmeInstitutions.length === 0 && (
                <InlineNotice tone="warning" title="No Post-UTME school is available to practise yet">
                  A school appears here only when its screening method has been verified and EduReach can serve it —
                  a CBT question bank for a CBT school, or published papers for a paper-based one.
                </InlineNotice>
              )}
              {selectedPostUtmeInstitution && (
                <InlineNotice tone="info" title={selectedPostUtmeInstitution.method === 'cbt' ? 'This school uses CBT' : 'This school uses handwritten / paper-based screening'}>
                  <a href={selectedPostUtmeInstitution.sourceUrl ?? undefined} target="_blank" rel="noreferrer">View official announcement</a>.
                  {selectedPostUtmeInstitution.method === 'cbt'
                    ? ' A practice bank is available only when this school has one.'
                    : ' Its papers are listed below.'}
                </InlineNotice>
              )}
            </section>
          )}

          {exam === 'post-utme' && selectedPostUtmeInstitution?.method === 'handwritten' && (
            <section className="er-setup-panel" aria-labelledby="post-utme-paper-title">
              <div className="er-setup-section-heading"><div><span className="hub-eyebrow">Paper-based preparation</span><h2 id="post-utme-paper-title">Handwritten Post-UTME papers</h2></div><BookOpen size={22} /></div>
              {postUtmePapersLoading ? <p>Loading verified papers…</p> : postUtmePapers.length ? (
                <div className="er-setup-guide-grid">
                  {postUtmePapers.map((paper) => <article className="er-setup-guide-item" key={paper.id}>
                    <span><BookOpen size={16} /></span><div><strong>{paper.title}</strong><p>{[paper.subject, paper.course, paper.year].filter(Boolean).join(' · ') || 'School-specific paper'}</p>
                    {paper.description && <p>{paper.description}</p>}
                    {paper.href ? <a href={paper.href} target="_blank" rel="noreferrer">{paper.access === 'download' ? 'Open / download PDF' : 'View paper'} <ArrowRight size={13} /></a> : <small>File not available right now.</small>}
                  </div></article>)}
                </div>
              ) : <InlineNotice tone="info" title="No papers uploaded for this school yet">This school is verified as handwritten, but EduReach has no reviewed PDF papers for it yet. Check back after the admin team uploads and routes the documents.</InlineNotice>}
            </section>
          )}

          {catalogError !== null && !targetExam && (
            <ErrorState error={catalogError} onRetry={() => void resolveCatalogAndBank()} />
          )}

          {catalogEmpty && (
            <InlineNotice tone="warning" title="No question bank is published for this examination yet">
              Nothing has been added for {exam.toUpperCase()} yet, so there is no paper to sit. <a href="/cbt">Browse available CBT question banks</a> or check back soon.
            </InlineNotice>
          )}

          {bankError !== null && targetExam && (
            <ErrorState
              error={bankError}
              onRetry={() => void loadBank(targetExam.id)}
              action={<a className="hub-outline-btn" href="/cbt"><RotateCcw size={14} /> Choose another bank</a>}
            />
          )}

          {targetExam && bank && exam === 'waec' && !instructionConfig && (
            <InlineNotice tone="warning" title="WAEC practice format: objective questions only">
              Objective (multiple-choice) questions only. Real WASSCE papers also include written, practical and oral sections, so this is not a full WASSCE simulation.
              {bank.exam.officialGuidanceUrl ? <> Official guidance: <a href={bank.exam.officialGuidanceUrl} target="_blank" rel="noreferrer">view source</a>.</> : null}
              {bank.exam.formatNotes ? <> Editorial note: {bank.exam.formatNotes}</> : null}
            </InlineNotice>
          )}

          {targetExam && bank && exam !== 'waec' && !instructionConfig && bank.exam.formatStatus !== 'verified' && (
            <InlineNotice tone="warning" title="Exam format has not been verified for this bank">
              This bank is available for practice, but its paper structure has not been fully verified against official guidance. Treat the questions as practice material, not certified official past questions.
              {bank.exam.officialGuidanceUrl ? <> Official guidance: <a href={bank.exam.officialGuidanceUrl} target="_blank" rel="noreferrer">view source</a>.</> : null}
              {bank.exam.formatNotes ? <> Editorial note: {bank.exam.formatNotes}</> : null}
            </InlineNotice>
          )}

          {(catalogLoading || bankLoading) && (
            setupWait === 'stalled' ? (
              <InlineNotice
                tone="warning"
                title="The question bank has not answered yet"
                onRetry={() => void (catalogLoading ? resolveCatalogAndBank() : targetExam && loadBank(targetExam.id))}
              >
                This is taking longer than usual. Check your connection, then try again.
              </InlineNotice>
            ) : (
              <LoadingState
                className="er-setup-loading"
                label={catalogLoading ? 'Loading question banks…' : 'Loading subjects…'}
                detail={setupWait === 'slow'
                  ? 'Still waiting for the server. This is usually a slow connection.'
                  : catalogLoading
                    ? 'Finding the question banks published for this examination.'
                    : 'Fetching this bank’s subjects and question counts.'}
              />
            )
          )}

          {targetExam && bank && (
            instructionConfig ? (
              <section className="er-setup-panel er-cbt-instructions" aria-labelledby="cbt-instructions-title">
                <div className="er-setup-section-heading">
                  <div>
                    <span className="hub-eyebrow">Before you begin</span>
                    <h2 id="cbt-instructions-title">Examination instructions</h2>
                  </div>
                  <ShieldCheck size={22} aria-hidden="true" />
                </div>
                <p className="er-cbt-instructions-intro">Review the paper details and instructions. Opening this screen has not started your examination or countdown.</p>
                <dl className="er-cbt-instruction-details">
                  <div><dt>Examination</dt><dd>{targetExam.title}</dd></div>
                  <div><dt>Session</dt><dd>{instructionConfig.mode === 'mock' ? 'Mock examination' : 'Practice'}</dd></div>
                  <div><dt>Subjects</dt><dd>{instructionConfig.subjects.join(', ')}</dd></div>
                  <div><dt>Questions</dt><dd>{instructionConfig.questionCount}</dd></div>
                  <div><dt>Duration</dt><dd>{instructionConfig.durationMinutes ? `${instructionConfig.durationMinutes} minutes` : 'The bank’s configured duration will be confirmed by the server'}</dd></div>
                  <div><dt>Calculator</dt><dd>{bank.exam.calculatorAllowed ? 'Permitted by this bank’s setting; verified again by the server when the attempt starts' : 'Unavailable for this bank'}</dd></div>
                </dl>
                <h3 className="er-cbt-instructions-subheading">Important instructions</h3>
                <ul className="er-cbt-instruction-list">
                  <li>The server starts the official timer only after you confirm and the attempt is created. The timer cannot be extended from this screen.</li>
                  <li>Choose one answer per question. Watch the saved/not-yet-saved status and keep the examination page open if your connection is interrupted.</li>
                  <li>Use the question navigator and subject tabs to review your paper. Refresh recovery can restore saved answers; check the status shown after reconnecting.</li>
                  <li>Final submission ends the attempt. Review unanswered questions and any review markers before confirming submission.</li>
                  <li>Calculator access follows the bank’s server-controlled permission; do not use an external calculator if this paper does not permit one.</li>
                </ul>
                <h3 className="er-cbt-instructions-subheading">EduReach keyboard controls</h3>
                <p className="er-cbt-shortcut-guidance">If keyboard shortcuts are enabled in the examination, A–D select an answer, N/P move to the next or previous question, R toggles a review marker, S opens submission confirmation, and Y opens the calculator only when permitted. These are EduReach interface controls, not verified official examination mappings. Shortcuts pause in fields, dialogs, and interactive controls.</p>
                {formError && <p className="hub-form-error" role="alert">{formError}</p>}
                <div className="er-cbt-instruction-actions">
                  <button type="button" className="hub-outline-btn" onClick={() => { setInstructionConfig(null); setFormError(''); }} disabled={submitting}>Back to setup</button>
                  <button type="button" className="hub-primary-btn" onClick={() => void confirmStartSession()} disabled={submitting}>
                    {submitting ? <><WaveLoader variant="inline" decorative /> Starting…</> : 'I have read the instructions — start examination'}
                  </button>
                </div>
              </section>
            ) : (
            <>
              {/* Mode choice: the student decides what kind of session this is. */}
              <section className="er-setup-panel" aria-labelledby="mode-title">
                <div className="er-setup-section-heading">
                  <div>
                    <span className="hub-eyebrow">Session type</span>
                    <h2 id="mode-title">Practice or mock?</h2>
                  </div>
                  <CardIdentityMark value={exam} type="service" size="sm" />
                </div>
                <div className="er-mode-choice" role="radiogroup" aria-label="Choose session type">
                  <button
                    type="button"
                    role="radio"
                    aria-checked={mode === 'practice'}
                    className={mode === 'practice' ? 'er-mode-option is-selected' : 'er-mode-option'}
                    onClick={() => { setMode('practice'); setFormError(''); }}
                  >
                    <strong>Practice</strong>
                    <span>You choose a subject group and subjects. Question count determines the allocated time; your practice result can be kept or deleted.</span>
                  </button>
                  <button
                    type="button"
                    role="radio"
                    aria-checked={mode === 'mock'}
                    className={mode === 'mock' ? 'er-mode-option is-selected' : 'er-mode-option'}
                    onClick={() => { setMode('mock'); setFormError(''); }}
                  >
                    <strong>Mock examination</strong>
                    <span>A JAMB mock is the full UTME paper, including the compulsory Use of English. Other bodies use the bank's own paper at its configured time.</span>
                  </button>
                </div>
              </section>

              <section className="er-setup-panel" aria-labelledby="setup-selection-title">
                <div className="er-setup-section-heading">
                  <div>
                    <span className="hub-eyebrow">{mode === 'practice' ? 'Your paper' : 'Your programme'}</span>
                    <h2 id="setup-selection-title">
                      {mode === 'practice' ? 'Choose subjects and questions' : 'Choose subjects for your mock'}
                    </h2>
                  </div>
                  <Calculator size={22} aria-hidden="true" />
                </div>

                <div className="er-setup-plan-layout">
                  <div className="er-setup-plan-main">
                {(mode === 'practice' || mode === 'mock') && (
                  <div className="er-setup-form-grid">
                    <div className="er-setup-full-width">
                      <label className="er-setup-label" htmlFor="er-subject-group">Subject group</label>
                      <select
                        id="er-subject-group"
                        className="er-setup-group-select"
                        aria-label="Choose subject group"
                        value={practiceTrack}
                        onChange={(event) => { setPracticeTrack(event.target.value as typeof practiceTrack); setFormError(''); }}
                      >
                        {exam === 'jamb' ? (
                          <>
                            <option value="Science">Science</option>
                            <option value="Commercial">Commercial</option>
                            <option value="Arts">Arts</option>
                          </>
                        ) : (
                          <>
                            <option value="General">All subjects</option>
                            <option value="Science">Science</option>
                            <option value="Arts & Humanities">Arts</option>
                            <option value="Commercial">Commercial</option>
                            <option value="Technical / Vocational">Technical &amp; Vocational</option>
                          </>
                        )}
                      </select>
                    </div>
                    <div className="er-setup-full-width">
                      <div className="er-setup-label" role="status" aria-live="polite">
                        Subjects ({practiceSubjects.length} of {subjectLimit} selected){compulsoryEnglish ? ` · ${compulsoryEnglish} compulsory` : ''}
                      </div>
                      <p className="er-setup-field-note er-setup-slot-note">
                        {slotsLeft > 0
                          ? `${slotsLeft} optional subject slot${slotsLeft === 1 ? '' : 's'} left.`
                          : 'All subject slots are used.'}
                      </p>
                      <div className="er-setup-full-width" role="group" aria-label="Available subjects">
                        <label className="er-setup-label" htmlFor={exam === 'jamb' ? 'er-jamb-subject' : 'er-optional-subject'}>
                          {exam === 'jamb' ? 'Add an optional JAMB subject' : 'Add a subject'}
                        </label>
                        <select
                          id={exam === 'jamb' ? 'er-jamb-subject' : 'er-optional-subject'}
                          className="er-setup-subject-select"
                          aria-label={exam === 'jamb' ? 'Add an optional JAMB subject' : 'Add a subject'}
                          aria-describedby="cbt-subject-help"
                          value=""
                          disabled={practiceSubjects.length >= subjectLimit || addableSubjects.length === 0}
                          onChange={(event) => { if (event.target.value) addPracticeSubject(event.target.value); }}
                        >
                          <option value="">Choose a subject</option>
                          {addableSubjects.map((entry) => (
                            <option
                              key={normalizeSubject(entry.subject)}
                              value={entry.subject}
                              disabled={entry.questionCount < 1}
                            >
                              {entry.subject}{entry.questionCount < 1 ? ' — question bank not ready' : ''}
                            </option>
                          ))}
                        </select>
                        {practiceSubjects.length >= subjectLimit ? (
                          <p className="er-setup-field-note">Subject combination complete. Remove an optional subject to choose a replacement.</p>
                        ) : addableSubjects.length === 0 ? (
                          <p className="er-setup-field-note">
                            {practiceTrack === 'General'
                              ? 'No more subjects are available in this bank.'
                              : 'No more subjects from this group are available. Switch groups to see other subjects.'}
                          </p>
                        ) : null}
                      </div>
                      {practiceSubjects.length > 0 ? (
                        <ul className="er-selected-subjects" aria-label="Selected subjects">
                          {practiceSubjects.map((subject) => {
                            const entry = availability.find((item) => normalizeSubject(item.subject) === normalizeSubject(subject));
                            const planned = activePlan.find((item) => normalizeSubject(item.subject) === normalizeSubject(subject));
                            const compulsory = isCompulsorySubject(subject);
                            return (
                              <li key={subject}>
                                <span className="er-selected-subject-name">{subject}{compulsory ? ' · compulsory' : ''}</span>
                                <span className="er-selected-subject-count">
                                  {entry ? 'Available' : 'Not in this bank'}
                                  {planned && planned.questions > 0 ? ` · ${planned.questions} in your paper (Q${planned.first}–Q${planned.last})` : ''}
                                </span>
                                {compulsory ? (
                                  <span className="er-selected-locked"><Lock size={13} aria-hidden="true" /> Required</span>
                                ) : (
                                  <button type="button" className="er-selected-remove" onClick={() => removePracticeSubject(subject)} aria-label={`Remove ${subject}`} title={`Remove ${subject}`}>
                                    <X size={16} aria-hidden="true" />
                                  </button>
                                )}
                              </li>
                            );
                          })}
                        </ul>
                      ) : (
                        <p className="er-setup-field-note" role="status">No subjects selected yet. Add at least one from the list above.</p>
                      )}
                      {availability.length === 0 && (
                        <InlineNotice tone="warning" title="This question bank has no subjects with questions yet">
                          There is nothing to practise in this bank right now. <a href="/cbt">Choose another question bank</a>.
                        </InlineNotice>
                      )}
                      <p className="er-setup-field-note" id="cbt-subject-help">
                        <Info size={14} /> Optional subjects come from the selected group. Only subjects with questions are listed.
                        {compulsoryEnglish ? ` ${compulsoryEnglish} is compulsory for this examination and cannot be removed.` : ''}
                      </p>
                      {formError && (
                        <p className="hub-form-error" role="alert" style={{ marginTop: '10px' }}>
                          {formError}
                        </p>
                      )}
                    </div>

                    {mode === 'practice' && <>
                    <div className="er-setup-full-width">
                      <span className="er-setup-label">Number of questions</span>
                      <div className="er-setup-duration-options" role="radiogroup" aria-label="Choose how many questions">
                        {countChoices.map((count) => (
                          <button
                            key={count}
                            type="button"
                            role="radio"
                            aria-checked={effectiveCount === count}
                            className={`er-setup-duration-option${effectiveCount === count ? ' is-selected' : ''}`}
                            onClick={() => setQuestionCount(count)}
                          >
                            {count} question{count === 1 ? '' : 's'}{count === selectedBankTotal ? ' · all available' : ''}
                          </button>
                        ))}
                      </div>
                    </div>

                    <div className="er-setup-full-width">
                      <span className="er-setup-label">Allocated time</span>
                      <div className="er-setup-duration-options" aria-live="polite">
                        <span className="er-setup-duration-option is-selected"><Clock3 size={14} /> {effectiveDuration} minutes for {effectiveCount} questions</span>
                      </div>
                      <p className="er-setup-field-note">
                        <Clock3 size={14} /> Time follows the exam's standard pace for this question count. The countdown cannot be extended once the test starts.
                      </p>
                    </div>
                    </>}
                  </div>
                )}
                  </div>

                  <aside className="er-setup-plan-aside" aria-label="Your paper summary">
                {/* What is about to happen, in one place. */}
                <div className="er-summary" aria-live="polite">
                  <h3>Before you start</h3>
                  <ul>
                    {summaryLines.map((line) => <li key={line}>{line}</li>)}
                  </ul>
                  <p className="er-setup-field-note">
                    <ShieldCheck size={14} /> {mode === 'mock'
                      ? (mockPaper
                        ? `Timed mock: ${mockPaper.questions} questions in ${mockDurationMinutes(bank?.exam.defaultDurationMinutes, examBody)} minutes. The clock starts when you press Start mock.`
                        : 'The paper draws from your chosen subjects up to the session limit and runs for the exam\'s configured time. The clock starts when you press Start mock.')
                      : 'The clock keeps running if you leave. Return before it ends — your answers are restored on this device.'}
                  </p>
                </div>

                {!user && (
                  <InlineNotice tone="info" title="You need an account to sit a paper">
                    Practice and mock sessions require an account, so your answers can be saved and recovered. <a href={`/login?next=${encodeURIComponent(window.location.pathname + window.location.search)}`}>Sign in</a> or register, then return here.
                  </InlineNotice>
                )}

                <p className="er-setup-field-note">
                  <ShieldCheck size={14} /> These are practice questions, not certified official past papers.
                </p>
                {compulsoryMissing && <InlineNotice tone="warning" title="Use of English is required for JAMB">This question bank has no English questions available yet, and a JAMB paper cannot start without them. Choose another bank to start a session.</InlineNotice>}
                {mode === 'mock' && practiceSubjects.length > 0 && mockRuleError && (
                  <InlineNotice tone="info" title="Your mock needs four subjects">{mockRuleError}</InlineNotice>
                )}
                {mode === 'mock' && practiceSubjects.length > 0 && !mockRuleError && mockCoverageError && (
                  <InlineNotice tone="warning" title="This bank cannot fill a full mock">{mockCoverageError}</InlineNotice>
                )}
                {formError && <div className="hub-form-error" role="alert">{formError}</div>}

                <div className="er-setup-actions">
                  <p className="er-setup-sticky-meta">
                    {mode === 'mock' ? 'Mock' : 'Practice'} · {practiceSubjects.length} subject{practiceSubjects.length === 1 ? '' : 's'} · {mode === 'practice' ? effectiveCount : mockCount} questions · {mode === 'practice' ? effectiveDuration : mockDurationMinutes(bank?.exam.defaultDurationMinutes, examBody)} min
                  </p>
                  <button
                    type="button"
                    className="hub-primary-btn"
                    onClick={() => void startSession()}
                    disabled={submitting || catalogLoading || compulsoryMissing || (mode === 'mock' && (uncovered.length > 0 || Boolean(mockBlockReason)))}
                  >
                    {submitting ? (
                      <><WaveLoader variant="inline" decorative /> Starting…</>
                    ) : (
                      <>{mode === 'mock' ? 'Start mock examination' : 'Start practice'} <ArrowRight size={15} /></>
                    )}
                  </button>
                  <a className="hub-outline-btn er-setup-secondary" href="/past-questions"><BookOpen size={15} /> Browse past questions</a>
                </div>
                {startPhase === 'stalled' && (
                  <p className="er-setup-field-note" role="status">
                    Still preparing your paper. Keep this page open — the countdown starts when it is ready.
                    If nothing happens, <a href="/cbt">go back to the CBT Centre</a> and try again.
                  </p>
                )}
                  </aside>
                </div>
              </section>
            </>
            )
          )}

        </div>
      </div>
    </HubLayout>
  );
}
