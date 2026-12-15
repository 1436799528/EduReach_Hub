import { userFacingError } from '../lib/errors';
import { FormEvent, useEffect, useRef, useState } from 'react';
import { adminApiFetch, deleteAdminCbtExam, updateAdminCbtExam, fetchAdminInstitutions, previewCbtQuestionRegrade, regradeCbtQuestion, type AdminInstitution, type AdminCbtExam, type CbtRegradeResponse } from '../src/lib/api';
import { AdminEmptyState, AdminPageReport } from '../src/components/admin/AdminKit';
import AdminFilterSearch from '../src/components/admin/AdminFilterSearch';
import AdminQuestionBankOverview from '../src/components/admin/AdminQuestionBankOverview';
import AIQuestionSolverPanel from '../src/components/admin/AIQuestionSolverPanel';
import { Trash2 } from 'lucide-react';
import './AdminCbtPage.css';

type Exam = AdminCbtExam;
type Question = { id: string; exam_id: string; import_id?: string | null; subject?: string | null; question_text: string; option_a: string; option_b: string; option_c: string; option_d: string; correct_option: 'A'|'B'|'C'|'D'; explanation: string | null; marks: number; position: number; source_type: 'official_past_question'|'adapted_practice'|'original_practice'|'unverified'; source_name: string | null; source_url: string | null; source_year: number | null; syllabus_topic: string | null; difficulty: 'easy'|'moderate'|'difficult'|null; review_status: 'needs_review'|'approved'|'rejected'; format_verified: boolean; response_type: string };
type Filters = { search: string; subject: string; topic: string; year: string; review: string };
const emptyFilters: Filters = { search: '', subject: '', topic: '', year: '', review: '' };
const emptyExam: ExamForm = { title: '', exam_body: 'JAMB', institution_id: '', subject: 'Use of English', description: '', duration_minutes: '30', calculator_allowed: false, is_active: true, format_status: 'unverified', official_guidance_url: '', format_notes: '', guidance_year: '' };
const emptyQuestion: { subject: string; question_text: string; option_a: string; option_b: string; option_c: string; option_d: string; correct_option: 'A'|'B'|'C'|'D'; explanation: string; marks: string; position: string; source_type: Question['source_type']; source_name: string; source_url: string; source_year: string; syllabus_topic: string; difficulty: ''|'easy'|'moderate'|'difficult'; review_status: Question['review_status']; format_verified: boolean } = { subject: 'Use of English', question_text: '', option_a: '', option_b: '', option_c: '', option_d: '', correct_option: 'A', explanation: '', marks: '1', position: '1', source_type: 'unverified', source_name: '', source_url: '', source_year: '', syllabus_topic: '', difficulty: '', review_status: 'needs_review', format_verified: false };

type ExamForm = { title: string; exam_body: string; institution_id: string; subject: string; description: string; duration_minutes: string; calculator_allowed: boolean; is_active: boolean; format_status: 'verified'|'partially_verified'|'unverified'; official_guidance_url: string; format_notes: string; guidance_year: string };

type RegradeState = { questionId: string; expectedKey: Question['correct_option']; preview: CbtRegradeResponse | null; busy: boolean; error: string };

/**
 * Shows what a corrected answer key did to results that have already been
 * handed in, and only then offers to apply it. A regrade rewrites derived
 * scores, so the numbers are put in front of the operator before the button.
 */
function RegradePanel({ state, onApply, onClose }: { state: RegradeState; onApply: () => void; onClose: () => void }) {
  const result = state.preview?.result;
  const changed = result?.changed ?? 0;
  return <div className="admin-card" role="group" aria-label="Regrade affected attempts">
    <div className="admin-card-header"><h3>Regrade affected attempts</h3><button type="button" className="admin-text-btn" onClick={onClose}>Close</button></div>
    {state.error && <p role="alert">{state.error}</p>}
    {!state.preview && !state.error && <p>Checking submitted attempts that contain this question…</p>}
    {result && <>
      <p>{state.preview?.headline}</p>
      <p className="admin-quality-gate">Current key: {result.correctOption}. Only the attempts listed here are recomputed, from the answers those students stored when they submitted; every other question and every other attempt keeps its result. Nothing is added to a score, so re-running this changes nothing.</p>
      {result.attempts.length > 0 && <ul className="admin-quality-gate">
        {result.attempts.slice(0, 20).map((attempt) => <li key={attempt.attemptId}>
          {attempt.before.score ?? '—'}% → {attempt.after.score ?? '—'}% · {attempt.before.correctAnswers} to {attempt.after.correctAnswers} correct
        </li>)}
        {result.attempts.length > 20 && <li>…and {result.attempts.length - 20} more.</li>}
      </ul>}
      {result.truncated && <p className="admin-quality-gate">Only the first {result.attempts.length} affected attempts are listed; every affected attempt is still regraded and recorded in the audit log.</p>}
      <button type="button" className="admin-btn" onClick={onApply} disabled={state.busy || changed === 0 || result.applied} aria-busy={state.busy}>
        {result.applied ? 'Regraded' : state.busy ? 'Regrading…' : changed === 0 ? 'Nothing to regrade' : `Regrade ${changed} attempt${changed === 1 ? '' : 's'}`}
      </button>
    </>}
  </div>;
}

export default function AdminCbtPage() {
  const [exams, setExams] = useState<Exam[]>([]);
  const [institutions, setInstitutions] = useState<AdminInstitution[]>([]);
  const [selectedExam, setSelectedExam] = useState('');
  const [questions, setQuestions] = useState<Question[]>([]);
  const [questionFilters, setQuestionFilters] = useState<Filters>(emptyFilters);
  const [appliedFilters, setAppliedFilters] = useState<Filters>(emptyFilters);
  const [questionPage, setQuestionPage] = useState(1);
  const [hasMoreQuestions, setHasMoreQuestions] = useState(false);
  const [nextPosition, setNextPosition] = useState(1);
  const [questionsLoading, setQuestionsLoading] = useState(false);
  const questionRequest = useRef(0);
  const [examForm, setExamForm] = useState(emptyExam);
  const [editingExam, setEditingExam] = useState<ExamForm | null>(null);
  const [questionForm, setQuestionForm] = useState(emptyQuestion);
  const [editingQuestion, setEditingQuestion] = useState<string | null>(null);
  const [showExamForm, setShowExamForm] = useState(false);
  const [showQuestionForm, setShowQuestionForm] = useState(false);
  const [loading, setLoading] = useState(true);
  const [examsLoadError, setExamsLoadError] = useState('');
  const [questionLoadError, setQuestionLoadError] = useState('');
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState('');
  const [regrade, setRegrade] = useState<RegradeState | null>(null);

  async function loadExams() {
    const body = await adminApiFetch<{ items: Exam[] }>('/api/admin/cbt/exams');
    setExams(body.items || []);
    try { setInstitutions(await fetchAdminInstitutions()); } catch { setInstitutions([]); }
    setSelectedExam((current) => current || body.items?.[0]?.id || '');
  }
  async function loadQuestions(examId: string, filters: Filters, page: number) {
    const request = ++questionRequest.current;
    if (!examId) { setQuestions([]); setHasMoreQuestions(false); setQuestionsLoading(false); setQuestionLoadError(''); return; }
    setQuestionsLoading(true);
    setQuestionLoadError('');
    const params = new URLSearchParams({ page: String(page), pageSize: '50' });
    for (const [key, value] of Object.entries(filters)) if (value.trim()) params.set(key, value.trim());
    try {
      const body = await adminApiFetch<{ items: Question[]; hasMore: boolean; nextPosition: number }>(`/api/admin/cbt/exams/${encodeURIComponent(examId)}/questions?${params}`);
      if (request !== questionRequest.current) return;
      setQuestions(body.items || []);
      setHasMoreQuestions(body.hasMore);
      setNextPosition(body.nextPosition);
    } catch (e) {
      if (request === questionRequest.current) {
        setQuestions([]);
        setHasMoreQuestions(false);
        setQuestionLoadError(userFacingError(e, 'Unable to load exam questions.'));
      }
    } finally {
      if (request === questionRequest.current) setQuestionsLoading(false);
    }
  }
  useEffect(() => {
    void loadExams()
      .then(() => setExamsLoadError(''))
      .catch((e) => setExamsLoadError(userFacingError(e, 'Unable to load CBT exams.')))
      .finally(() => setLoading(false));
  }, []);
  useEffect(() => { void loadQuestions(selectedExam, appliedFilters, questionPage); return () => { questionRequest.current += 1; }; }, [selectedExam, appliedFilters, questionPage]);

  async function saveExam(event: FormEvent) {
    event.preventDefault(); setSaving(true); setMessage('');
    try {
      const body = await adminApiFetch<{ item: Exam }>('/api/admin/cbt/exams', { method: 'POST', body: JSON.stringify({ ...examForm, duration_minutes: Number(examForm.duration_minutes), institution_id: examForm.exam_body === 'POST-UTME' ? examForm.institution_id || null : null }) });
      setExams((items) => [body.item, ...items]); setSelectedExam(body.item.id); setExamForm(emptyExam); setShowExamForm(false);
      setMessage('Exam created. Its format defaults to unverified, and new questions require editorial review before they can be described as official past questions.');
    } catch (e) { setMessage(userFacingError(e, 'Unable to save exam.')); } finally { setSaving(false); }
  }

  function openEditExam(exam: Exam) {
    setEditingExam({
      title: exam.title,
      exam_body: exam.exam_body,
      institution_id: exam.institution_id || '',
      subject: exam.subject,
      description: exam.description || '',
      duration_minutes: String(exam.duration_minutes),
      calculator_allowed: exam.calculator_allowed === true,
      is_active: exam.is_active,
      format_status: exam.format_status || 'unverified',
      official_guidance_url: exam.official_guidance_url || '',
      format_notes: exam.format_notes || '',
      guidance_year: exam.guidance_year ? String(exam.guidance_year) : '',
    });
  }

  async function saveEditExam(event: FormEvent) {
    event.preventDefault();
    if (!selectedExam || !editingExam) return;
    setSaving(true); setMessage('');
    try {
      const updated = await updateAdminCbtExam(selectedExam, {
        title: editingExam.title.trim(),
        exam_body: editingExam.exam_body.trim(),
        institution_id: editingExam.exam_body.trim().toUpperCase() === 'POST-UTME' ? editingExam.institution_id || null : null,
        subject: editingExam.subject.trim(),
        description: editingExam.description.trim(),
        duration_minutes: Number(editingExam.duration_minutes),
        calculator_allowed: editingExam.calculator_allowed,
        is_active: editingExam.is_active,
        format_status: editingExam.format_status,
        official_guidance_url: editingExam.official_guidance_url.trim(),
        format_notes: editingExam.format_notes.trim(),
        guidance_year: editingExam.guidance_year ? Number(editingExam.guidance_year) : null,
      });
      setExams((items) => items.map((item) => item.id === updated.id ? { ...item, ...updated } : item));
      setEditingExam(null);
      setMessage('Exam configuration updated. The public setup page now shows this default duration.');
    } catch (e) {
      setMessage(userFacingError(e, 'Unable to update the exam.'));
    } finally { setSaving(false); }
  }

  async function toggleExamActive(exam: Exam) {
    setMessage('');
    try {
      const updated = await updateAdminCbtExam(exam.id, { is_active: !exam.is_active });
      setExams((items) => items.map((item) => item.id === updated.id ? { ...item, ...updated } : item));
      setMessage(updated.is_active ? `“${updated.title}” is live on the CBT page.` : `“${updated.title}” is hidden from students.`);
    } catch (e) { setMessage(userFacingError(e, 'Unable to update the exam.')); }
  }

  async function removeExam(exam: Exam) {
    if (!window.confirm(`Delete “${exam.title}” and all of its questions? Exams with student attempts cannot be deleted. Deactivate them instead.`)) return;
    setMessage('');
    try {
      await deleteAdminCbtExam(exam.id);
      setExams((items) => items.filter((item) => item.id !== exam.id));
      if (selectedExam === exam.id) { setSelectedExam(''); setQuestions([]); }
      setMessage('Exam deleted.');
    } catch (e) { setMessage(userFacingError(e, 'Unable to delete the exam.')); }
  }

  function startQuestion(question?: Question) {
    const defaultSubject = exams.find((item) => item.id === selectedExam)?.subject || 'Use of English';
    if (!question) { setEditingQuestion(null); setQuestionForm({ ...emptyQuestion, subject: defaultSubject, position: String(nextPosition) }); }
    else { setEditingQuestion(question.id); setQuestionForm({ subject: question.subject || defaultSubject, question_text: question.question_text, option_a: question.option_a, option_b: question.option_b, option_c: question.option_c, option_d: question.option_d, correct_option: question.correct_option, explanation: question.explanation || '', marks: String(question.marks), position: String(question.position), source_type: question.source_type || 'unverified', source_name: question.source_name || '', source_url: question.source_url || '', source_year: question.source_year ? String(question.source_year) : '', syllabus_topic: question.syllabus_topic || '', difficulty: question.difficulty || '', review_status: question.review_status || 'needs_review', format_verified: question.format_verified === true }); }
    setShowQuestionForm(true);
  }

  // Answer-key regrade (working guide 5.5 Step 7). The preview is a read-only
  // call, so a reviewer with cbt.read can see the damage without being able to
  // change a score; the apply button only appears once the preview has loaded
  // and says there is something to change.
  async function openRegrade(question: Question) {
    setRegrade({ questionId: question.id, expectedKey: question.correct_option, preview: null, busy: false, error: '' });
    try {
      const preview = await previewCbtQuestionRegrade(question.id);
      setRegrade((current) => current && current.questionId === question.id ? { ...current, preview } : current);
    } catch (e) {
      setRegrade((current) => current ? { ...current, error: userFacingError(e, 'Unable to check affected attempts.') } : current);
    }
  }

  async function applyRegrade() {
    if (!regrade) return;
    const { questionId, expectedKey } = regrade;
    setRegrade({ ...regrade, busy: true, error: '' });
    try {
      const applied = await regradeCbtQuestion(questionId, expectedKey);
      setRegrade((current) => current ? { ...current, busy: false, preview: applied } : current);
      setMessage(applied.headline);
    } catch (e) {
      setRegrade((current) => current ? { ...current, busy: false, error: userFacingError(e, 'Unable to regrade these attempts.') } : current);
    }
  }

  async function saveQuestion(event: FormEvent) {
    event.preventDefault(); if (!selectedExam) return; setSaving(true); setMessage('');
    try {
      const payload = { ...questionForm, marks: Number(questionForm.marks), position: Number(questionForm.position) };
      if (editingQuestion) await adminApiFetch(`/api/admin/cbt/questions/${encodeURIComponent(editingQuestion)}`, { method: 'PATCH', body: JSON.stringify(payload) });
      else await adminApiFetch(`/api/admin/cbt/exams/${encodeURIComponent(selectedExam)}/questions`, { method: 'POST', body: JSON.stringify(payload) });
      setShowQuestionForm(false); setEditingQuestion(null); setQuestionForm(emptyQuestion); setMessage('Question saved.');
      await loadQuestions(selectedExam, appliedFilters, questionPage);
    } catch (e) { setMessage(userFacingError(e, 'Unable to save question.')); } finally { setSaving(false); }
  }

  async function archiveQuestion(id: string) {
    if (!window.confirm('Remove this question from the exam?')) return;
    try { await adminApiFetch(`/api/admin/cbt/questions/${encodeURIComponent(id)}`, { method: 'DELETE' }); await loadQuestions(selectedExam, appliedFilters, questionPage); }
    catch (e) { setMessage(userFacingError(e, 'Unable to remove question.')); }
  }

  const exam = exams.find((item) => item.id === selectedExam);
  return <div className="admin-page">
    <AdminQuestionBankOverview />
    <div className="admin-page-header"><div><h1>CBT Exam Manager</h1><p>Manage the production CBT engine: exams, default durations, active state, question pools, answer keys and explanations. Public CBT cards read this catalogue directly, so no duration or question is hard-coded on the site.</p></div><button type="button" className="admin-btn success" onClick={() => setShowExamForm(true)}>+ New Exam</button></div>

    <AdminPageReport
      title="CBT catalogue reporting"
      items={[
        { label: 'CBT banks', value: exams.length.toLocaleString() },
        { label: 'Active banks', value: exams.filter((exam) => exam.is_active).length.toLocaleString() },
        { label: 'Questions here', value: questionsLoading ? '—' : questions.length.toLocaleString(), detail: selectedExam ? 'In the selected bank' : 'Select a bank to count' },
        { label: 'Approved questions', value: questionsLoading ? '—' : questions.filter((question) => question.review_status === 'approved').length.toLocaleString() },
      ]}
    />
    {message && <div className="admin-card">{message}</div>}
    {showExamForm && <form className="admin-card admin-question-form" onSubmit={saveExam}><div className="admin-card-header"><h2>Create Exam</h2><button type="button" className="admin-text-btn" onClick={() => setShowExamForm(false)}>Close</button></div><div className="admin-inline-form"><input className="admin-input" aria-label="Exam title" placeholder="Exam title" value={examForm.title} onChange={e=>setExamForm({...examForm,title:e.target.value})} required/><select aria-label="Exam body" className="admin-select" value={examForm.exam_body} onChange={e=>setExamForm({...examForm,exam_body:e.target.value})}><option>JAMB</option><option>WAEC</option><option>NECO</option><option>POST-UTME</option><option>EduReach</option></select><input className="admin-input" aria-label="Exam subject" placeholder="Subject (e.g. Use of English)" value={examForm.subject} onChange={e=>setExamForm({...examForm,subject:e.target.value})} required/>{examForm.exam_body === 'POST-UTME' && <select className="admin-select" aria-label="Post-UTME institution" value={examForm.institution_id} required={examForm.exam_body === 'POST-UTME'} onChange={e=>setExamForm({...examForm,institution_id:e.target.value})}><option value="">Choose participating school…</option>{institutions.filter(s=>s.post_utme_available && s.post_utme_verified && s.post_utme_method === 'cbt').map(s=><option key={s.id} value={s.id}>{s.school_name}</option>)}</select>}<input className="admin-input" aria-label="Default duration in minutes" type="number" min="5" max="180" value={examForm.duration_minutes} onChange={e=>setExamForm({...examForm,duration_minutes:e.target.value})}/><label className="admin-check-row"><input type="checkbox" checked={examForm.calculator_allowed} onChange={e=>setExamForm({...examForm,calculator_allowed:e.target.checked})}/> Calculator permitted for this exam</label></div><textarea className="admin-textarea" aria-label="Exam description" placeholder="Short description shown on the question-bank card" value={examForm.description} onChange={e=>setExamForm({...examForm,description:e.target.value})}/><div className="admin-inline-form"><select className="admin-select" aria-label="Format verification status" value={examForm.format_status} onChange={e=>setExamForm({...examForm,format_status:e.target.value as ExamForm['format_status']})}><option value="unverified">Format unverified</option><option value="partially_verified">Partially verified</option><option value="verified">Verified against official guidance</option></select><input className="admin-input" aria-label="Official guidance year" placeholder="Guidance year (e.g. 2026)" type="number" min="2000" max="2100" value={examForm.guidance_year} onChange={e=>setExamForm({...examForm,guidance_year:e.target.value})}/></div><input className="admin-input" aria-label="Official guidance URL" placeholder="Official guidance URL (HTTPS)" value={examForm.official_guidance_url} onChange={e=>setExamForm({...examForm,official_guidance_url:e.target.value})}/><textarea className="admin-textarea" aria-label="Format notes" placeholder="Paper structure, response type, verified duration/marks, and any limitations" value={examForm.format_notes} onChange={e=>setExamForm({...examForm,format_notes:e.target.value})}/><button type="submit" className="admin-btn" disabled={saving} aria-busy={saving}>{saving ? 'Saving…' : 'Create Exam'}</button></form>}
    <div className="admin-filter-card"><select aria-label="Select exam" className="admin-select" value={selectedExam} onChange={e=>{setSelectedExam(e.target.value); setEditingExam(null); setShowQuestionForm(false); setQuestionPage(1);}}><option value="">Select an exam</option>{exams.map(e=><option key={e.id} value={e.id}>{e.exam_body} · {e.subject} · {e.title}{e.is_active ? '' : ' (inactive)'}</option>)}</select>{exam && <span className="admin-filter-count">Default time: {exam.duration_minutes} minutes · Format: {exam.format_status?.replaceAll('_', ' ') || 'unverified'} · {exam.is_active ? 'live' : 'hidden'}</span>}</div>
    {selectedExam && exam && !editingExam && <div className="admin-page-header"><div><h2>{exam.title}</h2><p>{exam.description || 'No description.'}</p></div><div className="admin-header-actions"><button type="button" className="admin-btn secondary-dark" onClick={()=>openEditExam(exam)}>Edit exam</button><button type="button" className="admin-btn secondary-dark" onClick={()=>void toggleExamActive(exam)}>{exam.is_active ? 'Deactivate' : 'Activate'}</button><button type="button" className="admin-icon-btn admin-icon-btn--danger" aria-label="Delete" title={`Delete ${exam.title}`} onClick={()=>void removeExam(exam)}><Trash2 size={18} aria-hidden="true" /></button><button type="button" className="admin-btn" onClick={()=>startQuestion()}>+ Add Question</button></div></div>}
    {selectedExam && exam && editingExam && <form className="admin-card admin-question-form" onSubmit={saveEditExam}><div className="admin-card-header"><h2>Edit exam configuration</h2><button type="button" className="admin-text-btn" onClick={()=>setEditingExam(null)}>Cancel</button></div><div className="admin-inline-form"><input className="admin-input" aria-label="Exam title" value={editingExam.title} onChange={e=>setEditingExam({...editingExam,title:e.target.value})} required/><select aria-label="Exam body" className="admin-select" value={editingExam.exam_body} onChange={e=>setEditingExam({...editingExam,exam_body:e.target.value})}><option>JAMB</option><option>WAEC</option><option>NECO</option><option>POST-UTME</option><option>EDUREACH</option></select><input className="admin-input" aria-label="Exam subject" value={editingExam.subject} onChange={e=>setEditingExam({...editingExam,subject:e.target.value})} required/>{editingExam.exam_body === 'POST-UTME' && <select className="admin-select" aria-label="Post-UTME institution" value={editingExam.institution_id} required={editingExam.exam_body === 'POST-UTME'} onChange={e=>setEditingExam({...editingExam,institution_id:e.target.value})}><option value="">Choose participating school…</option>{institutions.filter(s=>s.post_utme_available && s.post_utme_verified && s.post_utme_method === 'cbt').map(s=><option key={s.id} value={s.id}>{s.school_name}</option>)}</select>}<input className="admin-input" aria-label="Default duration in minutes" type="number" min="5" max="180" value={editingExam.duration_minutes} onChange={e=>setEditingExam({...editingExam,duration_minutes:e.target.value})}/><label className="admin-check-row"><input type="checkbox" checked={editingExam.calculator_allowed} onChange={e=>setEditingExam({...editingExam,calculator_allowed:e.target.checked})}/> Calculator permitted for this exam</label></div><textarea className="admin-textarea" aria-label="Exam description" value={editingExam.description} onChange={e=>setEditingExam({...editingExam,description:e.target.value})}/><div className="admin-inline-form"><select className="admin-select" aria-label="Format verification status" value={editingExam.format_status} onChange={e=>setEditingExam({...editingExam,format_status:e.target.value as ExamForm['format_status']})}><option value="unverified">Format unverified</option><option value="partially_verified">Partially verified</option><option value="verified">Verified against official guidance</option></select><input className="admin-input" aria-label="Official guidance year" placeholder="Guidance year" type="number" min="2000" max="2100" value={editingExam.guidance_year} onChange={e=>setEditingExam({...editingExam,guidance_year:e.target.value})}/></div><input className="admin-input" aria-label="Official guidance URL" placeholder="Official guidance URL (HTTPS)" value={editingExam.official_guidance_url} onChange={e=>setEditingExam({...editingExam,official_guidance_url:e.target.value})}/><textarea className="admin-textarea" aria-label="Format notes" placeholder="Paper structure, response type, verified duration/marks, and limitations" value={editingExam.format_notes} onChange={e=>setEditingExam({...editingExam,format_notes:e.target.value})}/><label className="admin-check-row" style={{margin:'8px 0'}}><input type="checkbox" checked={editingExam.is_active} onChange={e=>setEditingExam({...editingExam,is_active:e.target.checked})}/> Active (visible to students)</label><p className="admin-quality-gate">Default duration is the single source of truth for this exam's time: the setup page shows it, and students may only choose durations up to this value. The countdown itself starts inside the CBT hall.</p><button type="submit" className="admin-btn" disabled={saving} aria-busy={saving}>{saving ? 'Saving…' : 'Save exam configuration'}</button></form>}
    {showQuestionForm && <form className="admin-card admin-question-form" onSubmit={saveQuestion}><div className="admin-card-header"><h2>{editingQuestion ? 'Edit Question' : 'Add Question'}</h2><button type="button" className="admin-text-btn" onClick={()=>setShowQuestionForm(false)}>Close</button></div><input className="admin-input" aria-label="Question subject" placeholder="Subject (e.g. Use of English, Mathematics)" value={questionForm.subject} onChange={e=>setQuestionForm({...questionForm,subject:e.target.value})} required/><textarea className="admin-textarea" aria-label="Question text" placeholder="Question text" value={questionForm.question_text} onChange={e=>setQuestionForm({...questionForm,question_text:e.target.value})} required/><div className="admin-option-grid">{(['a','b','c','d'] as const).map(letter=><input key={letter} className="admin-input" aria-label={`Option ${letter.toUpperCase()}`} placeholder={`Option ${letter.toUpperCase()}`} value={questionForm[`option_${letter}`]} onChange={e=>setQuestionForm({...questionForm,[`option_${letter}`]:e.target.value})} required/>)}</div><div className="admin-inline-form"><select aria-label="Correct answer option" className="admin-select" value={questionForm.correct_option} onChange={e=>setQuestionForm({...questionForm,correct_option:e.target.value as 'A'|'B'|'C'|'D'})}><option>A</option><option>B</option><option>C</option><option>D</option></select><input className="admin-input" aria-label="Question marks" type="number" min="1" value={questionForm.marks} onChange={e=>setQuestionForm({...questionForm,marks:e.target.value})}/><input className="admin-input" aria-label="Question position" type="number" min="1" value={questionForm.position} onChange={e=>setQuestionForm({...questionForm,position:e.target.value})}/></div><input className="admin-input" aria-label="Question explanation" placeholder="Explanation (optional)" value={questionForm.explanation} onChange={e=>setQuestionForm({...questionForm,explanation:e.target.value})}/><div className="admin-inline-form"><select className="admin-select" aria-label="Question source type" value={questionForm.source_type} onChange={e=>setQuestionForm({...questionForm,source_type:e.target.value as Question['source_type']})}><option value="unverified">Source unverified</option><option value="official_past_question">Official past question (verify source)</option><option value="adapted_practice">Adapted practice question</option><option value="original_practice">Original EduReach practice</option></select><select className="admin-select" aria-label="Editorial review status" value={questionForm.review_status} onChange={e=>setQuestionForm({...questionForm,review_status:e.target.value as Question['review_status']})}><option value="needs_review">Needs review</option><option value="approved">Approved</option><option value="rejected">Rejected</option></select><select className="admin-select" aria-label="Question difficulty" value={questionForm.difficulty} onChange={e=>setQuestionForm({...questionForm,difficulty:e.target.value as typeof questionForm.difficulty})}><option value="">Difficulty not set</option><option value="easy">Easy</option><option value="moderate">Moderate</option><option value="difficult">Difficult</option></select></div><div className="admin-inline-form"><input className="admin-input" aria-label="Source name" placeholder="Source / publication name" value={questionForm.source_name} onChange={e=>setQuestionForm({...questionForm,source_name:e.target.value})}/><input className="admin-input" aria-label="Source year" placeholder="Source year" type="number" min="1990" max="2100" value={questionForm.source_year} onChange={e=>setQuestionForm({...questionForm,source_year:e.target.value})}/><input className="admin-input" aria-label="Syllabus topic" placeholder="Syllabus topic" value={questionForm.syllabus_topic} onChange={e=>setQuestionForm({...questionForm,syllabus_topic:e.target.value})}/></div><input className="admin-input" aria-label="Question source URL" placeholder="Source URL (HTTPS)" value={questionForm.source_url} onChange={e=>setQuestionForm({...questionForm,source_url:e.target.value})}/><label className="admin-check-row" style={{margin:'8px 0'}}><input type="checkbox" checked={questionForm.format_verified} onChange={e=>setQuestionForm({...questionForm,format_verified:e.target.checked})}/> Verified against this exam body, subject and applicable year</label><p className="admin-quality-gate">Mark a question as an official past question only after checking its source. Approval alone does not prove official provenance; the source and exam format must be verified separately.</p><button type="submit" className="admin-btn" disabled={saving} aria-busy={saving}>{saving ? 'Saving…' : 'Save Question'}</button></form>}
    {selectedExam && <div className="admin-filter-card" role="group" aria-label="Question filters">
      <AdminFilterSearch
        value={questionFilters.search}
        onChange={(value) => setQuestionFilters({ ...questionFilters, search: value })}
        label="Search question text or full ID"
        placeholder="Question text or full ID"
        suggestionLabel="Question suggestions"
        items={questions.map((question) => ({
          id: question.id,
          title: question.question_text,
          description: [question.subject, question.syllabus_topic, question.source_name].filter(Boolean).join(' · '),
          category: `Question ${question.position}`,
          keywords: [
            question.id, question.option_a, question.option_b, question.option_c, question.option_d,
            question.explanation, question.review_status, String(question.source_year ?? ''),
          ],
        }))}
      />
      <input className="admin-input" aria-label="Filter question subject" placeholder="Subject" maxLength={120} value={questionFilters.subject} onChange={e => setQuestionFilters({ ...questionFilters, subject: e.target.value })} />
      <input className="admin-input" aria-label="Filter question topic" placeholder="Topic" maxLength={120} value={questionFilters.topic} onChange={e => setQuestionFilters({ ...questionFilters, topic: e.target.value })} />
      <input className="admin-input" aria-label="Filter source year" placeholder="Year" type="number" min="1954" max="2100" value={questionFilters.year} onChange={e => setQuestionFilters({ ...questionFilters, year: e.target.value })} />
      <select className="admin-select" aria-label="Filter question review status" value={questionFilters.review} onChange={e => setQuestionFilters({ ...questionFilters, review: e.target.value })}><option value="">All review statuses</option><option value="needs_review">Needs review</option><option value="approved">Approved</option><option value="rejected">Rejected</option></select>
      <button className="admin-btn" type="button" onClick={() => { setQuestionPage(1); setAppliedFilters({ ...questionFilters }); }}>Search questions</button>
      <button className="admin-btn secondary-dark" type="button" onClick={() => { setQuestionFilters(emptyFilters); setAppliedFilters({ ...emptyFilters }); setQuestionPage(1); }}>Clear filters</button>
    </div>}
    {selectedExam && !questionsLoading && <AIQuestionSolverPanel examId={selectedExam} questions={questions.map(({ id, position, subject }) => ({ id, position, subject }))} />}
    {selectedExam && <div className="admin-filter-card" aria-label="Question pages"><button type="button" className="admin-btn secondary-dark" disabled={questionPage === 1 || questionsLoading} onClick={() => setQuestionPage(page => page - 1)}>Previous</button><span aria-live="polite">{questionsLoading ? 'Loading questions…' : `Page ${questionPage} · ${questions.length} shown`}</span><button type="button" className="admin-btn secondary-dark" disabled={!hasMoreQuestions || questionsLoading} onClick={() => setQuestionPage(page => page + 1)}>Next</button></div>}
    {loading ? <div className="admin-card empty-state">Loading CBT exams…</div> : examsLoadError ? <div className="admin-card" role="alert"><AdminEmptyState title="CBT banks could not be loaded" hint={examsLoadError} /></div> : !exams.length ? <div className="admin-card empty-state">No CBT exams have been created. Create the first exam and add its approved questions. The public CBT page stays empty until then.</div> : questionLoadError ? <div className="admin-card" role="alert"><AdminEmptyState title="Questions could not be loaded" hint={questionLoadError} /></div> : selectedExam && <div className="admin-list">{questions.map((q)=><div className="admin-card admin-question-card" key={q.id}><div className="admin-question-top"><span className="question-tag">Question {q.position}{q.subject ? ` · ${q.subject}` : ''}</span><div><button type="button" className="admin-text-btn" onClick={()=>void openRegrade(q)}>Regrade</button><button type="button" className="admin-text-btn" onClick={()=>startQuestion(q)}>Edit</button><button type="button" className="admin-text-btn danger-text" onClick={()=>void archiveQuestion(q.id)}>Remove</button></div></div><h3>{q.question_text}</h3><div className="admin-options"><div>A. {q.option_a}</div><div>B. {q.option_b}</div><div>C. {q.option_c}</div><div>D. {q.option_d}</div></div><small>ID: {q.id} · Correct: <b>{q.correct_option}</b> · {q.marks} mark{q.marks === 1 ? '' : 's'}</small>{q.explanation && <p>Explanation: {q.explanation}</p>}{q.import_id && <p><a href="/admin/question-imports">Imported source: {q.import_id}</a></p>}<p className="admin-quality-gate">Source: {q.source_type?.replaceAll('_', ' ') || 'unverified'}{q.source_year ? ` · ${q.source_year}` : ''} · Review: {q.review_status?.replaceAll('_', ' ') || 'needs review'} · Format {q.format_verified ? 'verified' : 'not verified'}{q.source_url ? <> · <a href={q.source_url} target="_blank" rel="noreferrer">source</a></> : null}</p>{regrade && regrade.questionId === q.id && <RegradePanel state={regrade} onApply={() => void applyRegrade()} onClose={() => setRegrade(null)} />}</div>)}{!questionsLoading && !questions.length && <div className="admin-card empty-state">No questions match this page and its filters. Students can practise unapproved questions as unverified practice material; rejected items are hidden from papers. Approve an item only after checking its source and exam format.</div>}</div>}
  </div>;
}
