import { useEffect, useRef, useState } from 'react';
import { fetchCbtV2State, openCbtV2WritingSession, sendCbtV2Operation, sendCbtV2ReviewMark, type CbtQuestionPayload, type CbtV2Snapshot } from './api';
import { CbtAnswerQueue, CbtWritingSessionRevokedError, IndexedDbAnswerJournal, projectCbtJournal, validateCbtJournalPaper, type AnswerOperation, type CbtWritingSessionRequest, type QueueAnswer, type QueueTransport } from './cbtAnswerQueue';
import { CBT_UUID, validCbtV2Revision } from './cbtProtocolValidation';
import { createCbtRecoveryPackage, parseCbtRecoveryPackage, type CbtRecoveryItem, type CbtRecoveryPackage } from './cbtCrossDeviceRecovery';

type Lease = { sessionId: string; sessionGeneration: number };
type RecoveryPreview = CbtRecoveryItem & { serverAnswer: number | null; reviewedRevision: number; alreadyRecovered: boolean };
type Phase = 'loading' | 'active' | 'takeover' | 'revoked' | 'expired' | 'submitted' | 'error';
type View = { phase: Phase; answers: Record<number, number>; reviewMarks: Record<number, true>; rows: AnswerOperation[]; busy: boolean; message: string; hasSnapshot: boolean; recovery: RecoveryPreview[] };
const initial: View = { phase: 'loading', answers: {}, reviewMarks: {}, rows: [], busy: false, message: '', hasSnapshot: false, recovery: [] };
function recoveryDeadlineOpen(state: CbtV2Snapshot): boolean {
  if (state.expiresAt == null) return false;
  const deadline = Date.parse(state.expiresAt);
  const now = state.serverTime ? Date.parse(state.serverTime) : Date.now();
  return Number.isFinite(deadline) && Number.isFinite(now) && deadline - now > 500;
}
export type CbtFinalizeResult = {
  outcome: 'submitted' | 'replayed' | 'already_submitted' | 'conflict' | 'expired' | 'closed' | 'unavailable' | 'error';
  message: string;
  result?: Record<string, unknown>;
};
type Controller = { choose: (question: CbtQuestionPayload, selected: QueueAnswer) => Promise<void>; markForReview: (question: CbtQuestionPayload, marked: boolean) => Promise<void>; takeover: () => Promise<void>; retry: () => Promise<void>; review: (key: string) => Promise<void>; resolve: (row: AnswerOperation, choice: 'local' | 'server') => Promise<void>; exportRecovery: () => Promise<CbtRecoveryPackage>; importRecovery: (raw: string) => Promise<void>; applyRecovery: (sourceOperationKey: string, allowRebase: boolean) => Promise<void>; clearRecovery: () => void; finalize: () => Promise<CbtFinalizeResult> };

/** Page orchestration only: all durable operations remain in the existing journal. */
export function useCbtPageWriter(accountId: string | undefined, attemptId: string, paper: CbtQuestionPayload[] | null) {
  const [view, setView] = useState<View>(initial);
  const controller = useRef<Controller | null>(null);
  const account = useRef(accountId); account.current = accountId;
  useEffect(() => {
    controller.current = null;
    if (!paper || !accountId) { setView(initial); return; }
    const scope = { accountId: accountId.toLowerCase(), attemptId: attemptId.toLowerCase() };
    let alive = true, busy = false, draining = false, retries = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let request: CbtWritingSessionRequest | null = null, lease: Lease | null = null;
    let snapshot: CbtV2Snapshot | null = null, rows: AnswerOperation[] = [], phase: Phase = 'loading', message = '';
    let hasSnapshot = false, recovery: RecoveryPreview[] = [];
    let journal: IndexedDbAnswerJournal, tabId = '', releaseTab: (() => void) | undefined;
    const reserveTab = async () => {
      if (!navigator.locks) throw new Error('CBT cross-tab coordination is unavailable.');
      const storageKey = `edureach-cbt-tab:${scope.accountId}:${scope.attemptId}`;
      let id = sessionStorage.getItem(storageKey) || '';
      if (!CBT_UUID.test(id)) id = crypto.randomUUID();
      for (let tries = 0; tries < 2; tries++) {
        const locked = await new Promise<boolean>((resolve, reject) => {
          navigator.locks.request(`edureach-cbt-tab:${scope.accountId}:${scope.attemptId}:${id}`, { ifAvailable: true }, async lock => {
            if (!lock) { resolve(false); return; }
            resolve(true);
            await new Promise<void>(done => { releaseTab = done; if (!alive) done(); });
          }).catch(reject);
        });
        if (locked) { sessionStorage.setItem(storageKey, id); return id; }
        id = crypto.randomUUID(); // Duplicated tab: cloned sessionStorage is not a lease.
      }
      throw new Error('CBT tab coordination is unavailable.');
    };
    const channel = typeof BroadcastChannel === 'undefined' ? null : new BroadcastChannel(`edureach-cbt-session:${scope.accountId}:${scope.attemptId}`);
    const current = () => {
      if (!alive || account.current?.toLowerCase() !== scope.accountId) throw new Error('CBT account or page changed.');
    };
    const publish = () => {
      if (!alive || account.current?.toLowerCase() !== scope.accountId) return;
      const answers: Record<number, number> = { ...(snapshot?.answers || {}) };
      // Project only intent based on the exact current server revision, and
      // only under its original lease. All other intent is shown for review.
      for (const row of rows) if (row.status === 'pending' && lease && row.sessionId === lease.sessionId && row.sessionGeneration === lease.sessionGeneration &&
          snapshot && row.expectedRevision === snapshot.revision && row.baseAnswer === (snapshot.answers[String(row.position)] ?? null)) {
        if (row.selected === null) delete answers[row.position]; else answers[row.position] = row.selected;
      }
      const reviewMarks: Record<number, true> = {};
      for (const [position, value] of Object.entries(snapshot?.reviewMarks || {})) if (value === true) reviewMarks[Number(position)] = true;
      setView({ phase, answers, reviewMarks, rows, busy, message, hasSnapshot, recovery });
    };
    const refresh = async () => {
      current(); const next = await fetchCbtV2State(scope.attemptId); current();
      if (snapshot && next.revision < snapshot.revision) throw new Error('CBT server revision went backwards.');
      const nextRows = await journal.list(scope); current();
      validateCbtJournalPaper(next, paper, nextRows);
      projectCbtJournal(scope, next, paper, nextRows.filter(row => !['pending', 'conflicted', 'closed'].includes(row.status)));
      snapshot = next; rows = nextRows; hasSnapshot = true; publish();
    };
    const transport: QueueTransport = {
      state: async () => {
        current(); const state = await fetchCbtV2State(scope.attemptId); current();
        validateCbtJournalPaper(state, paper, []);
        if (snapshot && state.revision < snapshot.revision) throw new Error('CBT server revision went backwards.');
        snapshot = state;
        return state;
      },
      answer: async (_, body) => {
        current();
        if (!lease || !body.sessionId || body.sessionId !== lease.sessionId || body.sessionGeneration !== lease.sessionGeneration) throw new CbtWritingSessionRevokedError();
        const used = lease;
        const response = await sendCbtV2Operation(scope.attemptId, 'answer', { ...body, sessionId: used.sessionId, sessionGeneration: used.sessionGeneration });
        current();
        if (lease !== used) throw new CbtWritingSessionRevokedError();
        if (response.answers && response.revision !== undefined && response.status && snapshot) {
          const state = { protocol: 2 as const, revision: response.revision, answers: response.answers, reviewMarks: snapshot.reviewMarks || {}, status: response.status, questionIds: snapshot.questionIds, expiresAt: snapshot.expiresAt, serverTime: snapshot.serverTime };
          validateCbtJournalPaper(state, paper, []);
          if (response.revision < snapshot.revision) throw new Error('CBT server revision went backwards.');
          snapshot = state;
        }
        return response;
      },
    };
    let queue: CbtAnswerQueue;
    const reloadRows = async () => { rows = await journal.list(scope); current(); publish(); };
    const stop = (why: Phase, text: string) => { lease = null; phase = why; message = text; if (timer) clearTimeout(timer); publish(); };
    const schedule = () => {
      if (!alive || phase !== 'active' || retries >= 3 || timer) return;
      timer = setTimeout(() => { timer = undefined; void drain(); }, 1000 * 2 ** retries++);
    };
    const drain = async () => {
      if (draining || phase !== 'active' || !lease) return;
      draining = true;
      let attemptedLease: Lease | null = null;
      try {
        await reloadRows();
        for (const row of rows) {
          if (phase !== 'active' || !lease) break;
          if (row.status === 'conflicted' || row.status === 'closed') break;
          if (row.status !== 'pending') continue;
          if (row.sessionId !== lease.sessionId || row.sessionGeneration !== lease.sessionGeneration) {
            message = 'Earlier unsaved work needs review. It will not be sent under this session.'; break;
          }
          busy = true; attemptedLease = lease; publish();
          const result = await queue.retry(row.operationKey); current();
          await refresh();
          if (result.status !== 'acknowledged') { message = 'An answer needs your review.'; break; }
          retries = 0;
        }
      } catch (error) {
        if (!alive) return;
        if (error instanceof CbtWritingSessionRevokedError) {
          stop('revoked', 'This writing session was replaced. Unsaved answers remain on this device for review.');
          // Keep the original intent and key, but record an authoritative
          // comparison when available. Failure leaves it pending, never lost.
          try {
            for (const row of await journal.list(scope)) if (row.status === 'pending' && attemptedLease && row.sessionId === attemptedLease.sessionId && row.sessionGeneration === attemptedLease.sessionGeneration) {
              try { await queue.reviewPending(row.operationKey); } catch { /* preserved for later review */ }
            }
          } catch { /* storage failure leaves existing rows untouched */ }
        } else {
          message = 'An answer is not confirmed saved. Check your connection or review the pending work.';
          schedule();
        }
      } finally {
        draining = false; busy = false;
        if (alive) { try { await reloadRows(); } catch { stop('error', 'Browser storage is unavailable. Pending answers have not been discarded.'); } }
      }
    };
    const acquire = async () => {
      if (!request) throw new Error('CBT session request unavailable.');
      current(); const result = await openCbtV2WritingSession(scope.attemptId, request.requestKey, request.takeover); current();
      if (result.outcome === 'takeover_required' || result.outcome === 'revoked') {
        stop(result.outcome === 'revoked' ? 'revoked' : 'takeover', 'Another writing session is active or this session was replaced. Take over only after reviewing your other device.'); return;
      }
      if (result.outcome === 'expired') { stop('expired', 'This attempt has expired. Pending answers remain in this browser.'); return; }
      if (!result.sessionId || !result.generation) throw new Error('Invalid CBT session response.');
      await journal.rememberWritingSession(scope, request.requestKey, result.sessionId, result.generation, tabId); current();
      const nextLease = { sessionId: result.sessionId.toLowerCase(), sessionGeneration: result.generation };
      // Check the response against the validated paper and never regress revision.
      if (!snapshot || result.revision < snapshot.revision) throw new Error('CBT session state requires review.');
      const sessionState = { ...snapshot, revision: result.revision, answers: result.answers, status: result.status };
      validateCbtJournalPaper(sessionState, paper, []);
      snapshot = sessionState;
      lease = nextLease; phase = 'active'; message = '';
      if (result.outcome === 'taken_over') channel?.postMessage(nextLease);
      await refresh();
      await drain();
    };
    const run = async (action: () => Promise<void>) => {
      if (busy || !alive) return;
      busy = true; publish();
      try { await action(); }
      catch {
        if (alive) {
          message = 'Unable to confirm this action. Your pending answers remain in this browser; try again or review them.';
          try {
            await reloadRows();
            if (phase === 'loading' || !rows.some(row => row.status === 'pending' || row.status === 'conflicted')) { lease = null; phase = 'error'; }
          } catch { lease = null; phase = 'error'; }
        }
      } finally { busy = false; publish(); }
    };
    if (channel) channel.onmessage = event => {
      const next = event.data as Partial<Lease> | null;
      if (lease && next && (next.sessionId !== lease.sessionId || next.sessionGeneration !== lease.sessionGeneration)) {
        // Notification can only stop sends; it never grants ownership.
        stop('revoked', 'A session takeover was reported in another tab. Unsaved answers remain here for review.');
      }
    };
    controller.current = {
      exportRecovery: async () => {
        current();
        if (!snapshot) throw new Error('The server-confirmed paper is not available for recovery export.');
        return createCbtRecoveryPackage(scope, snapshot.questionIds, await journal.list(scope));
      },
      importRecovery: async raw => run(async () => {
        current();
        if (phase !== 'active' || !lease || !snapshot) throw new Error('Take over this attempt before reviewing a recovery file.');
        const state = await fetchCbtV2State(scope.attemptId); current();
        validateCbtJournalPaper(state, paper, []);
        if (!recoveryDeadlineOpen(state)) throw new Error('The server deadline has passed or is too close to safely recover answers. The export remains unchanged.');
        const packet = parseCbtRecoveryPackage(raw, scope, state.questionIds);
        const existing = await journal.list(scope); current();
        validateCbtJournalPaper(state, paper, existing);
        const recovered = new Set(existing.flatMap(row => [row.operationKey, row.recoveredFrom].filter((value): value is string => Boolean(value))));
        recovery = packet.operations.map(item => ({ ...item, serverAnswer: state.answers[String(item.position)] ?? null,
          reviewedRevision: state.revision, alreadyRecovered: recovered.has(item.sourceOperationKey) }));
        snapshot = state;
        message = 'Recovery file is a device-only copy. Review each answer against the current server answer before applying it.';
        publish();
      }),
      applyRecovery: async (sourceOperationKey, allowRebase) => run(async () => {
        current();
        if (phase !== 'active' || !lease || !snapshot) throw new Error('The active writing lease is required to recover answers.');
        const key = sourceOperationKey.toLowerCase();
        const candidate = recovery.find(row => row.sourceOperationKey === key);
        if (!candidate) throw new Error('This recovery item is no longer available.');
        if (candidate.alreadyRecovered) {
          recovery = recovery.filter(row => row.sourceOperationKey !== key);
          message = 'This device already recorded that recovery item; nothing was submitted twice.';
          publish();
          return;
        }
        const state = await fetchCbtV2State(scope.attemptId); current();
        validateCbtJournalPaper(state, paper, []);
        if (!recoveryDeadlineOpen(state)) throw new Error('The original server deadline has passed; this pending answer cannot be recovered into the attempt. Keep the export for review.');
        const serverAnswer = state.answers[String(candidate.position)] ?? null;
        if (state.revision !== candidate.reviewedRevision || serverAnswer !== candidate.serverAnswer) {
          recovery = recovery.map(row => row.sourceOperationKey === key
            ? { ...row, reviewedRevision: state.revision, serverAnswer, alreadyRecovered: false }
            : row);
          snapshot = state;
          message = 'The server changed after this recovery preview. Review the updated saved answer, then choose again.';
          publish();
          return;
        }
        if (serverAnswer === candidate.selected) {
          recovery = recovery.filter(row => row.sourceOperationKey !== key);
          message = 'The pending answer already matches the server-confirmed answer; no new write was sent.';
          publish();
          return;
        }
        const exactRetry = state.revision === candidate.expectedRevision && serverAnswer === candidate.baseAnswer;
        if (!exactRetry && !allowRebase) {
          message = 'This recovery item is based on an older server version or a different saved answer. Compare the displayed values; use “Apply as a new answer” only if you intend to replace the current answer.';
          publish();
          return;
        }
        const used = lease;
        const added = await queue.enqueue(candidate.questionId, candidate.position, candidate.selected,
          serverAnswer, state.revision, used,
          exactRetry ? undefined : candidate.sourceOperationKey,
          exactRetry ? candidate.sourceOperationKey : undefined);
        current();
        if (lease !== used) throw new CbtWritingSessionRevokedError();
        recovery = recovery.filter(row => row.sourceOperationKey !== key);
        message = exactRetry
          ? 'Original operation identity restored; server acknowledgement is still pending.'
          : 'Recovery applied as a new operation after review; server acknowledgement is still pending.';
        await refresh();
        if (lease === used && phase === 'active') { busy = false; await drain(); }
        else { void added; }
      }),
      clearRecovery: () => { current(); recovery = []; message = ''; publish(); },
      finalize: async () => {
        current();
        if (busy) return { outcome: 'error', message: 'Another action is still finishing. Wait for it to complete.' };
        if (phase !== 'active' || !lease || !snapshot) return { outcome: 'unavailable', message: 'The server has not confirmed this writing session. Pending answers remain in this browser.' };
        busy = true; publish();
        try {
          // A submission may only use revisions the server has already
          // acknowledged. Drain the journal first and refuse if anything is
          // still pending, conflicted or closed.
          await drain();
          await reloadRows();
          if (rows.some(row => ['pending', 'conflicted', 'closed'].includes(row.status))) {
            return { outcome: 'error', message: 'Some answers are not confirmed saved. Review the pending work before submitting.' };
          }
          if (phase !== 'active' || !lease || !snapshot) return { outcome: 'unavailable', message: 'The writing session changed before submission could be confirmed.' };
          const used = lease;
          const prior = await journal.readSubmission(scope); current();
          const seal = prior ?? await journal.sealSubmission(scope, crypto.randomUUID(), snapshot.revision); current();
          if (seal.expectedRevision !== snapshot.revision) {
            // A previous submission was attempted at an older revision. Never
            // reuse that key with different input; make the student review.
            await journal.clearSubmission(scope); current();
            await refresh();
            return { outcome: 'conflict', message: 'This paper changed after an earlier submission attempt. Check your answers and submit again.' };
          }
          const response = await sendCbtV2Operation(scope.attemptId, 'finalize', {
            expectedRevision: seal.expectedRevision, operationKey: seal.operationKey,
            sessionId: used.sessionId, sessionGeneration: used.sessionGeneration,
          });
          current();
          if (lease !== used) throw new CbtWritingSessionRevokedError();
          if (response.outcome === 'submitted' || response.outcome === 'replayed' || response.outcome === 'already_submitted') {
            lease = null; phase = 'submitted'; message = 'The server confirmed this submission.';
            return { outcome: response.outcome, message, result: response.result };
          }
          if (response.outcome === 'conflict') {
            await journal.clearSubmission(scope); current();
            await refresh();
            return { outcome: 'conflict', message: 'The server has newer answers for this paper. Review them and submit again.' };
          }
          if (response.outcome === 'expired') {
            stop('expired', 'This attempt expired before submission was confirmed. Pending answers remain in this browser.');
            return { outcome: 'expired', message };
          }
          if (response.outcome === 'closed') {
            stop('revoked', 'This attempt was closed before submission was confirmed. Nothing was submitted by this page.');
            return { outcome: 'closed', message };
          }
          if (response.outcome === 'session_revoked') {
            stop('revoked', 'This writing session was replaced before submission. Nothing was submitted by this page.');
            return { outcome: 'unavailable', message };
          }
          throw new Error('Unexpected CBT finalization response.');
        } catch (error) {
          if (!alive) return { outcome: 'error', message: 'The page changed before submission completed.' };
          if (error instanceof CbtWritingSessionRevokedError) {
            stop('revoked', 'This writing session was replaced before submission. Nothing was submitted by this page.');
            return { outcome: 'unavailable', message };
          }
          message = 'Submission could not be confirmed. Keep this page open, check your connection and review the attempt before trying again.';
          return { outcome: 'error', message };
        } finally {
          busy = false;
          if (alive) {
            try { await reloadRows(); } catch { stop('error', 'Browser storage is unavailable. Pending answers have not been discarded.'); }
            publish();
          }
        }
      },
      markForReview: async (question, marked) => run(async () => {
        current();
        if (phase !== 'active' || !lease || !snapshot) throw new Error('The active writing session is required to save a review marker.');
        const storageKey = `edureach-cbt-review-op:${scope.accountId}:${scope.attemptId}:${question.position}`;
        const readPending = (): { operationKey: string; questionId: string; marked: boolean; expectedRevision: number } | null => {
          try {
            const value = JSON.parse(localStorage.getItem(storageKey) || 'null');
            if (value && typeof value === 'object' && CBT_UUID.test(value.operationKey) && CBT_UUID.test(value.questionId) &&
                typeof value.marked === 'boolean' && validCbtV2Revision(value.expectedRevision)) return value;
          } catch { /* invalid local recovery data is never submitted */ }
          return null;
        };
        const sendPending = async (pending: NonNullable<ReturnType<typeof readPending>>) => {
          const used = lease;
          if (!used) throw new CbtWritingSessionRevokedError();
          const response = await sendCbtV2ReviewMark(scope.attemptId, {
            ...pending, sessionId: used.sessionId, sessionGeneration: used.sessionGeneration,
          });
          current();
          if (lease !== used) throw new CbtWritingSessionRevokedError();
          if (response.outcome === 'accepted' || response.outcome === 'replayed') {
            if (snapshot && response.revision < snapshot.revision) throw new Error('Review state revision moved backwards.');
            try { localStorage.removeItem(storageKey); } catch { /* server state remains authoritative */ }
            snapshot = { ...snapshot!, reviewMarks: response.reviewMarks };
            return true;
          }
          if (response.outcome === 'conflict') {
            try { localStorage.removeItem(storageKey); } catch { /* retain server authority */ }
            return false;
          }
          if (response.outcome === 'expired') { stop('expired', 'This attempt has expired. The review marker was not confirmed.'); return false; }
          stop('revoked', 'This attempt is closed. The review marker was not confirmed.');
          return false;
        };
        let state = await fetchCbtV2State(scope.attemptId); current();
        validateCbtJournalPaper(state, paper, []);
        snapshot = state;
        const pending = readPending();
        if (pending) {
          const resolved = await sendPending(pending);
          if (phase !== 'active') return;
          state = await fetchCbtV2State(scope.attemptId); current();
          validateCbtJournalPaper(state, paper, []);
          snapshot = state;
          if (!resolved && pending.questionId.toLowerCase() === question.id.toLowerCase() && pending.marked !== marked)
            message = 'A previous review action conflicted with newer server state. Review the marker before changing it again.';
        }
        if ((state.reviewMarks?.[String(question.position)] === true) === marked) { await refresh(); return; }
        const operation = { operationKey: crypto.randomUUID(), questionId: question.id, marked, expectedRevision: state.revision };
        try { localStorage.setItem(storageKey, JSON.stringify(operation)); }
        catch { throw new Error('Browser storage is unavailable; the review action was not sent.'); }
        const accepted = await sendPending(operation);
        current();
        if (!accepted && phase === 'active') {
          await refresh();
          message = 'The server changed while saving this marker. It was not silently overwritten.';
        } else if (accepted) await refresh();
      }),
      choose: async (question, selected) => {
        current();
        if (phase !== 'active' || !lease || !snapshot) return;
        if (selected !== null && (selected < 0 || selected >= question.options.length)) return;
        const used = lease;
        // Optimistically record in local IndexedDB journal
        await queue.enqueue(question.id, question.position, selected, snapshot.answers[String(question.position)] ?? null, snapshot.revision, used);
        current(); await reloadRows();
        // Drain in background asynchronously without blocking the user
        if (lease === used && phase === 'active') { void drain(); }
      },
      takeover: async () => run(async () => {
        current(); lease = null; phase = 'loading'; publish();
        const latest = await journal.beginWritingSession(scope, crypto.randomUUID(), tabId); current();
        request = await journal.requestWritingTakeover(scope, latest.requestKey, crypto.randomUUID(), tabId); current();
        await acquire();
      }),
      retry: async () => run(async () => {
        current(); retries = 0;
        if (phase === 'active') { busy = false; await drain(); }
        else { request = await journal.beginWritingSession(scope, crypto.randomUUID(), tabId); current(); await acquire(); }
      }),
      review: async key => run(async () => { current(); if (phase !== 'active' || !lease) return; await queue.reviewPending(key); current(); await refresh(); }),
      resolve: async (row, choice) => run(async () => {
        current(); if (phase !== 'active' || !lease) return;
        const used = lease;
        await queue.resolve(row.operationKey, choice, row.lastServerRevision, row.lastServerAnswer, used); current();
        await refresh();
        if (lease === used && phase === 'active') { busy = false; await drain(); }
      }),
    };
    const online = () => { if (phase === 'active') { retries = 0; if (timer) clearTimeout(timer); timer = undefined; void drain(); } };
    window.addEventListener('online', online);
    void (async () => {
      try {
        current(); tabId = await reserveTab(); current(); journal = new IndexedDbAnswerJournal();
        snapshot = await fetchCbtV2State(scope.attemptId); current();
        rows = await journal.list(scope); current(); validateCbtJournalPaper(snapshot, paper, rows);
        projectCbtJournal(scope, snapshot, paper, rows.filter(row => !['pending', 'conflicted', 'closed'].includes(row.status)));
        hasSnapshot = true;
        queue = new CbtAnswerQueue(scope, journal, transport);
        request = await journal.beginWritingSession(scope, crypto.randomUUID(), tabId); current();
        await acquire();
      } catch {
        if (alive) stop('error', 'The writing session or browser storage could not be confirmed. No answers were sent.');
      }
    })();
    return () => { alive = false; controller.current = null; releaseTab?.(); if (timer) clearTimeout(timer); channel?.close(); window.removeEventListener('online', online); if (journal!) void journal.close().catch(() => {}); };
  }, [accountId, attemptId, paper]);
  return { ...view, choose: (q: CbtQuestionPayload, v: QueueAnswer) => controller.current?.choose(q, v), markForReview: (q: CbtQuestionPayload, marked: boolean) => controller.current?.markForReview(q, marked), takeover: () => controller.current?.takeover(), retry: () => controller.current?.retry(), review: (key: string) => controller.current?.review(key), resolve: (row: AnswerOperation, choice: 'local' | 'server') => controller.current?.resolve(row, choice), exportRecovery: (): Promise<CbtRecoveryPackage> => controller.current?.exportRecovery() ?? Promise.reject(new Error('The writing session is not ready.')), importRecovery: (raw: string) => controller.current?.importRecovery(raw), applyRecovery: (key: string, allowRebase: boolean) => controller.current?.applyRecovery(key, allowRebase), clearRecovery: () => controller.current?.clearRecovery(), finalize: (): Promise<CbtFinalizeResult> => controller.current?.finalize() ?? Promise.resolve({ outcome: 'unavailable', message: 'The writing session is not ready.' }) };
}
