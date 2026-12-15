import { useCallback, useEffect, useMemo, useState } from 'react';
import { Download, RefreshCw, Sparkles } from 'lucide-react';
import { userFacingError } from '../../../lib/errors';
import {
  fetchAiSolverProposals,
  fetchAiSolverQuestions,
  reviewAiSolution,
  solveBankQuestion,
  type AiSolverProposalItem,
} from '../../lib/aiQuestionSolverApi';
import { AdminEmptyState } from './AdminKit';

type QuestionRef = { id: string; position: number; subject?: string | null };

function latestProposals(items: AiSolverProposalItem[]): AiSolverProposalItem[] {
  const latest = new Map<string, AiSolverProposalItem>();
  for (const item of items) {
    const existing = latest.get(item.question.id);
    if (!existing || existing.proposal.created_at < item.proposal.created_at) latest.set(item.question.id, item);
  }
  return [...latest.values()].sort((a, b) => a.question.position - b.question.position);
}

function csvEscape(value: unknown): string {
  return `"${String(value ?? '').replaceAll('"', '""')}"`;
}

export default function AIQuestionSolverPanel({ examId, questions }: { examId: string; questions: QuestionRef[] }) {
  const [subject, setSubject] = useState(questions[0]?.subject || '');
  const [selected, setSelected] = useState<string[]>([]);
  const [proposals, setProposals] = useState<AiSolverProposalItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState({ done: 0, total: 0 });
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [failedQuestions, setFailedQuestions] = useState<Array<{ id: string; message: string }>>([]);
  const [drafts, setDrafts] = useState<Record<string, { answer: string; explanation: string; summary: string }>>({});

  const refresh = useCallback(async () => {
    if (!examId) return;
    setLoading(true);
    setError('');
    try { setProposals(await fetchAiSolverProposals(examId)); }
    catch (caught) { setError(userFacingError(caught, 'AI solution proposals could not be loaded.')); }
    finally { setLoading(false); }
  }, [examId]);

  const initialSubject = questions[0]?.subject || '';
  useEffect(() => {
    setSelected([]);
    setSubject(initialSubject);
    void refresh();
  }, [examId, initialSubject, refresh]);

  const visibleQuestions = questions;
  const latest = useMemo(() => latestProposals(proposals), [proposals]);
  const unresolved = latest.filter((item) => ['unresolved', 'disputed', 'ai_proposed', 'held'].includes(item.status));
  const pending = latest.filter((item) => !item.latestDecision || item.latestDecision.event_type === 'held');

  function toggle(id: string) {
    setSelected((items) => items.includes(id) ? items.filter((item) => item !== id) : [...items, id]);
  }

  async function solve(ids: string[], force = false) {
    if ((busy && !force) || !ids.length) return;
    setBusy(true);
    setError('');
    setNotice('');
    setFailedQuestions([]);
    setProgress({ done: 0, total: ids.length });
    let success = 0;
    const failures: string[] = [];
    for (const id of ids) {
      try { await solveBankQuestion(examId, id); success += 1; }
      catch (caught) {
        const message = userFacingError(caught, `Question ${id} failed.`);
        failures.push(`${id}: ${message}`);
        setFailedQuestions((items) => [...items, { id, message }]);
      }
      setProgress((state) => ({ ...state, done: state.done + 1 }));
    }
    setSelected([]);
    setNotice(`${success} of ${ids.length} question${ids.length === 1 ? '' : 's'} processed. Every generated answer remains an AI proposal until a human reviewer acts.`);
    if (failures.length) setError(`${failures.length} question${failures.length === 1 ? '' : 's'} failed: ${failures.slice(0, 3).join(' ')}`);
    await refresh();
    setBusy(false);
  }

  async function solveWholeSubject() {
    if (!subject.trim() || busy) return;
    setBusy(true);
    setError('');
    try {
      const rows = await fetchAiSolverQuestions(examId, subject.trim());
      if (!rows.length) { setNotice('No questions were found for that exact subject in this bank.'); setBusy(false); return; }
      const batch = rows.slice(0, 100);
      if (rows.length > batch.length) setNotice(`Processing 100 of ${rows.length} questions; the subject batch is capped at 100 per run.`);
      await solve(batch.map((row) => row.id), true);
    } catch (caught) {
      setError(userFacingError(caught, 'Unable to load this subject batch.'));
      setBusy(false);
    }
  }

  async function decide(item: AiSolverProposalItem, decision: 'approve' | 'correct' | 'reject' | 'hold') {
    const draft = drafts[item.proposal.id] || {
      answer: String(item.proposal.evidence.proposed_option || ''),
      explanation: String(item.proposal.evidence.explanation || ''),
      summary: '',
    };
    setError('');
    try {
      await reviewAiSolution({
        proposalId: item.proposal.id,
        decision,
        correctOption: decision === 'correct' ? draft.answer : String(item.proposal.evidence.proposed_option || ''),
        explanation: draft.explanation,
        summary: draft.summary,
      });
      setNotice(`Review recorded: ${decision}. An AI proposal alone is never marked verified.`);
      await refresh();
    } catch (caught) { setError(userFacingError(caught, 'The review was not recorded.')); }
  }

  function exportUnresolved() {
    const rows: unknown[][] = [['question', 'subject', 'status', 'proposed_answer', 'verified_answer', 'authoritative_key', 'concerns', 'explanation']];
    for (const item of unresolved) rows.push([
      item.question.position,
      item.question.subject,
      item.status,
      item.proposal.evidence.proposed_option || item.proposal.evidence.proposed_answer_text,
      item.question.correct_option,
      item.proposal.evidence.authoritative_key,
      Array.isArray(item.proposal.evidence.ambiguity) ? item.proposal.evidence.ambiguity.join('; ') : item.proposal.evidence.failure,
      item.proposal.evidence.explanation,
    ]);
    const blob = new Blob([rows.map((row) => row.map(csvEscape).join(',')).join('\n')], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `ai-question-review-${examId}.csv`;
    link.click();
    URL.revokeObjectURL(url);
  }

  return <section className="admin-card ai-question-solver" aria-labelledby="ai-question-solver-title">
    <div className="admin-card-header">
      <div><h2 id="ai-question-solver-title"><Sparkles size={18} aria-hidden="true" /> AI question-solving agent</h2>
        <p className="admin-quality-gate">Proposals only: AI cannot publish or verify an answer. Existing verified keys are compared and cannot be overwritten here.</p></div>
      <button type="button" className="admin-text-btn" onClick={() => void refresh()} disabled={loading || busy}><RefreshCw size={15} /> Refresh</button>
    </div>
    {error && <p role="alert" className="hub-form-error">{error}</p>}
    {notice && <p role="status" className="ai-question-solver-notice">{notice}</p>}
    {failedQuestions.length > 0 && <div className="ai-question-solver-failures" aria-label="Questions that failed and can be retried">
      <strong>Failed questions</strong>
      {failedQuestions.map((failure) => <div key={failure.id}><span>{visibleQuestions.find((question) => question.id === failure.id)?.position || failure.id}: {failure.message}</span>
        <button type="button" className="admin-text-btn" disabled={busy} onClick={() => void solve([failure.id])}>Retry</button>
      </div>)}
    </div>}
    <div className="ai-question-solver-controls">
      <button type="button" className="admin-btn" onClick={() => void solve(selected)} disabled={busy || !selected.length}>
        {busy ? `Processing ${progress.done}/${progress.total}…` : `Solve selected (${selected.length})`}
      </button>
      <label>Whole subject batch
        <input className="admin-input" value={subject} maxLength={120} onChange={(event) => setSubject(event.target.value)} placeholder="Enter any subject in this bank" />
      </label>
      <button type="button" className="admin-btn secondary-dark" onClick={() => void solveWholeSubject()} disabled={busy || !subject.trim()}>
        Solve subject
      </button>
      <button type="button" className="admin-btn secondary-dark" onClick={exportUnresolved} disabled={!unresolved.length}>
        <Download size={15} /> Export unresolved/disputed
      </button>
    </div>
    {visibleQuestions.length > 0 && <div className="ai-question-solver-selection" role="group" aria-label="Select questions for AI solving">
      {visibleQuestions.map((question) => <div className="ai-question-solver-select-row" key={question.id}>
        <label><input type="checkbox" checked={selected.includes(question.id)} onChange={() => toggle(question.id)} />
          Question {question.position}{question.subject ? ` · ${question.subject}` : ''}
        </label>
        <button type="button" className="admin-text-btn" disabled={busy} onClick={() => void solve([question.id])}>Solve one</button>
      </div>)}
    </div>}
    <div className="ai-question-solver-proposals">
      <div className="admin-card-header"><h3>Latest proposals</h3><span>{pending.length} awaiting review</span></div>
      {loading ? <p>Loading proposal history…</p> : !latest.length ? <AdminEmptyState title="No AI proposals yet" hint="Solve one question, a selected batch, or all questions in a subject." /> : latest.map((item) => {
        const evidence = item.proposal.evidence;
        const draft = drafts[item.proposal.id] || {
          answer: String(evidence.proposed_option || ''),
          explanation: String(evidence.explanation || ''),
          summary: '',
        };
        const setDraft = (patch: Partial<typeof draft>) => setDrafts((state) => ({ ...state, [item.proposal.id]: { ...draft, ...patch } }));
        const isPending = !item.latestDecision || item.latestDecision.event_type === 'held';
        const isSolveResult = item.proposal.event_type === 'ai_solved';
        return <article className="ai-question-solver-proposal" key={item.proposal.id}>
          <div className="admin-question-top"><strong>Question {item.question.position} · {item.question.subject}</strong><span className={`ai-solver-status status-${item.status}`}>{item.status.replaceAll('_', ' ')}</span></div>
          <p>{item.question.question_text}</p>
          <p><strong>AI-proposed:</strong> {evidence.proposed_option || evidence.proposed_answer_text || 'No defensible answer'} · <strong>Model:</strong> {evidence.model_provider || 'unavailable'}/{evidence.model_name || 'unknown'} · {evidence.generated_at}</p>
          {item.question.answer_verification_status === 'verified' && <p><strong>Existing verified key:</strong> {item.question.correct_option} {evidence.disagreement ? '— DISAGREEMENT: human review required' : ''}</p>}
          {evidence.authoritative_key && <p><strong>Recorded authoritative key:</strong> {String(evidence.authoritative_key)}</p>}
          {Array.isArray(evidence.ambiguity) && evidence.ambiguity.length > 0 && <p className="ai-solver-warning"><strong>Unresolved concern:</strong> {evidence.ambiguity.join('; ')}</p>}
          {evidence.failure && <p className="ai-solver-warning">{String(evidence.failure)}</p>}
          <p><strong>Explanation:</strong> {evidence.explanation || 'No explanation returned.'}</p>
          {evidence.reasoning && <details><summary>Reasoning record</summary><dl>{Object.entries(evidence.reasoning).map(([key, value]) => <div key={key}><dt>{key.replaceAll('_', ' ')}</dt><dd>{value}</dd></div>)}</dl></details>}
          {isPending && <>
            <div className="ai-solver-review-fields">
              <label>Answer option (correct uses this; approve uses AI option)
                <select className="admin-select" value={draft.answer} onChange={(event) => setDraft({ answer: event.target.value })}>
                  <option value="">Choose an answer</option>{['A', 'B', 'C', 'D'].map((option) => <option value={option} key={option}>{option}</option>)}
                </select>
              </label>
              <label>Explanation to approve or correct<textarea className="admin-textarea" rows={3} maxLength={12000} value={draft.explanation} onChange={(event) => setDraft({ explanation: event.target.value })} /></label>
              <label>Human review summary (required)<textarea className="admin-textarea" rows={2} maxLength={1000} value={draft.summary} onChange={(event) => setDraft({ summary: event.target.value })} /></label>
            </div>
            <div className="ai-solver-review-actions">
              <button type="button" className="admin-btn" disabled={!isSolveResult || !draft.summary.trim() || !evidence.proposed_option || busy} onClick={() => void decide(item, 'approve')}>Approve AI-proposed answer</button>
              <button type="button" className="admin-btn secondary-dark" disabled={!isSolveResult || !draft.summary.trim() || !draft.answer || !draft.explanation.trim() || busy} onClick={() => void decide(item, 'correct')}>Approve corrected answer</button>
              <button type="button" className="admin-text-btn" disabled={!draft.summary.trim()} onClick={() => void decide(item, 'hold')}>Hold</button>
              <button type="button" className="admin-text-btn danger-text" disabled={!draft.summary.trim()} onClick={() => void decide(item, 'reject')}>Reject</button>
              <button type="button" className="admin-text-btn" disabled={busy} onClick={() => void solve([item.question.id])}>Retry</button>
            </div>
          </>}
          {!isPending && <p className="admin-quality-gate">Decision recorded by an authorized reviewer. {item.latestDecision?.created_at || ''}</p>}
        </article>;
      })}
    </div>
  </section>;
}
