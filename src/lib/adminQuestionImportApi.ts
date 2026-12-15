import {
  adminApiFetch,
  authHeaders,
  type AdminQuestionImport,
  type AdminQuestionImportDetail,
  type AdminQuestionImportItem,
} from './api';
import { supabase } from './supabase';
import { apiUrl } from './apiBase';
import { userFacingError } from '../../lib/errors';

/** APIs for the admin-only importer live in its lazy route module. */
export async function fetchAdminQuestionImports(): Promise<AdminQuestionImport[]> {
  const body = await adminApiFetch<{ items: AdminQuestionImport[] }>('/api/admin/question-imports');
  return body.items || [];
}

export async function fetchAdminQuestionImport(id: string): Promise<AdminQuestionImportDetail> {
  return await adminApiFetch<AdminQuestionImportDetail>(`/api/admin/question-imports/${encodeURIComponent(id)}`);
}

/**
 * Corrects the bank/subject/year association of an import. The server refuses
 * this once any question has been saved, because the bank rows carry the
 * provenance the change would rewrite.
 */
export async function updateAdminQuestionImport(
  id: string,
  patch: {
    examId?: string;
    subject?: string;
    paperYear?: number | null;
    sourceName?: string | null;
    sourceUrl?: string | null;
    sourceVerified?: boolean;
  },
): Promise<AdminQuestionImport> {
  const body = await adminApiFetch<{ item: AdminQuestionImport }>(
    `/api/admin/question-imports/${encodeURIComponent(id)}`,
    { method: 'PATCH', body: JSON.stringify(patch) },
  );
  return body.item;
}

export const IMPORT_UPLOAD_ACCEPT = [
  '.pdf', '.txt', '.md', '.markdown', '.csv', '.tsv', '.json', '.docx', '.xlsx', '.zip',
].join(',');

/**
 * Uploads with XMLHttpRequest rather than fetch because only XHR reports
 * upload progress. Extraction runs after the bytes arrive; the review screen
 * polls for its result, so this promise settles as soon as the file is stored.
 */
export async function uploadAdminQuestionImport(
  input: { file: File; filename: string; examId: string; subject: string; paperYear: number | string | null; sourceName?: string; sourceUrl?: string; sourceVerified?: boolean },
  onProgress?: (fraction: number) => void,
): Promise<{ item: AdminQuestionImport; duplicate: boolean }> {
  const sign = await adminApiFetch<{ bucket: string; path: string; token: string; maxBytes: number }>('/api/admin/direct-uploads/question-import/sign', {
    method: 'POST',
    body: JSON.stringify({ filename: input.filename, examId: input.examId, subject: input.subject, paperYear: input.paperYear }),
  });
  if (input.file.size > sign.maxBytes) throw new Error('Question files must be 20 MB or smaller.');
  onProgress?.(0.05);
  const { error: uploadError } = await supabase.storage.from(sign.bucket).uploadToSignedUrl(sign.path, sign.token, input.file);
  if (uploadError) throw new Error(userFacingError(uploadError, 'Unable to upload that file.'));
  onProgress?.(0.9);
  const result = await adminApiFetch<{ item: AdminQuestionImport; duplicate: boolean }>('/api/admin/direct-uploads/question-import/finalize', {
    method: 'POST',
    body: JSON.stringify({
      path: sign.path, filename: input.filename, examId: input.examId, subject: input.subject,
      paperYear: input.paperYear, sourceName: input.sourceName, sourceUrl: input.sourceUrl, sourceVerified: input.sourceVerified,
    }),
  });
  onProgress?.(1);
  return result;
}

export async function retryAdminQuestionImport(id: string): Promise<void> {
  await adminApiFetch(`/api/admin/question-imports/${encodeURIComponent(id)}/retry`, { method: 'POST' });
}

export async function updateAdminQuestionImportItem(
  importId: string,
  itemId: string,
  patch: Partial<Pick<AdminQuestionImportItem, 'question_text' | 'option_a' | 'option_b' | 'option_c' | 'option_d' | 'option_e' | 'correct_option' | 'explanation' | 'passage' | 'topic' | 'source_page' | 'source_question_number' | 'question_type' | 'source_region' | 'diagram_regions'>>,
  expectedUpdatedAt: string,
): Promise<{ item: AdminQuestionImportItem; blocking: string[] }> {
  return await adminApiFetch(`/api/admin/question-imports/${encodeURIComponent(importId)}/items/${encodeURIComponent(itemId)}`, {
    method: 'PATCH',
    body: JSON.stringify({
      expectedUpdatedAt,
      questionText: patch.question_text,
      optionA: patch.option_a,
      optionB: patch.option_b,
      optionC: patch.option_c,
      optionD: patch.option_d,
      optionE: patch.option_e,
      correctOption: patch.correct_option,
      explanation: patch.explanation,
      passage: patch.passage,
      topic: patch.topic,
      sourcePage: patch.source_page,
      sourceQuestionNumber: patch.source_question_number,
      questionType: patch.question_type,
      sourceRegion: patch.source_region,
      diagramRegions: patch.diagram_regions,
    }),
  });
}

export async function createManualAdminQuestionImportItem(
  importId: string,
  input: { sourcePage: number; sourceQuestionNumber: string; questionType: AdminQuestionImportItem['question_type'] },
): Promise<AdminQuestionImportItem> {
  const body = await adminApiFetch<{ item: AdminQuestionImportItem }>(
    `/api/admin/question-imports/${encodeURIComponent(importId)}/items/manual`,
    { method: 'POST', body: JSON.stringify(input) },
  );
  return body.item;
}

export type QuestionVerificationEventType =
  | 'source_checked'
  | 'ai_solved'
  | 'ai_cross_checked'
  | 'human_reviewed'
  | 'official_key_verified'
  | 'held'
  | 'rejected';

export type AdminQuestionVerificationEvent = {
  id: string;
  import_item_id: string;
  event_type: QuestionVerificationEventType;
  actor_type: 'ai' | 'administrator' | 'system';
  actor_id: string | null;
  evidence: Record<string, unknown>;
  client_event_id: string;
  created_at: string;
};

export async function fetchQuestionVerificationEvents(
  importId: string,
  itemId: string,
): Promise<AdminQuestionVerificationEvent[]> {
  const body = await adminApiFetch<{ events: AdminQuestionVerificationEvent[] }>(
    `/api/admin/question-imports/${encodeURIComponent(importId)}/items/${encodeURIComponent(itemId)}/verification-events`,
  );
  return body.events || [];
}

/** Append human/source/key evidence. AI statuses are deliberately rejected by this browser route. */
export async function appendQuestionVerificationEvent(
  importId: string,
  itemId: string,
  eventType: Exclude<QuestionVerificationEventType, 'ai_solved' | 'ai_cross_checked'>,
  evidence: Record<string, unknown>,
  clientEventId: string,
): Promise<AdminQuestionVerificationEvent> {
  const body = await adminApiFetch<{ event: AdminQuestionVerificationEvent }>(
    `/api/admin/question-imports/${encodeURIComponent(importId)}/items/${encodeURIComponent(itemId)}/verification-events`,
    { method: 'POST', body: JSON.stringify({ eventType, evidence, clientEventId }) },
  );
  return body.event;
}

export async function verifyAdminQuestionImportItem(
  importId: string,
  itemId: string,
  target: 'question' | 'answer',
  expectedUpdatedAt: string,
): Promise<AdminQuestionImportItem> {
  const body = await adminApiFetch<{ item: AdminQuestionImportItem }>(
    `/api/admin/question-imports/${encodeURIComponent(importId)}/items/${encodeURIComponent(itemId)}/verify`,
    { method: 'POST', body: JSON.stringify({ target, expectedUpdatedAt }) },
  );
  return body.item;
}

export async function reviewAdminQuestionImportItem(
  importId: string,
  itemId: string,
  action: 'approve' | 'reject' | 'reset',
  expectedUpdatedAt: string,
): Promise<AdminQuestionImportItem> {
  const body = await adminApiFetch<{ item: AdminQuestionImportItem }>(
    `/api/admin/question-imports/${encodeURIComponent(importId)}/items/${encodeURIComponent(itemId)}/review`,
    { method: 'POST', body: JSON.stringify({ action, expectedUpdatedAt }) },
  );
  return body.item;
}

export async function commitAdminQuestionImport(id: string): Promise<{ inserted: number; duplicates: number; incomplete: number; remaining: number }> {
  const body = await adminApiFetch<{ result: { inserted: number; duplicates: number; incomplete: number; remaining: number } }>(
    `/api/admin/question-imports/${encodeURIComponent(id)}/commit`,
    { method: 'POST' },
  );
  return body.result;
}

export async function deleteAdminQuestionImport(id: string): Promise<void> {
  await adminApiFetch(`/api/admin/question-imports/${encodeURIComponent(id)}`, { method: 'DELETE' });
}

export async function fetchAdminQuestionImportSource(id: string): Promise<{ url: string; filename: string }> {
  return await adminApiFetch<{ url: string; filename: string }>(`/api/admin/question-imports/${encodeURIComponent(id)}/source`);
}

export async function fetchAdminQuestionImportPagePreview(importId: string, page: number): Promise<string> {
  const headers = await authHeaders();
  if (!headers.Authorization) throw new Error('Administrator session required.');
  const response = await fetch(apiUrl(`/api/admin/question-imports/${encodeURIComponent(importId)}/source-pages/${page}/preview`), { headers });
  if (!response.ok) {
    const body = await response.json().catch(() => null) as { error?: string } | null;
    throw new Error(body?.error || 'Unable to render the original source page.');
  }
  return URL.createObjectURL(await response.blob());
}
