import { userFacingError } from '../../../lib/errors';
import { useEffect, useState } from 'react';
import { BookOpenCheck, RefreshCw } from 'lucide-react';
import { fetchAdminQuestionBanks, type AdminQuestionBankSummary } from '../../lib/api';
import { TimeAgo } from './AdminKit';

/**
 * Question-bank totals, from the database.
 *
 * Every number here is an aggregate of `cbt_exams` / `exam_questions` computed
 * by `admin_question_bank_summary()`. There is no fallback count: if the query
 * fails the panel says so, because a plausible-looking zero would be a lie
 * about a bank that may hold thousands of questions.
 *
 * JAMB, WAEC, NECO and Post-UTME are returned even when their bank is empty, so
 * "no questions yet" is visible rather than silently missing.
 */
export default function AdminQuestionBankOverview({ compact = false }: { compact?: boolean }) {
  const [items, setItems] = useState<AdminQuestionBankSummary[] | null>(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);

  async function load() {
    setLoading(true);
    setError('');
    try {
      setItems(await fetchAdminQuestionBanks());
    } catch (value) {
      setItems(null);
      setError(userFacingError(value, 'Question-bank totals could not be loaded.'));
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => { void load(); }, []);

  return (
    <section className={`admin-card admin-bank-overview${compact ? ' is-compact' : ''}`} aria-labelledby="question-bank-heading">
      <div className="admin-card-header">
        <h2 id="question-bank-heading">
          <BookOpenCheck size={15} aria-hidden="true" /> Question banks
        </h2>
        <div className="admin-header-actions">
          <span className="admin-footnote">Live counts from the question table</span>
          <button type="button" className="admin-btn small secondary" onClick={() => void load()} disabled={loading}>
            <RefreshCw size={12} className={loading ? 'spin' : undefined} aria-hidden="true" /> Refresh
          </button>
        </div>
      </div>

      {loading && !items && (
        <p className="admin-footnote" role="status">Counting questions…</p>
      )}

      {error && (
        <div className="admin-alert" role="alert">
          <span>{error}</span>
          <button type="button" className="admin-btn small" onClick={() => void load()}>Try again</button>
        </div>
      )}

      {items && (
        <div className="admin-bank-grid">
          {items.map((bank) => {
            const subjects = bank.subjects.slice(0, 6);
            const extraSubjects = bank.subjects.length - subjects.length;
            const years = bank.firstYear && bank.lastYear
              ? bank.firstYear === bank.lastYear ? String(bank.firstYear) : `${bank.firstYear}–${bank.lastYear}`
              : null;
            const state = bank.questionCount === 0
              ? 'Empty'
              : bank.approvedCount === 0
                ? 'Needs review'
                : bank.needsReviewCount > 0
                  ? 'Active · review pending'
                  : 'Active';
            return (
              <article className="admin-bank-tile" key={bank.examBody} aria-label={`${bank.examBody} question bank`}>
                <header>
                  <h3>{bank.examBody}</h3>
                  <span className={`admin-bank-state${bank.questionCount === 0 ? ' is-empty' : bank.approvedCount === 0 ? ' is-review' : ' is-active'}`}>
                    {state}
                  </span>
                </header>
                <p className="admin-bank-count">
                  <strong>{bank.questionCount.toLocaleString()}</strong> question{bank.questionCount === 1 ? '' : 's'}
                </p>
                <dl className="admin-bank-facts">
                  <div><dt>Approved</dt><dd>{bank.approvedCount.toLocaleString()}</dd></div>
                  <div><dt>Awaiting review</dt><dd>{bank.needsReviewCount.toLocaleString()}</dd></div>
                  <div><dt>Subjects</dt><dd>{bank.subjectCount.toLocaleString()}</dd></div>
                  <div><dt>Years</dt><dd>{years || 'Not recorded'}</dd></div>
                  <div><dt>Last updated</dt><dd>{bank.lastUpdated ? <TimeAgo value={bank.lastUpdated} /> : 'No questions yet'}</dd></div>
                </dl>
                {subjects.length > 0 && (
                  <p className="admin-bank-subjects">
                    {subjects.join(' · ')}
                    {extraSubjects > 0 ? ` · +${extraSubjects} more` : ''}
                  </p>
                )}
                {bank.questionCount > 0 && bank.approvedCount === 0 && (
                  <p className="admin-footnote">None of these questions is approved, so the simulator will not use this bank.</p>
                )}
              </article>
            );
          })}
        </div>
      )}
      {!compact && <SubjectCatalogueAuditPanel />}
    </section>
  );
}

interface CatalogueAuditEntry {
  examBody: string;
  canonicalKey: string;
  canonicalName: string;
  groups: string[];
  approved: boolean;
  active: boolean;
  compulsory: boolean;
  verificationStatus: string;
  aliases: string[];
  dbId: number | null;
  questionCount: number;
  status: 'READY' | 'BANK_EMPTY' | 'INVALID' | 'REVIEW_REQUIRED';
}

interface OrphanedQuestionRow {
  examBody: string;
  subject: string;
  count: number;
}

export function SubjectCatalogueAuditPanel() {
  const [entries, setEntries] = useState<CatalogueAuditEntry[]>([]);
  const [orphans, setOrphans] = useState<OrphanedQuestionRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [examFilter, setExamFilter] = useState('ALL');
  const [groupFilter, setGroupFilter] = useState('ALL');
  const [statusFilter, setStatusFilter] = useState('ALL');
  const [approvedFilter, setApprovedFilter] = useState('ALL');

  useEffect(() => {
    let cancelled = false;
    (async () => {
      setLoading(true);
      setError('');
      try {
        const res = await fetch('/api/admin/subject-catalogue/audit', { credentials: 'include' });
        if (!res.ok) throw new Error('Unable to load subject catalogue audit.');
        const data = (await res.json()) as {
          entries?: CatalogueAuditEntry[];
          orphanedQuestions?: OrphanedQuestionRow[];
        };
        if (!cancelled) {
          setEntries(data.entries || []);
          setOrphans(data.orphanedQuestions || []);
        }
      } catch (err) {
        if (!cancelled) setError(userFacingError(err, 'Subject catalogue audit could not be loaded.'));
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  const filtered = entries.filter((row) => {
    if (examFilter !== 'ALL' && row.examBody !== examFilter) return false;
    if (groupFilter !== 'ALL' && !row.groups.includes(groupFilter)) return false;
    if (statusFilter !== 'ALL' && row.status !== statusFilter) return false;
    if (approvedFilter === 'YES' && !row.approved) return false;
    if (approvedFilter === 'NO' && row.approved) return false;
    return true;
  });

  return (
    <div style={{ marginTop: '1.5rem' }}>
      <h3 style={{ marginBottom: '0.5rem' }}>Subject Catalogue Audit</h3>
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.5rem', marginBottom: '0.75rem' }}>
        <select value={examFilter} onChange={(e) => setExamFilter(e.target.value)} aria-label="Filter by exam body">
          <option value="ALL">All Exams</option>
          <option value="JAMB">JAMB</option>
          <option value="WAEC">WAEC</option>
          <option value="NECO">NECO</option>
        </select>
        <select value={groupFilter} onChange={(e) => setGroupFilter(e.target.value)} aria-label="Filter by group">
          <option value="ALL">All Groups</option>
          <option value="SCIENCE">Science</option>
          <option value="ARTS">Arts</option>
          <option value="COMMERCIAL">Commercial</option>
          <option value="SOCIAL_SCIENCE">Social Science</option>
          <option value="TECHNICAL">Technical</option>
          <option value="VOCATIONAL">Vocational</option>
          <option value="GENERAL">General</option>
        </select>
        <select value={statusFilter} onChange={(e) => setStatusFilter(e.target.value)} aria-label="Filter by status">
          <option value="ALL">All Statuses</option>
          <option value="READY">READY</option>
          <option value="BANK_EMPTY">BANK_EMPTY</option>
          <option value="INVALID">INVALID</option>
          <option value="REVIEW_REQUIRED">REVIEW_REQUIRED</option>
        </select>
        <select value={approvedFilter} onChange={(e) => setApprovedFilter(e.target.value)} aria-label="Filter by approved">
          <option value="ALL">Approved: All</option>
          <option value="YES">Approved: Yes</option>
          <option value="NO">Approved: No</option>
        </select>
      </div>
      {error && <p className="admin-footnote">{error}</p>}
      {loading ? (
        <p className="admin-footnote">Loading subject catalogue audit…</p>
      ) : (
        <div style={{ overflowX: 'auto' }}>
          <table className="admin-table" style={{ width: '100%', borderCollapse: 'collapse' }}>
            <thead>
              <tr>
                <th scope="col" align="left">Exam</th>
                <th scope="col" align="left">Group</th>
                <th scope="col" align="left">Subject</th>
                <th scope="col" align="left">Approved</th>
                <th scope="col" align="left">Active</th>
                <th scope="col" align="right">Questions</th>
                <th scope="col" align="left">Status</th>
                <th scope="col" align="left">Aliases</th>
              </tr>
            </thead>
            <tbody>
              {filtered.map((row) => (
                <tr key={`${row.examBody}-${row.canonicalKey}`}>
                  <td>{row.examBody}</td>
                  <td>{row.groups.join(', ')}</td>
                  <td>{row.canonicalName}</td>
                  <td>{row.approved ? 'Yes' : 'No'}</td>
                  <td>{row.active ? 'Yes' : 'No'}</td>
                  <td align="right">{row.questionCount}</td>
                  <td>{row.status}</td>
                  <td>{row.aliases.join(', ') || '—'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {orphans.length > 0 && (
        <div style={{ marginTop: '1rem' }}>
          <h4>Orphaned Questions ({orphans.reduce((s, r) => s + r.count, 0)})</h4>
          <ul>
            {orphans.map((o) => (
              <li key={`${o.examBody}-${o.subject}`}>
                {o.examBody}: {o.subject} ({o.count} questions)
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}
