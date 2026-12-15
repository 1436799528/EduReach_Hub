import { adminApiFetch } from './api';

export type AiSolverQuestionRef = {
  id: string;
  position: number;
  subject: string;
  review_status?: string;
  answer_verification_status?: string;
};

export type AiSolutionProposal = {
  id: string;
  question_id: string;
  event_type: 'ai_solved' | 'ai_unresolved';
  evidence: {
    proposed_option: string | null;
    proposed_answer_text: string | null;
    explanation: string;
    model_provider: string | null;
    model_name: string | null;
    generated_at: string;
    existing_verified_answer: string | null;
    authoritative_key: string | null;
    disagreement: boolean;
    status: 'ai_proposed' | 'disputed' | 'unresolved';
    failure?: string | null;
    ambiguity?: string[];
    reasoning?: Record<string, string>;
    [key: string]: unknown;
  };
  created_at: string;
};

export type AiSolverProposalItem = {
  proposal: AiSolutionProposal;
  question: { id: string; position: number; subject: string; question_text: string; correct_option: string | null; answer_verification_status: string | null };
  status: string;
  latestDecision: { event_type: string; evidence: Record<string, unknown>; created_at?: string } | null;
};

export async function fetchAiSolverQuestions(examId: string, subject: string): Promise<AiSolverQuestionRef[]> {
  const result = await adminApiFetch<{ items: AiSolverQuestionRef[] }>(`/api/admin/ai-question-solver/questions?examId=${encodeURIComponent(examId)}&subject=${encodeURIComponent(subject)}`);
  return result.items || [];
}

export async function fetchAiSolverProposals(examId: string): Promise<AiSolverProposalItem[]> {
  const result = await adminApiFetch<{ items: AiSolverProposalItem[] }>(`/api/admin/ai-question-solver/proposals?examId=${encodeURIComponent(examId)}`);
  return result.items || [];
}

export async function solveBankQuestion(examId: string, questionId: string): Promise<{ proposal: AiSolutionProposal; status: string }> {
  return adminApiFetch(`/api/admin/ai-question-solver/questions/${encodeURIComponent(questionId)}/solve`, {
    method: 'POST', body: JSON.stringify({ examId }),
  });
}

export async function reviewAiSolution(input: {
  proposalId: string;
  decision: 'approve' | 'correct' | 'reject' | 'hold';
  correctOption?: string;
  explanation?: string;
  summary: string;
}): Promise<void> {
  await adminApiFetch(`/api/admin/ai-question-solver/proposals/${encodeURIComponent(input.proposalId)}/review`, {
    method: 'POST', body: JSON.stringify({
      decision: input.decision,
      correctOption: input.correctOption,
      explanation: input.explanation,
      summary: input.summary,
    }),
  });
}
