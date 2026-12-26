/**
 * Staff API for the past-question import pipeline.
 *
 * The browser uploads a file as a base64 data URL, chooses the bank and
 * subject, then reviews what the extractor found. The original is written to a
 * private storage bucket; extracted rows wait in `question_import_items` until
 * an administrator approves them and saves the import. Nothing is inserted into
 * a student-facing bank by extraction alone.
 *
 * Every route requires a CBT-management capability. The tables have no client
 * grants, and the storage bucket is private, so hiding the console is not the
 * access control.
 */

import crypto from 'node:crypto';
import type { Express, RequestHandler } from 'express';
import express from 'express';
import { recordAudit } from '../../../lib/authorization';
import {
  isProvenanceGuardRefusal,
  isProvenanceGuardUnavailable,
  questionImportProvenanceRefusal,
} from '../questionProvenance';
import { userFacingError } from '../../../lib/errors';
import { isPdfBuffer } from '../../../lib/pdf-signature';
import {
  ExtractionError,
  SUPPORTED_EXTENSIONS,
  UNSUPPORTED_EXTENSIONS,
  extractQuestions,
  extensionOf,
  type ExtractedItem,
} from './extract';
import { normaliseItem, questionFingerprint, validateImportSubject, validateItem } from './validate';
import { renderPdfPagePreview } from './pdfOcr';
import { generateAiAnswerProposal, resolveAiProviderConfig } from './intelligentIngest';
import { slugify } from '../../lib/subjectCatalogue';
import { errorFacts, log } from '../../../lib/observability';

const BUCKET = 'past-questions';
const MAX_BYTES = 20 * 1024 * 1024;
const MAX_SUBJECT_LENGTH = 120;
const SELECT = [
  'id',
  'exam_id',
  'exam_body',
  'subject',
  'paper_year',
  'source_name',
  'source_url',
  'source_verified',
  'original_filename',
  'mime_type',
  'file_bytes',
  'status',
  'attempts',
  'extraction_error',
  'extraction_warnings',
  'extraction_diagnostics',
  'item_count',
  'approved_count',
  'imported_count',
  'duplicate_count',
  'uploaded_by',
  'created_at',
  'updated_at',
  'completed_at',
].join(',');

const MIME_BY_EXTENSION: Record<string, string> = {
  '.pdf': 'application/pdf',
  '.txt': 'text/plain',
  '.md': 'text/markdown',
  '.markdown': 'text/markdown',
  '.csv': 'text/csv',
  '.tsv': 'text/tab-separated-values',
  '.json': 'application/json',
  '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  '.zip': 'application/zip',
};

// The Express server uses the Supabase client without generated database
// types (queries name their columns). The row shapes this module depends on are
// declared next to the queries instead of duplicating the whole schema here.
type Db = any;

type RouteDeps = {
  requireCapability: (...capabilities: Array<'cbt.manage' | 'data.import'>) => RequestHandler;
  rateLimitFor: (rule: { name: string; limit: number; windowSeconds: number; durable?: boolean }) => RequestHandler;
  adminUploadRateLimit: { name: string; limit: number; windowSeconds: number; durable?: boolean };
  adminImportRateLimit: { name: string; limit: number; windowSeconds: number; durable?: boolean };
  getSupabase: () => Db;
};

type ImportRow = {
  id: string;
  exam_id: string;
  exam_body: string;
  subject: string;
  paper_year: number | null;
  source_name: string | null;
  source_url: string | null;
  source_verified: boolean;
  original_filename: string;
  status: string;
  item_count: number;
  approved_count: number;
  imported_count: number;
  duplicate_count: number;
};

const activeJobs = new Set<string>();

function one(value: unknown): string {
  return Array.isArray(value) ? String(value[0] ?? '') : String(value ?? '');
}

function trimmed(value: unknown, max: number): string {
  return one(value).trim().slice(0, max);
}

function normaliseExamBody(value: string): 'JAMB' | 'WAEC' | 'NECO' | 'POST-UTME' | null {
  const body = value.trim().toUpperCase().replace(/\s+/g, '-');
  if (body === 'POST-UTME' || body === 'POSTUTME') return 'POST-UTME';
  return ['JAMB', 'WAEC', 'NECO'].includes(body) ? (body as 'JAMB' | 'WAEC' | 'NECO') : null;
}

/**
 * Resolve an import subject to its canonical name for the bank's exam body.
 * JAMB/WAEC/NECO use the national catalogue; Post-UTME uses the bank's
 * institution configuration. Returns an error string when the subject is not
 * approved — the import is rejected, never silently assigned elsewhere.
 */
async function resolveImportSubject(
  supabase: Db,
  examBody: 'JAMB' | 'WAEC' | 'NECO' | 'POST-UTME',
  institutionId: string | null,
  rawSubject: string,
): Promise<{ ok: true; canonicalName: string } | { ok: false; error: string }> {
  if (examBody !== 'POST-UTME') {
    const result = validateImportSubject(examBody, rawSubject);
    return result.ok ? { ok: true, canonicalName: result.canonicalName } : { ok: false, error: result.error };
  }
  if (!institutionId) {
    return {
      ok: false,
      error: 'Post-UTME imports require a bank with an institution configured. Choose an institution-specific bank.',
    };
  }
  const { data, error } = await supabase
    .from('post_utme_institution_subjects')
    .select('subject_name')
    .eq('institution_id', institutionId)
    .eq('approved', true);
  if (error) {
    // Table not yet migrated (staging): do not block legacy Post-UTME imports.
    log.warn('question_import.post_utme_subjects_unavailable', { ...errorFacts(error) });
    return { ok: true, canonicalName: rawSubject };
  }
  const rows = (data || []) as Array<{ subject_name: string }>;
  if (!rows.length) {
    return {
      ok: false,
      error: 'No approved Post-UTME subjects are configured for this institution. Configure them before importing.',
    };
  }
  const key = slugify(rawSubject);
  const match = rows.find((row) => slugify(String(row.subject_name || '')) === key);
  if (!match) {
    return { ok: false, error: `"${rawSubject}" is not an approved Post-UTME subject for this institution.` };
  }
  return { ok: true, canonicalName: String(match.subject_name) };
}

function safeFilename(filename: string): string {
  const base = filename.split(/[\\/]/).pop() || 'questions';
  const cleaned = base
    .normalize('NFKD')
    .replace(/[^\w.\- ]+/g, '-')
    .replace(/\s+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^[-.]+|[-.]+$/g, '')
    .slice(-100);
  return cleaned || 'questions';
}

function subjectSlug(subject: string): string {
  return (
    subject
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 60) || 'subject'
  );
}

function storagePath(body: string, year: number | null, subject: string, filename: string): string {
  return [
    'past-questions',
    body.toLowerCase().replace(/[^a-z0-9-]+/g, '-'),
    year ? String(year) : 'undated',
    subjectSlug(subject),
    `${crypto.randomUUID()}-${safeFilename(filename)}`,
  ].join('/');
}

function decodeUpload(dataUrl: string): Buffer | null {
  const match = /^data:[^;,]+;base64,([A-Za-z0-9+/=\s]+)$/.exec(dataUrl.trim());
  if (!match) return null;
  const buffer = Buffer.from(match[1].replace(/\s+/g, ''), 'base64');
  return buffer.length ? buffer : null;
}

function looksLikeFormat(buffer: Buffer, extension: string): boolean {
  if (extension === '.pdf') return isPdfBuffer(buffer);
  if (['.docx', '.xlsx', '.zip'].includes(extension)) {
    return buffer.subarray(0, 4).equals(Buffer.from([0x50, 0x4b, 0x03, 0x04]));
  }
  // Text formats must not contain NUL bytes. A binary renamed to .csv would
  // otherwise be parsed as mojibake and reported as "no questions".
  return !buffer.subarray(0, 4096).includes(0);
}

function nextItemTimestamp(previous: string): string {
  const previousMs = Date.parse(previous);
  return new Date(Math.max(Date.now(), Number.isFinite(previousMs) ? previousMs + 1 : 0)).toISOString();
}

type NormalizedSourceRegion = {
  x: number;
  y: number;
  width: number;
  height: number;
  coordinateSpace: 'normalized_page';
  confidence: number | null;
  origin: 'ocr' | 'administrator';
  altText?: string;
  caption?: string | null;
};

function parseSourceRegion(value: unknown): NormalizedSourceRegion | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const input = value as Record<string, unknown>;
  const [x, y, width, height] = [input.x, input.y, input.width, input.height].map(Number);
  if (
    ![x, y, width, height].every(Number.isFinite) ||
    x < 0 ||
    y < 0 ||
    width <= 0 ||
    height <= 0 ||
    x + width > 1.001 ||
    y + height > 1.001
  )
    return null;
  const confidenceValue =
    input.confidence === null || input.confidence === undefined ? Number.NaN : Number(input.confidence);
  const origin = input.origin === 'ocr' ? 'ocr' : 'administrator';
  return {
    x,
    y,
    width,
    height,
    coordinateSpace: 'normalized_page',
    confidence:
      Number.isFinite(confidenceValue) && confidenceValue >= 0 && confidenceValue <= 100 ? confidenceValue : null,
    origin,
    ...(typeof input.altText === 'string' ? { altText: input.altText.trim().slice(0, 400) } : {}),
    ...(input.caption === null || typeof input.caption === 'string'
      ? { caption: typeof input.caption === 'string' ? input.caption.trim().slice(0, 240) || null : null }
      : {}),
  };
}

function parseSourceRegions(value: unknown): NormalizedSourceRegion[] | null {
  if (value === undefined) return null;
  if (!Array.isArray(value) || value.length > 8) return null;
  const parsed = value.map(parseSourceRegion);
  return parsed.every((region): region is NormalizedSourceRegion => region !== null)
    ? parsed
    : value.length === 0
      ? []
      : null;
}

function isSameSourceRegion(left: unknown, right: unknown): boolean {
  const normalizedLeft = parseSourceRegion(left);
  const normalizedRight = parseSourceRegion(right);
  return Boolean(
    normalizedLeft &&
    normalizedRight &&
    ['x', 'y', 'width', 'height', 'coordinateSpace', 'confidence', 'origin'].every(
      (key) =>
        normalizedLeft[key as keyof NormalizedSourceRegion] === normalizedRight[key as keyof NormalizedSourceRegion],
    ),
  );
}

function formatError(error: unknown, fallback: string): string {
  if (error instanceof ExtractionError) return error.message;
  return userFacingError(error, fallback);
}

function assertSupabase(deps: RouteDeps): Db {
  try {
    return deps.getSupabase();
  } catch (error) {
    throw new Error(userFacingError(error, 'The database is not configured.'), { cause: error });
  }
}

async function loadBankTexts(supabase: Db, examId: string): Promise<Map<string, string>> {
  const { data, error } = await supabase
    .from('exam_questions')
    .select('id,question_text')
    .eq('exam_id', examId)
    .limit(5000);
  if (error) throw error;
  const map = new Map<string, string>();
  for (const row of data || []) {
    map.set(questionFingerprint(String(row.question_text || '')), String(row.id));
  }
  return map;
}

function payloadFor(item: ExtractedItem, duplicateOf: string | null): Record<string, unknown> {
  const validation = validateItem(item, { duplicateOf });
  const issues = [...validation.blocking, ...validation.notes];
  return {
    sourceIndex: item.sourceIndex,
    questionText: item.questionText,
    optionA: item.optionA,
    optionB: item.optionB,
    optionC: item.optionC,
    optionD: item.optionD,
    optionE: item.optionE,
    correctOption: item.correctOption,
    explanation: item.explanation,
    passage: item.passage,
    topic: item.topic,
    rawText: item.rawText,
    issues,
    duplicateOf,
    sourceQuestionNumber: item.sourceQuestionNumber,
    sourcePage: item.sourcePage,
    ocrConfidence: item.ocrConfidence,
    ocrUsed: item.ocrUsed,
    questionType: item.questionType,
    paperInstruction: item.paperInstruction,
    sectionHeading: item.sectionHeading,
    sectionInstruction: item.sectionInstruction,
    questionInstruction: item.questionInstruction,
    sharedPassage: item.passage,
    marks: item.marks,
    answerProvenance: item.answerProvenance,
    answerVerificationStatus: item.answerVerificationStatus,
    verificationNotes: item.verificationNotes,
    extractionDiagnostics: {
      visualReference: item.visualReference,
      extractionWarnings: item.extractionWarnings,
      ocrConfidence: item.ocrConfidence,
      ocrUsed: item.ocrUsed,
      sourceRegion: item.sourceRegion,
      diagramRegions: item.diagramRegions,
      originalOcrExtraction: item.originalOcrExtraction,
      isManualTranscription: item.isManualTranscription,
      questionVerificationStatus: item.questionVerificationStatus,
    },
  };
}

async function failJob(supabase: Db, importId: string, message: string) {
  try {
    await supabase.rpc('fail_question_import', { p_import_id: importId, p_error: message });
  } catch (error) {
    log.error('question_import.failure_unrecorded', { ...errorFacts(error) });
  }
}

async function processImport(importId: string, deps: RouteDeps): Promise<void> {
  if (activeJobs.has(importId)) return;
  activeJobs.add(importId);
  let supabase: Db | null = null;
  try {
    supabase = assertSupabase(deps);
    const { data: claimedValue, error: claimError } = await supabase.rpc('claim_question_import', {
      p_import_id: importId,
    });
    if (claimError) throw claimError;
    const claimed = (Array.isArray(claimedValue) ? claimedValue[0] : claimedValue) as
      (ImportRow & { storage_path: string; original_filename: string }) | null;
    if (!claimed) return;

    const { data: file, error: downloadError } = await supabase.storage.from(BUCKET).download(claimed.storage_path);
    if (downloadError || !file) throw new Error('The uploaded file could not be read from storage.');

    const buffer = Buffer.from(await file.arrayBuffer());
    const extraction = await extractQuestions(buffer, claimed.original_filename);
    if (!extraction.items.length) {
      throw new ExtractionError(
        'empty',
        'No questions were recognised. Check that question numbers start at 1 and options are labelled A-D.',
      );
    }

    const existing = await loadBankTexts(supabase, claimed.exam_id);
    const seen = new Map<string, number>();
    const aiEnabled = Boolean(resolveAiProviderConfig().apiKey);
    const aiLimit = Math.max(0, Number(process.env.AI_MAX_ITEMS_PER_IMPORT || 25));
    let aiCount = 0;

    const payload = await Promise.all(
      extraction.items.map(async (item) => {
        const fingerprint = questionFingerprint(item.questionText);
        const duplicateOf = existing.get(fingerprint) || null;
        const repeated = seen.get(fingerprint);
        if (repeated) {
          item.rawText = item.rawText ? `${item.rawText}\n\n(Repeats the text of question ${repeated}.)` : '';
        } else {
          seen.set(fingerprint, item.sourceIndex);
        }
        if (aiEnabled && !item.correctOption && aiCount < aiLimit) {
          aiCount += 1;
          const proposed = await generateAiAnswerProposal(
            {
              questionNumber: String(item.sourceIndex),
              parentQuestionNumber: null,
              questionText: item.questionText,
              paperInstruction: null,
              sectionHeading: null,
              sectionInstruction: null,
              questionInstruction: null,
              sharedPassage: null,
              options: {
                ...(item.optionA ? { A: item.optionA } : {}),
                ...(item.optionB ? { B: item.optionB } : {}),
                ...(item.optionC ? { C: item.optionC } : {}),
                ...(item.optionD ? { D: item.optionD } : {}),
                ...(item.optionE ? { E: item.optionE } : {}),
              },
              correctOption: null,
              explanation: item.explanation || null,
              questionType: 'mcq',
              marks: null,
              answerProvenance: 'UNVERIFIED',
              answerVerificationStatus: 'unanswered',
              verificationNotes: null,
              sourcePage: null,
            },
            claimed.exam_body,
            claimed.subject,
          );
          if (proposed.correctOption && ['A', 'B', 'C', 'D'].includes(proposed.correctOption)) {
            item.correctOption = proposed.correctOption as 'A' | 'B' | 'C' | 'D';
          }
          if (proposed.explanation) {
            item.explanation = proposed.explanation;
          }
        }
        return payloadFor(item, duplicateOf);
      }),
    );

    const warnings = [...extraction.warnings];
    const fifth = payload.filter((item) => item.optionE).length;
    if (fifth)
      warnings.push(
        `${fifth} question${fifth === 1 ? '' : 's'} came with five options; each one must be reduced to four before it can be approved.`,
      );

    if (payload.length) {
      payload[0] = {
        ...payload[0],
        importDiagnostics: {
          pagesInspected: extraction.pagesInspected ?? null,
          ocrPages: extraction.ocrPages ?? [],
          pageDiagnostics: extraction.pageDiagnostics ?? [],
          reconciliation: extraction.reconciliation ?? null,
        },
      };
    }

    const { error: finishError } = await supabase.rpc('finish_question_import', {
      p_import_id: importId,
      p_items: payload,
      p_warnings: warnings,
    });
    if (finishError) throw finishError;
  } catch (error) {
    const message = formatError(error, 'Extraction failed. Check the file and try again.');
    if (supabase) await failJob(supabase, importId, message);
  } finally {
    activeJobs.delete(importId);
  }
}

async function sweepStale(supabase: Db) {
  const cutoff = new Date(Date.now() - 15 * 60 * 1000).toISOString();
  try {
    await supabase
      .from('question_imports')
      .update({
        status: 'failed',
        extraction_error: 'Processing stopped before it finished. Retry the extraction.',
        updated_at: new Date().toISOString(),
      })
      .eq('status', 'processing')
      .lt('updated_at', cutoff);
  } catch {
    // A sweep is housekeeping; it must not make the list request fail.
  }
}

export function registerQuestionImportRoutes(app: Express, deps: RouteDeps): void {
  // requireCapability uses OR semantics. Every question-import action must
  // require CBT management, not merely the general bulk-data capability.
  const guard = deps.requireCapability('cbt.manage');
  const largeJson = express.json({ limit: '30mb' });

  app.get('/api/admin/question-imports/formats', guard, (_req, res) => {
    res.json({
      supported: SUPPORTED_EXTENSIONS,
      unsupported: UNSUPPORTED_EXTENSIONS,
      maxBytes: MAX_BYTES,
    });
  });

  app.get('/api/admin/question-imports', guard, async (_req, res) => {
    try {
      const supabase = assertSupabase(deps);
      await sweepStale(supabase);
      const { data, error } = await supabase
        .from('question_imports')
        .select(SELECT)
        .order('created_at', { ascending: false })
        .limit(200);
      if (error) throw error;
      res.json({ items: data || [] });
    } catch (error) {
      log.error('question_import.list_failed', { request_id: res.locals?.requestId, ...errorFacts(error) });
      res.status(503).json({ error: 'Unable to load the import history.' });
    }
  });

  app.post(
    '/api/admin/question-imports',
    deps.rateLimitFor(deps.adminUploadRateLimit),
    guard,
    largeJson,
    async (req, res) => {
      try {
        const filename = one(req.body?.filename);
        if (!filename) return res.status(400).json({ error: 'Choose a file to upload.' });
        const extension = extensionOf(filename);
        if (!extension || !(SUPPORTED_EXTENSIONS as readonly string[]).includes(extension)) {
          return res.status(415).json({
            error:
              UNSUPPORTED_EXTENSIONS[extension] ||
              'That file type is not supported. Upload a PDF, Word (.docx), Excel (.xlsx), CSV, TSV, JSON, text or ZIP file.',
          });
        }
        const buffer = decodeUpload(one(req.body?.dataUrl));
        if (!buffer) return res.status(400).json({ error: 'The upload is empty or was not sent as base64 data.' });
        if (buffer.length > MAX_BYTES)
          return res.status(413).json({ error: 'Question files must be 20 MB or smaller.' });
        if (!looksLikeFormat(buffer, extension)) {
          return res.status(400).json({
            error: `The file does not look like a ${extension.slice(1).toUpperCase()} file. Check that the extension matches the content.`,
          });
        }

        const examId = trimmed(req.body?.examId, 64);
        if (!/^[0-9a-f-]{36}$/i.test(examId))
          return res.status(400).json({ error: 'Choose the examination bank this paper belongs to.' });
        const subject = trimmed(req.body?.subject, MAX_SUBJECT_LENGTH);
        if (!subject) return res.status(400).json({ error: 'Choose or enter the subject.' });
        const yearRaw = req.body?.paperYear;
        const paperYear = yearRaw === '' || yearRaw === null || yearRaw === undefined ? null : Number(yearRaw);
        if (paperYear !== null && (!Number.isInteger(paperYear) || paperYear < 1954 || paperYear > 2100)) {
          return res.status(400).json({ error: 'Enter a valid paper year.' });
        }
        const sourceName = trimmed(req.body?.sourceName, 240) || null;
        const sourceUrlRaw = trimmed(req.body?.sourceUrl, 500);
        let sourceUrl: string | null = null;
        if (sourceUrlRaw) {
          try {
            if (new URL(sourceUrlRaw).protocol !== 'https:') throw new Error();
            sourceUrl = sourceUrlRaw;
          } catch {
            return res.status(400).json({ error: 'Source links must use HTTPS.' });
          }
        }
        const sourceVerified = req.body?.sourceVerified === true;
        if (sourceVerified && !sourceName) {
          return res
            .status(400)
            .json({ error: 'Enter the source or organisation before marking this paper verified.' });
        }

        const supabase = assertSupabase(deps);
        const { data: exam, error: examError } = await supabase
          .from('cbt_exams')
          .select('id,exam_body,title,is_active,institution_id')
          .eq('id', examId)
          .maybeSingle();
        if (examError) throw examError;
        if (!exam || !exam.is_active) return res.status(404).json({ error: 'That CBT bank is not available.' });
        const examBody = normaliseExamBody(String(exam.exam_body || ''));
        if (!examBody)
          return res.status(400).json({ error: 'That bank does not belong to a supported examination body.' });

        // Subject gate: an import can never silently create a new subject.
        const resolvedSubject = await resolveImportSubject(
          supabase,
          examBody,
          (exam as { institution_id?: string | null }).institution_id || null,
          subject,
        );
        if (!resolvedSubject.ok) return res.status(400).json({ error: resolvedSubject.error });
        const canonicalSubject = resolvedSubject.canonicalName;

        const checksum = crypto.createHash('sha256').update(buffer).digest('hex');
        const { data: existingRows, error: existingError } = await supabase
          .from('question_imports')
          .select(SELECT)
          .eq('exam_id', examId)
          .eq('checksum', checksum)
          .neq('status', 'archived')
          .limit(5);
        if (existingError) throw existingError;
        const existing = ((existingRows || []) as Array<{ subject: string }>).find(
          (row) => String(row.subject).trim().toLowerCase() === canonicalSubject.toLowerCase(),
        );
        if (existing) return res.status(200).json({ item: existing, duplicate: true });

        const path = storagePath(examBody, paperYear, canonicalSubject, filename);
        const { error: uploadError } = await supabase.storage.from(BUCKET).upload(path, buffer, {
          contentType: MIME_BY_EXTENSION[extension] || 'application/octet-stream',
          cacheControl: '3600',
          upsert: false,
        });
        if (uploadError) throw uploadError;

        const actorId = (req as unknown as { adminUser?: { id?: string } }).adminUser?.id || '';
        const { data: created, error: insertError } = await supabase
          .from('question_imports')
          .insert({
            exam_id: examId,
            exam_body: examBody,
            subject: canonicalSubject,
            paper_year: paperYear,
            source_name: sourceName,
            source_url: sourceUrl,
            source_verified: sourceVerified,
            original_filename: safeFilename(filename),
            mime_type: MIME_BY_EXTENSION[extension] || 'application/octet-stream',
            file_bytes: buffer.length,
            checksum,
            storage_path: path,
            uploaded_by: actorId || null,
          })
          .select(SELECT)
          .single();
        if (insertError) {
          await supabase.storage.from(BUCKET).remove([path]);
          if ((insertError as { code?: string }).code === '23505') {
            return res.status(409).json({ error: 'This file has already been uploaded for that bank and subject.' });
          }
          throw insertError;
        }

        await recordAudit(supabase, {
          actorId,
          action: 'upload_question_import',
          resourceType: 'question_import',
          resourceId: created.id,
          metadata: {
            filename: safeFilename(filename),
            bytes: buffer.length,
            exam_id: examId,
            subject: canonicalSubject,
            paper_year: paperYear,
          },
        });

        // Start the job without holding the response. The detail endpoint also
        // kicks a queued job, so a serverless instance that stops after the
        // response cannot leave the upload stuck.
        void processImport(created.id, deps);
        res.status(202).json({ item: created });
      } catch (error) {
        log.error('question_import.upload_failed', { request_id: res.locals?.requestId, ...errorFacts(error) });
        res.status(503).json({ error: formatError(error, 'Unable to upload this file.') });
      }
    },
  );

  app.get('/api/admin/question-imports/:importId', guard, async (req, res) => {
    try {
      const supabase = assertSupabase(deps);
      const { data: item, error } = await supabase
        .from('question_imports')
        .select(SELECT)
        .eq('id', req.params.importId)
        .maybeSingle();
      if (error) throw error;
      if (!item) return res.status(404).json({ error: 'Import not found.' });

      if (item.status === 'queued' || (item.status === 'failed' && item.attempts === 0)) {
        void processImport(item.id, deps);
      }

      const { data: rows, error: itemsError } = await supabase
        .from('question_import_items')
        .select(
          'id,source_index,source_question_number,question_text,option_a,option_b,option_c,option_d,option_e,correct_option,explanation,passage,topic,raw_text,review_status,issues,duplicate_of,question_id,updated_at,paper_instruction,section_heading,section_instruction,question_instruction,shared_passage,question_type,marks,answer_provenance,answer_verification_status,verification_notes,source_page,source_region,diagram_regions,original_ocr_extraction,corrected_question_text,correction_history,is_manual_transcription,question_verification_status,question_verified_by,question_verified_at,answer_verified_by,answer_verified_at,extraction_diagnostics',
        )
        .eq('import_id', item.id)
        .order('source_index', { ascending: true })
        .limit(2000);
      if (itemsError) throw itemsError;

      const items = (rows || []) as Array<{ review_status: string }>;
      res.json({
        item,
        items,
        summary: {
          pending: items.filter((row) => row.review_status === 'pending').length,
          approved: items.filter((row) => row.review_status === 'approved').length,
          rejected: items.filter((row) => row.review_status === 'rejected').length,
          imported: items.filter((row) => row.review_status === 'imported').length,
        },
      });
    } catch (error) {
      log.error('question_import.detail_failed', { request_id: res.locals?.requestId, ...errorFacts(error) });
      res.status(503).json({ error: 'Unable to load this import.' });
    }
  });

  app.post('/api/admin/question-imports/:importId/items/manual', guard, async (req, res) => {
    try {
      const supabase = assertSupabase(deps);
      const { data: importRow, error: importError } = await supabase
        .from('question_imports')
        .select('id,status,imported_count,extraction_diagnostics')
        .eq('id', req.params.importId)
        .maybeSingle();
      if (importError) throw importError;
      if (!importRow) return res.status(404).json({ error: 'Import not found.' });
      if (importRow.status !== 'extracted' || importRow.imported_count > 0) {
        return res.status(409).json({
          error: 'Manual recovery is available only while this import is being reviewed and before publication.',
        });
      }
      const sourcePage = Number(req.body?.sourcePage);
      const sourceQuestionNumber = trimmed(req.body?.sourceQuestionNumber, 6);
      const questionType = trimmed(req.body?.questionType || 'mcq', 32);
      const pagesInspected = Number(importRow.extraction_diagnostics?.pagesInspected || 0);
      if (!Number.isInteger(sourcePage) || sourcePage < 1 || sourcePage > pagesInspected) {
        return res.status(400).json({ error: 'Choose a source page from this original document.' });
      }
      if (!/^[1-9]\d{0,2}$/.test(sourceQuestionNumber)) {
        return res
          .status(400)
          .json({ error: 'Enter the visible source question number; no question text will be generated.' });
      }
      if (!['mcq', 'numerical', 'short_answer', 'theory', 'comprehension'].includes(questionType)) {
        return res.status(400).json({ error: 'Choose a supported question type.' });
      }
      const { data: duplicate, error: duplicateError } = await supabase
        .from('question_import_items')
        .select('id')
        .eq('import_id', importRow.id)
        .eq('source_page', sourcePage)
        .eq('source_question_number', sourceQuestionNumber)
        .limit(1)
        .maybeSingle();
      if (duplicateError) throw duplicateError;
      if (duplicate)
        return res
          .status(409)
          .json({ error: 'A staged item already uses this source page and question number. Edit that item instead.' });
      const { data: lastItem, error: lastError } = await supabase
        .from('question_import_items')
        .select('source_index')
        .eq('import_id', importRow.id)
        .order('source_index', { ascending: false })
        .limit(1)
        .maybeSingle();
      if (lastError) throw lastError;
      const actorId = (req as unknown as { adminUser?: { id?: string } }).adminUser?.id || null;
      const timestamp = new Date().toISOString();
      const { data: item, error: insertError } = await supabase
        .from('question_import_items')
        .insert({
          import_id: importRow.id,
          source_index: Number(lastItem?.source_index || 0) + 1,
          source_question_number: sourceQuestionNumber,
          source_page: sourcePage,
          question_text: '',
          option_a: '',
          option_b: '',
          option_c: '',
          option_d: '',
          option_e: null,
          correct_option: null,
          raw_text: null,
          question_type: questionType,
          answer_provenance: 'UNVERIFIED',
          answer_verification_status: 'unanswered',
          verification_notes: 'No answer key has been supplied or verified.',
          review_status: 'pending',
          issues: [
            'Manual transcription required from the original source page. No OCR text was copied into this question.',
          ],
          original_ocr_extraction: { source: 'manual_transcription', questionText: null, options: null, rawText: null },
          correction_history: [
            { action: 'manual_transcription_started', at: timestamp, actorId, sourcePage, sourceQuestionNumber },
          ],
          is_manual_transcription: true,
          question_verification_status: 'manual_transcription_pending',
          extraction_diagnostics: {
            manualTranscription: true,
            visualReference: false,
            extractionWarnings: ['Enter the source text and options manually from the selected page.'],
          },
          updated_at: timestamp,
        })
        .select('*')
        .single();
      if (insertError) throw insertError;
      await recordAudit(supabase, {
        actorId: actorId || '',
        action: 'question_import_manual_item_created',
        resourceType: 'question_import_item',
        resourceId: item.id,
        metadata: { import_id: importRow.id, source_page: sourcePage, source_question_number: sourceQuestionNumber },
      });
      res.status(201).json({ item });
    } catch (error) {
      log.error('question_import.manual_item_failed', { request_id: res.locals?.requestId, ...errorFacts(error) });
      res.status(503).json({ error: userFacingError(error, 'Unable to create the manual transcription draft.') });
    }
  });

  app.post(
    '/api/admin/question-imports/:importId/retry',
    deps.rateLimitFor(deps.adminImportRateLimit),
    guard,
    async (req, res) => {
      try {
        const supabase = assertSupabase(deps);
        const { data: item, error } = await supabase
          .from('question_imports')
          .select('id,status,item_count,imported_count')
          .eq('id', req.params.importId)
          .maybeSingle();
        if (error) throw error;
        if (!item) return res.status(404).json({ error: 'Import not found.' });
        if (item.imported_count > 0)
          return res
            .status(409)
            .json({ error: 'This import has already added questions to the bank and cannot be re-extracted.' });
        if (!['queued', 'failed'].includes(item.status)) {
          return res
            .status(409)
            .json({ error: 'This import has already been extracted. Finish reviewing it, or upload the file again.' });
        }
        // A retry is an explicit human action, so it also resets the automatic
        // attempt budget; otherwise the fifth failure would leave the import
        // permanently unclaimable.
        const { error: resetError } = await supabase
          .from('question_imports')
          .update({ status: 'queued', attempts: 0, extraction_error: null, updated_at: new Date().toISOString() })
          .eq('id', item.id);
        if (resetError) throw resetError;
        void processImport(item.id, deps);
        res.status(202).json({ ok: true });
      } catch (error) {
        log.error('question_import.retry_failed', { request_id: res.locals?.requestId, ...errorFacts(error) });
        res.status(503).json({ error: 'Unable to retry this import.' });
      }
    },
  );

  app.patch('/api/admin/question-imports/:importId/items/:itemId', guard, async (req, res) => {
    try {
      const supabase = assertSupabase(deps);
      const { data: row, error } = await supabase
        .from('question_import_items')
        .select('*')
        .eq('id', req.params.itemId)
        .eq('import_id', req.params.importId)
        .maybeSingle();
      if (error) throw error;
      if (!row) return res.status(404).json({ error: 'Question not found in this import.' });
      if (row.review_status === 'imported')
        return res.status(409).json({ error: 'This question has already been saved to the bank.' });
      if (typeof req.body?.expectedUpdatedAt !== 'string')
        return res.status(400).json({ error: 'Reload the question before editing or reviewing it.' });
      if (req.body.expectedUpdatedAt !== row.updated_at)
        return res.status(409).json({ error: 'This question changed. Reload it before continuing.' });

      const input = normaliseItem({
        questionText: req.body?.questionText ?? row.question_text,
        optionA: req.body?.optionA ?? row.option_a,
        optionB: req.body?.optionB ?? row.option_b,
        optionC: req.body?.optionC ?? row.option_c,
        optionD: req.body?.optionD ?? row.option_d,
        optionE: req.body?.optionE ?? row.option_e,
        correctOption: req.body?.correctOption === undefined ? row.correct_option : req.body.correctOption,
      });
      const validation = validateItem(input, { duplicateOf: row.duplicate_of });
      const passage = trimmed(req.body?.passage ?? row.passage, 4000) || null;
      // The question bank has a shared_passage field; keep the source passage
      // verbatim there as well as in the import audit row.
      const sharedPassage = passage;
      if (input.correctOption && !/^[A-E]$/.test(input.correctOption)) {
        return res.status(422).json({ error: 'The answer must be a single option letter, or left blank for review.' });
      }
      const sourcePage = req.body?.sourcePage === undefined ? row.source_page : Number(req.body.sourcePage);
      const sourceQuestionNumber =
        req.body?.sourceQuestionNumber === undefined
          ? String(row.source_question_number || '')
          : trimmed(req.body.sourceQuestionNumber, 6);
      const questionType = trimmed(req.body?.questionType ?? row.question_type ?? 'mcq', 32);
      if (!Number.isInteger(sourcePage) || sourcePage < 1)
        return res.status(400).json({ error: 'Select a valid original source page.' });
      const { data: parentImport, error: parentImportError } = await supabase
        .from('question_imports')
        .select('extraction_diagnostics')
        .eq('id', row.import_id)
        .maybeSingle();
      if (parentImportError) throw parentImportError;
      const knownPages = Number(parentImport?.extraction_diagnostics?.pagesInspected || 0);
      if (!knownPages || sourcePage > knownPages)
        return res.status(400).json({ error: 'The source page is outside the original document.' });
      if (!/^[1-9]\d{0,2}$/.test(sourceQuestionNumber))
        return res.status(400).json({ error: 'Enter the visible source question number.' });
      if (!['mcq', 'numerical', 'short_answer', 'theory', 'comprehension'].includes(questionType))
        return res.status(400).json({ error: 'Choose a supported question type.' });
      const sourceRegion =
        req.body?.sourceRegion === undefined
          ? row.source_region
          : req.body.sourceRegion === null
            ? null
            : parseSourceRegion(req.body.sourceRegion);
      if (req.body?.sourceRegion !== undefined && req.body.sourceRegion !== null && !sourceRegion)
        return res.status(400).json({ error: 'The selected question region is invalid.' });
      if (sourceRegion?.origin === 'ocr' && !isSameSourceRegion(sourceRegion, row.source_region)) {
        return res.status(400).json({
          error:
            'OCR provenance can only be retained from the original extraction; newly drawn regions are administrator-selected.',
        });
      }
      const diagramRegions: NormalizedSourceRegion[] | null | undefined =
        req.body?.diagramRegions === undefined
          ? (row.diagram_regions as NormalizedSourceRegion[] | null | undefined)
          : parseSourceRegions(req.body.diagramRegions);
      if (req.body?.diagramRegions !== undefined && !diagramRegions)
        return res.status(400).json({ error: 'One or more selected diagram regions are invalid.' });
      const previousDiagramRegions = parseSourceRegions(row.diagram_regions) || [];
      if (
        diagramRegions?.some(
          (region) =>
            region.origin === 'ocr' && !previousDiagramRegions.some((previous) => isSameSourceRegion(region, previous)),
        )
      ) {
        return res.status(400).json({
          error:
            'OCR provenance can only be retained from the original extraction; newly drawn regions are administrator-selected.',
        });
      }
      const nextExplanation = trimmed(req.body?.explanation ?? row.explanation, 4000) || null;
      const nextTopic = trimmed(req.body?.topic ?? row.topic, 160) || null;
      const currentOriginal =
        row.original_ocr_extraction && typeof row.original_ocr_extraction === 'object'
          ? row.original_ocr_extraction
          : {};
      const nextValues: Record<string, unknown> = {
        questionText: input.questionText,
        optionA: input.optionA,
        optionB: input.optionB,
        optionC: input.optionC,
        optionD: input.optionD,
        optionE: input.optionE,
        correctOption: input.correctOption,
        passage: null,
        sharedPassage,
        explanation: nextExplanation,
        topic: nextTopic,
        sourcePage,
        sourceQuestionNumber,
        questionType,
        sourceRegion,
        diagramRegions,
      };
      const previousValues: Record<string, unknown> = {
        questionText: row.question_text,
        optionA: row.option_a,
        optionB: row.option_b,
        optionC: row.option_c,
        optionD: row.option_d,
        optionE: row.option_e,
        correctOption: row.correct_option,
        passage: row.passage,
        sharedPassage: row.shared_passage,
        explanation: row.explanation,
        topic: row.topic,
        sourcePage: row.source_page,
        sourceQuestionNumber: row.source_question_number,
        questionType: row.question_type,
        sourceRegion: row.source_region,
        diagramRegions: row.diagram_regions,
      };
      const changes: Record<string, { before: unknown; after: unknown }> = {};
      for (const [key, next] of Object.entries(nextValues)) {
        if (JSON.stringify(previousValues[key] ?? null) !== JSON.stringify(next ?? null))
          changes[key] = { before: previousValues[key] ?? null, after: next ?? null };
      }
      const changed = Object.keys(changes).length > 0;
      const actorId = (req as unknown as { adminUser?: { id?: string } }).adminUser?.id || null;
      const updatedAt = nextItemTimestamp(row.updated_at);
      const history = Array.isArray(row.correction_history) ? [...row.correction_history] : [];
      if (changed) history.push({ action: 'correction', at: updatedAt, actorId, changes });
      const contentChanged = [
        'questionText',
        'optionA',
        'optionB',
        'optionC',
        'optionD',
        'optionE',
        'sharedPassage',
        'sourcePage',
        'sourceQuestionNumber',
        'questionType',
        'sourceRegion',
        'diagramRegions',
      ].some((key) => key in changes);
      const answerChanged = [
        'questionText',
        'optionA',
        'optionB',
        'optionC',
        'optionD',
        'optionE',
        'sharedPassage',
        'correctOption',
      ].some((key) => key in changes);
      const diagnostics = { ...(row.extraction_diagnostics || {}) };
      diagnostics.visualReference =
        Boolean(diagnostics.visualReference) ||
        /\b(?:diagram|figure|graph|table|shown above|shown below|illustration|image)\b/i.test(input.questionText);
      diagnostics.sourceRegion = sourceRegion;
      diagnostics.diagramRegions = diagramRegions;
      const nextVerificationStatus = contentChanged
        ? row.is_manual_transcription
          ? 'manual_transcription_pending'
          : 'needs_correction'
        : row.question_verification_status;
      const correctedQuestionText =
        row.is_manual_transcription || input.questionText !== String(currentOriginal.questionText || '')
          ? input.questionText
          : null;
      const answerStatus = answerChanged
        ? input.correctOption
          ? 'needs_review'
          : 'unanswered'
        : row.answer_verification_status;
      const answerProvenance = answerChanged ? 'UNVERIFIED' : row.answer_provenance;
      const answerNotes = answerChanged
        ? input.correctOption
          ? 'Question content changed; verify the answer against an authoritative key.'
          : 'No answer key has been supplied or verified.'
        : row.verification_notes;
      const { data: updated, error: updateError } = await supabase
        .from('question_import_items')
        .update({
          question_text: input.questionText,
          option_a: input.optionA,
          option_b: input.optionB,
          option_c: input.optionC,
          option_d: input.optionD,
          option_e: input.optionE,
          correct_option: input.correctOption,
          explanation: nextExplanation,
          passage: null,
          shared_passage: sharedPassage,
          topic: nextTopic,
          source_page: sourcePage,
          source_question_number: sourceQuestionNumber,
          question_type: questionType,
          source_region: sourceRegion,
          diagram_regions: diagramRegions,
          corrected_question_text: correctedQuestionText,
          correction_history: history,
          question_verification_status: nextVerificationStatus,
          question_verified_by: contentChanged ? null : row.question_verified_by,
          question_verified_at: contentChanged ? null : row.question_verified_at,
          answer_verification_status: answerStatus,
          answer_provenance: answerProvenance,
          verification_notes: answerNotes,
          answer_verified_by: answerChanged ? null : row.answer_verified_by,
          answer_verified_at: answerChanged ? null : row.answer_verified_at,
          extraction_diagnostics: diagnostics,
          issues: [...validation.blocking, ...validation.notes],
          review_status: 'pending',
          updated_at: updatedAt,
        })
        .eq('id', row.id)
        .eq('import_id', row.import_id)
        .eq('review_status', row.review_status)
        .eq('updated_at', row.updated_at)
        .select('*')
        .maybeSingle();
      if (updateError) throw updateError;
      if (!updated)
        return res.status(409).json({ error: 'This question changed during editing. Reload it before saving again.' });
      res.json({ item: updated, blocking: validation.blocking });
    } catch (error) {
      log.error('question_import.item_update_failed', { request_id: res.locals?.requestId, ...errorFacts(error) });
      res.status(503).json({ error: 'Unable to save this question.' });
    }
  });

  app.get('/api/admin/question-imports/:importId/items/:itemId/verification-events', guard, async (req, res) => {
    try {
      const supabase = assertSupabase(deps);
      const { data: item, error: itemError } = await supabase
        .from('question_import_items')
        .select('id')
        .eq('id', req.params.itemId)
        .eq('import_id', req.params.importId)
        .maybeSingle();
      if (itemError) throw itemError;
      if (!item) return res.status(404).json({ error: 'Question not found in this import.' });
      const { data, error } = await supabase
        .from('question_verification_events')
        .select('id,import_item_id,event_type,actor_type,actor_id,evidence,client_event_id,created_at')
        .eq('import_item_id', item.id)
        .order('created_at', { ascending: true })
        .order('id', { ascending: true })
        .limit(250);
      if (error) throw error;
      res.json({ events: data || [] });
    } catch (error) {
      log.error('question_import.verification_events_list_failed', {
        request_id: res.locals?.requestId,
        ...errorFacts(error),
      });
      res.status(503).json({ error: 'The verification evidence ledger is unavailable.' });
    }
  });

  app.post('/api/admin/question-imports/:importId/items/:itemId/verification-events', guard, async (req, res) => {
    try {
      const eventType = one(req.body?.eventType);
      const evidence = req.body?.evidence;
      const clientEventId = one(req.body?.clientEventId);
      const actorId = (req as unknown as { adminUser?: { id?: string } }).adminUser?.id || '';
      if (!actorId) return res.status(403).json({ error: 'An identified administrator is required.' });
      if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(clientEventId))
        return res.status(400).json({ error: 'A valid idempotency key is required.' });
      // AI statuses can only be written by the server-side AI workflow. A
      // browser-facing administrator route must not manufacture AI claims.
      if (!['source_checked', 'human_reviewed', 'official_key_verified', 'held', 'rejected'].includes(eventType))
        return res
          .status(400)
          .json({ error: 'This verification event is not available through the administrator interface.' });
      if (!evidence || typeof evidence !== 'object' || Array.isArray(evidence))
        return res.status(400).json({ error: 'Structured verification evidence is required.' });
      const proof = evidence as Record<string, unknown>;
      if (JSON.stringify(proof).length > 10_000)
        return res.status(413).json({ error: 'Verification evidence must be 10 KB or smaller.' });
      const nonempty = (value: unknown) => typeof value === 'string' && value.trim().length > 0;
      if (
        eventType === 'source_checked' &&
        (!nonempty(proof.source_reference) || proof.question_text_checked !== true || proof.options_checked !== true)
      )
        return res.status(422).json({
          error: 'Source checks must identify the reference and confirm the wording and options were checked.',
        });
      if (eventType === 'human_reviewed' && !nonempty(proof.review_summary))
        return res.status(422).json({ error: 'Record what was reviewed before marking human review complete.' });
      if (
        eventType === 'official_key_verified' &&
        (!nonempty(proof.key_source) ||
          !nonempty(proof.key_locator) ||
          proof.source_identity_confirmed !== true ||
          !['A', 'B', 'C', 'D'].includes(String(proof.answer_option || '')))
      )
        return res.status(422).json({
          error:
            'Official-key verification requires an identified key source, locator, confirmed paper identity, and the answer option checked.',
        });
      if (
        eventType === 'official_key_verified' &&
        (String(proof.key_source).length > 500 || String(proof.key_locator).length > 500)
      )
        return res.status(422).json({ error: 'Official-key source and locator must be 500 characters or fewer.' });
      if (['held', 'rejected'].includes(eventType) && !nonempty(proof.reason))
        return res.status(422).json({ error: 'A reason is required to hold or reject a question.' });

      const supabase = assertSupabase(deps);
      const { data: item, error: itemError } = await supabase
        .from('question_import_items')
        .select('id,import_id,review_status,correct_option')
        .eq('id', req.params.itemId)
        .eq('import_id', req.params.importId)
        .maybeSingle();
      if (itemError) throw itemError;
      if (!item) return res.status(404).json({ error: 'Question not found in this import.' });
      if (eventType === 'official_key_verified' && proof.answer_option !== item.correct_option)
        return res
          .status(409)
          .json({ error: 'Official-key evidence must identify the currently selected answer option.' });
      const eventRow = {
        import_item_id: item.id,
        event_type: eventType,
        actor_type: 'administrator',
        actor_id: actorId,
        evidence: proof,
        client_event_id: clientEventId,
      };
      let event: Record<string, unknown> | null = null;
      const { data: inserted, error: insertError } = await supabase
        .from('question_verification_events')
        .insert(eventRow)
        .select('id,import_item_id,event_type,actor_type,actor_id,evidence,client_event_id,created_at')
        .maybeSingle();
      if (insertError && insertError.code !== '23505') throw insertError;
      if (insertError?.code === '23505') {
        const { data: existing, error: readError } = await supabase
          .from('question_verification_events')
          .select('id,import_item_id,event_type,actor_type,actor_id,evidence,client_event_id,created_at')
          .eq('import_item_id', item.id)
          .eq('client_event_id', clientEventId)
          .maybeSingle();
        if (readError) throw readError;
        if (
          !existing ||
          existing.event_type !== eventType ||
          existing.actor_id !== actorId ||
          JSON.stringify(existing.evidence) !== JSON.stringify(proof)
        )
          return res
            .status(409)
            .json({ error: 'That idempotency key was already used for different verification evidence.' });
        event = existing as Record<string, unknown>;
      } else {
        event = inserted as Record<string, unknown> | null;
      }
      if (!event) throw new Error('Verification event insert returned no record.');
      await recordAudit(supabase, {
        actorId,
        action: 'question_verification_evidence',
        resourceType: 'question_import_item',
        resourceId: item.id,
        metadata: { import_id: item.import_id, event_type: eventType, idempotent: Boolean(insertError) },
      });
      res.status(insertError ? 200 : 201).json({ event });
    } catch (error) {
      log.error('question_import.verification_event_write_failed', {
        request_id: res.locals?.requestId,
        ...errorFacts(error),
      });
      res.status(503).json({ error: 'Unable to record verification evidence.' });
    }
  });

  app.post('/api/admin/question-imports/:importId/items/:itemId/verify', guard, async (req, res) => {
    try {
      const target = one(req.body?.target);
      if (!['question', 'answer'].includes(target))
        return res.status(400).json({ error: 'Choose question text or answer verification.' });
      const supabase = assertSupabase(deps);
      const { data: row, error } = await supabase
        .from('question_import_items')
        .select('*')
        .eq('id', req.params.itemId)
        .eq('import_id', req.params.importId)
        .maybeSingle();
      if (error) throw error;
      if (!row) return res.status(404).json({ error: 'Question not found in this import.' });
      if (row.review_status === 'imported')
        return res.status(409).json({ error: 'This question has already been saved to the bank.' });
      if (typeof req.body?.expectedUpdatedAt !== 'string' || req.body.expectedUpdatedAt !== row.updated_at) {
        return res.status(409).json({ error: 'This question changed. Reload it before verification.' });
      }
      const actorId = (req as unknown as { adminUser?: { id?: string } }).adminUser?.id || '';
      if (!actorId)
        return res.status(403).json({ error: 'An identified administrator is required to verify question content.' });
      const now = nextItemTimestamp(row.updated_at);
      const history = Array.isArray(row.correction_history) ? [...row.correction_history] : [];
      let patch: Record<string, unknown>;
      if (target === 'question') {
        const contentValidation = validateItem({
          questionText: row.question_text,
          optionA: row.option_a,
          optionB: row.option_b,
          optionC: row.option_c,
          optionD: row.option_d,
          optionE: row.option_e,
          correctOption: row.correct_option,
        });
        const questionBlocking = contentValidation.blocking.filter(
          (message) => !/answer key|correct option/i.test(message),
        );
        if (questionBlocking.length)
          return res.status(422).json({ error: questionBlocking[0], blocking: questionBlocking });
        if (!row.source_page || !row.source_question_number)
          return res.status(422).json({ error: 'A source page and visible source question number are required.' });
        const visualReference =
          Boolean(row.extraction_diagnostics?.visualReference) ||
          /\b(?:diagram|figure|graph|table|shown above|shown below|illustration|image)\b/i.test(row.question_text);
        if (visualReference && (!Array.isArray(row.diagram_regions) || row.diagram_regions.length === 0)) {
          return res.status(422).json({ error: 'Select the diagram region on the source page before verification.' });
        }
        history.push({ action: 'question_human_verified', at: now, actorId });
        patch = {
          question_verification_status: 'human_verified',
          question_verified_by: actorId,
          question_verified_at: now,
          correction_history: history,
          updated_at: now,
        };
      } else {
        if (!['A', 'B', 'C', 'D'].includes(String(row.correct_option || ''))) {
          return res.status(422).json({
            error:
              'Choose the answer only after separate human answer review; an official-key match is recorded separately.',
          });
        }
        history.push({ action: 'answer_human_verified', at: now, actorId, answer: row.correct_option });
        patch = {
          answer_verification_status: 'verified',
          answer_provenance: 'HUMAN_VERIFIED',
          verification_notes:
            'Answer independently checked by an administrator; this does not establish a match to an official marked key. Record official-key evidence separately.',
          answer_verified_by: actorId,
          answer_verified_at: now,
          correction_history: history,
          updated_at: now,
        };
      }
      const { data: updated, error: updateError } = await supabase
        .from('question_import_items')
        .update(patch)
        .eq('id', row.id)
        .eq('import_id', row.import_id)
        .eq('review_status', row.review_status)
        .eq('updated_at', row.updated_at)
        .select('*')
        .maybeSingle();
      if (updateError) throw updateError;
      if (!updated)
        return res.status(409).json({ error: 'This question changed during verification. Reload it and try again.' });
      await recordAudit(supabase, {
        actorId,
        action: target === 'question' ? 'question_import_question_verified' : 'question_import_answer_verified',
        resourceType: 'question_import_item',
        resourceId: row.id,
        metadata: {
          import_id: row.import_id,
          source_page: row.source_page,
          source_question_number: row.source_question_number,
        },
      });
      res.json({ item: updated });
    } catch (error) {
      log.error('question_import.verify_failed', { request_id: res.locals?.requestId, ...errorFacts(error) });
      res.status(503).json({ error: userFacingError(error, 'Unable to record verification.') });
    }
  });

  app.post('/api/admin/question-imports/:importId/items/:itemId/review', guard, async (req, res) => {
    try {
      const action = one(req.body?.action);
      if (!['approve', 'reject', 'reset'].includes(action))
        return res.status(400).json({ error: 'Choose approve, reject or reset.' });
      const supabase = assertSupabase(deps);
      const { data: row, error } = await supabase
        .from('question_import_items')
        .select('*')
        .eq('id', req.params.itemId)
        .eq('import_id', req.params.importId)
        .maybeSingle();
      if (error) throw error;
      if (!row) return res.status(404).json({ error: 'Question not found in this import.' });
      if (row.review_status === 'imported')
        return res.status(409).json({ error: 'This question has already been saved to the bank.' });
      if (typeof req.body?.expectedUpdatedAt !== 'string')
        return res.status(400).json({ error: 'Reload the question before editing or reviewing it.' });
      if (req.body.expectedUpdatedAt !== row.updated_at)
        return res.status(409).json({ error: 'This question changed. Reload it before continuing.' });

      let status: 'approved' | 'rejected' | 'pending' = 'pending';
      let issues: string[] = Array.isArray(row.issues) ? row.issues : [];
      if (action === 'approve') {
        if (row.question_verification_status !== 'human_verified') {
          return res
            .status(422)
            .json({ error: 'Verify the question wording, source number, options and visual context before approval.' });
        }
        if (row.answer_verification_status !== 'verified') {
          return res
            .status(422)
            .json({ error: 'Verify the answer separately against an authoritative key before publication approval.' });
        }
        const { data: keyEvidence, error: keyEvidenceError } = await supabase
          .from('question_verification_events')
          .select('id')
          .eq('import_item_id', row.id)
          .eq('event_type', 'official_key_verified')
          .eq('actor_type', 'administrator')
          .eq('actor_id', row.answer_verified_by)
          .contains('evidence', { answer_option: row.correct_option })
          .gte('created_at', row.answer_verified_at)
          .limit(1);
        if (keyEvidenceError) throw keyEvidenceError;
        if (!keyEvidence?.length) {
          return res.status(422).json({
            error: 'Record official-key evidence for the currently verified answer before publication approval.',
          });
        }
        const validation = validateItem(
          {
            questionText: row.question_text,
            optionA: row.option_a,
            optionB: row.option_b,
            optionC: row.option_c,
            optionD: row.option_d,
            optionE: row.option_e,
            correctOption: row.correct_option,
          },
          { duplicateOf: row.duplicate_of },
        );
        if (String(row.passage || '').trim() && String(row.shared_passage || '').trim() !== String(row.passage).trim())
          validation.blocking.push('Save the passage to the shared-passage field before approval.');
        const visualReference =
          Boolean(row.extraction_diagnostics?.visualReference) ||
          /\b(?:diagram|figure|graph|table|shown above|shown below|illustration|image)\b/i.test(row.question_text);
        if (visualReference && (!Array.isArray(row.diagram_regions) || row.diagram_regions.length === 0)) {
          validation.blocking.push('A diagram-dependent question requires an explicitly attached diagram region.');
        }
        if (
          Array.isArray(row.diagram_regions) &&
          row.diagram_regions.some(
            (region: Record<string, unknown>) => typeof region.altText !== 'string' || region.altText.trim().length < 8,
          )
        ) {
          validation.blocking.push('Add an accessible description to every selected figure before approval.');
        }
        if (validation.blocking.length) {
          return res.status(422).json({ error: validation.blocking[0], blocking: validation.blocking });
        }
        status = 'approved';
        issues = validation.notes;
      } else if (action === 'reject') {
        status = 'rejected';
      }

      const nextUpdatedAt = nextItemTimestamp(row.updated_at);
      const nextQuestionVerificationStatus =
        action === 'approve'
          ? 'human_verified'
          : row.question_verification_status === 'approved_for_publication'
            ? 'human_verified'
            : row.question_verification_status;
      const { data: updated, error: updateError } = await supabase
        .from('question_import_items')
        .update({
          review_status: status,
          question_verification_status: nextQuestionVerificationStatus,
          issues,
          updated_at: nextUpdatedAt,
        })
        .eq('id', row.id)
        .eq('import_id', row.import_id)
        .eq('review_status', row.review_status)
        .eq('updated_at', row.updated_at)
        .select('id,review_status,issues,updated_at')
        .maybeSingle();
      if (updateError) throw updateError;
      if (!updated)
        return res.status(409).json({ error: 'This question changed during review. Reload it before trying again.' });
      const actorId = (req as unknown as { adminUser?: { id?: string } }).adminUser?.id || '';
      await recordAudit(supabase, {
        actorId,
        action: `question_import_${action}`,
        resourceType: 'question_import_item',
        resourceId: row.id,
        metadata: { import_id: row.import_id },
      });
      res.json({ item: updated });
    } catch (error) {
      log.error('question_import.review_failed', { request_id: res.locals?.requestId, ...errorFacts(error) });
      res.status(503).json({ error: 'Unable to record that review.' });
    }
  });

  app.post(
    '/api/admin/question-imports/:importId/commit',
    deps.rateLimitFor(deps.adminImportRateLimit),
    guard,
    async (req, res) => {
      try {
        const supabase = assertSupabase(deps);
        const { data: item, error } = await supabase
          .from('question_imports')
          .select('id,approved_count,status,exam_id,subject')
          .eq('id', req.params.importId)
          .maybeSingle();
        if (error) throw error;
        if (!item) return res.status(404).json({ error: 'Import not found.' });
        if (!['extracted', 'completed'].includes(item.status)) {
          return res.status(409).json({ error: 'Extract and review this file before saving it.' });
        }
        // Never fall back to the earlier partial-publication function when this
        // application's atomic import migration has not been applied.
        const { data: ready, error: readinessError } = await supabase.rpc('question_import_atomic_ready');
        if (readinessError || ready !== true)
          return res
            .status(503)
            .json({ error: 'Question publication is unavailable until the import database update is applied.' });
        // Restricted-bank policy: publication must name the approving
        // administrator and the destination bank must be explicitly classified.
        // Both are re-checked inside the publishing transaction; this probe only
        // prevents calling an older, unguarded publisher.
        const actorId = (req as unknown as { adminUser?: { id?: string } }).adminUser?.id || '';
        const { data: bankGuardReady, error: bankGuardError } = await supabase.rpc('question_import_bank_guard_ready');
        if (bankGuardError || bankGuardReady !== true) {
          return res.status(503).json({
            error:
              'Question publication is unavailable until the bank security database change is applied. No questions were saved.',
          });
        }
        if (!actorId)
          return res.status(403).json({ error: 'Question publication requires a signed-in administrator.' });
        const { data: result, error: commitError } = await supabase.rpc('commit_question_import', {
          p_import_id: item.id,
          p_actor: actorId,
        });
        if (commitError) {
          // Every refusal below leaves nothing behind: the guarded publisher is a
          // single transaction and the database rolls the batch back.
          //
          // Only the provenance guard's own SQLSTATE + DETAIL marker is classified
          // as a provenance refusal. A bare 42501 (permission denial, the bank
          // move guard, an unclassified bank) keeps the handling below.
          if (isProvenanceGuardRefusal(commitError)) {
            // Nothing was published: the guarded publisher is one transaction and
            // the guard aborts it. The attempt is recorded as a failed copy rather
            // than a policy error. Ids only - never the imported text, a
            // fingerprint, the restricted bank's title or the raw database error.
            log.warn('question_import.publication_refused', {
              request_id: res.locals?.requestId,
              import_id: item.id,
              exam_id: item.exam_id,
              reason: 'provenance_guard',
            });
            await recordAudit(supabase, {
              actorId,
              action: 'question_import_provenance_refused',
              resourceType: 'cbt_bank',
              resourceId: item.exam_id,
              result: 'failure',
              metadata: { import_id: item.id, reason: 'restricted_question_text' },
            });
            return res.status(403).json(questionImportProvenanceRefusal());
          }
          // Refusals the database raised deliberately, with their own audit code.
          if (/not been classified|permission denied/i.test(commitError.message || '')) {
            await recordAudit(supabase, {
              actorId,
              action: 'question_import_commit_refused',
              resourceType: 'cbt_bank',
              resourceId: item.exam_id,
              result: 'failure',
              metadata: {
                import_id: item.id,
                reason: /not been classified/i.test(commitError.message || '') ? 'unclassified_bank' : 'not_authorized',
              },
            });
            return res.status(403).json({ error: commitError.message });
          }
          if (isProvenanceGuardUnavailable(commitError)) {
            // The reviewed provenance change is not applied (or is not exposed).
            // Fail closed without pretending a refusal occurred: the caller gets
            // the generic publication failure and nothing was saved.
            log.error('question_import.publication_failed', {
              request_id: res.locals?.requestId,
              reason: 'provenance_guard_unavailable',
            });
            return res.status(503).json({
              error:
                'Question publication is unavailable until the question provenance database change is applied. No questions were saved.',
            });
          }
          throw commitError;
        }
        await recordAudit(supabase, {
          actorId,
          action: 'commit_question_import',
          resourceType: 'question_import',
          resourceId: item.id,
          metadata: { result, exam_id: item.exam_id, subject: item.subject },
        });
        res.json({ result });
      } catch (error) {
        const message =
          error &&
          typeof error === 'object' &&
          'message' in error &&
          typeof error.message === 'string' &&
          /not ready|not being processed|not found|invalid or incomplete/i.test(error.message)
            ? error.message
            : 'Unable to save the approved questions.';
        log.error('question_import.commit_failed', { request_id: res.locals?.requestId, ...errorFacts(error) });
        res.status(409).json({ error: message });
      }
    },
  );

  // A paper is sometimes filed under the wrong subject or year. Correcting the
  // association is allowed until the first question is saved; after that the
  // provenance of shared bank rows must not change under them.
  app.patch(
    '/api/admin/question-imports/:importId',
    deps.rateLimitFor(deps.adminImportRateLimit),
    guard,
    async (req, res) => {
      try {
        const supabase = assertSupabase(deps);
        const { data: current, error } = await supabase
          .from('question_imports')
          .select('id,exam_id,subject,paper_year,source_name,source_url,source_verified,imported_count')
          .eq('id', req.params.importId)
          .maybeSingle();
        if (error) throw error;
        if (!current) return res.status(404).json({ error: 'Import not found.' });
        if (current.imported_count > 0) {
          return res.status(409).json({
            error: 'Questions from this file are already in the bank, so its paper details can no longer change.',
          });
        }

        let examId = current.exam_id as string;
        let examBody: string | null = null;
        let institutionId: string | null = null;
        if (req.body?.examId !== undefined || examBody === 'POST-UTME') {
          if (req.body?.examId !== undefined) {
            examId = trimmed(req.body.examId, 64);
            if (!/^[0-9a-f-]{36}$/i.test(examId)) {
              return res.status(400).json({ error: 'Choose a valid examination bank.' });
            }
          }
          const { data: exam, error: examError } = await supabase
            .from('cbt_exams')
            .select('id,exam_body,is_active,institution_id')
            .eq('id', examId)
            .maybeSingle();
          if (examError) throw examError;
          if (!exam || !exam.is_active) return res.status(404).json({ error: 'That CBT bank is not available.' });
          examBody = normaliseExamBody(String(exam.exam_body || ''));
          if (!examBody)
            return res.status(400).json({ error: 'That bank does not belong to a supported examination body.' });
          institutionId = (exam as { institution_id?: string | null }).institution_id || null;
        }

        const rawSubject =
          req.body?.subject === undefined ? current.subject : trimmed(req.body.subject, MAX_SUBJECT_LENGTH);
        if (!rawSubject) return res.status(400).json({ error: 'Choose or enter the subject.' });

        const normalisedBody = normaliseExamBody(String(examBody || ''));
        if (!normalisedBody) {
          return res.status(400).json({ error: 'That bank does not belong to a supported examination body.' });
        }

        const resolvedPatchSubject = await resolveImportSubject(supabase, normalisedBody, institutionId, rawSubject);
        if (!resolvedPatchSubject.ok) return res.status(400).json({ error: resolvedPatchSubject.error });
        const subject = resolvedPatchSubject.canonicalName;

        let paperYear: number | null = current.paper_year;
        if (req.body?.paperYear !== undefined) {
          const raw = req.body.paperYear;
          paperYear = raw === '' || raw === null ? null : Number(raw);
          if (paperYear !== null && (!Number.isInteger(paperYear) || paperYear < 1954 || paperYear > 2100)) {
            return res.status(400).json({ error: 'Enter a valid paper year.' });
          }
        }

        const sourceName =
          req.body?.sourceName === undefined ? current.source_name : trimmed(req.body.sourceName, 240) || null;
        let sourceUrl: string | null = current.source_url;
        if (req.body?.sourceUrl !== undefined) {
          const raw = trimmed(req.body.sourceUrl, 500);
          if (!raw) {
            sourceUrl = null;
          } else {
            try {
              if (new URL(raw).protocol !== 'https:') throw new Error();
              sourceUrl = raw;
            } catch {
              return res.status(400).json({ error: 'Source links must use HTTPS.' });
            }
          }
        }
        const sourceVerified =
          req.body?.sourceVerified === undefined ? Boolean(current.source_verified) : req.body.sourceVerified === true;
        if (sourceVerified && !sourceName) {
          return res
            .status(400)
            .json({ error: 'Enter the source or organisation before marking this paper verified.' });
        }

        const patch: Record<string, unknown> = {
          exam_id: examId,
          subject,
          paper_year: paperYear,
          source_name: sourceName,
          source_url: sourceUrl,
          source_verified: sourceVerified,
          updated_at: new Date().toISOString(),
        };
        if (examBody) patch.exam_body = examBody;

        const { data: updated, error: updateError } = await supabase
          .from('question_imports')
          .update(patch)
          .eq('id', current.id)
          .select(SELECT)
          .single();
        if (updateError) {
          const actorIdOnFailure = (req as unknown as { adminUser?: { id?: string } }).adminUser?.id || '';
          if (/differently classified banks/i.test(updateError.message || '')) {
            // A refused restricted-to-public (or public-to-restricted) move is a
            // security event, not a validation slip: record it before answering.
            await recordAudit(supabase, {
              actorId: actorIdOnFailure,
              action: 'question_import_bank_move_refused',
              resourceType: 'cbt_bank',
              resourceId: current.exam_id,
              result: 'failure',
              metadata: { import_id: current.id, requested_exam_id: examId },
            });
            return res.status(403).json({ error: updateError.message });
          }
          throw updateError;
        }

        const actorId = (req as unknown as { adminUser?: { id?: string } }).adminUser?.id || '';
        await recordAudit(supabase, {
          actorId,
          action: 'update_question_import',
          resourceType: 'question_import',
          resourceId: current.id,
          metadata: { exam_id: examId, subject, paper_year: paperYear, source_verified: sourceVerified },
        });

        res.json({ item: updated });
      } catch (error) {
        log.error('question_import.update_failed', { request_id: res.locals?.requestId, ...errorFacts(error) });
        res.status(503).json({ error: 'Unable to update this import.' });
      }
    },
  );

  app.get('/api/admin/question-imports/:importId/source-pages/:page/preview', guard, async (req, res) => {
    try {
      const supabase = assertSupabase(deps);
      const page = Number(req.params.page);
      if (!Number.isInteger(page) || page < 1) return res.status(400).json({ error: 'Choose a valid source page.' });
      const { data: item, error } = await supabase
        .from('question_imports')
        .select('id,storage_path,extraction_diagnostics')
        .eq('id', req.params.importId)
        .maybeSingle();
      if (error) throw error;
      if (!item) return res.status(404).json({ error: 'Import not found.' });
      const pageCount = Number(item.extraction_diagnostics?.pagesInspected || 0);
      if (!pageCount || page > pageCount)
        return res.status(400).json({ error: 'The requested page is outside the original document.' });
      const { data: file, error: downloadError } = await supabase.storage.from(BUCKET).download(item.storage_path);
      if (downloadError || !file) throw downloadError || new Error('Original file is unavailable.');
      const bytes = Buffer.from(await file.arrayBuffer());
      if (!isPdfBuffer(bytes))
        return res.status(415).json({ error: 'Page previews are available only for the retained PDF source.' });
      const png = await renderPdfPagePreview(bytes, page);
      res
        .status(200)
        .type('png')
        .set('Cache-Control', 'private, no-store')
        .set('X-Content-Type-Options', 'nosniff')
        .send(png);
    } catch (error) {
      log.error('question_import.source_page_preview_failed', {
        request_id: res.locals?.requestId,
        ...errorFacts(error),
      });
      res.status(503).json({ error: 'Unable to render this original source page.' });
    }
  });

  app.get('/api/admin/question-imports/:importId/source', guard, async (req, res) => {
    try {
      const supabase = assertSupabase(deps);
      const { data: item, error } = await supabase
        .from('question_imports')
        .select('id,storage_path,original_filename')
        .eq('id', req.params.importId)
        .maybeSingle();
      if (error) throw error;
      if (!item) return res.status(404).json({ error: 'Import not found.' });
      const { data: signed, error: signError } = await supabase.storage
        .from(BUCKET)
        .createSignedUrl(item.storage_path, 300);
      if (signError || !signed?.signedUrl) throw signError || new Error('No URL');
      res.json({ url: signed.signedUrl, filename: item.original_filename, expiresIn: 300 });
    } catch (error) {
      log.error('question_import.source_failed', { request_id: res.locals?.requestId, ...errorFacts(error) });
      res.status(503).json({ error: 'Unable to create a download link for the original file.' });
    }
  });

  app.delete('/api/admin/question-imports/:importId', guard, async (req, res) => {
    try {
      const supabase = assertSupabase(deps);
      const { data: item, error } = await supabase
        .from('question_imports')
        .select('id,storage_path,imported_count,status')
        .eq('id', req.params.importId)
        .maybeSingle();
      if (error) throw error;
      if (!item) return res.status(404).json({ error: 'Import not found.' });
      if (item.imported_count > 0) {
        return res.status(409).json({
          error:
            'This import has already added shared questions, so it is kept as their provenance. The source file remains private to staff.',
        });
      }
      const { error: deleteError } = await supabase.from('question_imports').delete().eq('id', item.id);
      if (deleteError) throw deleteError;
      // The row is gone, so a failed object delete only leaves an orphaned
      // private object; it must not turn a successful delete into an error.
      await supabase.storage
        .from(BUCKET)
        .remove([item.storage_path])
        .catch(() => undefined);
      const actorId = (req as unknown as { adminUser?: { id?: string } }).adminUser?.id || '';
      await recordAudit(supabase, {
        actorId,
        action: 'delete_question_import',
        resourceType: 'question_import',
        resourceId: item.id,
      });
      res.status(204).end();
    } catch (error) {
      log.error('question_import.delete_failed', { request_id: res.locals?.requestId, ...errorFacts(error) });
      res.status(503).json({ error: 'Unable to delete this import.' });
    }
  });
}

export const QUESTION_IMPORT_LIMITS = { maxBytes: MAX_BYTES, bucket: BUCKET };
