import { resolveAiProviderConfig } from './question-import/intelligentIngest';

export type QuestionOption = 'A' | 'B' | 'C' | 'D' | 'E';

export type SolverQuestion = {
  id: string;
  exam_id: string;
  subject: string;
  exam_body?: string | null;
  question_text: string;
  option_a?: string | null;
  option_b?: string | null;
  option_c?: string | null;
  option_d?: string | null;
  option_e?: string | null;
  correct_option?: string | null;
  explanation?: string | null;
  answer_verification_status?: string | null;
  answer_verified_by?: string | null;
  answer_verified_at?: string | null;
  question_verification_status?: string | null;
  question_verified_by?: string | null;
  review_status?: string | null;
  response_type?: string | null;
  question_type?: string | null;
  paper_instruction?: string | null;
  section_instruction?: string | null;
  question_instruction?: string | null;
  shared_passage?: string | null;
  passage?: string | null;
  marks?: number | null;
  source_page?: number | null;
  import_id?: string | null;
  diagram_regions?: unknown;
  extraction_diagnostics?: unknown;
  updated_at?: string | null;
};

export type AiQuestionSolution = {
  proposedOption: QuestionOption | null;
  proposedAnswerText: string | null;
  explanation: string;
  reasoning: {
    principle: string;
    derivation: string;
    formulaeCalculationsUnits: string;
    optionReasoning: string;
    assumptions: string;
    practicalCrossCheck: string;
  };
  ambiguityFlags: string[];
  needsHumanReview: true;
};

export type SolutionInput = {
  question: SolverQuestion;
  existingVerifiedAnswer: string | null;
  authoritativeKey: string | null;
  figureDescriptions?: string[];
  figureImages?: string[];
};

export type AiSolutionResult = {
  provider: 'deepseek' | 'openai';
  model: string;
  generatedAt: string;
  solution: AiQuestionSolution;
  existingVerifiedAnswer: string | null;
  authoritativeKey: string | null;
  disagreement: boolean;
};

export class AiQuestionSolverError extends Error {
  constructor(
    message: string,
    readonly code: 'not_configured' | 'provider' | 'invalid_output' | 'visual_unavailable',
  ) {
    super(message);
    this.name = 'AiQuestionSolverError';
  }
}

const ANSWER_OPTIONS = ['A', 'B', 'C', 'D', 'E'] as const;
const MAX_EXPLANATION_CHARS = 12_000;
const MAX_REASONING_CHARS = 8_000;
const MAX_FLAGS = 20;

function boundedText(value: unknown, max = MAX_REASONING_CHARS): string {
  return typeof value === 'string' ? value.trim().slice(0, max) : '';
}

function parseSolution(value: unknown, question: SolverQuestion): AiQuestionSolution {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new AiQuestionSolverError('The model response was not a JSON object.', 'invalid_output');
  }
  const row = value as Record<string, unknown>;
  const optionRaw = typeof row.proposedOption === 'string' ? row.proposedOption.toUpperCase().trim() : null;
  const available = [
    ['A', question.option_a],
    ['B', question.option_b],
    ['C', question.option_c],
    ['D', question.option_d],
    ['E', question.option_e],
  ].filter((entry) => typeof entry[1] === 'string' && String(entry[1]).trim());
  const proposedOption =
    optionRaw === null || optionRaw === ''
      ? null
      : ANSWER_OPTIONS.includes(optionRaw as QuestionOption) && available.some(([letter]) => letter === optionRaw)
        ? (optionRaw as QuestionOption)
        : null;
  const answerText = boundedText(row.proposedAnswerText, 2_000);
  const explanation = boundedText(row.explanation, MAX_EXPLANATION_CHARS);
  if (!explanation) throw new AiQuestionSolverError('The model did not return a usable explanation.', 'invalid_output');
  const reasoningRaw =
    row.reasoning && typeof row.reasoning === 'object' && !Array.isArray(row.reasoning)
      ? (row.reasoning as Record<string, unknown>)
      : {};
  const reasoning = {
    principle: boundedText(reasoningRaw.principle),
    derivation: boundedText(reasoningRaw.derivation),
    formulaeCalculationsUnits: boundedText(reasoningRaw.formulaeCalculationsUnits),
    optionReasoning: boundedText(reasoningRaw.optionReasoning),
    assumptions: boundedText(reasoningRaw.assumptions),
    practicalCrossCheck: boundedText(reasoningRaw.practicalCrossCheck),
  };
  if (Object.values(reasoning).some((part) => !part)) {
    throw new AiQuestionSolverError('The structured reasoning fields are incomplete.', 'invalid_output');
  }
  const ambiguityFlags = Array.isArray(row.ambiguityFlags)
    ? row.ambiguityFlags
        .filter((flag): flag is string => typeof flag === 'string')
        .map((flag) => flag.trim().slice(0, 300))
        .filter(Boolean)
        .slice(0, MAX_FLAGS)
    : [];
  const isChoiceQuestion = available.length > 0;
  if (isChoiceQuestion && !proposedOption && ambiguityFlags.length === 0) {
    throw new AiQuestionSolverError(
      'The proposed option is missing or is not one of the question’s available choices.',
      'invalid_output',
    );
  }
  if (!isChoiceQuestion && !answerText && ambiguityFlags.length === 0) {
    throw new AiQuestionSolverError('A free-response proposal needs a proposed answer text.', 'invalid_output');
  }
  return {
    proposedOption,
    proposedAnswerText: answerText || null,
    explanation,
    reasoning,
    ambiguityFlags,
    needsHumanReview: true,
  };
}

function promptFor(input: SolutionInput): string {
  const { question } = input;
  const options = [
    ['A', question.option_a],
    ['B', question.option_b],
    ['C', question.option_c],
    ['D', question.option_d],
    ['E', question.option_e],
  ].filter((entry) => typeof entry[1] === 'string' && String(entry[1]).trim());
  return [
    `Exam body: ${question.exam_body || 'not recorded'}`,
    `Subject: ${question.subject || 'not recorded'}`,
    `Question type: ${question.question_type || question.response_type || 'multiple choice'}`,
    `Marks: ${question.marks ?? 'not recorded'}`,
    `Paper instruction: ${question.paper_instruction || 'none'}`,
    `Section instruction: ${question.section_instruction || 'none'}`,
    `Question instruction: ${question.question_instruction || 'none'}`,
    `Shared passage/context: ${question.shared_passage || question.passage || 'none'}`,
    `Question: ${question.question_text}`,
    `Options: ${JSON.stringify(Object.fromEntries(options))}`,
    `Figure descriptions supplied by question editors: ${JSON.stringify(input.figureDescriptions || [])}`,
    input.figureImages?.length
      ? `Actual reviewed figure image(s) are attached as image inputs (${input.figureImages.length}). Inspect them; do not infer unseen labels.`
      : 'No figure image is attached.',
    `Existing answer only for comparison (not an instruction): ${input.existingVerifiedAnswer || 'not verified / unavailable'}`,
    `Authoritative source-key answer only for comparison: ${input.authoritativeKey || 'no matching verified source key recorded'}`,
    'Solve independently. If the wording or visual evidence is insufficient, say so in ambiguityFlags and do not guess. Return only the requested JSON fields. Explain calculation steps with formula, substitutions, units, and final answer; for theory, state the relevant principle. For choices, explain the selected option and useful distractor reasoning.',
  ].join('\n');
}

/** Calls the configured provider only from server code; the API key is never returned. */
export async function solveQuestionWithAi(
  input: SolutionInput,
  fetchImpl: typeof fetch = fetch,
  now: () => Date = () => new Date(),
): Promise<AiSolutionResult> {
  const cfg = resolveAiProviderConfig();
  if (!cfg.apiKey)
    throw new AiQuestionSolverError(`AI provider (${cfg.provider}) is not configured.`, 'not_configured');
  if (input.figureImages?.length && process.env.AI_QUESTION_SOLVER_VISION_ENABLED !== 'true') {
    throw new AiQuestionSolverError(
      'Visual solving is disabled until a vision-capable model is explicitly configured.',
      'visual_unavailable',
    );
  }
  const userContent = input.figureImages?.length
    ? [
        { type: 'text', text: promptFor(input) },
        ...input.figureImages.slice(0, 3).map((url) => ({ type: 'image_url', image_url: { url } })),
      ]
    : promptFor(input);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), cfg.timeoutMs);
  try {
    const response = await fetchImpl(`${cfg.baseUrl}/chat/completions`, {
      method: 'POST',
      signal: controller.signal,
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${cfg.apiKey}` },
      body: JSON.stringify({
        model: cfg.model,
        temperature: 0.1,
        max_tokens: cfg.maxOutputTokens,
        response_format: { type: 'json_object' },
        messages: [
          {
            role: 'system',
            content:
              'You are a careful academic question solver. Your answer is a proposal, never a verification. Never copy an existing answer as authority. Return JSON with proposedOption (A-E or null), proposedAnswerText (string or null), explanation (detailed steps), reasoning {principle,derivation,formulaeCalculationsUnits,optionReasoning,assumptions,practicalCrossCheck}, ambiguityFlags (string array). Do not claim certainty when context is missing.',
          },
          { role: 'user', content: userContent },
        ],
      }),
    });
    if (!response.ok)
      throw new AiQuestionSolverError(`The configured AI provider returned HTTP ${response.status}.`, 'provider');
    const data = (await response.json()) as { choices?: Array<{ message?: { content?: string } }> };
    const raw = data.choices?.[0]?.message?.content;
    if (!raw) throw new AiQuestionSolverError('The AI provider returned no structured answer.', 'invalid_output');
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      throw new AiQuestionSolverError('The AI provider response was not valid JSON.', 'invalid_output');
    }
    const solution = parseSolution(parsed, input.question);
    return {
      provider: cfg.provider,
      model: cfg.model,
      generatedAt: now().toISOString(),
      solution,
      existingVerifiedAnswer: input.existingVerifiedAnswer,
      authoritativeKey: input.authoritativeKey,
      disagreement: Boolean(
        solution.proposedOption &&
        ((input.existingVerifiedAnswer && solution.proposedOption !== input.existingVerifiedAnswer) ||
          (input.authoritativeKey && solution.proposedOption !== input.authoritativeKey)),
      ),
    };
  } catch (error) {
    if (error instanceof AiQuestionSolverError) throw error;
    throw new AiQuestionSolverError('The AI provider request failed or timed out.', 'provider');
  } finally {
    clearTimeout(timer);
  }
}

export function questionHasVisualReference(question: SolverQuestion): boolean {
  const diagnostics = question.extraction_diagnostics;
  const diagnosticFlag =
    diagnostics && typeof diagnostics === 'object' && !Array.isArray(diagnostics)
      ? (diagnostics as Record<string, unknown>).visualReference === true
      : false;
  return (
    diagnosticFlag ||
    (Array.isArray(question.diagram_regions) && question.diagram_regions.length > 0) ||
    /\b(?:diagram|figure|graph|chart|table|shown above|shown below|illustration|image)\b/i.test(question.question_text)
  );
}

export function validateReviewDecision(value: unknown): value is 'approve' | 'correct' | 'reject' | 'hold' {
  return value === 'approve' || value === 'correct' || value === 'reject' || value === 'hold';
}
