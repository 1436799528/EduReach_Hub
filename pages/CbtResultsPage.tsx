import { userFacingError } from '../lib/errors';
import { useCallback, useEffect, useRef, useState } from 'react';
import { ArrowLeft, ArrowRight, Download, MoreHorizontal, Printer, RotateCcw, Trash2, X } from 'lucide-react';
import HubLayout from '../src/components/HubLayout';
import CbtResultSlip from '../src/components/CbtResultSlip';
import { deleteCbtAttempt, fetchCbtResult, fetchCbtReviewFigure, reportCbtQuestion, type CbtResultPayload, type CbtResultQuestion, type CbtResultAnswer, type QuestionReportCategory } from '../src/lib/api';
import { LoadingState, ErrorState, InlineNotice } from '../src/components/AsyncState';
import { localStorageKey } from '../src/lib/localPreview';
import { isSupabaseConfigured, supabase } from '../src/lib/supabase';
import { useAuth } from '../src/lib/auth';
import { navigateInApp } from '../src/lib/navigation';
import './CbtResultsPage.css';

const slipDownloadCss = `
*{box-sizing:border-box}body{margin:0;background:#eef2f6;color:#172033;font-family:Arial,Helvetica,sans-serif}.er-result-slip{max-width:820px;margin:24px auto;background:#fff;border:1px solid #d8dee8;padding:34px;color:#172033}.er-result-slip-header{display:flex;justify-content:space-between;gap:24px;align-items:center}.er-result-brand{display:flex;align-items:center;gap:12px}.er-result-brand strong{display:block;font-size:24px}.er-result-brand span,.er-result-title-block span,.er-result-student-grid span,.er-result-signature-box span,.er-result-verification-box span{display:block;color:#667085;font-size:11px}.er-result-title-block{text-align:right}.er-result-title-block h2{margin:4px 0 0;font-size:20px}.er-result-rule{height:3px;background:#b14933;margin:24px 0}.er-result-student-grid{display:grid;grid-template-columns:repeat(3,1fr);gap:14px;border-bottom:1px solid #e4e7ec;padding-bottom:20px}.er-result-student-grid strong{display:block;margin-top:4px;font-size:13px}.er-result-performance{margin-top:22px}.er-result-section-heading{display:flex;justify-content:space-between;align-items:baseline}.er-result-section-heading h3{margin:0;font-size:16px}.er-result-section-heading span{font-size:12px;color:#047857}.er-result-subject-table{width:100%;border-collapse:collapse;margin-top:12px;font-size:13px}.er-result-subject-table th,.er-result-subject-table td{text-align:left;padding:10px;border-bottom:1px solid #e4e7ec}.er-result-subject-table th:not(:first-child),.er-result-subject-table td:not(:first-child){text-align:right}.er-result-total-row{display:flex;justify-content:space-between;padding:16px 0;border-bottom:1px solid #e4e7ec;font-size:17px}.er-result-total-row strong{color:#047857}.er-result-counts{display:grid;grid-template-columns:repeat(4,1fr);gap:10px;margin-top:12px;font-size:11px;color:#667085}.er-result-counts b{display:block;color:#172033;font-size:12px;margin-top:3px}.er-result-slip-footer{display:grid;grid-template-columns:1fr 1fr;gap:24px;margin-top:30px}.er-result-signature-box,.er-result-verification-box{border-top:1px solid #98a2b3;padding-top:9px}.er-result-signature-line{height:34px}.er-result-verification-box strong{display:block;margin-top:8px;letter-spacing:.08em;font-size:14px}.er-result-disclaimer{margin:26px 0 0;color:#667085;font-size:10px;line-height:1.5}@media(max-width:640px){.er-result-slip{margin:0;padding:22px}.er-result-slip-header{display:block}.er-result-title-block{text-align:left;margin-top:20px}.er-result-student-grid{grid-template-columns:repeat(2,1fr)}.er-result-counts{grid-template-columns:repeat(2,1fr)}}
`;

const REPORT_CATEGORIES: Array<{ value: QuestionReportCategory; label: string }> = [
  { value: 'wrong_answer', label: 'The answer key looks wrong' },
  { value: 'typo', label: 'Spelling or wording' },
  { value: 'image', label: 'A diagram is missing or unclear' },
  { value: 'other', label: 'Something else' },
];

/**
 * The student's half of the content-quality loop (working guide 5.3 Step I).
 *
 * It sits inside the review card rather than in a modal: the student is looking
 * at the question they want to complain about, and a modal would cover it. The
 * control stays collapsed until pressed, so review stays quiet for everyone who
 * has nothing to report.
 */
function ReportQuestionControl({ questionId }: { questionId: string }) {
  const [open, setOpen] = useState(false);
  const [category, setCategory] = useState<QuestionReportCategory>('wrong_answer');
  const [detail, setDetail] = useState('');
  const [busy, setBusy] = useState(false);
  const [outcome, setOutcome] = useState<'reported' | 'already_reported' | null>(null);
  const [error, setError] = useState('');

  async function submit() {
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      const result = await reportCbtQuestion(questionId, category, detail);
      setOutcome(result);
      setOpen(false);
      setDetail('');
    } catch (caught) {
      setError(userFacingError(caught, 'Unable to send this report. Please try again.'));
    } finally {
      setBusy(false);
    }
  }

  if (outcome) {
    return (
      <p className="er-result-report-done" role="status">
        {outcome === 'reported'
          ? 'Thank you. A reviewer will check this question.'
          : 'You have already reported this question. A reviewer will check it.'}
      </p>
    );
  }

  return (
    <div className="er-result-report">
      {!open ? (
        <button type="button" className="er-result-report-open" onClick={() => setOpen(true)}>
          Report a problem
        </button>
      ) : (
        <form
          className="er-result-report-form"
          onSubmit={(event) => { event.preventDefault(); void submit(); }}
        >
          <label>
            What is wrong?
            <select value={category} onChange={(event) => setCategory(event.target.value as QuestionReportCategory)}>
              {REPORT_CATEGORIES.map((option) => (
                <option value={option.value} key={option.value}>{option.label}</option>
              ))}
            </select>
          </label>
          <label>
            Details (optional)
            <textarea
              value={detail}
              maxLength={500}
              rows={2}
              placeholder="One sentence is enough."
              onChange={(event) => setDetail(event.target.value)}
            />
          </label>
          {error && <p className="er-result-report-error" role="alert">{error}</p>}
          <div className="er-result-report-actions">
            <button type="submit" disabled={busy}>{busy ? 'Sending…' : 'Send report'}</button>
            <button type="button" onClick={() => { setOpen(false); setError(''); }} disabled={busy}>Cancel</button>
          </div>
        </form>
      )}
    </div>
  );
}

function CbtReviewFigure({ attemptId, question, index, figure }: { attemptId: string; question: CbtResultQuestion; index: number; figure: unknown }) {
  const [requested, setRequested] = useState(false);
  const [url, setUrl] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const item = figure && typeof figure === 'object' ? figure as Record<string, unknown> : {};
  const altText = typeof item.altText === 'string' ? item.altText : `Question ${question.position} source figure`;
  const caption = typeof item.caption === 'string' ? item.caption : '';
  useEffect(() => () => { if (url) URL.revokeObjectURL(url); }, [url]);
  async function loadFigure() {
    setRequested(true);
    if (busy || url) return;
    setBusy(true);
    setError('');
    try { setUrl(URL.createObjectURL(await fetchCbtReviewFigure(attemptId, question.id, index))); }
    catch (caught) { setError(caught instanceof Error ? caught.message : 'Unable to load this figure.'); }
    finally { setBusy(false); }
  }
  return <figure className="er-result-review-figure">
    {requested && url ? <img src={url} alt={altText} loading="lazy" /> : <button type="button" className="er-result-review-figure-load" onClick={() => void loadFigure()} disabled={busy}>
      {busy ? 'Loading source figure…' : 'Load source figure'}
    </button>}
    {caption && <figcaption>{caption}</figcaption>}
    <span className="er-result-review-figure-alt">Figure description: {altText}</span>
    {error && <span className="er-result-review-figure-error" role="status">{error}</span>}
  </figure>;
}

export default function CbtResultsPage({ attemptId: routeAttemptId }: { attemptId?: string } = {}) {
  const { user } = useAuth();
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [result, setResult] = useState<CbtResultPayload | null>(null);
  const [studentName, setStudentName] = useState('Guest student');
  const [studentId, setStudentId] = useState('');
  const [showReview, setShowReview] = useState(false);
  const [reviewFilter, setReviewFilter] = useState<'all' | 'correct' | 'incorrect' | 'unanswered'>('all');
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [deleteBusy, setDeleteBusy] = useState(false);
  const [deleteError, setDeleteError] = useState('');
  const [deleteSuccess, setDeleteSuccess] = useState('');
  const deleteDialog = useRef<HTMLDialogElement | null>(null);
  // A ref, not the busy state: a second click can land before React rerenders.
  const deleteInFlight = useRef(false);

  const loadResult = useCallback(() => {
    const attemptId = routeAttemptId || new URLSearchParams(window.location.search).get('attempt') || localStorage.getItem(localStorageKey('last-cbt-attempt')) || '';
    if (!attemptId) {
      setError('No CBT attempt was selected. Complete a practice test to generate a result.');
      setLoading(false);
      return;
    }
    setError('');
    setLoading(true);
    void fetchCbtResult(attemptId)
      .then(setResult)
      .catch((value) => setError(userFacingError(value, 'Unable to load the CBT result.')))
      .finally(() => setLoading(false));
  }, [routeAttemptId]);

  useEffect(() => {
    loadResult();
  }, [loadResult]);

  useEffect(() => {
    if (confirmDelete && deleteDialog.current && !deleteDialog.current.open) deleteDialog.current.showModal();
  }, [confirmDelete]);

  async function removeResult() {
    const attemptId = String(result?.attempt?.id || routeAttemptId || '');
    if (!attemptId || deleteInFlight.current) return;
    deleteInFlight.current = true;
    setDeleteBusy(true);
    setDeleteError('');
    setDeleteSuccess('');
    try {
      await deleteCbtAttempt(attemptId);
      setDeleteSuccess('Deleted this CBT result. It is no longer on your account. Start a new practice test from the CBT Centre.');
      setConfirmDelete(false);
      deleteDialog.current?.close();
    } catch (value) {
      setDeleteError(userFacingError(value, 'This result could not be deleted.'));
    } finally {
      deleteInFlight.current = false;
      setDeleteBusy(false);
    }
  }

  useEffect(() => {
    if (!user) return;
    setStudentName(user.name || 'Student');
    setStudentId(user.email || user.id || '');
    if (!isSupabaseConfigured || user.isLocal) return;
    void supabase.from('profiles').select('full_name,matric_number,jamb_reg_no').eq('id', user.id).maybeSingle().then(({ data }) => {
      if (data?.full_name) setStudentName(data.full_name);
      if (data?.matric_number || data?.jamb_reg_no) {
        const verifiedStudentId = data.matric_number || data.jamb_reg_no || '';
        setStudentId((current) => verifiedStudentId || current);
      }
    });
  }, [user]);

  const questions: CbtResultQuestion[] = result?.questions ?? [];
  const answers: CbtResultAnswer[] = result?.answers ?? [];
  const visibleReviewQuestions = questions.filter((question) => {
    const answer = answers.find((item) => item.question_id === question.id);
    const unanswered = answer?.selected_option === null || answer?.selected_option === undefined;
    if (reviewFilter === 'unanswered') return unanswered;
    if (reviewFilter === 'correct') return question.answer_verified === true && answer?.is_correct === true;
    if (reviewFilter === 'incorrect') return question.answer_verified === true && answer?.selected_option != null && answer.is_correct === false;
    return true;
  });

  const subjectRows = (() => {
    if (!questions.some((question) => question.subject)) {
      return [] as Array<{ subject: string; correct: number; total: number }>;
    }
    const map = new Map<string, { subject: string; correct: number; total: number }>();
    for (const question of questions) {
      const key = String(question.subject || 'General');
      const entry = map.get(key) || { subject: key, correct: 0, total: 0 };
      entry.total += 1;
      if (answers.find((answer) => answer.question_id === question.id)?.is_correct) entry.correct += 1;
      map.set(key, entry);
    }
    return Array.from(map.values());
  })();

  const storedScore = Number(result?.attempt?.score || 0);
  const examBody = String(result?.exam?.exam_body || '').trim().toUpperCase();
  const isWaecStyle = examBody === 'WAEC' || examBody === 'NECO';
  const isJambStyle = examBody === 'JAMB' || examBody === 'UTME' || examBody.includes('POST');
  const subjectMarkTotal = subjectRows.reduce((sum, row) => sum + (row.total > 0 ? (row.correct / row.total) * 100 : 0), 0);
  const score = isJambStyle && subjectRows.length
    ? Math.round(subjectMarkTotal)
    : storedScore;
  const markMaximum = isJambStyle && subjectRows.length ? subjectRows.length * 100 : 100;
  const waecGrade = (correct: number, total: number) => {
    const percent = total > 0 ? (correct / total) * 100 : 0;
    if (percent >= 75) return { grade: 'A1', remark: 'Excellent' };
    if (percent >= 70) return { grade: 'B2', remark: 'Very Good' };
    if (percent >= 65) return { grade: 'B3', remark: 'Good' };
    if (percent >= 60) return { grade: 'C4', remark: 'Credit' };
    if (percent >= 55) return { grade: 'C5', remark: 'Credit' };
    if (percent >= 50) return { grade: 'C6', remark: 'Credit' };
    if (percent >= 45) return { grade: 'D7', remark: 'Pass' };
    if (percent >= 40) return { grade: 'E8', remark: 'Pass' };
    return { grade: 'F9', remark: 'Fail' };
  };
  const correctCount = Number(result?.attempt?.correct_answers || 0);
  const totalCount = Number(result?.attempt?.total_questions || questions.length || 0);

  // Unanswered questions are not wrong answers. Count what the paper actually
  // recorded; when the attempt carries no answer detail (a saved score only),
  // show "-" rather than inventing a split.
  const answeredCount = answers.filter((answer) => answer.selected_option !== null && answer.selected_option !== undefined).length;
  const hasAnswerDetail = answers.length > 0;
  const wrongCount = hasAnswerDetail ? Math.max(0, answeredCount - correctCount) : null;
  const unansweredCount = hasAnswerDetail ? Math.max(0, totalCount - answeredCount) : null;

  const printResult = () => window.print();
  const downloadResult = () => {
    const slip = document.getElementById('er-result-slip');
    if (!slip) return;
    const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>EduReach CBT Result</title><style>${slipDownloadCss}</style></head><body>${slip.outerHTML}</body></html>`;
    const url = URL.createObjectURL(new Blob([html], { type: 'text/html' }));
    const link = document.createElement('a');
    link.href = url;
    link.download = `edureach-cbt-result-${result?.attempt?.id || 'record'}.html`;
    link.click();
    URL.revokeObjectURL(url);
  };

  const displayPercent = isJambStyle && subjectRows.length
    ? Math.round((score / Math.max(1, markMaximum)) * 100)
    : Math.round((correctCount / Math.max(1, totalCount)) * 100);
  const resultBand = displayPercent >= 70
    ? { title: 'A strong result', detail: 'Keep the same paper pattern and protect the time you used.' }
    : displayPercent >= 50
      ? { title: 'A fair result', detail: 'The paper found gaps worth practising before the next full attempt.' }
      : { title: 'Room to improve', detail: 'Use the subject breakdown below to choose a smaller paper next.' };
  const scoredSubjects = subjectRows
    .filter((row) => row.total > 0)
    .map((row) => ({ ...row, percent: Math.round((row.correct / row.total) * 100) }));
  const subjectSpread = new Set(scoredSubjects.map((row) => row.percent)).size > 1;
  const weakestSubject = scoredSubjects.length > 1 && subjectSpread
    ? scoredSubjects.reduce((lowest, row) => (row.percent < lowest.percent ? row : lowest), scoredSubjects[0])
    : null;
  const strongestSubject = scoredSubjects.length > 1 && subjectSpread
    ? scoredSubjects.reduce((best, row) => (row.percent > best.percent ? row : best), scoredSubjects[0])
    : null;

  const timeUsed = result?.attempt?.duration_minutes
    ? `${result.attempt.duration_minutes} minutes`
    : (result?.attempt?.started_at && result?.attempt?.submitted_at
      ? (() => {
          const ms = Math.max(0, new Date(result.attempt.submitted_at).getTime() - new Date(result.attempt.started_at).getTime());
          const mins = Math.round(ms / 60000);
          return `${mins} minute${mins === 1 ? '' : 's'}`;
        })()
      : 'Not recorded');

  return (
    <HubLayout>
      <div className="hub-page er-results-page">
        <div className="hub-container er-results-container">
          {loading && (
            <LoadingState
              label="Loading your CBT result"
              detail="Fetching your saved attempt and answers."
              compact
            />
          )}

          {!loading && error && (
            <>
              {/* Direct routes must always render a heading: this page previously
                  lost its h1 to the shared ErrorState, and the e2e contract
                  (every public route renders an h1) caught it on main. */}
              <h1>CBT result unavailable</h1>
              <ErrorState
                error={error}
                onRetry={loadResult}
                action={<a className="hub-primary-btn" href="/cbt">Back to CBT</a>}
              />
            </>
          )}

          {deleteSuccess && (
            <InlineNotice tone="success" title="Result deleted">
              {deleteSuccess}
            </InlineNotice>
          )}

          {!loading && result && !deleteSuccess && (
            <>
              <section className="er-result-header" aria-labelledby="result-heading">
                <div className="er-result-hero">
                  <div className="er-result-ring" role="img" aria-label={`${displayPercent} percent in this paper`}>
                    <svg viewBox="0 0 120 120" aria-hidden="true">
                      <circle className="er-result-ring-track" cx="60" cy="60" r="52" pathLength="100" />
                      <circle className="er-result-ring-value" cx="60" cy="60" r="52" pathLength="100" strokeDasharray={`${displayPercent} 100`} />
                    </svg>
                    <span className="er-result-ring-label">{displayPercent}%</span>
                  </div>
                  <div className="er-result-hero-copy">
                    <span className="er-result-kicker">CBT result</span>
                    <h1 id="result-heading">{resultBand.title}</h1>
                    <p className="er-result-band-detail">{resultBand.detail}</p>
                    <p className="er-result-band-detail">
                      {correctCount} of {totalCount} question{totalCount === 1 ? '' : 's'} correct
                      {isWaecStyle ? ' · subject grades use estimated A1–F9 bands' : isJambStyle ? ` · total mark ${score}/${markMaximum} (estimated)` : ''}.
                    </p>
                    {!isWaecStyle && <div className="er-result-score">{isJambStyle ? score : Math.round((correctCount / Math.max(1, totalCount)) * 100)}<span>{`/${markMaximum}`}</span></div>}
                  </div>
                </div>
                {isWaecStyle && <p className="er-result-grade-note">Subject grades use estimated A1–F9 bands from this simulator's objective questions; official results may use subject-specific marking schemes.</p>}
                {isJambStyle && <p className="er-result-grade-note">Marks are estimated from subject-level correct-answer rates; official JAMB or institution scoring may differ.</p>}
              </section>

              <section className="er-result-counts-block" aria-label="Score summary">
                <div><span>Questions</span><strong>{totalCount}</strong></div>
                <div><span>Correct</span><strong className="is-correct">{correctCount}</strong></div>
                <div><span>Wrong</span><strong className="is-wrong">{wrongCount ?? '—'}</strong></div>
                <div><span>Unanswered</span><strong>{unansweredCount ?? '—'}</strong></div>
                <div><span>Time used</span><strong>{timeUsed}</strong></div>
              </section>

              {scoredSubjects.length > 0 && (
                <section className="er-result-guidance" aria-label="What this result means">
                  <div className="er-result-guidance-main">
                    <h2 className="er-result-section-title">What this means</h2>
                    {weakestSubject ? (
                      <p>
                        <strong>{weakestSubject.subject}</strong> was the lowest subject in this paper at <strong>{weakestSubject.percent}%</strong>.
                        {' '}A shorter {weakestSubject.subject} paper would give a clearer signal than repeating this paper immediately.
                        {strongestSubject && strongestSubject.subject !== weakestSubject.subject
                          ? ` ${strongestSubject.subject} was the strongest at ${strongestSubject.percent}%.`
                          : ''}
                      </p>
                    ) : scoredSubjects.length === 1 ? (
                      <p>
                        This paper covered <strong>{scoredSubjects[0].subject}</strong> only, so there is no subject comparison to make.
                        Add a second subject to see where to focus next.
                      </p>
                    ) : scoredSubjects.length > 1 && !subjectSpread ? (
                      <p>
                        No subject stood out in this paper — every subject scored <strong>{scoredSubjects[0].percent}%</strong>.
                        Use the answers below to decide which subject to revisit first.
                      </p>
                    ) : (
                      <p>Subject breakdown is unavailable for this attempt. The overall score is still recorded.</p>
                    )}
                  </div>
                  <div className="er-result-guidance-actions">
                    <a className="hub-primary-btn" href="/cbt"><RotateCcw size={15} /> Practise again</a>
                    <a className="hub-outline-btn" href="/dashboard/cbt">View My CBT <ArrowRight size={15} /></a>
                  </div>
                </section>
              )}

              {scoredSubjects.length > 0 && (
                <section className="er-result-subject-bars" aria-label="Subject comparison">
                  <h2 className="er-result-section-title">By subject</h2>
                  <ul>
                    {scoredSubjects.map((row) => (
                      <li key={row.subject}>
                        <div className="er-result-bar-head">
                          <span>{row.subject}</span>
                          <strong>{row.percent}%</strong>
                        </div>
                        <div
                          className="er-result-bar"
                          role="progressbar"
                          aria-label={`${row.subject}: ${row.percent} percent`}
                          aria-valuenow={row.percent}
                          aria-valuemin={0}
                          aria-valuemax={100}
                        >
                          <span style={{ width: `${row.percent}%` }} />
                        </div>
                        <span className="er-result-bar-meta">{row.correct} of {row.total} correct</span>
                      </li>
                    ))}
                  </ul>
                </section>
              )}

              {subjectRows.length > 0 && (
                <section className="er-result-subject-table-wrap er-result-visible-subject-table" aria-label="Performance by subject">
                  <h2 className="er-result-section-title">Performance by subject</h2>
                  <table className="er-result-subject-table">
                    <thead>
                      <tr>
                        <th scope="col">Subject</th>
                        <th scope="col" className="num">Questions</th>
                        <th scope="col" className="num">Correct</th>
                        <th scope="col" className="num">Wrong</th>
                        <th scope="col" className="num">{isWaecStyle ? 'Grade' : 'Mark'}</th>
                      </tr>
                    </thead>
                    <tbody>
                      {subjectRows.map((row) => {
                        const wrong = row.total - row.correct;
                        const pct = row.total ? Math.round((row.correct / row.total) * 100) : 0;
                        const grade = waecGrade(row.correct, row.total);
                        return (
                          <tr key={row.subject}>
                            <td>{row.subject}</td>
                            <td className="num">{row.total}</td>
                            <td className="num">{row.correct}</td>
                            <td className="num">{wrong}</td>
                            <td className="num"><b>{isWaecStyle ? grade.grade : `${pct} / 100`}</b>{isWaecStyle && <small className="er-result-grade-remark"> {grade.remark}</small>}</td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                  <ul className="er-result-mobile-subjects" aria-label="Subject performance">
                    {subjectRows.map((row) => {
                      const wrong = row.total - row.correct;
                      const pct = row.total ? Math.round((row.correct / row.total) * 100) : 0;
                      const grade = waecGrade(row.correct, row.total);
                      return (
                        <li className="hub-panel" key={row.subject}>
                          <h3>{row.subject}</h3>
                          <dl>
                            <div><dt>Questions</dt><dd>{row.total}</dd></div>
                            <div><dt>Correct</dt><dd>{row.correct}</dd></div>
                            <div><dt>Wrong</dt><dd>{wrong}</dd></div>
                            <div><dt>{isWaecStyle ? 'Grade' : 'Mark'}</dt><dd><b>{isWaecStyle ? grade.grade : `${pct} / 100`}</b>{isWaecStyle && <small className="er-result-grade-remark"> {grade.remark}</small>}</dd></div>
                          </dl>
                        </li>
                      );
                    })}
                  </ul>
                </section>
              )}

              <div
                aria-hidden="true"
                style={{ position: 'fixed', top: 0, left: '-10000px', width: 820, pointerEvents: 'none' }}
              >
                <CbtResultSlip
                  result={result}
                  studentName={studentName}
                  studentId={studentId}
                  subjectBreakdown={subjectRows.map((row) => ({
                    subject: row.subject,
                    questions: row.total,
                    correct: row.correct,
                    score: row.total ? (row.correct / row.total) * 100 : 0,
                  }))}
                />
              </div>

              <p className="er-result-review-intro">Your result is saved in CBT history. Leave it here to keep it, or use the trash button to remove it permanently.</p>
              <div className="er-result-actions" aria-label="Result actions">
                {(result.questions?.length ?? 0) > 0 ? (
                  <button type="button" className="hub-primary-btn" onClick={() => setShowReview((open) => !open)}>
                    {showReview ? 'Hide Answers' : 'Review Answers'}
                  </button>
                ) : (
                  <p role="status" className="er-result-review-intro">Your saved score is available. Answer-by-answer review is unavailable for this attempt.</p>
                )}
                <a className="hub-outline-btn" href="/cbt"><RotateCcw size={15} /> Try Again</a>
                <details className="hub-more">
                  <summary aria-label="More actions" className="hub-icon-btn" style={{ minWidth: '40px', padding: '0' }}><MoreHorizontal size={15} /></summary>
                  <div className="hub-more-panel" style={{ bottom: '100%', top: 'auto', marginBottom: '4px' }}>
                    <button
                      type="button"
                      onClick={printResult}
                      style={{ display: 'flex', alignItems: 'center', gap: '9px', width: '100%', padding: '7px 9px', background: 'transparent', border: 0, color: 'var(--er-text-primary)', fontSize: '13px', fontWeight: 560, cursor: 'pointer', textAlign: 'left' }}
                    >
                      <Printer size={15} aria-hidden="true" style={{ color: 'var(--er-primary)' }} /> Print result
                    </button>
                    <button
                      type="button"
                      onClick={downloadResult}
                      style={{ display: 'flex', alignItems: 'center', gap: '9px', width: '100%', padding: '7px 9px', background: 'transparent', border: 0, color: 'var(--er-text-primary)', fontSize: '13px', fontWeight: 560, cursor: 'pointer', textAlign: 'left' }}
                    >
                      <Download size={15} aria-hidden="true" style={{ color: 'var(--er-primary)' }} /> Download PDF
                    </button>
                    {result?.attempt?.id && (
                      <button
                        type="button"
                        onClick={() => { setDeleteError(''); setConfirmDelete(true); }}
                        style={{ display: 'flex', alignItems: 'center', gap: '9px', width: '100%', padding: '7px 9px', background: 'transparent', border: 0, color: '#b14933', fontSize: '13px', fontWeight: 560, cursor: 'pointer', textAlign: 'left' }}
                      >
                        <Trash2 size={15} aria-hidden="true" /> Delete result
                      </button>
                    )}
                  </div>
                </details>
                <button type="button" className="hub-text-btn er-result-return" onClick={() => navigateInApp('/cbt')}><ArrowLeft size={15} /> Back to CBT</button>
              </div>

              {showReview && (
                <section className="er-result-review" aria-labelledby="review-heading">
                  <h2 id="review-heading">Review answers</h2>
                  <p className="er-result-review-intro">Answers and explanations appear only after the attempt is submitted and the answer has passed human verification.</p>
                  {result.reviewUnavailable && <p role="status" className="er-result-review-pending">Secure answer review is not available yet. Your saved server-side score is unchanged.</p>}
                  <div className="er-result-review-filters" role="group" aria-label="Filter answer review">
                    {([
                      ['all', 'All questions'], ['correct', 'Correct'], ['incorrect', 'Incorrect'], ['unanswered', 'Unanswered'],
                    ] as const).map(([filter, label]) => <button key={filter} type="button" aria-pressed={reviewFilter === filter}
                      className={reviewFilter === filter ? 'is-active' : ''} onClick={() => setReviewFilter(filter)}>{label}</button>)}
                  </div>
                  <div className="er-result-review-list">
                    {visibleReviewQuestions.map((question) => {
                      const answer = answers.find((item) => item.question_id === question.id);
                      const selected = answer?.selected_option || null;
                      const isUnanswered = selected === null || selected === undefined;
                      const keyReleased = question.answer_verified === true && Boolean(question.correct_option);
                      const correctIndex = keyReleased ? String(question.correct_option).charCodeAt(0) - 65 : -1;
                      const selectedIndex = selected ? String(selected).charCodeAt(0) - 65 : -1;
                      const state = !keyReleased ? 'pending' : isUnanswered ? 'unanswered' : answer?.is_correct === true ? 'correct' : answer?.is_correct === false ? 'incorrect' : 'pending';
                      const options = [question.option_a, question.option_b, question.option_c, question.option_d];
                      const regions = Array.isArray(question.diagram_regions) ? question.diagram_regions.slice(0, 3) : [];
                      return (
                        <article className={`er-result-review-card ${state === 'correct' ? 'is-correct' : state === 'incorrect' ? 'is-wrong' : ''}`} key={question.id}>
                          <div className="er-result-review-head"><strong>Question {question.position}{question.subject ? ` · ${question.subject}` : ''}</strong><span>
                            {result?.attempt.reviewMarks?.[String(question.position)] ? 'Marked for review · ' : ''}
                            {state === 'correct' ? 'Correct' : state === 'incorrect' ? 'Incorrect' : state === 'unanswered' ? 'Unanswered' : 'Pending verification'}
                          </span></div>
                          {question.shared_passage && <blockquote className="er-result-review-passage">{question.shared_passage}</blockquote>}
                          <h3>{question.question_text}</h3>
                          {regions.map((figure, index) => <CbtReviewFigure key={`${question.id}-figure-${index}`} attemptId={result?.attempt.id || ''} question={question} index={index} figure={figure} />)}
                          <div className="er-result-review-options">
                            {options.map((option, index) => option ? <div className={`${index === correctIndex ? 'is-answer' : ''} ${index === selectedIndex && index !== correctIndex ? 'is-selected-wrong' : ''} ${index === selectedIndex && index === correctIndex ? 'is-selected-correct' : ''}`} key={index}>
                              <b>{String.fromCharCode(65 + index)}.</b> {option}{index === selectedIndex ? ' · Your answer' : ''}{index === correctIndex ? ' · Verified answer' : ''}
                            </div> : null)}
                          </div>
                          {keyReleased ? <p className="er-result-review-marks"><strong>Verified answer:</strong> {question.correct_option}{isUnanswered ? ' · Not answered' : ''} · <strong>Marks:</strong> {question.marks_awarded ?? 0}/{question.marks ?? 1}</p>
                            : <p className="er-result-review-pending" role="status">The correct answer and explanation are pending human verification.</p>}
                          {keyReleased && question.explanation && <p><strong>Explanation:</strong> {question.explanation}</p>}
                          <ReportQuestionControl questionId={question.id} />
                        </article>
                      );
                    })}
                    {!visibleReviewQuestions.length && <p className="er-result-review-pending">No questions match this filter.</p>}
                  </div>
                </section>
              )}
            </>
          )}
        </div>
      </div>
      <dialog ref={deleteDialog} className="er-confirm" onClose={() => setConfirmDelete(false)} aria-labelledby="er-result-delete-title">
        <div className="er-confirm-body" style={{ position: 'relative' }}>
          <button type="button" aria-label="Close delete confirmation" title="Close" onClick={() => { setConfirmDelete(false); deleteDialog.current?.close(); }} disabled={deleteBusy} style={{ position: 'absolute', top: 8, right: 8, display: 'grid', placeItems: 'center', width: 34, height: 34, border: '1px solid #d8dee8', borderRadius: 8, background: '#fff', color: '#344054', cursor: 'pointer' }}><X size={18} /></button>
          <h2 id="er-result-delete-title" style={{ paddingRight: 36 }}>Delete this CBT result?</h2>
          <p>This will permanently remove this CBT result and its saved answers from your saved history. This cannot be undone.</p>
          {deleteError && <p role="alert" className="hub-form-error">{deleteError}</p>}
          <div className="er-confirm-actions">
            <button type="button" className="hub-outline-btn" onClick={() => { setConfirmDelete(false); deleteDialog.current?.close(); }}>Keep result</button>
            <button type="button" className="er-danger-btn" onClick={() => void removeResult()} disabled={deleteBusy}>{deleteBusy ? 'Deleting…' : 'Delete permanently'}</button>
          </div>
        </div>
      </dialog>
    </HubLayout>
  );
}
