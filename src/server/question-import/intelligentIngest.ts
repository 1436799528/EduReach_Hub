import { resolveSubject, type ExamBody } from '../../lib/subjectCatalogue';

export type DocumentType = 'question_paper' | 'answer_key' | 'marking_scheme' | 'question_bank';
export type QuestionType = 'mcq' | 'numerical' | 'short_answer' | 'theory' | 'comprehension';
export type AnswerProvenance = 'OFFICIAL_KEY' | 'AI_GENERATED' | 'HUMAN_VERIFIED' | 'UNVERIFIED';
export type AnswerVerificationStatus = 'verified' | 'needs_review' | 'conflicting' | 'unanswered' | 'unsupported_type';

export interface DetectedDocumentMetadata {
  examBody: ExamBody | null;
  subject: string | null;
  subjectConfidence: 'high' | 'ambiguous' | 'none';
  year: number | null;
  session: string | null;
  paperNumber: string | null;
  documentType: DocumentType;
  questionMode: 'objective' | 'theory' | 'mixed';
  multiSubjectDetected: boolean;
  detectedSubjects: string[];
}

export interface SegmentedQuestion {
  questionNumber: string;
  parentQuestionNumber: string | null;
  questionText: string;
  paperInstruction: string | null;
  sectionHeading: string | null;
  sectionInstruction: string | null;
  questionInstruction: string | null;
  sharedPassage: string | null;
  options: Record<string, string>;
  correctOption: string | null;
  explanation: string | null;
  questionType: QuestionType;
  marks: number | null;
  answerProvenance: AnswerProvenance;
  answerVerificationStatus: AnswerVerificationStatus;
  verificationNotes: string | null;
  sourcePage: number | null;
}

export function detectDocumentMetadata(text: string, filename = ''): DetectedDocumentMetadata {
  const sample = `${filename}\n${text.slice(0, 6000)}`;
  const upper = sample.toUpperCase();

  let examBody: ExamBody | null = null;
  if (/\bPOST[\s-]?UTME\b/.test(upper)) examBody = 'POST-UTME';
  else if (/\bJAMB\b|\bUTME\b/.test(upper)) examBody = 'JAMB';
  else if (/\bWAEC\b|\bWASSCE\b/.test(upper)) examBody = 'WAEC';
  else if (/\bNECO\b/.test(upper)) examBody = 'NECO';

  const yearMatch = /\b(19[5-9]\d|20[0-3]\d)\b/.exec(sample);
  const year = yearMatch ? Number(yearMatch[1]) : null;

  const sessionMatch = /\b(MAY\/JUNE|NOV\/DEC|JUNE\/JULY|UTME|GCE)\b/i.exec(sample);
  const session = sessionMatch ? sessionMatch[1] : null;

  const paperMatch = /\bPAPER\s*([1-3I]+)\b/i.exec(sample);
  const paperNumber = paperMatch ? `Paper ${paperMatch[1].toUpperCase()}` : null;

  let documentType: DocumentType = 'question_paper';
  if (/\bMARKING\s+SCHEME\b/i.test(sample)) documentType = 'marking_scheme';
  else if (/\bANSWER\s+KEY\b/i.test(sample)) documentType = 'answer_key';
  else if (/\bQUESTION\s+BANK\b/i.test(sample)) documentType = 'question_bank';

  const hasMcq = /(?:^|\n)\s*[A-E][.)]\s+/m.test(text);
  const hasTheory = /\b(?:THEORY|ESSAY|PART\s+II|SECTION\s+B)\b/i.test(text) || /\[\s*\d+\s*marks?\s*\]/i.test(text);
  const questionMode = hasMcq && hasTheory ? 'mixed' : hasTheory ? 'theory' : 'objective';

  const detectedSubjects: string[] = [];
  if (examBody && examBody !== 'POST-UTME') {
    const lines = sample.split(/\r?\n/).slice(0, 40);
    for (const line of lines) {
      const cleaned = line.trim();
      if (cleaned.length < 3 || cleaned.length > 60) continue;
      const res = resolveSubject(examBody, cleaned);
      if (res.status === 'canonical' || res.status === 'alias') {
        if (!detectedSubjects.includes(res.subject.canonicalName)) {
          detectedSubjects.push(res.subject.canonicalName);
        }
      }
    }
  }

  return {
    examBody,
    subject: detectedSubjects.length === 1 ? detectedSubjects[0] : null,
    subjectConfidence: detectedSubjects.length === 1 ? 'high' : detectedSubjects.length > 1 ? 'ambiguous' : 'none',
    year,
    session,
    paperNumber,
    documentType,
    questionMode,
    multiSubjectDetected: detectedSubjects.length > 1,
    detectedSubjects,
  };
}

/**
 * Segments raw paper text while preserving paper-level instructions,
 * section headings/instructions, shared comprehension passages,
 * question-level instructions, and theory vs MCQ types.
 */
export function segmentQuestionsWithContext(text: string): SegmentedQuestion[] {
  const lines = text.split(/\r?\n/);
  let paperInstruction: string | null = null;
  let sectionHeading: string | null = null;
  let sectionInstruction: string | null = null;
  let sharedPassage: string | null = null;
  let inPassage = false;

  const items: SegmentedQuestion[] = [];
  let current: SegmentedQuestion | null = null;

  const flush = () => {
    if (!current) return;
    current.questionText = current.questionText.trim();
    if (current.questionText) items.push(current);
    current = null;
  };

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) {
      if (inPassage && sharedPassage) inPassage = false;
      continue;
    }

    if (/^SECTION\s+[A-Z0-9]+/i.test(line) || /^PART\s+[I|V|X|A-Z0-9]+/i.test(line)) {
      flush();
      sectionHeading = line;
      sectionInstruction = null;
      continue;
    }

    if (/^(?:INSTRUCTIONS?|READ\s+CAREFULLY|ANSWER\s+ALL|USE\s+THE\s+PASSAGE)/i.test(line)) {
      if (!sectionHeading && !current) {
        paperInstruction = paperInstruction ? `${paperInstruction} ${line}` : line;
      } else if (!current) {
        sectionInstruction = sectionInstruction ? `${sectionInstruction} ${line}` : line;
      } else {
        current.questionInstruction = current.questionInstruction ? `${current.questionInstruction} ${line}` : line;
      }
      continue;
    }

    if (/^PASSAGE\b/i.test(line)) {
      flush();
      sharedPassage = line;
      inPassage = true;
      continue;
    }

    if (inPassage) {
      if (/^(\d{1,3})\s*[.)]\s+(.+)$/.test(line) || /^SECTION\s+[A-Z0-9]+/i.test(line)) {
        inPassage = false;
      } else {
        sharedPassage = `${sharedPassage}\n${line}`;
        continue;
      }
    }

    const qMatch = /^(\d{1,3})\s*[.)]\s+(.+)$/.exec(line);
    if (qMatch) {
      flush();
      const qNum = qMatch[1];
      const qText = qMatch[2];
      const marksMatch = /\[\s*(\d+)\s*marks?\s*\]/i.exec(qText);
      const isTheory = Boolean(marksMatch) || /\b(?:explain|derive|state|describe|calculate|prove)\b/i.test(qText);
      current = {
        questionNumber: qNum,
        parentQuestionNumber: null,
        questionText: qText,
        paperInstruction,
        sectionHeading,
        sectionInstruction,
        questionInstruction: null,
        sharedPassage,
        options: {},
        correctOption: null,
        explanation: null,
        questionType: isTheory ? 'theory' : 'mcq',
        marks: marksMatch ? Number(marksMatch[1]) : null,
        answerProvenance: 'UNVERIFIED',
        answerVerificationStatus: 'unanswered',
        verificationNotes: 'No answer key supplied yet.',
        sourcePage: 1,
      };
      continue;
    }

    const optMatch = /^([A-E])\s*[.)]\s+(.+)$/.exec(line);
    if (optMatch && current) {
      current.options[optMatch[1]] = optMatch[2].trim();
      current.questionType = 'mcq';
      continue;
    }

    const ansMatch = /^(?:ANS(?:WER)?|KEY)\s*[:-]\s*([A-E])\b(.*)$/i.exec(line);
    if (ansMatch && current) {
      current.correctOption = ansMatch[1].toUpperCase();
      current.explanation = ansMatch[2]?.trim() || current.explanation;
      current.answerProvenance = 'OFFICIAL_KEY';
      current.answerVerificationStatus = 'verified';
      current.verificationNotes = null;
      continue;
    }

    if (current) {
      current.questionText += ` ${line}`;
    }
  }

  flush();
  return items;
}

/**
 * Reconciles an extracted question against an official answer key map.
 * Never invents an answer; flags conflicts and unanswered items for admin review.
 */
export function verifyAnswerAgainstKey(
  item: SegmentedQuestion,
  officialKeyMap: Map<string, { answer: string; explanation?: string }>,
): SegmentedQuestion {
  const keyEntry = officialKeyMap.get(item.questionNumber);
  if (keyEntry) {
    const keyAns = keyEntry.answer.trim().toUpperCase();
    if (item.correctOption && item.correctOption !== keyAns) {
      return {
        ...item,
        answerProvenance: 'OFFICIAL_KEY',
        answerVerificationStatus: 'conflicting',
        verificationNotes: `Conflict: extracted "${item.correctOption}" vs official key "${keyAns}".`,
      };
    }
    return {
      ...item,
      correctOption: keyAns,
      explanation: keyEntry.explanation || item.explanation,
      answerProvenance: 'OFFICIAL_KEY',
      answerVerificationStatus: 'verified',
      verificationNotes: null,
    };
  }

  if (item.questionType === 'theory') {
    return {
      ...item,
      answerVerificationStatus: 'unsupported_type',
      verificationNotes: 'Theory/essay question preserved in Past Question Bank; awaiting simulator compatibility.',
    };
  }

  if (!item.correctOption) {
    return {
      ...item,
      answerProvenance: 'UNVERIFIED',
      answerVerificationStatus: 'unanswered',
      verificationNotes: 'Missing answer; requires official key, AI verification, or admin review before publication.',
    };
  }

  return item;
}

export interface AiProviderConfig {
  provider: 'deepseek' | 'openai';
  apiKey: string | null;
  model: string;
  baseUrl: string;
  maxOutputTokens: number;
  timeoutMs: number;
}

export function resolveAiProviderConfig(): AiProviderConfig {
  const providerRaw = (process.env.AI_PROVIDER || 'deepseek').trim().toLowerCase();
  const provider: 'deepseek' | 'openai' = providerRaw === 'openai' ? 'openai' : 'deepseek';
  if (provider === 'deepseek') {
    return {
      provider: 'deepseek',
      apiKey: process.env.DEEPSEEK_API_KEY?.trim() || null,
      model: process.env.DEEPSEEK_MODEL?.trim() || 'deepseek-flash',
      baseUrl: (process.env.DEEPSEEK_BASE_URL?.trim() || 'https://api.deepseek.com').replace(/\/+$/, ''),
      maxOutputTokens: Math.max(64, Number(process.env.AI_MAX_OUTPUT_TOKENS || 512)),
      timeoutMs: Math.max(1000, Number(process.env.AI_REQUEST_TIMEOUT_MS || 15000)),
    };
  }
  return {
    provider: 'openai',
    apiKey: process.env.OPENAI_API_KEY?.trim() || null,
    model: process.env.OPENAI_MODEL?.trim() || 'gpt-4o-mini',
    baseUrl: 'https://api.openai.com/v1',
    maxOutputTokens: Math.max(64, Number(process.env.AI_MAX_OUTPUT_TOKENS || 512)),
    timeoutMs: Math.max(1000, Number(process.env.AI_REQUEST_TIMEOUT_MS || 15000)),
  };
}

/**
 * Server-side AI answer proposal generator (never exposed to browser).
 * Uses DeepSeek (default) or OpenAI-compatible chat completions endpoint.
 * AI-generated answers are ALWAYS marked AI_GENERATED + needs_review and never HUMAN_VERIFIED.
 */
export async function generateAiAnswerProposal(
  item: SegmentedQuestion,
  examBody: string,
  subject: string,
  fetchImpl: typeof fetch = fetch,
): Promise<SegmentedQuestion> {
  if (item.questionType === 'theory') {
    return item;
  }
  const cfg = resolveAiProviderConfig();
  if (!cfg.apiKey) {
    return item;
  }

  const maxAttempts = 3;
  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), cfg.timeoutMs);
    try {
      const response = await fetchImpl(`${cfg.baseUrl}/chat/completions`, {
        method: 'POST',
        signal: controller.signal,
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${cfg.apiKey}`,
        },
        body: JSON.stringify({
          model: cfg.model,
          temperature: 0.1,
          max_tokens: cfg.maxOutputTokens,
          response_format: { type: 'json_object' },
          messages: [
            {
              role: 'system',
              content:
                'You are an academic exam verifier. Return JSON: {"correctOption":"A|B|C|D|E|null","explanation":"step-by-step worked solution with units/rounding"}. Never invent missing data.',
            },
            {
              role: 'user',
              content: `Exam: ${examBody}\nSubject: ${subject}\nInstruction: ${item.questionInstruction || item.sectionInstruction || item.paperInstruction || 'None'}\nQuestion: ${item.questionText}\nOptions: ${JSON.stringify(item.options)}`,
            },
          ],
        }),
      });
      clearTimeout(timer);

      if (response.status === 401 || response.status === 402 || response.status === 403) {
        return {
          ...item,
          verificationNotes: `AI provider (${cfg.provider}) authentication/billing error (${response.status}); skipped.`,
        };
      }
      if ((response.status === 429 || response.status >= 500) && attempt < maxAttempts) {
        await new Promise((r) => setTimeout(r, 150 * Math.pow(2, attempt - 1)));
        continue;
      }
      if (!response.ok) return item;

      const data = (await response.json()) as {
        choices?: Array<{ message?: { content?: string } }>;
      };
      const raw = data.choices?.[0]?.message?.content;
      if (!raw) return item;
      const parsed = JSON.parse(raw) as { correctOption?: string | null; explanation?: string };
      return {
        ...item,
        correctOption: parsed.correctOption ? parsed.correctOption.toUpperCase() : item.correctOption,
        explanation: parsed.explanation || item.explanation,
        answerProvenance: 'AI_GENERATED',
        answerVerificationStatus: 'needs_review',
        verificationNotes: `AI-proposed (${cfg.provider}/${cfg.model}); requires administrator verification before simulator publication.`,
      };
    } catch {
      clearTimeout(timer);
      if (attempt < maxAttempts) {
        await new Promise((r) => setTimeout(r, 150 * Math.pow(2, attempt - 1)));
        continue;
      }
      return item;
    }
  }
  return item;
}

export interface AiBatchSummary {
  total: number;
  processed: number;
  officialKeyCount: number;
  aiGeneratedCount: number;
  pendingCount: number;
  failedCount: number;
  items: SegmentedQuestion[];
}

/**
 * Processes all eligible unanswered questions in configurable batches
 * (AI_MAX_ITEMS_PER_IMPORT per batch) so papers with 30+ questions are never
 * permanently capped at 25. Skips items that already have an answer.
 */
export async function processAiBatch(
  items: SegmentedQuestion[],
  examBody: string,
  subject: string,
  batchSize = Math.max(1, Number(process.env.AI_MAX_ITEMS_PER_IMPORT || 25)),
  generator: (
    item: SegmentedQuestion,
    examBody: string,
    subject: string,
  ) => Promise<SegmentedQuestion> = generateAiAnswerProposal,
): Promise<AiBatchSummary> {
  const result: SegmentedQuestion[] = [...items];
  let aiGeneratedCount = 0;
  let failedCount = 0;

  const eligibleIndices = result
    .map((item, idx) => ({ item, idx }))
    .filter(
      ({ item }) => !item.correctOption && item.answerProvenance === 'UNVERIFIED' && item.questionType !== 'theory',
    )
    .map(({ idx }) => idx);

  for (let offset = 0; offset < eligibleIndices.length; offset += batchSize) {
    const slice = eligibleIndices.slice(offset, offset + batchSize);
    for (const idx of slice) {
      try {
        const updated = await generator(result[idx], examBody, subject);
        result[idx] = updated;
        if (updated.answerProvenance === 'AI_GENERATED') {
          aiGeneratedCount += 1;
        }
      } catch {
        failedCount += 1;
      }
    }
  }

  const officialKeyCount = result.filter((i) => i.answerProvenance === 'OFFICIAL_KEY').length;
  const pendingCount = result.filter((i) => !i.correctOption && i.questionType !== 'theory').length;

  return {
    total: result.length,
    processed: officialKeyCount + aiGeneratedCount,
    officialKeyCount,
    aiGeneratedCount,
    pendingCount,
    failedCount,
    items: result,
  };
}
