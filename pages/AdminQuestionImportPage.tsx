import { userFacingError } from '../lib/errors';
import { useCallback, useEffect, useMemo, useRef, useState, type DragEvent } from 'react';
import { ArrowLeft, CheckCircle2, Download, FileText, Pencil, RefreshCw, Trash2, Upload, XCircle } from 'lucide-react';
import {
  fetchCbtBank,
  fetchCbtExams,
  type AdminQuestionImport,
  type AdminQuestionImportDetail,
  type AdminQuestionImportItem,
  type QuestionSourceRegion,
  type CbtExamSummary,
} from '../src/lib/api';
import {
  IMPORT_UPLOAD_ACCEPT,
  commitAdminQuestionImport,
  createManualAdminQuestionImportItem,
  deleteAdminQuestionImport,
  fetchAdminQuestionImport,
  fetchAdminQuestionImportPagePreview,
  fetchAdminQuestionImportSource,
  fetchAdminQuestionImports,
  fetchQuestionVerificationEvents,
  appendQuestionVerificationEvent,
  type AdminQuestionVerificationEvent,
  type QuestionVerificationEventType,
  retryAdminQuestionImport,
  reviewAdminQuestionImportItem,
  verifyAdminQuestionImportItem,
  updateAdminQuestionImport,
  updateAdminQuestionImportItem,
  uploadAdminQuestionImport,
} from '../src/lib/adminQuestionImportApi';
import WaveLoader from '../src/components/WaveLoader';
import { AdminEmptyState, AdminPageReport, StatusBadge, TimeAgo } from '../src/components/admin/AdminKit';
import { usePendingPhase } from '../src/lib/usePendingPhase';
import QuestionSourcePreview from './QuestionSourcePreview';

const MAX_BYTES = 20 * 1024 * 1024;

const STATUS_LABEL: Record<AdminQuestionImport['status'], string> = {
  queued: 'Queued',
  processing: 'Extracting',
  extracted: 'Needs review',
  failed: 'Extraction failed',
  completed: 'Saved',
  archived: 'Archived',
};

type UploadState = {
  key: string;
  name: string;
  fraction: number;
  status: 'uploading' | 'done' | 'error';
  message: string;
  importId?: string;
};

type Draft = {
  question_text: string;
  option_a: string;
  option_b: string;
  option_c: string;
  option_d: string;
  option_e: string;
  correct_option: string;
  explanation: string;
  passage: string;
  topic: string;
  source_page: number | null;
  source_question_number: string;
  question_type: AdminQuestionImportItem['question_type'];
  source_region: QuestionSourceRegion | null;
  diagram_regions: QuestionSourceRegion[];
};

function bytesLabel(bytes: number): string {
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

function verificationLabel(status: AdminQuestionImportItem['question_verification_status']): string {
  return {
    ocr_extracted: 'OCR extracted — not verified',
    needs_correction: 'Needs correction',
    manual_transcription_pending: 'Manually transcribed — awaiting verification',
    human_verified: 'Human verified',
    approved_for_publication: 'Approved for publication',
  }[status];
}

function draftFor(item: AdminQuestionImportItem): Draft {
  return {
    question_text: item.question_text,
    option_a: item.option_a,
    option_b: item.option_b,
    option_c: item.option_c,
    option_d: item.option_d,
    option_e: item.option_e || '',
    correct_option: item.correct_option || '',
    explanation: item.explanation || '',
    passage: item.shared_passage || item.passage || '',
    topic: item.topic || '',
    source_page: item.source_page,
    source_question_number: item.source_question_number || '',
    question_type: item.question_type,
    source_region: item.source_region,
    diagram_regions: item.diagram_regions || [],
  };
}


export default function AdminQuestionImportPage() {
  const [imports, setImports] = useState<AdminQuestionImport[]>([]);
  const [exams, setExams] = useState<CbtExamSummary[]>([]);
  const [subjects, setSubjects] = useState<string[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [selectedId, setSelectedId] = useState('');
  const [detail, setDetail] = useState<AdminQuestionImportDetail | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [reviewFilter, setReviewFilter] = useState<'all' | 'pending' | 'approved' | 'rejected' | 'imported'>('all');
  const [drafts, setDrafts] = useState<Record<string, Draft>>({});
  const [dirty, setDirty] = useState<Record<string, boolean>>({});
  const [busyItem, setBusyItem] = useState('');
  const [itemErrors, setItemErrors] = useState<Record<string, string>>({});
  const [verificationEvents, setVerificationEvents] = useState<Record<string, AdminQuestionVerificationEvent[]>>({});
  const [verificationEventsLoaded, setVerificationEventsLoaded] = useState<Record<string, boolean>>({});
  const [verificationEvidence, setVerificationEvidence] = useState<Record<string, {
    sourceReference: string; reviewSummary: string; keySource: string; keyLocator: string;
    holdReason: string; sourceTextChecked: boolean; sourceOptionsChecked: boolean; keyIdentityConfirmed: boolean;
  }>>({});
  const [committing, setCommitting] = useState(false);
  const [selectedItems, setSelectedItems] = useState<string[]>([]);
  const selectAllRef = useRef<HTMLInputElement>(null);
  const [bulkBusy, setBulkBusy] = useState(false);
  const [manualOpen, setManualOpen] = useState(false);
  const [manualPage, setManualPage] = useState('');
  const [manualNumber, setManualNumber] = useState('');
  const [manualType, setManualType] = useState<AdminQuestionImportItem['question_type']>('mcq');
  const [manualBusy, setManualBusy] = useState(false);
  const [sourcePreview, setSourcePreview] = useState<{ url: string; page: number; itemId: string | null } | null>(null);

  useEffect(() => {
    const previewUrl = sourcePreview?.url;
    return () => { if (previewUrl?.startsWith('blob:')) URL.revokeObjectURL(previewUrl); };
  }, [sourcePreview?.url]);

  // UI-2: extraction is a server job that can take minutes on a large paper.
  // The loader names it, and the retry appears only when the job has genuinely
  // stopped making progress.
  const extracting = Boolean(detail && ['queued', 'processing'].includes(detail.item.status));
  const extractionPhase = usePendingPhase(extracting, { slowAfter: 2500, stalledAfter: 120_000 });

  const [files, setFiles] = useState<File[]>([]);
  const [dragActive, setDragActive] = useState(false);
  const [examId, setExamId] = useState('');
  const [subject, setSubject] = useState('');
  const [year, setYear] = useState('');
  const [sourceName, setSourceName] = useState('');
  const [sourceUrl, setSourceUrl] = useState('');
  const [sourceVerified, setSourceVerified] = useState(false);
  const [uploads, setUploads] = useState<UploadState[]>([]);
  const [uploading, setUploading] = useState(false);
  const [metaOpen, setMetaOpen] = useState(false);
  const [metaSaving, setMetaSaving] = useState(false);
  const [metaError, setMetaError] = useState('');
  const [metaSubjects, setMetaSubjects] = useState<string[]>([]);
  const [metaForm, setMetaForm] = useState({
    examId: '', subject: '', year: '', sourceName: '', sourceUrl: '', sourceVerified: false,
  });
  const fileInput = useRef<HTMLInputElement | null>(null);
  const pollTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const loadList = useCallback(async () => {
    try {
      setError('');
      const items = await fetchAdminQuestionImports();
      setImports(items);
    } catch (value) {
      setError(userFacingError(value, 'Unable to load the import history.'));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadList();
    void fetchCbtExams()
      .then((items) => {
        setExams(items);
        setExamId((current) => current || items[0]?.id || '');
      })
      .catch(() => undefined);
  }, [loadList]);

  useEffect(() => {
    if (!examId) { setSubjects([]); return; }
    let active = true;
    void fetchCbtBank(examId)
      .then((bank) => { if (active) setSubjects(bank.subjects.map((entry) => entry.subject)); })
      .catch(() => { if (active) setSubjects([]); });
    return () => { active = false; };
  }, [examId]);

  const openImport = useCallback(async (id: string) => {
    setSelectedId(id);
    setDetailLoading(true);
    setItemErrors({});
    setMetaOpen(false);
    setMetaError('');
    setSelectedItems([]);
    try {
      const result = await fetchAdminQuestionImport(id);
      setDetail(result);
      setDrafts(Object.fromEntries(result.items.map((item) => [item.id, draftFor(item)])));
      setDirty({});
    } catch (value) {
      setError(userFacingError(value, 'Unable to load this import.'));
    } finally {
      setDetailLoading(false);
    }
  }, []);

  // Extraction runs server-side. While it is queued or processing, poll the
  // detail endpoint; that request also nudges a job a serverless instance left
  // unclaimed, so a refresh is enough to recover a stuck upload.
  useEffect(() => {
    if (!detail || !['queued', 'processing'].includes(detail.item.status)) return;
    pollTimer.current = setTimeout(() => { void openImport(detail.item.id); }, 2000);
    return () => { if (pollTimer.current) clearTimeout(pollTimer.current); };
  }, [detail, openImport]);

  const exam = useMemo(() => exams.find((entry) => entry.id === examId), [exams, examId]);

  function addFiles(list: FileList | File[]) {
    const next = Array.from(list);
    const accepted: File[] = [];
    const rejected: string[] = [];
    for (const file of next) {
      if (file.size > MAX_BYTES) { rejected.push(`${file.name} is larger than 20 MB.`); continue; }
      if (!IMPORT_UPLOAD_ACCEPT.split(',').some((extension) => file.name.toLowerCase().endsWith(extension))) {
        rejected.push(`${file.name}: that file type is not supported.`);
        continue;
      }
      accepted.push(file);
    }
    setFiles((current) => [...current, ...accepted]);
    if (rejected.length) setError(rejected.join(' '));

    // A filename such as "WAEC_Mathematics_2023.pdf" usually carries the two
    // details administrators otherwise retype. Suggest them once; the fields
    // remain editable and are never overwritten if already filled.
    const names = accepted.map((file) => file.name).join(' ');
    if (!year) {
      const detected = names.match(/\b(19|20)\d{2}\b/);
      if (detected) setYear(detected[0]);
    }
    if (!subject.trim() && subjects.length) {
      const haystack = names.toLowerCase().replace(/[_-]+/g, ' ');
      const match = subjects.find((name) => haystack.includes(name.toLowerCase()));
      if (match) setSubject(match);
    }
  }

  function onDrop(event: DragEvent<HTMLDivElement>) {
    event.preventDefault();
    setDragActive(false);
    if (event.dataTransfer.files?.length) addFiles(event.dataTransfer.files);
  }

  async function uploadAll() {
    if (!examId) { setError('Choose the examination bank first.'); return; }
    if (!subject.trim()) { setError('Choose or enter the subject.'); return; }
    if (!files.length) { setError('Choose at least one file.'); return; }
    setUploading(true);
    setError('');
    setNotice('');
    const queue = [...files];
    setUploads(queue.map((file, index) => ({ key: `${file.name}-${index}`, name: file.name, fraction: 0, status: 'uploading', message: 'Uploading' })));
    let lastId = '';
    for (const [index, file] of queue.entries()) {
      try {
        const result = await uploadAdminQuestionImport({
          file,
          filename: file.name,
          examId,
          subject: subject.trim(),
          paperYear: year || null,
          sourceName: sourceName.trim() || undefined,
          sourceUrl: sourceUrl.trim() || undefined,
          sourceVerified,
        }, (fraction) => {
          setUploads((current) => current.map((entry, position) => position === index
            ? { ...entry, fraction, message: `Uploading ${Math.round(fraction * 100)}%` }
            : entry));
        });
        lastId = result.item.id;
        setUploads((current) => current.map((entry, position) => position === index
          ? { ...entry, fraction: 1, status: 'done', message: result.duplicate ? 'Already uploaded: opened the existing import' : 'Uploaded: extracting', importId: result.item.id }
          : entry));
      } catch (value) {
        setUploads((current) => current.map((entry, position) => position === index
          ? { ...entry, status: 'error', message: userFacingError(value, 'Upload failed') }
          : entry));
      }
    }
    setUploading(false);
    setFiles([]);
    await loadList();
    if (lastId) await openImport(lastId);
  }

  async function saveItem(item: AdminQuestionImportItem, silent = false) {
    const draft = drafts[item.id];
    if (!draft || !detail) return item;
    setBusyItem(item.id);
    setItemErrors((current) => ({ ...current, [item.id]: '' }));
    try {
      const result = await updateAdminQuestionImportItem(detail.item.id, item.id, {
        question_text: draft.question_text,
        option_a: draft.option_a,
        option_b: draft.option_b,
        option_c: draft.option_c,
        option_d: draft.option_d,
        option_e: draft.option_e,
        correct_option: (draft.correct_option || null) as AdminQuestionImportItem['correct_option'],
        explanation: draft.explanation,
        passage: draft.passage,
        topic: draft.topic,
        source_page: draft.source_page,
        source_question_number: draft.source_question_number,
        question_type: draft.question_type,
        source_region: draft.source_region,
        diagram_regions: draft.diagram_regions,
      }, item.updated_at);
      setDetail((current) => current ? {
        ...current,
        items: current.items.map((entry) => entry.id === result.item.id ? result.item : entry),
        summary: summarize(current.items.map((entry) => entry.id === result.item.id ? result.item : entry)),
      } : current);
      setDrafts((current) => ({ ...current, [result.item.id]: draftFor(result.item) }));
      setDirty((current) => ({ ...current, [result.item.id]: false }));
      return result.item;
    } catch (value) {
      setItemErrors((current) => ({ ...current, [item.id]: userFacingError(value, 'Unable to save this question.') }));
      return null;
    } finally {
      setBusyItem('');
      if (silent) setNotice('');
    }
  }

  async function reviewItem(item: AdminQuestionImportItem, action: 'approve' | 'reject' | 'reset') {
    setBusyItem(item.id);
    setItemErrors((current) => ({ ...current, [item.id]: '' }));
    try {
      let currentItem = item;
      if (action === 'approve' && dirty[item.id]) {
        const saved = await saveItem(item, true);
        if (!saved) return;
        currentItem = saved;
      }
      if (!detail) return;
      const updated = await reviewAdminQuestionImportItem(detail.item.id, item.id, action, currentItem.updated_at);
      setSelectedItems(current => current.filter(id => id !== item.id));
      setDetail((current) => current ? {
        ...current,
        items: current.items.map((entry) => entry.id === updated.id ? { ...entry, ...updated } : entry),
        summary: summarize(current.items.map((entry) => entry.id === updated.id ? { ...entry, ...updated } : entry)),
      } : current);
      if (action === 'approve') setNotice('Approved. Save the import to add it to the bank.');
    } catch (value) {
      setItemErrors((current) => ({ ...current, [item.id]: userFacingError(value, 'Unable to record that review.') }));
    } finally {
      setBusyItem('');
    }
  }

  async function approveSelected() {
    if (!detail || !selectedItems.length) return;
    const selected = detail.items.filter(item => selectedItems.includes(item.id) && item.review_status === 'pending');
    if (selected.some(item => dirty[item.id])) {
      setError('Save changes to selected questions before bulk approval.');
      return;
    }
    setBulkBusy(true);
    setError('');
    setNotice('');
    let approved = 0;
    const failed: string[] = [];
    const importId = detail.item.id;
    try {
      for (const item of selected) {
        try {
          const updated = await reviewAdminQuestionImportItem(importId, item.id, 'approve', item.updated_at);
          approved += 1;
          setDetail(current => {
            if (!current || current.item.id !== importId) return current;
            const items = current.items.map(entry => entry.id === updated.id ? { ...entry, ...updated } : entry);
            return { ...current, items, summary: summarize(items) };
          });
        } catch (value) {
          failed.push(item.id);
          setItemErrors(current => ({ ...current, [item.id]: userFacingError(value, 'Unable to approve this question.') }));
        }
      }
      setSelectedItems(failed);
      setNotice(`${approved} approved; ${failed.length} could not be approved. Review failures before saving.`);
    } finally { setBulkBusy(false); }
  }

  async function retry() {
    if (!detail) return;
    setNotice('');
    try {
      await retryAdminQuestionImport(detail.item.id);
      await openImport(detail.item.id);
    } catch (value) {
      setError(userFacingError(value, 'Unable to retry the extraction.'));
    }
  }

  async function download(sourcePage?: number | null) {
    if (!detail) return;
    try {
      const { url } = await fetchAdminQuestionImportSource(detail.item.id);
      const pageUrl = sourcePage && Number.isInteger(sourcePage) && sourcePage > 0
        ? `${url}#page=${sourcePage}`
        : url;
      window.open(pageUrl, '_blank', 'noopener,noreferrer');
    } catch (value) {
      setError(userFacingError(value, sourcePage ? 'Unable to open the original source page.' : 'Unable to create a download link.'));
    }
  }

  async function previewSourcePage(page: number, itemId: string | null = null) {
    if (!detail) return;
    try {
      setError('');
      const url = await fetchAdminQuestionImportPagePreview(detail.item.id, page);
      setSourcePreview({ url, page, itemId });
    } catch (value) {
      setError(userFacingError(value, 'Unable to load the source page preview.'));
    }
  }

  async function createManualQuestion() {
    if (!detail) return;
    setManualBusy(true);
    setError('');
    try {
      const item = await createManualAdminQuestionImportItem(detail.item.id, {
        sourcePage: Number(manualPage), sourceQuestionNumber: manualNumber.trim(), questionType: manualType,
      });
      setDetail((current) => current ? {
        ...current,
        item: { ...current.item, item_count: current.item.item_count + 1 },
        items: [...current.items, item].sort((a, b) => a.source_index - b.source_index),
        summary: summarize([...current.items, item]),
      } : current);
      setDrafts((current) => ({ ...current, [item.id]: draftFor(item) }));
      setManualOpen(false);
      setManualNumber('');
      setNotice(`Blank transcription draft for question ${item.source_question_number} on page ${item.source_page} created. Enter text from the original; none was inferred.`);
      await previewSourcePage(item.source_page || Number(manualPage), item.id);
    } catch (value) {
      setError(userFacingError(value, 'Unable to create a manual transcription draft.'));
    } finally {
      setManualBusy(false);
    }
  }

  async function verifyItem(item: AdminQuestionImportItem, target: 'question' | 'answer') {
    let currentItem = item;
    if (dirty[item.id]) {
      const saved = await saveItem(item, true);
      if (!saved) return;
      currentItem = saved;
    }
    setBusyItem(item.id);
    setItemErrors((current) => ({ ...current, [item.id]: '' }));
    try {
      const updated = await verifyAdminQuestionImportItem(detail!.item.id, item.id, target, currentItem.updated_at);
      setDetail((current) => current ? {
        ...current,
        items: current.items.map((entry) => entry.id === updated.id ? updated : entry),
        summary: summarize(current.items.map((entry) => entry.id === updated.id ? updated : entry)),
      } : current);
      setDrafts((current) => ({ ...current, [updated.id]: draftFor(updated) }));
      setNotice(target === 'question' ? 'Question wording and source context are marked human verified. Answer verification remains separate.' : 'Answer marked human verified. Question-text status was not changed.');
    } catch (value) {
      setItemErrors((current) => ({ ...current, [item.id]: userFacingError(value, 'Unable to record verification.') }));
    } finally {
      setBusyItem('');
    }
  }

  async function loadVerificationEvents(item: AdminQuestionImportItem) {
    if (!detail || verificationEventsLoaded[item.id]) return;
    try {
      const events = await fetchQuestionVerificationEvents(detail.item.id, item.id);
      setVerificationEvents((current) => ({ ...current, [item.id]: events }));
      setVerificationEventsLoaded((current) => ({ ...current, [item.id]: true }));
    } catch (value) {
      setItemErrors((current) => ({ ...current, [item.id]: userFacingError(value, 'Evidence history is unavailable until the verification ledger is installed.') }));
    }
  }

  function evidenceDraft(itemId: string) {
    return verificationEvidence[itemId] || {
      sourceReference: '', reviewSummary: '', keySource: '', keyLocator: '',
      holdReason: '', sourceTextChecked: false, sourceOptionsChecked: false, keyIdentityConfirmed: false,
    };
  }

  async function recordVerificationEvent(
    item: AdminQuestionImportItem,
    eventType: Exclude<QuestionVerificationEventType, 'ai_solved' | 'ai_cross_checked'>,
  ) {
    if (!detail) return;
    const draft = evidenceDraft(item.id);
    let evidence: Record<string, unknown>;
    if (eventType === 'source_checked') {
      evidence = {
        source_reference: draft.sourceReference.trim(),
        question_text_checked: draft.sourceTextChecked,
        options_checked: draft.sourceOptionsChecked,
        source_page: item.source_page,
        source_question_number: item.source_question_number,
      };
    } else if (eventType === 'human_reviewed') {
      evidence = { review_summary: draft.reviewSummary.trim() };
    } else if (eventType === 'official_key_verified') {
      evidence = {
        key_source: draft.keySource.trim(),
        key_locator: draft.keyLocator.trim(),
        source_identity_confirmed: draft.keyIdentityConfirmed,
        correct_option: drafts[item.id]?.correct_option || item.correct_option || null,
      };
    } else {
      evidence = { reason: draft.holdReason.trim() };
    }
    setBusyItem(item.id);
    setItemErrors((current) => ({ ...current, [item.id]: '' }));
    try {
      const event = await appendQuestionVerificationEvent(detail.item.id, item.id, eventType, evidence, crypto.randomUUID());
      setVerificationEvents((current) => ({ ...current, [item.id]: [...(current[item.id] || []), event] }));
      setVerificationEventsLoaded((current) => ({ ...current, [item.id]: true }));
      const labels: Record<string, string> = {
        source_checked: 'Source check recorded.',
        human_reviewed: 'Human review evidence recorded; publication approval remains separate.',
        official_key_verified: 'Official-key evidence recorded.',
        held: 'Question held with a recorded reason.',
        rejected: 'Rejection evidence recorded.',
      };
      setNotice(labels[eventType]);
    } catch (value) {
      setItemErrors((current) => ({ ...current, [item.id]: userFacingError(value, 'Unable to record verification evidence.') }));
    } finally {
      setBusyItem('');
    }
  }

  async function commit() {
    if (!detail) return;
    setCommitting(true);
    setError('');
    setNotice('');
    try {
      const result = await commitAdminQuestionImport(detail.item.id);
      const parts = [`${result.inserted} question${result.inserted === 1 ? '' : 's'} added to the bank`];
      if (result.duplicates) parts.push(`${result.duplicates} possible duplicate${result.duplicates === 1 ? '' : 's'} retained with review warnings`);
      if (result.incomplete) parts.push(`${result.incomplete} incomplete item${result.incomplete === 1 ? '' : 's'} left for review`);
      setNotice(`${parts.join(' · ')}.`);
      await Promise.all([openImport(detail.item.id), loadList()]);
    } catch (value) {
      setError(userFacingError(value, 'Unable to save the approved questions.'));
    } finally {
      setCommitting(false);
    }
  }

  async function remove() {
    if (!detail) return;
    if (!window.confirm('Delete this import and its review queue? Files that already produced questions cannot be deleted.')) return;
    try {
      await deleteAdminQuestionImport(detail.item.id);
      setSelectedId('');
      setDetail(null);
      setNotice('Import deleted.');
      await loadList();
    } catch (value) {
      setError(userFacingError(value, 'Unable to delete this import.'));
    }
  }

  const reviewItems = detail
    ? detail.items.filter((item) => reviewFilter === 'all' || item.review_status === reviewFilter)
    : [];
  const selectableReviewItems = reviewItems.filter((item) => item.review_status === 'pending');
  const selectedReviewItems = selectableReviewItems.filter((item) => selectedItems.includes(item.id));
  const allReviewSelected = selectableReviewItems.length > 0 && selectedReviewItems.length === selectableReviewItems.length;
  const someReviewSelected = selectedReviewItems.length > 0 && !allReviewSelected;
  const reviewSelectAllLabel = `Select all ${selectableReviewItems.length} matching`;

  useEffect(() => {
    if (selectAllRef.current) selectAllRef.current.indeterminate = someReviewSelected;
  }, [someReviewSelected, reviewFilter, detail]);

  function toggleReviewPage(checked: boolean) {
    setSelectedItems((current) => {
      const pageIds = new Set(selectableReviewItems.map((item) => item.id));
      if (checked) return [...new Set([...current, ...pageIds])];
      return current.filter((id) => !pageIds.has(id));
    });
  }

  if (selectedId) {
    return (
      <div className="admin-page">
        <div className="admin-page-header">
          <div>
            <button type="button" className="admin-text-btn" onClick={() => { setSelectedId(''); setDetail(null); }}>
              <ArrowLeft size={14} /> All imports
            </button>
            <h1>Review imported questions</h1>
            <p>{detail ? `${detail.item.original_filename} · ${detail.item.subject}${detail.item.paper_year ? ` · ${detail.item.paper_year}` : ''}` : 'Loading import…'}</p>
          </div>
          <div className="admin-inline-form">
            <button type="button" className="admin-btn small secondary" onClick={() => void download()}><Download size={14} /> Original file</button>
            {detail && detail.item.imported_count === 0 && (
              <button type="button" className="admin-btn small secondary" onClick={beginMetaEdit}><Pencil size={14} /> Edit details</button>
            )}
            {detail && detail.item.imported_count === 0 && (
              <button type="button" className="admin-icon-btn admin-icon-btn--danger" aria-label="Delete" title="Delete this import" onClick={() => void remove()}><Trash2 size={18} aria-hidden="true" /></button>
            )}
          </div>
        </div>

        {error && <div className="admin-card empty-state" role="alert">{error}</div>}
        {notice && <div className="admin-card empty-state" role="status">{notice}</div>}
        {detailLoading && !detail && <div className="admin-card empty-state">Loading import…</div>}

        {detail && (
          <>
            <section className="admin-card import-summary">
              <div>
                <StatusBadge status={STATUS_LABEL[detail.item.status]} />
                <span className="import-summary-meta">{bytesLabel(detail.item.file_bytes)} · <TimeAgo value={detail.item.created_at} /></span>
              </div>
              <div className="import-summary-counts">
                <span><strong>{detail.summary.pending}</strong> to review</span>
                <span><strong>{detail.summary.approved}</strong> approved</span>
                <span><strong>{detail.summary.rejected}</strong> rejected</span>
                <span><strong>{detail.summary.imported}</strong> saved</span>
              </div>
            </section>

            {detail.item.imported_count === 0 && (
              <section className="admin-card import-meta-edit">
                <div className="admin-card-header">
                  <h2>Paper details</h2>
                  {!metaOpen && (
                    <span className="import-summary-meta">
                      {detail.item.exam_body} · {detail.item.subject}
                      {detail.item.paper_year ? ` · ${detail.item.paper_year}` : ''}
                      {detail.item.source_name ? ` · ${detail.item.source_name}` : ''}
                    </span>
                  )}
                </div>
                {metaOpen ? (
                  <div className="import-upload-body">
                    <div className="import-meta-grid">
                      <label className="import-field">
                        <span>Examination bank</span>
                        <select
                          className="admin-select"
                          value={metaForm.examId}
                          onChange={(event) => setMetaForm((current) => ({ ...current, examId: event.target.value }))}
                        >
                          {exams.map((entry) => <option key={entry.id} value={entry.id}>{entry.title}</option>)}
                        </select>
                      </label>
                      <label className="import-field">
                        <span>Subject</span>
                        <input
                          className="admin-input"
                          list="import-meta-subjects"
                          value={metaForm.subject}
                          onChange={(event) => setMetaForm((current) => ({ ...current, subject: event.target.value }))}
                          required
                        />
                        <datalist id="import-meta-subjects">
                          {metaSubjects.map((name) => <option key={name} value={name} />)}
                        </datalist>
                      </label>
                      <label className="import-field">
                        <span>Paper year</span>
                        <input
                          className="admin-input"
                          type="number"
                          min={1954}
                          max={2100}
                          value={metaForm.year}
                          onChange={(event) => setMetaForm((current) => ({ ...current, year: event.target.value }))}
                          placeholder="Not stated"
                        />
                      </label>
                      <label className="import-field">
                        <span>Source or institution</span>
                        <input
                          className="admin-input"
                          value={metaForm.sourceName}
                          onChange={(event) => setMetaForm((current) => ({ ...current, sourceName: event.target.value }))}
                        />
                      </label>
                      <label className="import-field">
                        <span>Source link</span>
                        <input
                          className="admin-input"
                          type="url"
                          value={metaForm.sourceUrl}
                          onChange={(event) => setMetaForm((current) => ({ ...current, sourceUrl: event.target.value }))}
                          placeholder="https://… (optional)"
                        />
                      </label>
                      <label className="admin-check-row import-verified">
                        <input
                          type="checkbox"
                          checked={metaForm.sourceVerified}
                          onChange={(event) => setMetaForm((current) => ({ ...current, sourceVerified: event.target.checked }))}
                        />
                        The publication source is confirmed
                      </label>
                    </div>
                    {metaError && <p className="admin-form-error" role="alert">{metaError}</p>}
                    <div className="admin-inline-form">
                      <button type="button" className="admin-btn" onClick={() => void saveMeta()} disabled={metaSaving}>
                        {metaSaving ? 'Saving…' : 'Save details'}
                      </button>
                      <button type="button" className="admin-btn secondary" onClick={() => setMetaOpen(false)} disabled={metaSaving}>Cancel</button>
                    </div>
                  </div>
                ) : (
                  <p className="admin-quality-gate">
                    Wrong bank, subject or year? Correct it before the first question is saved. Changing the bank moves the whole queue.
                  </p>
                )}
              </section>
            )}

            {detail.item.extraction_error && (
              <div className="admin-card import-alert" role="alert">
                <p>{detail.item.extraction_error}</p>
                <button type="button" className="admin-btn small" onClick={() => void retry()}><RefreshCw size={14} /> Retry extraction</button>
              </div>
            )}

            {detail.item.extraction_warnings.length > 0 && (
              <div className="admin-card import-warnings">
                <h2>Extraction notes</h2>
                <ul>{detail.item.extraction_warnings.map((warning, index) => <li key={index}>{warning}</li>)}</ul>
              </div>
            )}
            {detail.item.extraction_diagnostics?.reconciliation && (
              <div className="admin-card import-warnings" role="status">
                <h2>OCR reconciliation</h2>
                <p>
                  {detail.item.extraction_diagnostics.pagesInspected ?? '—'} pages inspected;{' '}
                  {detail.item.extraction_diagnostics.reconciliation.candidatesExtracted ?? '—'} candidates from{' '}
                  {detail.item.extraction_diagnostics.reconciliation.questionMarkersDetected ?? '—'} markers;{' '}
                  {detail.item.extraction_diagnostics.reconciliation.incomplete ?? '—'} incomplete and{' '}
                  {detail.item.extraction_diagnostics.reconciliation.missingOptions ?? '—'} candidates with blank options;{' '}
                  {detail.item.extraction_diagnostics.reconciliation.unresolvedMarkers ?? '—'} unresolved markers.
                </p>
                {!!detail.item.extraction_diagnostics.reconciliation.missingQuestionNumbers?.length && (
                  <p>Detected sequence gaps (heuristic): {detail.item.extraction_diagnostics.reconciliation.missingQuestionNumbers.join(', ')}. Check the page images for omissions outside this inferred range too.</p>
                )}
                {!!detail.item.extraction_diagnostics.reconciliation.unresolvedPages?.length && (
                  <p>Pages needing marker reconciliation: {detail.item.extraction_diagnostics.reconciliation.unresolvedPages.join(', ')}.</p>
                )}
                <p>OCR page count: {detail.item.extraction_diagnostics.ocrPages?.length ?? 0}. Candidates remain drafts until reviewed and approved.</p>
                {!!detail.item.extraction_diagnostics.pageDiagnostics?.length && (
                  <details className="import-more import-page-diagnostics">
                    <summary>Page-by-page diagnostics ({detail.item.extraction_diagnostics.pageDiagnostics.length})</summary>
                    <ul>
                      {detail.item.extraction_diagnostics.pageDiagnostics.map((page) => (
                        <li key={page.page}>
                          <strong>Page {page.page}</strong> · {page.classification} · {page.ocrProcessed ? `OCR ${page.confidence === null ? 'confidence unknown' : `${Math.round(page.confidence <= 1 ? page.confidence * 100 : page.confidence)}%`}` : 'native text'} · {page.detectedMarkers} markers / {page.extractedQuestions} candidates
                          {' '}<button type="button" className="admin-text-btn" onClick={() => void previewSourcePage(page.page)}>Preview source page</button>
                          {page.warnings.map((warning, index) => <p key={index}>{warning}</p>)}
                        </li>
                      ))}
                    </ul>
                    <p>Page previews use OCR bounding boxes when available. If no coordinate exists, a candidate can be located by manually drawing a region on the full page.</p>
                  </details>
                )}
              </div>
            )}

            {sourcePreview?.itemId === null && (
              <div className="admin-card question-source-card">
                <div className="question-source-card-header">
                  <h2>Source page {sourcePreview.page} diagnostic</h2>
                  <div className="admin-inline-form">
                    <button type="button" className="admin-btn small secondary" onClick={() => void download(sourcePreview.page)}>Open original PDF</button>
                    <button type="button" className="admin-text-btn" onClick={() => setSourcePreview(null)}>Close preview</button>
                  </div>
                </div>
                <QuestionSourcePreview url={sourcePreview.url} page={sourcePreview.page} region={null} diagramRegions={[]} editable={false} onRegionChange={() => undefined} onDiagramRegionsChange={() => undefined} />
              </div>
            )}

            {detail.item.imported_count === 0 && detail.item.status === 'extracted' && (
              <div className="admin-card manual-recovery-card">
                <div className="question-source-card-header">
                  <div><h2>Recover an omitted question</h2><p>Creates an empty transcription draft. No OCR fragment or guessed wording will be inserted.</p></div>
                  <button type="button" className="admin-btn small secondary" onClick={() => setManualOpen((open) => !open)}>{manualOpen ? 'Close recovery form' : 'Add missing question'}</button>
                </div>
                {manualOpen && (
                  <div className="import-meta-row">
                    <label className="import-field"><span>Original source page</span><select className="admin-select" value={manualPage} onChange={(event) => setManualPage(event.target.value)}><option value="">Choose page</option>{Array.from({ length: detail.item.extraction_diagnostics?.pagesInspected || 0 }, (_, index) => index + 1).map((page) => <option key={page} value={page}>Page {page}</option>)}</select></label>
                    <label className="import-field"><span>Visible source question number</span><input className="admin-input" inputMode="numeric" value={manualNumber} onChange={(event) => setManualNumber(event.target.value.replace(/[^0-9]/g, '').slice(0, 3))} placeholder="e.g. 49" /></label>
                    <label className="import-field"><span>Question type</span><select className="admin-select" value={manualType} onChange={(event) => setManualType(event.target.value as AdminQuestionImportItem['question_type'])}>{['mcq', 'numerical', 'short_answer', 'theory', 'comprehension'].map((type) => <option key={type} value={type}>{type.replaceAll('_', ' ')}</option>)}</select></label>
                    <button type="button" className="admin-btn" onClick={() => void createManualQuestion()} disabled={manualBusy || !manualPage || !manualNumber}>{manualBusy ? 'Creating blank draft…' : 'Create blank transcription'}</button>
                  </div>
                )}
              </div>
            )}

            <div className="import-toolbar">
              <div className="filter-pills" role="group" aria-label="Filter questions">
                {(['all', 'pending', 'approved', 'rejected', 'imported'] as const).map((key) => (
                  <button key={key} type="button" className={reviewFilter === key ? 'active' : ''} onClick={() => setReviewFilter(key)}>
                    {key === 'all' ? 'All' : key[0].toUpperCase() + key.slice(1)}
                  </button>
                ))}
              </div>
              <label className="admin-select-all">
                <input
                  ref={selectAllRef}
                  type="checkbox"
                  aria-label={reviewSelectAllLabel}
                  checked={allReviewSelected}
                  disabled={bulkBusy || committing || !selectableReviewItems.length}
                  onChange={(event) => toggleReviewPage(event.target.checked)}
                />
                <span>{reviewSelectAllLabel}</span>
              </label>
              <button type="button" className="admin-btn secondary" onClick={() => void approveSelected()} disabled={bulkBusy || committing || !selectedItems.length}>
                {bulkBusy ? 'Approving…' : `Approve selected (${selectedItems.length})`}
              </button>
              <button
                type="button"
                className="admin-btn"
                onClick={() => void commit()}
                disabled={bulkBusy || committing || detail.summary.approved === 0}
              >
                <CheckCircle2 size={15} /> {committing ? 'Saving…' : `Save approved (${detail.summary.approved})`}
              </button>
            </div>

            {detail.item.status === 'queued' || detail.item.status === 'processing' ? (
              <div className="admin-card empty-state" role="status">
                <WaveLoader label={detail.item.status === 'queued' ? 'Waiting to start reading the file…' : 'Reading the file and finding questions…'} />
                {extractionPhase === 'stalled' && (
                  <>
                    <p>This is taking longer than usual. The file stays in the queue; you can ask the server to retry it.</p>
                    <button type="button" className="admin-btn" onClick={() => void retry()}>Retry extraction</button>
                  </>
                )}
              </div>
            ) : !detail.items.length ? (
              <AdminEmptyState title="No questions in this import" hint="The file was read but no numbered multiple-choice questions were found. Open the original file and check the layout." />
            ) : (
              <div className="import-list">
                {detail.items
                  .filter((item) => reviewFilter === 'all' || item.review_status === reviewFilter)
                  .map((item) => {
                    const draft = drafts[item.id] || draftFor(item);
                    const busy = bulkBusy || busyItem === item.id;
                    const evidence = evidenceDraft(item.id);
                    return (
                      <article className="admin-card import-item" key={item.id}>
                        <header>
                          {item.review_status === 'pending' && <label><input type="checkbox" aria-label={`Select question ${item.source_index} for approval`} disabled={bulkBusy} checked={selectedItems.includes(item.id)} onChange={event => setSelectedItems(current => event.target.checked ? [...current, item.id] : current.filter(id => id !== item.id))} /> Select</label>}
                          <span className="question-tag">Question {item.source_index}</span>
                          <span className={`import-status import-status-${item.review_status}`}>{item.review_status}</span>
                        </header>
                        <div className="import-quality-context" role="note">
                          <strong>Source:</strong> question {item.source_question_number || item.source_index}
                          {item.source_page ? ` · page ${item.source_page}` : ' · page unknown'}
                          {item.extraction_diagnostics?.ocrUsed && (
                            <> · OCR confidence {typeof item.extraction_diagnostics.ocrConfidence === 'number' ? `${Math.round(item.extraction_diagnostics.ocrConfidence <= 1 ? item.extraction_diagnostics.ocrConfidence * 100 : item.extraction_diagnostics.ocrConfidence)}%` : 'unknown'}</>
                          )}
                          {' · '}{String(item.answer_provenance ?? '').replaceAll('_', ' ')} answer · {String(item.answer_verification_status ?? '').replaceAll('_', ' ')}
                          <p><strong>Question verification:</strong> {verificationLabel(item.question_verification_status)}{item.is_manual_transcription ? ' · manually transcribed' : ''}</p>
                          {item.question_verified_by && <p>Question verified by administrator {item.question_verified_by} at {item.question_verified_at ? new Date(item.question_verified_at).toLocaleString() : 'unknown time'}.</p>}
                          {item.extraction_diagnostics?.visualReference && <p>Visual reference detected — attach a source/diagram region before verification.</p>}
                          {item.source_page && <button type="button" className="admin-text-btn" onClick={() => void previewSourcePage(item.source_page!, item.id)}><FileText size={14} /> Preview source page {item.source_page}</button>}
                          {item.source_region && <p>Question region: {item.source_region.origin === 'ocr' ? 'OCR bounding box' : 'administrator selected'} · x {item.source_region.x.toFixed(3)}, y {item.source_region.y.toFixed(3)}, w {item.source_region.width.toFixed(3)}, h {item.source_region.height.toFixed(3)}.</p>}
                          {item.verification_notes && <p>{item.verification_notes}</p>}
                          {item.extraction_diagnostics?.extractionWarnings?.map((warning, index) => <p key={index}>{warning}</p>)}
                        </div>
                        <details className="import-more verification-evidence" onToggle={(event) => { if ((event.currentTarget as HTMLDetailsElement).open) void loadVerificationEvents(item); }}>
                          <summary>Verification evidence and status trail</summary>
                          <p>Source, AI, human-review, official-key, and hold/rejection statuses are separate. This browser can record source/human/key/hold evidence; AI statuses can only be written by a trusted server-side AI workflow. Evidence does not approve or publish a question.</p>
                          <label className="import-field">
                            <span>Source reference (page/region or stable source identifier)</span>
                            <input className="admin-input" value={evidence.sourceReference} onChange={(event) => setVerificationEvidence((current) => ({ ...current, [item.id]: { ...evidence, sourceReference: event.target.value } }))} />
                          </label>
                          <div className="import-meta-row">
                            <label className="admin-check-row"><input type="checkbox" checked={evidence.sourceTextChecked} onChange={(event) => setVerificationEvidence((current) => ({ ...current, [item.id]: { ...evidence, sourceTextChecked: event.target.checked } }))} /> I checked the question wording against the source</label>
                            <label className="admin-check-row"><input type="checkbox" checked={evidence.sourceOptionsChecked} onChange={(event) => setVerificationEvidence((current) => ({ ...current, [item.id]: { ...evidence, sourceOptionsChecked: event.target.checked } }))} /> I checked all option text and letter associations</label>
                            <button type="button" className="admin-btn small secondary" onClick={() => void recordVerificationEvent(item, 'source_checked')} disabled={busy || !evidence.sourceReference.trim() || !evidence.sourceTextChecked || !evidence.sourceOptionsChecked}>Record source check</button>
                          </div>
                          <label className="import-field"><span>Human review summary</span><textarea className="admin-textarea" rows={2} value={evidence.reviewSummary} onChange={(event) => setVerificationEvidence((current) => ({ ...current, [item.id]: { ...evidence, reviewSummary: event.target.value } }))} /></label>
                          <button type="button" className="admin-btn small secondary" onClick={() => void recordVerificationEvent(item, 'human_reviewed')} disabled={busy || !evidence.reviewSummary.trim()}>Record human review evidence</button>
                          <div className="import-meta-row">
                            <label className="import-field"><span>Official marked key source</span><input className="admin-input" value={evidence.keySource} onChange={(event) => setVerificationEvidence((current) => ({ ...current, [item.id]: { ...evidence, keySource: event.target.value } }))} /></label>
                            <label className="import-field"><span>Key page / item locator</span><input className="admin-input" value={evidence.keyLocator} onChange={(event) => setVerificationEvidence((current) => ({ ...current, [item.id]: { ...evidence, keyLocator: event.target.value } }))} /></label>
                            <label className="admin-check-row"><input type="checkbox" checked={evidence.keyIdentityConfirmed} onChange={(event) => setVerificationEvidence((current) => ({ ...current, [item.id]: { ...evidence, keyIdentityConfirmed: event.target.checked } }))} /> I confirmed this key is for this exact examination paper</label>
                            <button type="button" className="admin-btn small secondary" onClick={() => void recordVerificationEvent(item, 'official_key_verified')} disabled={busy || !evidence.keySource.trim() || !evidence.keyLocator.trim() || !evidence.keyIdentityConfirmed}>Record official-key evidence</button>
                          </div>
                          <label className="import-field"><span>Hold/rejection reason</span><textarea className="admin-textarea" rows={2} value={evidence.holdReason} onChange={(event) => setVerificationEvidence((current) => ({ ...current, [item.id]: { ...evidence, holdReason: event.target.value } }))} /></label>
                          <div className="admin-inline-form">
                            <button type="button" className="admin-btn small secondary" onClick={() => void recordVerificationEvent(item, 'held')} disabled={busy || !evidence.holdReason.trim()}>Record hold</button>
                            <button type="button" className="admin-btn small danger" onClick={() => void recordVerificationEvent(item, 'rejected')} disabled={busy || !evidence.holdReason.trim()}>Record rejection</button>
                          </div>
                          {verificationEventsLoaded[item.id] ? (
                            verificationEvents[item.id]?.length ? <ol className="import-verification-events">{verificationEvents[item.id].map((event) => <li key={event.id}><strong>{String(event.event_type ?? '').replaceAll('_', ' ')}</strong> · {event.actor_type === 'ai' ? 'AI proposal/check' : event.actor_type === 'administrator' ? `administrator ${event.actor_id || 'identity unavailable'}` : 'system'} · {new Date(event.created_at).toLocaleString()}<pre className="import-raw">{JSON.stringify(event.evidence, null, 2)}</pre></li>)}</ol> : <p>No verification evidence events have been recorded for this question.</p>
                          ) : <p>Loading saved evidence history…</p>}
                        </details>
                        {sourcePreview?.itemId === item.id && (
                          <div className="admin-card question-source-card">
                            <div className="question-source-card-header"><h3>Original question region · page {sourcePreview.page}</h3><button type="button" className="admin-text-btn" onClick={() => setSourcePreview(null)}>Close preview</button></div>
                            <QuestionSourcePreview
                              url={sourcePreview.url}
                              page={sourcePreview.page}
                              region={draft.source_region}
                              diagramRegions={draft.diagram_regions}
                              onRegionChange={(source_region) => { setDrafts((current) => ({ ...current, [item.id]: { ...draft, source_region } })); setDirty((current) => ({ ...current, [item.id]: true })); }}
                              onDiagramRegionsChange={(diagram_regions) => { setDrafts((current) => ({ ...current, [item.id]: { ...draft, diagram_regions } })); setDirty((current) => ({ ...current, [item.id]: true })); }}
                            />
                            {draft.diagram_regions.map((region, regionIndex) => <label className="import-field" key={regionIndex}><span>Figure {regionIndex + 1} accessible description (required before approval)</span><input className="admin-input" maxLength={400} value={region.altText || ''} onChange={(event) => { const diagram_regions = draft.diagram_regions.map((item, index) => index === regionIndex ? { ...item, altText: event.target.value } : item); setDrafts((current) => ({ ...current, [item.id]: { ...draft, diagram_regions } })); setDirty((current) => ({ ...current, [item.id]: true })); }} placeholder="Describe the information conveyed, not just ‘diagram’" /><span>Optional caption</span><input className="admin-input" maxLength={240} value={region.caption || ''} onChange={(event) => { const diagram_regions = draft.diagram_regions.map((item, index) => index === regionIndex ? { ...item, caption: event.target.value || null } : item); setDrafts((current) => ({ ...current, [item.id]: { ...draft, diagram_regions } })); setDirty((current) => ({ ...current, [item.id]: true })); }} /></label>)}
                            <button type="button" className="admin-btn small secondary" onClick={() => void download(sourcePreview.page)}>Open original PDF in full-page viewer</button>
                          </div>
                        )}
                        {(item.paper_instruction || item.section_heading || item.section_instruction || item.question_instruction || item.shared_passage) && (
                          <details className="import-more">
                            <summary>Paper instructions and shared context</summary>
                            {item.paper_instruction && <p><strong>Paper instruction:</strong> {item.paper_instruction}</p>}
                            {item.section_heading && <p><strong>Section:</strong> {item.section_heading}</p>}
                            {item.section_instruction && <p><strong>Section instruction:</strong> {item.section_instruction}</p>}
                            {item.question_instruction && <p><strong>Question instruction:</strong> {item.question_instruction}</p>}
                            {item.shared_passage && <p><strong>Shared passage:</strong> {item.shared_passage}</p>}
                            <p>Type: {item.question_type} · Marks: {item.marks ?? 'not detected'}</p>
                          </details>
                        )}
                        <div className="import-meta-row source-question-meta">
                          <label className="import-field"><span>Source question number</span><input className="admin-input" inputMode="numeric" value={draft.source_question_number} disabled={item.review_status === 'imported'} onChange={(event) => { setDrafts((current) => ({ ...current, [item.id]: { ...draft, source_question_number: event.target.value.replace(/[^0-9]/g, '').slice(0, 3) } })); setDirty((current) => ({ ...current, [item.id]: true })); }} /></label>
                          <label className="import-field"><span>Source page</span><select className="admin-select" value={draft.source_page ?? ''} disabled={item.review_status === 'imported'} onChange={(event) => { const source_page = event.target.value ? Number(event.target.value) : null; const pageChanged = source_page !== draft.source_page; setDrafts((current) => ({ ...current, [item.id]: { ...draft, source_page, ...(pageChanged ? { source_region: null, diagram_regions: [] } : {}) } })); setDirty((current) => ({ ...current, [item.id]: true })); }}><option value="">Choose page</option>{Array.from({ length: detail.item.extraction_diagnostics?.pagesInspected || 0 }, (_, index) => index + 1).map((page) => <option key={page} value={page}>Page {page}</option>)}</select></label>
                          <label className="import-field"><span>Question type</span><select className="admin-select" value={draft.question_type} disabled={item.review_status === 'imported'} onChange={(event) => { setDrafts((current) => ({ ...current, [item.id]: { ...draft, question_type: event.target.value as AdminQuestionImportItem['question_type'] } })); setDirty((current) => ({ ...current, [item.id]: true })); }}>{['mcq', 'numerical', 'short_answer', 'theory', 'comprehension'].map((type) => <option key={type} value={type}>{type.replaceAll('_', ' ')}</option>)}</select></label>
                          {draft.source_page && <button type="button" className="admin-btn small secondary" onClick={() => void previewSourcePage(draft.source_page!, item.id)}>Preview selected source page</button>}
                        </div>
                        <label className="import-field">
                          <span>Question text</span>
                          <textarea
                            className="admin-textarea"
                            rows={3}
                            value={draft.question_text}
                            disabled={item.review_status === 'imported'}
                            onChange={(event) => {
                              setDrafts((current) => ({ ...current, [item.id]: { ...draft, question_text: event.target.value } }));
                              setDirty((current) => ({ ...current, [item.id]: true }));
                            }}
                          />
                        </label>
                        <div className="import-options">
                          {(['a', 'b', 'c', 'd'] as const).map((letter) => (
                            <label className="import-field" key={letter}>
                              <span>Option {letter.toUpperCase()}</span>
                              <input
                                className="admin-input"
                                value={draft[`option_${letter}`]}
                                disabled={item.review_status === 'imported'}
                                onChange={(event) => {
                                  setDrafts((current) => ({ ...current, [item.id]: { ...draft, [`option_${letter}`]: event.target.value } }));
                                  setDirty((current) => ({ ...current, [item.id]: true }));
                                }}
                              />
                            </label>
                          ))}
                        </div>
                        {item.option_e !== null || draft.option_e ? (
                          <label className="import-field import-five">
                            <span>Extra option (the CBT bank stores four; resolve and clear this field before approving)</span>
                            <input className="admin-input" value={draft.option_e} disabled={item.review_status === 'imported'} onChange={(event) => {
                              setDrafts((current) => ({ ...current, [item.id]: { ...draft, option_e: event.target.value } }));
                              setDirty((current) => ({ ...current, [item.id]: true }));
                            }} />
                          </label>
                        ) : null}
                        <div className="import-meta-row">
                          <label className="import-field">
                            <span>Correct answer</span>
                            <select
                              className="admin-select"
                              value={draft.correct_option}
                              disabled={item.review_status === 'imported'}
                              onChange={(event) => {
                                setDrafts((current) => ({ ...current, [item.id]: { ...draft, correct_option: event.target.value } }));
                                setDirty((current) => ({ ...current, [item.id]: true }));
                              }}
                            >
                              <option value="">Not found</option>
                              {['A', 'B', 'C', 'D'].map((key) => <option key={key} value={key}>{key}</option>)}
                            </select>
                          </label>
                          <label className="import-field">
                            <span>Topic</span>
                            <input
                              className="admin-input"
                              value={draft.topic}
                              disabled={item.review_status === 'imported'}
                              onChange={(event) => {
                                setDrafts((current) => ({ ...current, [item.id]: { ...draft, topic: event.target.value } }));
                                setDirty((current) => ({ ...current, [item.id]: true }));
                              }}
                            />
                          </label>
                        </div>
                        <details className="import-more">
                          <summary>Explanation, passage and source text</summary>
                          <label className="import-field">
                            <span>Explanation</span>
                            <textarea
                              className="admin-textarea"
                              rows={2}
                              value={draft.explanation}
                              disabled={item.review_status === 'imported'}
                              onChange={(event) => {
                                setDrafts((current) => ({ ...current, [item.id]: { ...draft, explanation: event.target.value } }));
                                setDirty((current) => ({ ...current, [item.id]: true }));
                              }}
                            />
                          </label>
                          <label className="import-field">
                            <span>Passage</span>
                            <textarea
                              className="admin-textarea"
                              rows={3}
                              value={draft.passage}
                              disabled={item.review_status === 'imported'}
                              onChange={(event) => {
                                setDrafts((current) => ({ ...current, [item.id]: { ...draft, passage: event.target.value } }));
                                setDirty((current) => ({ ...current, [item.id]: true }));
                              }}
                            />
                          </label>
                          {item.raw_text && <pre className="import-raw">{item.raw_text}</pre>}
                          <details className="import-more"><summary>Original OCR extraction (preserved)</summary><pre className="import-raw">{JSON.stringify(item.original_ocr_extraction, null, 2)}</pre>{item.corrected_question_text !== null && <p><strong>Corrected question text:</strong> {item.corrected_question_text}</p>}</details>
                          {!!item.correction_history?.length && <details className="import-more"><summary>Correction and verification history ({item.correction_history.length})</summary><ol>{item.correction_history.map((entry, index) => <li key={index}><strong>{String(entry.action || 'change')}</strong> · {String(entry.at || 'time unknown')} · {entry.actorId ? `admin ${String(entry.actorId)}` : 'administrator identity unavailable'}<pre className="import-raw">{JSON.stringify(entry.changes || entry, null, 2)}</pre></li>)}</ol></details>}
                        </details>
                        <details className="import-more">
                          <summary>Preview question</summary>
                          <p style={{ whiteSpace: 'pre-wrap' }}>{draft.question_text || 'Question text is missing.'}</p>
                          <ol type="A">{(['a', 'b', 'c', 'd'] as const).map(letter => <li key={letter}>{draft[`option_${letter}`] || 'Option missing'}</li>)}</ol>
                          {draft.passage && <p>Passage not included in the bank preview. Add required context to the question text and clear the separate passage before approving.</p>}
                        </details>
                        {item.issues.length > 0 && (
                          <ul className="import-issues" role="status">
                            {item.issues.map((issue, index) => <li key={index}>{issue}</li>)}
                          </ul>
                        )}
                        {itemErrors[item.id] && <p className="import-item-error" role="alert">{itemErrors[item.id]}</p>}
                        <footer>
                          <button
                            type="button"
                            className="admin-btn small secondary"
                            onClick={() => void saveItem(item)}
                            disabled={busy || item.review_status === 'imported'}
                          >
                            Save changes
                          </button>
                          <button type="button" className="admin-btn small secondary" onClick={() => void verifyItem(item, 'question')} disabled={busy || item.review_status === 'approved' || item.review_status === 'imported' || item.question_verification_status === 'human_verified'}>Mark question text human verified</button>
                          <button type="button" className="admin-btn small secondary" onClick={() => void verifyItem(item, 'answer')} disabled={busy || item.review_status === 'approved' || item.review_status === 'imported' || item.answer_verification_status === 'verified' || !draft.correct_option}>Verify answer separately</button>
                          {item.review_status === 'approved' ? (
                            <button type="button" className="admin-btn small" onClick={() => void reviewItem(item, 'reset')} disabled={busy}>
                              Return to review
                            </button>
                          ) : item.review_status !== 'imported' && (
                            <button type="button" className="admin-btn small success" onClick={() => void reviewItem(item, 'approve')} disabled={busy || item.question_verification_status !== 'human_verified' || item.answer_verification_status !== 'verified'}>
                              <CheckCircle2 size={14} /> Approve
                            </button>
                          )}
                          {item.review_status !== 'rejected' && item.review_status !== 'imported' && (
                            <button type="button" className="admin-btn small danger" onClick={() => void reviewItem(item, 'reject')} disabled={busy}>
                              <XCircle size={14} /> Reject
                            </button>
                          )}
                        </footer>
                      </article>
                    );
                  })}
              </div>
            )}
          </>
        )}
      </div>
    );
  }

  function beginMetaEdit() {
    if (!detail) return;
    setMetaForm({
      examId: detail.item.exam_id,
      subject: detail.item.subject,
      year: detail.item.paper_year ? String(detail.item.paper_year) : '',
      sourceName: detail.item.source_name || '',
      sourceUrl: detail.item.source_url || '',
      sourceVerified: detail.item.source_verified,
    });
    setMetaError('');
    setMetaOpen(true);
    setMetaSubjects(subjects);
    void fetchCbtBank(detail.item.exam_id)
      .then((bank) => setMetaSubjects(bank.subjects.map((entry) => entry.subject)))
      .catch(() => undefined);
  }

  async function saveMeta() {
    if (!detail) return;
    if (!metaForm.subject.trim()) { setMetaError('Enter the subject.'); return; }
    if (metaForm.sourceVerified && !metaForm.sourceName.trim()) {
      setMetaError('Enter the source before marking the paper verified.');
      return;
    }
    setMetaSaving(true);
    setMetaError('');
    try {
      const updated = await updateAdminQuestionImport(detail.item.id, {
        examId: metaForm.examId,
        subject: metaForm.subject.trim(),
        paperYear: metaForm.year ? Number(metaForm.year) : null,
        sourceName: metaForm.sourceName.trim() || null,
        sourceUrl: metaForm.sourceUrl.trim() || null,
        sourceVerified: metaForm.sourceVerified,
      });
      setDetail({ ...detail, item: updated });
      setImports((current) => current.map((entry) => entry.id === updated.id ? updated : entry));
      setMetaOpen(false);
      setNotice('Paper details updated.');
    } catch (value) {
      setMetaError(userFacingError(value, 'Unable to update the paper details.'));
    } finally {
      setMetaSaving(false);
    }
  }

  return (
    <div className="admin-page">
      <div className="admin-page-header">
        <div>
          <h1>Past-question imports</h1>
          <p>Upload a paper, check what was extracted, then save the approved questions to a CBT bank.</p>
        </div>
        <button type="button" className="admin-btn small secondary" onClick={() => void loadList()}><RefreshCw size={14} /> Refresh</button>
      </div>

      {error && <div className="admin-card empty-state" role="alert">{error}</div>}
      {notice && <div className="admin-card empty-state" role="status">{notice}</div>}

      {!loading && !error && (
        <>
          <AdminPageReport
            title="Import reporting"
            items={[
              { label: 'Import records', value: imports.length.toLocaleString() },
              { label: 'Extracted for review', value: imports.filter((entry) => entry.status === 'extracted').length.toLocaleString() },
              { label: 'Failed imports', value: imports.filter((entry) => entry.status === 'failed').length.toLocaleString() },
              { label: 'Questions saved', value: imports.reduce((sum, entry) => sum + entry.imported_count, 0).toLocaleString() },
            ]}
          />
        </>
      )}

      <section className="admin-card">
        <div className="admin-card-header">
          <h2>Upload a file</h2>
          <span>PDF, Word, Excel, CSV, TSV, JSON, text or ZIP · up to 20 MB</span>
        </div>
        <div className="import-upload-body">
          <div
            className={`import-drop ${dragActive ? 'is-active' : ''}`}
            onDragOver={(event) => { event.preventDefault(); setDragActive(true); }}
            onDragLeave={() => setDragActive(false)}
            onDrop={onDrop}
            onClick={() => fileInput.current?.click()}
            role="button"
            tabIndex={0}
            onKeyDown={(event) => { if (event.key === 'Enter' || event.key === ' ') fileInput.current?.click(); }}
          >
            <Upload size={22} />
            <strong>Drop files here, or browse</strong>
            <span>You can upload several papers at once. Each file is reviewed before anything reaches a bank.</span>
            <input
              ref={fileInput}
              type="file"
              multiple
              aria-label="Choose past-question files"
              accept={IMPORT_UPLOAD_ACCEPT}
              className="er-visually-hidden"
              onChange={(event) => { if (event.target.files) addFiles(event.target.files); event.target.value = ''; }}
            />
          </div>

          {files.length > 0 && (
            <ul className="import-file-list">
              {files.map((file, index) => (
                <li key={`${file.name}-${index}`}>
                  <FileText size={14} />
                  <span>{file.name}</span>
                  <small>{bytesLabel(file.size)}</small>
                  <button type="button" className="admin-text-btn" onClick={() => setFiles((current) => current.filter((_, position) => position !== index))}>Remove</button>
                </li>
              ))}
            </ul>
          )}

          <div className="import-meta-grid">
            <label className="import-field">
              <span>Examination bank</span>
              <select className="admin-select" value={examId} onChange={(event) => setExamId(event.target.value)} required>
                <option value="">Choose a bank</option>
                {exams.map((entry) => <option key={entry.id} value={entry.id}>{entry.title}</option>)}
              </select>
            </label>
            <label className="import-field">
              <span>Subject</span>
              <input
                className="admin-input"
                list="import-subject-options"
                value={subject}
                onChange={(event) => setSubject(event.target.value)}
                placeholder="e.g. Mathematics"
                required
              />
              <datalist id="import-subject-options">
                {subjects.map((name) => <option key={name} value={name} />)}
              </datalist>
            </label>
            <label className="import-field">
              <span>Paper year</span>
              <input className="admin-input" type="number" min={1954} max={2100} value={year} onChange={(event) => setYear(event.target.value)} placeholder="Optional" />
            </label>
            <label className="import-field">
              <span>Source or institution</span>
              <input className="admin-input" value={sourceName} onChange={(event) => setSourceName(event.target.value)} placeholder="e.g. WAEC" />
            </label>
            <label className="import-field">
              <span>Source link</span>
              <input className="admin-input" type="url" value={sourceUrl} onChange={(event) => setSourceUrl(event.target.value)} placeholder="https://… (optional)" />
            </label>
            <label className="admin-check-row import-verified">
              <input type="checkbox" checked={sourceVerified} onChange={(event) => setSourceVerified(event.target.checked)} />
              The publication source is confirmed
            </label>
          </div>
          <p className="admin-quality-gate">
            A confirmed source records the questions as official past questions. It does not verify answer keys; every extracted item still needs a human approval.
          </p>
          {exam && <p className="import-bank-hint">Saving adds questions to <strong>{exam.title}</strong> under {exam.exam_body}. The bank is available to students immediately after saving.</p>}
          <button type="button" className="admin-btn" onClick={() => void uploadAll()} disabled={uploading || !files.length || !examId || !subject.trim()}>
            <Upload size={15} /> {uploading
              ? <><WaveLoader variant="inline" decorative /> Uploading…</>
              : files.length > 1 ? `Upload ${files.length} files` : 'Upload and extract'}
          </button>

          {uploads.length > 0 && (
            <ul className="import-upload-list" aria-live="polite">
              {uploads.map((entry) => (
                <li key={entry.key} className={`import-upload-${entry.status}`}>
                  <span>{entry.name}</span>
                  <progress value={entry.fraction} max={1} aria-label={`Upload progress for ${entry.name}`} />
                  <small>{entry.status === 'uploading' ? <><WaveLoader variant="inline" decorative /> {entry.message}</> : entry.message}</small>
                </li>
              ))}
            </ul>
          )}
        </div>
      </section>

      <section className="admin-card">
        <div className="admin-card-header">
          <h2>Import history</h2>
          <span>{imports.length} file{imports.length === 1 ? '' : 's'}</span>
        </div>
        {loading ? (
          <div className="empty-state"><WaveLoader label="Loading imports…" /></div>
        ) : !imports.length ? (
          <AdminEmptyState title="No past questions have been imported yet" hint="Upload a paper above. It stays in review until you approve its questions." />
        ) : (
          <div className="admin-table-wrap admin-table-wrap--stack" role="region" aria-label="Scrollable table" tabIndex={0}>
            <table className="admin-table admin-table--stack">
              <thead>
                <tr>
                  <th scope="col">File</th>
                  <th scope="col">Bank</th>
                  <th scope="col">Status</th>
                  <th scope="col">Questions</th>
                  <th scope="col">Saved</th>
                  <th scope="col">Added</th>
                </tr>
              </thead>
              <tbody>
                {imports.map((entry) => (
                  <tr key={entry.id}>
                    <td data-label="File">
                      <strong>{entry.original_filename}</strong>
                      <br /><small>{entry.paper_year || 'Undated'} · <TimeAgo value={entry.created_at} /></small>
                      <br /><button type="button" className="admin-text-btn" onClick={() => void openImport(entry.id)}>Review</button>
                    </td>
                    <td data-label="Bank">{entry.exam_body} · {entry.subject}</td>
                    <td data-label="Status"><StatusBadge status={STATUS_LABEL[entry.status]} /></td>
                    <td data-label="Questions">{entry.item_count}</td>
                    <td data-label="Saved">{entry.imported_count}</td>
                    <td data-label="Added">{entry.duplicate_count}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}

function summarize(items: AdminQuestionImportItem[]) {
  return {
    pending: items.filter((item) => item.review_status === 'pending').length,
    approved: items.filter((item) => item.review_status === 'approved').length,
    rejected: items.filter((item) => item.review_status === 'rejected').length,
    imported: items.filter((item) => item.review_status === 'imported').length,
  };
}
