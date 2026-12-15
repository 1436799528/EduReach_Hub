import type { AnswerOperation, QueueScope } from './cbtAnswerQueue';
import { CBT_UUID } from './cbtProtocolValidation';

const MAX_PACKAGE_BYTES = 256_000;
const MAX_OPERATIONS = 250;

export type CbtRecoveryItem = {
  sourceOperationKey: string;
  questionId: string;
  position: number;
  selected: number | null;
  baseAnswer: number | null;
  expectedRevision: number;
};
export type CbtRecoveryPackage = {
  format: 'edureach-cbt-recovery';
  version: 1;
  accountId: string;
  attemptId: string;
  questionIds: string[];
  exportedAt: string;
  operations: CbtRecoveryItem[];
};

const validAnswer = (value: unknown): value is number | null => value === null || (Number.isInteger(value) && Number(value) >= 0 && Number(value) <= 3);
const validRevision = (value: unknown): value is number => Number.isSafeInteger(value) && Number(value) >= 0;

export function createCbtRecoveryPackage(
  scope: QueueScope,
  questionIds: string[],
  operations: AnswerOperation[],
  now = new Date().toISOString(),
): CbtRecoveryPackage {
  if (!CBT_UUID.test(scope.accountId) || !CBT_UUID.test(scope.attemptId) || !Array.isArray(questionIds) ||
      questionIds.length === 0 || questionIds.some(id => !CBT_UUID.test(id)) ||
      new Set(questionIds.map(id => id.toLowerCase())).size !== questionIds.length) throw new Error('CBT recovery package requires review.');
  const pending = operations.filter(row => row.status === 'pending');
  if (!pending.length || pending.length > MAX_OPERATIONS) throw new Error('There are no pending answers to export, or the recovery set is too large.');
  const seen = new Set<string>();
  const result = pending.map(row => {
    const questionId = questionIds[row.position - 1];
    const sourceOperationKey = row.operationKey.toLowerCase();
    if (row.accountId.toLowerCase() !== scope.accountId.toLowerCase() || row.attemptId.toLowerCase() !== scope.attemptId.toLowerCase() ||
        !CBT_UUID.test(sourceOperationKey) || seen.has(sourceOperationKey) || questionId?.toLowerCase() !== row.questionId.toLowerCase() ||
        !validAnswer(row.selected) || !validAnswer(row.baseAnswer) || !validRevision(row.expectedRevision)) {
      throw new Error('A pending answer does not match the frozen paper; keep it on this device for review.');
    }
    seen.add(sourceOperationKey);
    return { sourceOperationKey, questionId: row.questionId.toLowerCase(), position: row.position,
      selected: row.selected, baseAnswer: row.baseAnswer, expectedRevision: row.expectedRevision };
  });
  const packet: CbtRecoveryPackage = {
    format: 'edureach-cbt-recovery', version: 1,
    accountId: scope.accountId.toLowerCase(), attemptId: scope.attemptId.toLowerCase(),
    questionIds: questionIds.map(id => id.toLowerCase()), exportedAt: now, operations: result,
  };
  if (new TextEncoder().encode(JSON.stringify(packet)).byteLength > MAX_PACKAGE_BYTES) throw new Error('Recovery package exceeds the allowed size.');
  return packet;
}

export function parseCbtRecoveryPackage(raw: string, scope: QueueScope, currentQuestionIds: string[]): CbtRecoveryPackage {
  if (!Array.isArray(currentQuestionIds) || currentQuestionIds.length === 0 || currentQuestionIds.some(id => !CBT_UUID.test(id)) ||
      new Set(currentQuestionIds.map(id => id.toLowerCase())).size !== currentQuestionIds.length) throw new Error('Current frozen paper requires review.');
  if (typeof raw !== 'string' || new TextEncoder().encode(raw).byteLength > MAX_PACKAGE_BYTES) throw new Error('Recovery file is too large.');
  let value: unknown;
  try { value = JSON.parse(raw); } catch { throw new Error('Recovery file is not valid JSON.'); }
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Recovery package requires review.');
  const packet = value as Partial<CbtRecoveryPackage>;
  if (packet.format !== 'edureach-cbt-recovery' || packet.version !== 1 ||
      typeof packet.accountId !== 'string' || packet.accountId.toLowerCase() !== scope.accountId.toLowerCase() ||
      typeof packet.attemptId !== 'string' || packet.attemptId.toLowerCase() !== scope.attemptId.toLowerCase() ||
      !Array.isArray(packet.questionIds) || packet.questionIds.length !== currentQuestionIds.length ||
      packet.questionIds.some((id, index) => typeof id !== 'string' || id.toLowerCase() !== currentQuestionIds[index].toLowerCase()) ||
      typeof packet.exportedAt !== 'string' || !Number.isFinite(Date.parse(packet.exportedAt)) ||
      !Array.isArray(packet.operations) || packet.operations.length === 0 || packet.operations.length > MAX_OPERATIONS) {
    throw new Error('Recovery package is for a different account, attempt, or frozen paper.');
  }
  const seen = new Set<string>();
  const operations = packet.operations.map((entry) => {
    if (!entry || typeof entry !== 'object') throw new Error('Recovery operation requires review.');
    const row = entry as CbtRecoveryItem;
    const sourceOperationKey = typeof row.sourceOperationKey === 'string' ? row.sourceOperationKey.toLowerCase() : '';
    if (!CBT_UUID.test(sourceOperationKey) || seen.has(sourceOperationKey) ||
        !Number.isSafeInteger(row.position) || row.position < 1 || row.position > currentQuestionIds.length ||
        typeof row.questionId !== 'string' || row.questionId.toLowerCase() !== currentQuestionIds[row.position - 1].toLowerCase() ||
        !validAnswer(row.selected) || !validAnswer(row.baseAnswer) || !validRevision(row.expectedRevision)) {
      throw new Error('Recovery operation does not match the frozen paper; keep the file and contact support.');
    }
    seen.add(sourceOperationKey);
    return { sourceOperationKey, questionId: row.questionId.toLowerCase(), position: row.position,
      selected: row.selected, baseAnswer: row.baseAnswer, expectedRevision: row.expectedRevision };
  });
  return { format: 'edureach-cbt-recovery', version: 1, accountId: scope.accountId.toLowerCase(),
    attemptId: scope.attemptId.toLowerCase(), questionIds: currentQuestionIds.map(id => id.toLowerCase()),
    exportedAt: packet.exportedAt, operations };
}

export function recoveryItemFromOperation(row: AnswerOperation): CbtRecoveryItem {
  return { sourceOperationKey: row.operationKey, questionId: row.questionId, position: row.position,
    selected: row.selected, baseAnswer: row.baseAnswer, expectedRevision: row.expectedRevision };
}
