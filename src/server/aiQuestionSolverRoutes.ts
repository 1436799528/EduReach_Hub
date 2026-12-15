import crypto from 'node:crypto';
import type { Express, Request, RequestHandler, Response } from 'express';
import type { SupabaseClient } from '@supabase/supabase-js';
import { recordAudit } from '../../lib/authorization';
import { errorFacts, log } from '../../lib/observability';
import { renderPdfRegionPreview } from './question-import/pdfOcr';
import {
  AiQuestionSolverError,
  questionHasVisualReference,
  solveQuestionWithAi,
  type SolverQuestion,
} from './aiQuestionSolver';

const QUESTION_FIELDS = [
  'id,exam_id,subject,question_text,option_a,option_b,option_c,option_d,correct_option,explanation,',
  'answer_verification_status,answer_verified_by,answer_verified_at,question_verification_status,question_verified_by,',
  'review_status,response_type,question_type,paper_instruction,section_instruction,question_instruction,shared_passage,',
  'passage,marks,source_page,import_id,diagram_regions,extraction_diagnostics,updated_at',
].join('');
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const MAX_IMAGE_BYTES = 4 * 1024 * 1024;

type Db = SupabaseClient;
type AdminRequest = { adminUser?: { id?: string } };
type QuestionSummary = {
  id: string;
  position: number;
  subject: string;
  question_text: string;
  correct_option: string | null;
  answer_verification_status: string | null;
};
type VerificationEvent = {
  id: string;
  question_id: string;
  event_type: string;
  actor_type: string;
  actor_id: string | null;
  evidence: Record<string, unknown>;
  client_event_id: string;
  created_at: string;
};
type Deps = {
  requireCapability: (...capabilities: ['cbt.manage']) => RequestHandler;
  rateLimitFor?: (rule: { name: string; limit: number; windowSeconds: number; durable?: boolean }) => RequestHandler;
  adminAiRateLimit?: { name: string; limit: number; windowSeconds: number; durable?: boolean };
  getSupabase: () => Db;
};

type FigureRegion = {
  x: number;
  y: number;
  width: number;
  height: number;
  altText?: string;
  caption?: string;
  coordinateSpace: 'normalized_page';
};

function regionOf(value: unknown): FigureRegion | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const item = value as Record<string, unknown>;
  const nested =
    item.region && typeof item.region === 'object' && !Array.isArray(item.region)
      ? (item.region as Record<string, unknown>)
      : item;
  const x = Number(nested.x);
  const y = Number(nested.y);
  const width = Number(nested.width);
  const height = Number(nested.height);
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
  return {
    x,
    y,
    width,
    height,
    coordinateSpace: 'normalized_page',
    altText: typeof item.altText === 'string' ? item.altText.trim().slice(0, 400) : undefined,
    caption: typeof item.caption === 'string' ? item.caption.trim().slice(0, 240) : undefined,
  };
}

async function loadFigureImages(
  supabase: Db,
  question: SolverQuestion,
): Promise<{ descriptions: string[]; images: string[] }> {
  const regions = Array.isArray(question.diagram_regions) ? question.diagram_regions.slice(0, 3) : [];
  const descriptions = regions
    .map((entry) => regionOf(entry))
    .filter((entry): entry is FigureRegion => Boolean(entry))
    .map((entry) => [entry.caption, entry.altText].filter(Boolean).join(': '))
    .filter(Boolean);
  if (!regions.length || !question.import_id || !question.source_page) return { descriptions, images: [] };
  const { data: imported, error } = await supabase
    .from('question_imports')
    .select('storage_path')
    .eq('id', question.import_id)
    .maybeSingle();
  if (error || !imported?.storage_path) return { descriptions, images: [] };
  const { data: blob, error: downloadError } = await supabase.storage
    .from('past-questions')
    .download(imported.storage_path);
  if (downloadError || !blob) return { descriptions, images: [] };
  const source = Buffer.from(await blob.arrayBuffer());
  const images: string[] = [];
  for (const value of regions) {
    const region = regionOf(value);
    if (!region) continue;
    const crop = await renderPdfRegionPreview(source, question.source_page, region);
    if (crop.byteLength > MAX_IMAGE_BYTES) continue;
    images.push(`data:image/png;base64,${crop.toString('base64')}`);
  }
  return { descriptions, images };
}

function statusFor(disagreement: boolean, flags: string[], option: string | null, answerText: string | null): string {
  if (disagreement) return 'disputed';
  if (flags.length || (!option && !answerText)) return 'unresolved';
  return 'ai_proposed';
}

function proposalEvidence(args: {
  result: Awaited<ReturnType<typeof solveQuestionWithAi>> | null;
  question: SolverQuestion;
  status: string;
  failure?: string;
  descriptions?: string[];
}): Record<string, unknown> {
  const solution = args.result?.solution;
  return {
    principle: solution?.reasoning.principle || 'Not established; the question was not solved.',
    derivation: solution?.reasoning.derivation || 'Not established.',
    formulae_calculations_units: solution?.reasoning.formulaeCalculationsUnits || 'Not established.',
    option_reasoning: solution?.reasoning.optionReasoning || 'Not established.',
    reasoning: solution?.reasoning || {
      principle: 'Not established.',
      derivation: 'Not established.',
      formulaeCalculationsUnits: 'Not established.',
      optionReasoning: 'Not established.',
      assumptions: 'Not established.',
      practicalCrossCheck: 'Not established.',
    },
    assumptions: solution?.reasoning.assumptions || 'Not established.',
    practical_cross_check: solution?.reasoning.practicalCrossCheck || 'Not established.',
    ambiguity: solution?.ambiguityFlags || (args.failure ? [args.failure] : []),
    proposed_option: solution?.proposedOption || null,
    proposed_answer_text: solution?.proposedAnswerText || null,
    explanation: solution?.explanation || '',
    model_provider: args.result?.provider || null,
    model_name: args.result?.model || null,
    generated_at: args.result?.generatedAt || new Date().toISOString(),
    existing_verified_answer: args.result?.existingVerifiedAnswer || null,
    authoritative_key: args.result?.authoritativeKey || null,
    disagreement: args.result?.disagreement || false,
    status: args.status,
    failure: args.failure || null,
    figure_descriptions: args.descriptions || [],
    question_updated_at: args.question.updated_at || null,
    needs_human_review: true,
  };
}

export function registerAiQuestionSolverRoutes(app: Express, deps: Deps): void {
  const manage = deps.requireCapability('cbt.manage');
  const rateLimit =
    deps.rateLimitFor && deps.adminAiRateLimit
      ? deps.rateLimitFor(deps.adminAiRateLimit)
      : (_req: unknown, _res: unknown, next: (error?: unknown) => void) => next();

  app.get('/api/admin/ai-question-solver/questions', manage, async (req: Request, res: Response) => {
    try {
      const examId = typeof req.query.examId === 'string' ? req.query.examId : '';
      const subject = typeof req.query.subject === 'string' ? req.query.subject.trim().slice(0, 120) : '';
      if (!UUID.test(examId) || !subject) return res.status(400).json({ error: 'Choose a question bank and subject.' });
      const { data, error } = await deps
        .getSupabase()
        .from('exam_questions')
        .select('id,position,subject,review_status,answer_verification_status')
        .eq('exam_id', examId)
        .eq('subject', subject)
        .order('position', { ascending: true })
        .limit(500);
      if (error) throw error;
      res.json({ items: data || [], limit: 500 });
    } catch (error) {
      log.error('ai_question_solver.question_list_failed', { ...errorFacts(error) });
      res.status(503).json({ error: 'Unable to load this subject’s question list.' });
    }
  });

  app.get('/api/admin/ai-question-solver/proposals', manage, async (req: Request, res: Response) => {
    try {
      const examId = typeof req.query.examId === 'string' ? req.query.examId : '';
      if (!UUID.test(examId)) return res.status(400).json({ error: 'Choose a valid question bank.' });
      const supabase = deps.getSupabase();
      const { data: questions, error: questionError } = await supabase
        .from('exam_questions')
        .select('id,position,subject,question_text,correct_option,answer_verification_status')
        .eq('exam_id', examId)
        .limit(500);
      if (questionError) throw questionError;
      const questionRows = (questions || []) as QuestionSummary[];
      const ids = questionRows.map((question) => question.id);
      if (!ids.length) return res.json({ items: [] });
      const { data: events, error } = await supabase
        .from('question_verification_events')
        .select('id,question_id,event_type,actor_type,actor_id,evidence,client_event_id,created_at')
        .in('question_id', ids)
        .order('created_at', { ascending: true })
        .order('id', { ascending: true })
        .limit(2000);
      if (error) throw error;
      const eventRows = (events || []) as VerificationEvent[];
      const byQuestion = new Map<string, VerificationEvent[]>();
      for (const event of eventRows)
        byQuestion.set(event.question_id, [...(byQuestion.get(event.question_id) || []), event]);
      const items = questionRows.flatMap((question) => {
        const history = byQuestion.get(question.id) || [];
        const proposals = history.filter(
          (event) => event.event_type === 'ai_solved' || event.event_type === 'ai_unresolved',
        );
        return proposals.map((proposal) => {
          const decisions = history.filter((event) => event.evidence?.proposal_event_id === proposal.id);
          const latest = decisions.at(-1) || null;
          return {
            proposal,
            question: {
              id: question.id,
              position: question.position,
              subject: question.subject,
              question_text: question.question_text,
              correct_option: question.correct_option,
              answer_verification_status: question.answer_verification_status,
            },
            status: latest
              ? latest.event_type === 'human_reviewed'
                ? latest.evidence?.decision
                : latest.event_type
              : proposal.evidence?.status || 'ai_proposed',
            latestDecision: latest,
          };
        });
      });
      res.json({ items });
    } catch (error) {
      log.error('ai_question_solver.proposals_failed', { ...errorFacts(error) });
      res.status(503).json({ error: 'Unable to load AI solution proposals.' });
    }
  });

  app.post(
    '/api/admin/ai-question-solver/questions/:questionId/solve',
    manage,
    rateLimit,
    async (req: Request, res: Response) => {
      const questionId = String(req.params.questionId || '');
      const examId = String(req.body?.examId || '');
      if (!UUID.test(questionId) || !UUID.test(examId))
        return res.status(400).json({ error: 'Choose a valid question.' });
      try {
        const supabase = deps.getSupabase();
        const { data: question, error } = await supabase
          .from('exam_questions')
          .select(QUESTION_FIELDS)
          .eq('id', questionId)
          .eq('exam_id', examId)
          .maybeSingle();
        if (error) throw error;
        if (!question) return res.status(404).json({ error: 'Question not found in this bank.' });
        const q = question as unknown as SolverQuestion;
        const hasVerifiedKey =
          q.answer_verification_status === 'verified' && Boolean(q.answer_verified_by && q.answer_verified_at);
        const existingVerifiedAnswer = hasVerifiedKey ? String(q.correct_option || '').trim() || null : null;
        let authoritativeKey: string | null = null;
        if (q.import_id) {
          const { data: importItems } = await supabase
            .from('question_import_items')
            .select('id,correct_option,answer_verification_status,answer_verified_by,answer_verified_at')
            .eq('question_id', q.id)
            .limit(1);
          const item = importItems?.[0];
          if (item?.answer_verification_status === 'verified' && item.answer_verified_by && item.answer_verified_at) {
            const { data: keyEvents } = await supabase
              .from('question_verification_events')
              .select('evidence,created_at')
              .eq('import_item_id', item.id)
              .eq('event_type', 'official_key_verified')
              .order('created_at', { ascending: false })
              .limit(1);
            const evidence = keyEvents?.[0]?.evidence;
            if (evidence?.answer_option === item.correct_option && evidence?.source_identity_confirmed === true)
              authoritativeKey = item.correct_option;
          }
        }
        const visual = questionHasVisualReference(q);
        let figures = { descriptions: [] as string[], images: [] as string[] };
        if (visual) {
          try {
            figures = await loadFigureImages(supabase, q);
          } catch {
            figures = { descriptions: [], images: [] };
          }
          if (!figures.images.length || process.env.AI_QUESTION_SOLVER_VISION_ENABLED !== 'true') {
            const failure = !figures.images.length
              ? 'Referenced visual is missing or its reviewed source figure could not be loaded.'
              : 'Reviewed figure is available, but vision solving is not explicitly enabled for the configured provider/model.';
            const evidence = proposalEvidence({ result: null, question: q, status: 'unresolved', failure });
            const { data: event, error: insertError } = await supabase
              .from('question_verification_events')
              .insert({
                question_id: q.id,
                event_type: 'ai_unresolved',
                actor_type: 'ai',
                actor_id: null,
                evidence,
                client_event_id: crypto.randomUUID(),
              })
              .select('id,question_id,event_type,evidence,created_at')
              .single();
            if (insertError) throw insertError;
            return res.status(201).json({ proposal: event, status: 'unresolved' });
          }
        }
        const result = await solveQuestionWithAi({
          question: q,
          existingVerifiedAnswer,
          authoritativeKey,
          figureDescriptions: figures.descriptions,
          figureImages: figures.images,
        });
        const status = statusFor(
          result.disagreement,
          result.solution.ambiguityFlags,
          result.solution.proposedOption,
          result.solution.proposedAnswerText,
        );
        const evidence = proposalEvidence({ result, question: q, status, descriptions: figures.descriptions });
        const { data: event, error: insertError } = await supabase
          .from('question_verification_events')
          .insert({
            question_id: q.id,
            event_type: 'ai_solved',
            actor_type: 'ai',
            actor_id: null,
            evidence,
            client_event_id: crypto.randomUUID(),
          })
          .select('id,question_id,event_type,evidence,created_at')
          .single();
        if (insertError) throw insertError;
        res.status(201).json({ proposal: event, status });
      } catch (error) {
        if (error instanceof AiQuestionSolverError) {
          const status = error.code === 'not_configured' ? 503 : error.code === 'invalid_output' ? 422 : 502;
          return res.status(status).json({ error: error.message, code: error.code });
        }
        log.error('ai_question_solver.solve_failed', { question_id: questionId, ...errorFacts(error) });
        res.status(503).json({ error: 'Unable to create an AI answer proposal. No answer was changed.' });
      }
    },
  );

  app.post(
    '/api/admin/ai-question-solver/proposals/:proposalId/review',
    manage,
    rateLimit,
    async (req: Request, res: Response) => {
      const proposalId = String(req.params.proposalId || '');
      const actorId = String((req as AdminRequest).adminUser?.id || '');
      const { decision, correctOption, explanation, summary } = req.body || {};
      if (!UUID.test(proposalId) || !actorId)
        return res.status(403).json({ error: 'An identified CBT manager is required.' });
      if (!['approve', 'correct', 'reject', 'hold'].includes(decision))
        return res.status(400).json({ error: 'Choose approve, correct, reject or hold.' });
      if (typeof summary !== 'string' || !summary.trim() || summary.trim().length > 1000)
        return res.status(400).json({ error: 'Write a review summary of at most 1000 characters.' });
      if (decision === 'correct' && !['A', 'B', 'C', 'D'].includes(String(correctOption || '').toUpperCase()))
        return res.status(400).json({ error: 'Choose a corrected answer option A–D.' });
      try {
        const { data, error } = await deps.getSupabase().rpc('admin_review_ai_question_solution', {
          p_proposal_id: proposalId,
          p_actor: actorId,
          p_decision: decision,
          p_correct_option: decision === 'correct' ? String(correctOption).toUpperCase() : null,
          p_explanation: typeof explanation === 'string' ? explanation.trim().slice(0, 12000) : null,
          p_review_summary: summary.trim(),
        });
        if (error) {
          const message = String(error.message || '');
          if (error.code === '42501')
            return res.status(403).json({ error: 'You do not have permission to review this answer.' });
          if (error.code === 'P0002') return res.status(404).json({ error: 'AI proposal not found.' });
          if (error.code === '23514' || error.code === '22023')
            return res.status(409).json({ error: message.slice(0, 220) });
          throw error;
        }
        if (!data?.duplicate) {
          await recordAudit(deps.getSupabase(), {
            actorId,
            action: 'ai_question_solution_reviewed',
            resourceType: 'exam_question',
            resourceId: data?.question_id || null,
            metadata: { decision, proposal_id: proposalId, event_id: data?.event_id || null },
          });
        }
        res.json({ result: data });
      } catch (error) {
        log.error('ai_question_solver.review_failed', { proposal_id: proposalId, ...errorFacts(error) });
        res.status(503).json({ error: 'Unable to record the solution review.' });
      }
    },
  );
}
