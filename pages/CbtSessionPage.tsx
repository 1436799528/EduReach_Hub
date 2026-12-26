import {
  AlertTriangle, ArrowLeft, ArrowRight, Calculator, CheckCircle2, Clock3, Eraser,
  Flag, Grid3X3, Keyboard, LogOut, Send, X,
} from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from 'react';
import ScientificCalculator from '../src/components/ScientificCalculator';
import ConnectionBanner from '../src/components/ConnectionBanner';
import SiteFooter from '../src/components/SiteFooter';
import { ErrorState } from '../src/components/AsyncState';
import WaveLoader from '../src/components/WaveLoader';
import { useAuth } from '../src/lib/auth';
import { usePendingPhase } from '../src/lib/usePendingPhase';
import {
  abandonConfiguredCbt, CbtProtocolUnavailableError, fetchCbtAttemptPaper, fetchCbtQuestionFigure, fetchCbtV2State, fetchServerClock, saveConfiguredCbtDraft, submitConfiguredCbt, trackEvent,
  type CbtAttemptPayload, type CbtQuestionFigure, type CbtQuestionPayload,
} from '../src/lib/api';
import { computeCbtCountdown, formatClock, serverOffsetMsFrom } from '../src/lib/cbtCountdown';
import { backoffDelayMs, DEFAULT_WRITE_BACKOFF } from '../src/lib/retryPolicy';
import { userFacingError } from '../lib/errors';
import { classifyFailure } from '../src/lib/failures';
import { navigateInApp } from '../src/lib/navigation';
import { useCbtPageWriter } from '../src/lib/useCbtPageWriter';
import { inspectCbtAnswerJournal, validateCbtJournalPaper } from '../src/lib/cbtAnswerQueue';
import {
  clearCbtRecoveryJournal,
  readCbtRecoveryJournal,
  writeCbtRecoveryJournal,
  type CbtRecoveryRecord,
} from '../src/lib/cbtRecoveryJournal';
import { compareCbtDrafts, type CbtDifference } from '../src/lib/cbtReconciliation';
import { CBT_UUID } from '../src/lib/cbtProtocolValidation';
import { isCbtShortcutContextSafe, resolveCbtShortcut } from '../src/lib/cbtShortcuts';
import './CbtSessionPage.css';

/**
 * CBT-3 - the examination hall.
 *
 * This is a dedicated shell on purpose: no site header and no navigation away.
 * The compact site footer stays at the very bottom of the document so the legal
 * and cookie entries remain reachable, but the paper, the timer and the two
 * ways out own the screen:
 *
 *   Submit  - ends the examination, scores the paper and shows the result.
 *   End Test - leaves the examination; the paper is closed, not scored.
 *
 * The countdown is driven by the server's `expiresAt` (offset against the
 * server's own clock so a device with the wrong time cannot change it), the
 * paper is the frozen one the server planned, and answers are saved as they are
 * chosen - including retrying after a connection drop.
 */

const PENDING_PREFIX = 'edureach-cbt-pending:';
// Which account the browser copy belongs to, so one account's attempt data
// never surfaces under another account on the same device.
const PENDING_OWNER_PREFIX = 'edureach-cbt-pending-owner:';
/** Restored work is real work, but only the server's ack makes it saved. */
const RESTORED_WORK_NOTICE =
  'Answers restored on this device are not yet confirmed saved and may be older than work in another tab or device. Review them before submitting.';

/** A11Y: subject tabs are one tab stop; arrows, Home and End move and activate. */
function handleSubjectTabKeys(event: ReactKeyboardEvent<HTMLDivElement>) {
  const tabs = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="tab"]'));
  if (!tabs.length) return;
  const current = Math.max(0, tabs.findIndex((tab) => tab === document.activeElement));
  let next: number;
  switch (event.key) {
    case 'ArrowRight': next = (current + 1) % tabs.length; break;
    case 'ArrowLeft': next = (current - 1 + tabs.length) % tabs.length; break;
    case 'Home': next = 0; break;
    case 'End': next = tabs.length - 1; break;
    default: return;
  }
  event.preventDefault();
  tabs[next].focus();
  tabs[next].click();
}

function CbtFigure({ figure, index }: { figure: CbtQuestionFigure; index: number }) {
  const [src, setSrc] = useState('');
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let active = true;
    let objectUrl = '';
    setSrc(''); setFailed(false);
    void fetchCbtQuestionFigure(figure.url).then((blob) => {
      if (!active) return;
      objectUrl = URL.createObjectURL(blob);
      setSrc(objectUrl);
    }).catch(() => { if (active) setFailed(true); });
    return () => { active = false; if (objectUrl) URL.revokeObjectURL(objectUrl); };
  }, [figure.url]);
  const fallbackAlt = figure.altText?.trim() || 'Question figure; accessible description unavailable';
  return <figure className="er-exam-figure">
    {failed ? <p role="status">This figure could not be loaded. Continue only if you can answer from the available question text.</p> : src ? <>
      <img src={src} alt={fallbackAlt} loading="lazy" decoding="async" />
      {figure.caption && <figcaption>{figure.caption}</figcaption>}
      <details className="er-exam-figure-zoom"><summary>Open larger figure view</summary><img src={src} alt={fallbackAlt} loading="lazy" decoding="async" /></details>
    </> : <p role="status">Loading figure {index + 1}…</p>}
  </figure>;
}

function readPending(attemptId: string, accountId?: string | null): Record<number, number> | null {
  try {
    const owner = localStorage.getItem(`${PENDING_OWNER_PREFIX}${attemptId}`);
    if (owner && accountId && owner.toLowerCase() !== accountId.trim().toLowerCase()) return null;
    const raw = localStorage.getItem(`${PENDING_PREFIX}${attemptId}`);
    return raw ? JSON.parse(raw) as Record<number, number> : null;
  } catch {
    return null;
  }
}

function writePending(attemptId: string, answers: Record<number, number> | null, accountId?: string | null) {
  try {
    if (answers) {
      localStorage.setItem(`${PENDING_PREFIX}${attemptId}`, JSON.stringify(answers));
      if (accountId) localStorage.setItem(`${PENDING_OWNER_PREFIX}${attemptId}`, accountId);
    } else {
      localStorage.removeItem(`${PENDING_PREFIX}${attemptId}`);
      localStorage.removeItem(`${PENDING_OWNER_PREFIX}${attemptId}`);
    }
  } catch {
    // localStorage may be disabled; the session still works in memory.
  }
}

/** Best-effort compare before removal; localStorage does not provide an atomic CAS. */
function clearAcknowledgedPending(attemptId: string, snapshot: Record<number, number>): boolean {
  try {
    const key = `${PENDING_PREFIX}${attemptId}`;
    const stored = localStorage.getItem(key);
    if (stored === null) return true;
    if (stored !== JSON.stringify(snapshot)) return false;
    localStorage.removeItem(key);
    localStorage.removeItem(`${PENDING_OWNER_PREFIX}${attemptId}`);
    return localStorage.getItem(key) === null;
  } catch { return false; }
}

/**
 * UX-6: a flag is review intent, not an answer. The server protocol does not
 * carry flag state, so it is kept per attempt in this browser. It never
 * changes scoring or submission and disappears with the attempt's local data.
 */
function readFlags(attemptId: string): Record<number, boolean> | null {
  try {
    const raw = localStorage.getItem(`edureach-cbt-flags:${attemptId}`);
    return raw ? JSON.parse(raw) as Record<number, boolean> : null;
  } catch {
    return null;
  }
}

function writeFlags(attemptId: string, flags: Record<number, boolean>) {
  try {
    localStorage.setItem(`edureach-cbt-flags:${attemptId}`, JSON.stringify(flags));
  } catch {
    // Flagging still works for this page view when storage is unavailable.
  }
}

type SaveState = 'idle' | 'saving' | 'saved' | 'pending' | 'error';
class CbtJournalStorageError extends CbtProtocolUnavailableError {}

export default function CbtSessionPage({ attemptId }: { attemptId: string }) {
  const { user } = useAuth();
  const [attempt, setAttempt] = useState<CbtAttemptPayload | null>(null);
  const [questions, setQuestions] = useState<CbtQuestionPayload[]>([]);
  const [loading, setLoading] = useState(true);
  // UI-2: the paper is one request; if it never answers, the screen says so
  // and offers the retry rather than spinning for the length of the exam.
  const loadPhase = usePendingPhase(loading);
  const [loadError, setLoadError] = useState<unknown>(null);
  const [answers, setAnswers] = useState<Record<number, number>>({});
  const [v2Paper, setV2Paper] = useState<CbtQuestionPayload[] | null>(null);
  const [v2Owner, setV2Owner] = useState<string | null>(null);
  const writer = useCbtPageWriter(user?.id?.toLowerCase() === v2Owner ? user.id : undefined, attemptId, v2Paper);
  const visibleAnswers = v2Paper ? writer.answers : answers;
  const [marked, setMarked] = useState<Record<number, boolean>>({});
  const [index, setIndex] = useState(0);
  // Device→server clock offset, captured from server responses only. The
  // countdown is recomputed from the deadline on every tick, so a suspended
  // tab or device sleep corrects itself instantly and a device with the wrong
  // time can neither shorten nor extend the examination.
  const [serverOffsetMs, setServerOffsetMs] = useState(0);
  const [now, setNow] = useState(Date.now());
  const [saveState, setSaveState] = useState<SaveState>('idle');
  const [recoveryNotice, setRecoveryNotice] = useState('');
  const [conflicts, setConflicts] = useState<CbtDifference[]>([]);
  const [actionError, setActionError] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [closed, setClosed] = useState<'expired' | 'submitted' | 'cancelled' | null>(null);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [calcOpen, setCalcOpen] = useState(false);
  const [shortcutsEnabled, setShortcutsEnabled] = useState(() => { try { return localStorage.getItem('edureach-cbt-shortcuts-enabled') !== 'false'; } catch { return true; } });
  const [padOpen, setPadOpen] = useState(() => { try { return localStorage.getItem('edureach-cbt-jamb-pad') === 'true'; } catch { return false; } });
  const [confirmKind, setConfirmKind] = useState<'submit' | 'end' | 'unanswered' | null>(null);

  const submitDialog = useRef<HTMLDialogElement | null>(null);
  const endDialog = useRef<HTMLDialogElement | null>(null);
  const saveTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const flushRetryTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const flushAttempts = useRef(0);
  const loadRetryTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const loadAttempts = useRef(0);
  const autoSubmitRetryTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const autoSubmitAttempts = useRef(0);
  const pendingAnswers = useRef<Record<number, number> | null>(null);
  const pendingIndex = useRef(0);
  const pendingVersion = useRef(0);
  // Account-and-attempt recovery journal: written before any network sync and
  // consulted before any network wait. See src/lib/cbtRecoveryJournal.ts.
  const journalRevision = useRef(0);
  const journalHydrated = useRef(false);
  // When reconciliation ran, the network save payload is the server baseline
  // plus this device's safe proposals — never a stale whole snapshot that
  // could overwrite newer answers another tab or device saved.
  const flushMerge = useRef<{ base: Record<number, number>; server: Record<number, number>; blocked: Set<string> } | null>(null);
  const saveInFlight = useRef(false);
  const autoSubmitStarted = useRef(false);
  const sessionActionInFlight = useRef(false);
  const legacyProtocol = useRef(false);
  const currentAccount = useRef(user?.id);
  currentAccount.current = user?.id;
  const loadGeneration = useRef(0);

  /** Recompute the device→server offset from a server clock reading. */
  const resyncClock = useCallback((serverTimeIso: string | null | undefined) => {
    const offset = serverOffsetMsFrom(serverTimeIso, Date.now());
    if (offset !== null) setServerOffsetMs(offset);
  }, []);

  /** Persist recovery state before any network sync; never a network gate. */
  const journalWrite = useCallback((patch: Partial<Omit<CbtRecoveryRecord, 'key' | 'accountId' | 'attemptId'>>) => {
    const accountId = currentAccount.current;
    if (!accountId || !CBT_UUID.test(accountId) || !CBT_UUID.test(attemptId)) return;
    void writeCbtRecoveryJournal({ accountId, attemptId, revision: journalRevision.current }, patch)
      .then((record) => {
        // A refused write returns the newer record; adopt its revision so the
        // next write of this tab lands, without overwriting the newer state.
        if (record) journalRevision.current = record.revision;
      })
      .catch(() => {
        // Best-effort durability: localStorage remains the fallback copy.
      });
  }, [attemptId]);

  const load = useCallback(async () => {
    // Concurrent paper retries must not allow an older response to re-enable
    // legacy writes after a later response failed protocol negotiation.
    const generation = ++loadGeneration.current;
    legacyProtocol.current = false;
    if (saveTimer.current) clearTimeout(saveTimer.current);
    // A restored local copy stays on screen while the server is consulted in
    // the background — there is no blocking loader when local data exists.
    if (!journalHydrated.current) setLoading(true);
    setLoadError(null);
    setV2Paper(null);
    setV2Owner(null);
    try {
      const payload = await fetchCbtAttemptPaper(attemptId);
      if (generation !== loadGeneration.current) return;
      if (payload.protocol.version === 2) {
        const accountId = currentAccount.current;
        if (!accountId || !CBT_UUID.test(accountId) || !CBT_UUID.test(attemptId) || typeof payload.attempt?.id !== 'string' || payload.attempt.id.toLowerCase() !== attemptId.toLowerCase()) throw new CbtProtocolUnavailableError();
        const state = await fetchCbtV2State(attemptId);
        const operations = await inspectCbtAnswerJournal({ accountId, attemptId }).catch(() => { throw new CbtJournalStorageError(); });
        if (generation !== loadGeneration.current) return;
        if (accountId !== currentAccount.current) throw new CbtProtocolUnavailableError();
        try {
          validateCbtJournalPaper(state, payload.questions, operations);
          if (payload.attempt.status !== state.status || !Number.isFinite(Date.parse(payload.serverTime)) ||
              (payload.attempt.expiresAt && !Number.isFinite(Date.parse(payload.attempt.expiresAt)))) throw new Error('Invalid CBT timing or status.');
        } catch { throw new CbtProtocolUnavailableError(); }
        setV2Owner(accountId.toLowerCase());
        setAttempt(payload.attempt);
        setQuestions(payload.questions);
        resyncClock(payload.serverTime);
        setMarked(readFlags(attemptId) ?? {});
        setIndex(Math.max(0, Math.min(payload.attempt.questionIndex || 0, Math.max(0, payload.questions.length - 1))));
        setV2Paper(payload.questions);
        return;
      }
      legacyProtocol.current = true;
      setAttempt(payload.attempt);
      setQuestions(payload.questions);
      resyncClock(payload.serverTime);
      setMarked(readFlags(attemptId) ?? {});
      // A pending draft is a whole snapshot, not a patch: merging would
      // resurrect answers the student deliberately cleared.
      const accountId = currentAccount.current;
      const pending = readPending(attemptId, accountId);
      const record = accountId ? await readCbtRecoveryJournal(accountId, attemptId).catch(() => null) : null;
      if (generation !== loadGeneration.current) return;
      if (record) journalRevision.current = record.revision;
      const serverDraft = payload.attempt.savedAnswers ?? {};
      // The account-scoped journal supersedes the browser copy; the copy is
      // the fallback when the journal has no record for this account.
      const localDraft = record?.answers ?? pending ?? serverDraft;
      if (record) {
        try {
          // Three-way reconciliation against the last server-acknowledged
          // draft: local-only edits (including clears) replay as the student
          // made them; competing edits are held for an explicit choice and
          // never overwrite the server's newer answers.
          const reconciliation = compareCbtDrafts(record.confirmedAnswers ?? null, localDraft, serverDraft);
          setConflicts(reconciliation.conflicts);
          flushMerge.current = {
            base: record.confirmedAnswers ?? serverDraft,
            server: serverDraft,
            blocked: new Set(reconciliation.conflicts.map((item) => item.position)),
          };
        } catch {
          // An unreadable copy is not trusted to overwrite anything.
          setConflicts([]);
          flushMerge.current = null;
        }
      } else {
        setConflicts([]);
        flushMerge.current = null;
      }
      setAnswers(localDraft);
      if (pending || record?.pendingDraft) {
        setSaveState('pending');
        setRecoveryNotice(RESTORED_WORK_NOTICE);
      }
      journalWrite({
        paper: { attempt: payload.attempt, questions: payload.questions },
        answers: localDraft,
        confirmedAnswers: serverDraft,
        currentIndex: payload.attempt.questionIndex || 0,
        pendingDraft: record?.pendingDraft ?? (pending ? { answers: pending, questionIndex: payload.attempt.questionIndex || 0, savedAt: Date.now() } : null),
      });
      if (pendingAnswers.current) {
        // Work queued before the protocol was confirmed now has its gate open.
        void flush();
      } else if (record?.pendingDraft || pending) {
        // Restored unconfirmed work becomes live pending work: it syncs on the
        // next connection return, on leaving the tab, or on the student's next
        // action — guarded by the merge above so it can never overwrite newer
        // saved answers. It is not replayed behind the student's back here,
        // because it is still explicitly identified as unconfirmed.
        pendingAnswers.current = localDraft;
        pendingIndex.current = payload.attempt.questionIndex || 0;
      }
      setIndex(Math.max(0, Math.min(payload.attempt.questionIndex || 0, Math.max(0, payload.questions.length - 1))));
      if (payload.attempt.status !== 'in_progress') setClosed(payload.attempt.status);
    } catch (error) {
      if (generation !== loadGeneration.current) return;
      if (journalHydrated.current) {
        // The local copy is already on screen: say so honestly and retry with
        // bounded backoff instead of replacing the paper with an error screen.
        setSaveState('pending');
        setRecoveryNotice('The server could not be reached. Showing the answers saved on this device; they will sync when the connection returns.');
        const retryAttempt = loadAttempts.current + 1;
        if (retryAttempt < DEFAULT_WRITE_BACKOFF.maxAttempts) {
          loadAttempts.current = retryAttempt;
          if (loadRetryTimer.current) clearTimeout(loadRetryTimer.current);
          loadRetryTimer.current = setTimeout(() => {
            loadRetryTimer.current = null;
            void load();
          }, backoffDelayMs(retryAttempt, DEFAULT_WRITE_BACKOFF));
        }
      } else {
        setLoadError(error);
      }
    } finally {
      if (generation === loadGeneration.current) setLoading(false);
    }
  }, [attemptId, journalWrite, resyncClock]);

  useEffect(() => {
    // Restore locally first, reconcile in the background: when this account
    // has a recovery journal for this attempt, the paper and answers render
    // from this device without waiting for the network. load() then confirms
    // protocol, status and deadline with the server and reconciles.
    let cancelled = false;
    void (async () => {
      const accountId = currentAccount.current;
      if (accountId && CBT_UUID.test(accountId) && CBT_UUID.test(attemptId)) {
        const record = await readCbtRecoveryJournal(accountId, attemptId).catch(() => null);
        if (cancelled) return;
        if (record?.paper) {
          journalRevision.current = record.revision;
          journalHydrated.current = true;
          const paper = record.paper as { attempt: CbtAttemptPayload; questions: CbtQuestionPayload[] };
          if (Array.isArray(paper.questions) && paper.questions.length > 0 && paper.attempt && typeof paper.attempt === 'object') {
            setAttempt(paper.attempt);
            setQuestions(paper.questions);
            setAnswers(record.answers);
            setMarked(readFlags(attemptId) ?? {});
            setIndex(Math.max(0, Math.min(record.currentIndex, Math.max(0, paper.questions.length - 1))));
            setLoading(false);
            if (paper.attempt.status !== 'in_progress') setClosed(paper.attempt.status);
            if (record.pendingDraft) {
              setSaveState('pending');
              setRecoveryNotice(RESTORED_WORK_NOTICE);
            }
          }
        }
      }
      if (!cancelled) void load();
    })();
    return () => {
      cancelled = true;
      loadGeneration.current++;
      legacyProtocol.current = false;
    };
  }, [attemptId, load]);

  useEffect(() => {
    document.body.classList.add('er-exam-mode');
    // Ensure the mobile bottom nav / site chrome stay hidden during an exam.
    document.documentElement.classList.add('er-exam-mode');
    return () => {
      document.body.classList.remove('er-exam-mode');
      document.documentElement.classList.remove('er-exam-mode');
    };
  }, []);

  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);

  // The countdown is recomputed from the server deadline on every tick — never
  // by decrementing a counter — so tab suspension, device sleep and refresh are
  // correct by construction. On resume the clock is also re-read immediately
  // (the interval may have been throttled) and the offset is resynchronised
  // with the server clock.
  const resyncFromServer = useCallback(async () => {
    setNow(Date.now());
    resyncClock(await fetchServerClock());
  }, [resyncClock]);

  useEffect(() => {
    const onResume = () => {
      if (document.hidden) return;
      setNow(Date.now());
      void resyncFromServer();
    };
    window.addEventListener('focus', onResume);
    window.addEventListener('online', onResume);
    document.addEventListener('visibilitychange', onResume);
    return () => {
      window.removeEventListener('focus', onResume);
      window.removeEventListener('online', onResume);
      document.removeEventListener('visibilitychange', onResume);
    };
  }, [resyncFromServer]);

  const countdown = useMemo(
    () =>
      computeCbtCountdown({
        expiresAt: attempt?.expiresAt,
        durationMinutes: attempt?.durationMinutes,
        serverOffsetMs,
        deviceNowMs: now,
      }),
    [attempt?.durationMinutes, attempt?.expiresAt, now, serverOffsetMs],
  );
  // `expiresAt` is the server deadline in epoch ms (null only for a genuinely
  // untimed session); `remainingSeconds` derives from it alone.
  const timed = countdown.timed;
  const expiresAt = countdown.deadlineMs;
  const remainingSeconds = countdown.remainingSeconds ?? 0;

  // The clock is heard, not just seen. The ticking timer stays silent
  // (`aria-live="off"` below); a candidate who cannot see it is told once at
  // five minutes and once at one minute through the live region in the bar.
  // The retired pages/CbtPracticePage.tsx had this; the live session page had
  // lost it.
  const [clockNotice, setClockNotice] = useState('');
  useEffect(() => {
    const next = expiresAt === null || remainingSeconds <= 0
      ? ''
      : remainingSeconds <= 60
        ? 'One minute remaining.'
        : remainingSeconds <= 300
          ? 'Five minutes remaining.'
          : '';
    setClockNotice((current) => (current === next ? current : next));
  }, [remainingSeconds, expiresAt]);

  /** Serialize successful writes within this tab; only the newest acknowledgement clears its draft. */
  const flush = useCallback(async function drain() {
    if (!legacyProtocol.current || saveInFlight.current || !pendingAnswers.current) return;
    const generation = loadGeneration.current;
    const snapshot = pendingAnswers.current;
    const snapshotIndex = pendingIndex.current;
    const version = pendingVersion.current;
    // The wire payload is this device's intent, but a position held for an
    // explicit conflict keeps the server's value: a stale whole snapshot can
    // never overwrite answers a newer tab or device saved.
    const merge = flushMerge.current;
    let payload = snapshot;
    if (merge) {
      // The wire payload is the server baseline plus this device's proposals
      // (positions where the student actually changed something since the
      // last acknowledged save — including deliberate clears). A position
      // held for an explicit conflict, and a position this device never
      // changed, keeps the server's value: a stale snapshot can never
      // overwrite answers a newer tab or device saved.
      payload = {};
      for (const key of new Set([...Object.keys(merge.server), ...Object.keys(snapshot), ...Object.keys(merge.base)])) {
        const position = Number(key);
        const localValue = snapshot[position];
        const isProposal = localValue !== merge.base[position];
        const value = merge.blocked.has(key) || !isProposal ? merge.server[position] : localValue;
        if (value !== undefined) payload[position] = value;
      }
    }
    saveInFlight.current = true;
    setSaveState('saving');
    let succeeded = false;
    try {
      const ack = await saveConfiguredCbtDraft(attemptId, payload, snapshotIndex);
      succeeded = true;
      flushAttempts.current = 0;
      // Every acknowledged save resynchronises the countdown offset with the
      // server clock, so a drifting device cannot distort the deadline.
      resyncClock(ack?.serverTime);
      const confirmed = ack?.answers ?? payload;
      if (merge) flushMerge.current = { server: confirmed, base: confirmed, blocked: merge.blocked };
      journalWrite({ confirmedAnswers: confirmed, pendingDraft: null });
      // An old response is not permission to clear pending work after a new
      // paper load or an unmount changed the active protocol.
      if (legacyProtocol.current && generation === loadGeneration.current && version === pendingVersion.current) {
        pendingAnswers.current = null;
        if (clearAcknowledgedPending(attemptId, snapshot)) {
          setSaveState('saved');
          setRecoveryNotice('');
        } else {
          setSaveState('pending');
          setRecoveryNotice('A different browser copy may still be present. Further changes in this tab can overwrite it; check your other tab before continuing.');
        }
      }
    } catch (error) {
      const failure = classifyFailure(error);
      if (failure.kind === 'offline' || failure.kind === 'timeout' || failure.kind === 'server') {
        // Storage may be unavailable; keep the latest in-memory draft and report it as pending.
        setSaveState('pending');
        // Retry the same snapshot with bounded exponential backoff and jitter —
        // the save is idempotent, so a retry after an uncertain response can
        // never duplicate or reorder work. Connectivity returning retries
        // immediately via the 'online' listener below.
        const retryAttempt = flushAttempts.current + 1;
        if (retryAttempt < DEFAULT_WRITE_BACKOFF.maxAttempts) {
          flushAttempts.current = retryAttempt;
          if (flushRetryTimer.current) clearTimeout(flushRetryTimer.current);
          flushRetryTimer.current = setTimeout(() => {
            flushRetryTimer.current = null;
            void drain();
          }, backoffDelayMs(retryAttempt, DEFAULT_WRITE_BACKOFF));
        }
      } else if (failure.kind === 'auth') {
        setSaveState('error');
        setActionError('Your session ended. Your answers are kept on this device. Sign in again to resume this same attempt.');
      } else if (failure.kind === 'forbidden') {
        setSaveState('error');
        setActionError('Your account cannot save this attempt. Keep this page open and contact EduReach if you think this is a mistake.');
      } else {
        setSaveState('error');
      }
    } finally {
      saveInFlight.current = false;
      // Never spin on an error or assume a timed-out request did not commit.
      if (succeeded && pendingAnswers.current && version !== pendingVersion.current) void drain();
    }
  }, [attemptId, journalWrite, resyncClock]);

  const queueSave = useCallback((nextAnswers: Record<number, number>, nextIndex: number, immediate = false) => {
    // Local tracking happens before and regardless of network sync (the
    // recovery journal holds it), but the network flush stays behind the
    // protocol fence in flush().
    if (!legacyProtocol.current && !journalHydrated.current) return;
    pendingAnswers.current = nextAnswers;
    pendingIndex.current = nextIndex;
    pendingVersion.current += 1;
    writePending(attemptId, nextAnswers, currentAccount.current);
    journalWrite({ answers: nextAnswers, currentIndex: nextIndex, pendingDraft: { answers: nextAnswers, questionIndex: nextIndex, savedAt: Date.now() } });
    setSaveState('pending');
    if (saveTimer.current) clearTimeout(saveTimer.current);
    if (immediate) void flush();
    else saveTimer.current = setTimeout(() => { void flush(); }, 900);
  }, [attemptId, flush, journalWrite]);

  useEffect(
    () => () => {
      if (saveTimer.current) clearTimeout(saveTimer.current);
      if (flushRetryTimer.current) clearTimeout(flushRetryTimer.current);
      if (loadRetryTimer.current) clearTimeout(loadRetryTimer.current);
      if (autoSubmitRetryTimer.current) clearTimeout(autoSubmitRetryTimer.current);
    },
    [],
  );

  useEffect(() => {
    const retry = () => {
      // Connectivity returned: retry pending work immediately (a backoff may be
      // pending; it is superseded by this attempt, which resets the budget).
      flushAttempts.current = 0;
      loadAttempts.current = 0;
      if (flushRetryTimer.current) {
        clearTimeout(flushRetryTimer.current);
        flushRetryTimer.current = null;
      }
      if (loadRetryTimer.current) {
        clearTimeout(loadRetryTimer.current);
        loadRetryTimer.current = null;
      }
      // A hall restored from local data reconciles with the server the moment
      // the connection returns.
      if (journalHydrated.current && !legacyProtocol.current) void load();
      if (pendingAnswers.current) void flush();
      // A deadline submission that could not be confirmed retries immediately
      // when the connection returns (idempotent server flow; the in-flight
      // lock and the closed state prevent any duplicate submission).
      if (autoSubmitStarted.current) void submitRunnerRef.current?.('timer');
    };
    window.addEventListener('online', retry);
    return () => window.removeEventListener('online', retry);
  }, [flush, load]);

  useEffect(() => {
    const onHide = () => { if (pendingAnswers.current) void flush(); };
    document.addEventListener('visibilitychange', onHide);
    return () => document.removeEventListener('visibilitychange', onHide);
  }, [flush]);

  const subjectPlan = attempt?.plan || [];
  const visibleMarks = v2Paper ? writer.reviewMarks : marked;
  // Count only questions on this paper so stale local draft keys cannot inflate progress.
  const answeredCount = questions.filter((item) => visibleAnswers[item.position] !== undefined).length;
  const markedCount = questions.filter((item) => Boolean(visibleMarks[item.position])).length;
  const answeredAndMarkedCount = questions.filter((item) => visibleAnswers[item.position] !== undefined && Boolean(visibleMarks[item.position])).length;

  const submit = useCallback(async (reason: 'manual' | 'timer') => {
    if (submitting) return;
    if (sessionActionInFlight.current || !attempt || closed === 'submitted') return;
    if (!legacyProtocol.current && !v2Paper) return;
    sessionActionInFlight.current = true;
    setSubmitting(true);
    setActionError('');
    try {
      if (v2Paper) {
        // v2 submissions use the leased, revision-checked finalization
        // gateway. The server alone confirms that the paper was submitted.
        const outcome = await writer.finalize();
        if (outcome.outcome === 'submitted' || outcome.outcome === 'replayed' || outcome.outcome === 'already_submitted') {
          trackEvent('cbt_submit', { metadata: { examId: attempt.examId } });
          setClosed('submitted');
          navigateInApp(`/cbt/results/${encodeURIComponent(attempt.id)}`, { replace: true });
          return;
        }
        if (outcome.outcome === 'expired') {
          setClosed('expired');
          setActionError(reason === 'timer'
            ? 'Time is up. The server did not confirm a submission, so nothing was submitted.'
            : outcome.message);
          return;
        }
        if (outcome.outcome === 'closed') {
          setClosed('expired');
          setActionError(outcome.message);
          return;
        }
        setActionError(outcome.message);
        return;
      }
      journalWrite({ pendingSubmission: true });
      await submitConfiguredCbt(attempt.id, answers);
      // The server confirmed the submission and the result is stored (inside
      // submitConfiguredCbt): only now is the recovery data cleared.
      const doneAccountId = currentAccount.current;
      if (doneAccountId) void clearCbtRecoveryJournal(doneAccountId, attempt.id);
      writePending(attempt.id, null);
      // AN-1: attempt completion is the denominator for cbt_start. Only a
      // submission the server accepted is counted, so a failed or expired
      // attempt never inflates the funnel.
      trackEvent('cbt_submit', { metadata: { examId: attempt.examId } });
      setClosed('submitted');
      navigateInApp(`/cbt/results/${encodeURIComponent(attempt.id)}`, { replace: true });
    } catch (error) {
      const failure = classifyFailure(error);
      if (failure.kind === 'not-found' || /expired/i.test(String((error as Error)?.message || ''))) {
        setClosed('expired');
        setActionError(reason === 'timer'
          ? 'Time is up. The examination was closed and nothing was submitted.'
          : 'This attempt had already expired, so nothing was submitted.');
      } else if (failure.kind === 'offline' || failure.kind === 'timeout' || failure.kind === 'server') {
        setActionError(reason === 'timer'
          ? 'Time is up. The submission could not be confirmed and will be retried automatically; keep this page open.'
          : 'Your submission could not be confirmed. Keep this page open, check your connection and your results before trying again.');
        // The submit endpoint is idempotent (a retry returns the stored result),
        // so the same submission is retried with bounded backoff and jitter
        // instead of abandoning the paper at the deadline.
        scheduleSubmitRetryRef.current?.(reason);
      } else {
        setActionError(userFacingError(error, 'Your paper could not be submitted. Please try again.'));
      }
    } finally {
      sessionActionInFlight.current = false;
      setSubmitting(false);
    }
  }, [answers, attempt, closed, journalWrite, submitting, v2Paper, writer]);

  // Retries of an unconfirmed submission go through refs so the newest closure
  // (with the latest answers and state) is always the one that runs.
  const submitRunnerRef = useRef<((reason: 'manual' | 'timer') => void) | null>(null);
  useEffect(() => {
    submitRunnerRef.current = (reason) => {
      void submit(reason);
    };
  }, [submit]);
  const scheduleSubmitRetryRef = useRef<((reason: 'manual' | 'timer') => void) | null>(null);
  const scheduleSubmitRetry = useCallback((reason: 'manual' | 'timer') => {
    const attempt = autoSubmitAttempts.current + 1;
    if (attempt >= DEFAULT_WRITE_BACKOFF.maxAttempts) return;
    autoSubmitAttempts.current = attempt;
    if (autoSubmitRetryTimer.current) clearTimeout(autoSubmitRetryTimer.current);
    autoSubmitRetryTimer.current = setTimeout(() => {
      autoSubmitRetryTimer.current = null;
      void submitRunnerRef.current?.(reason);
    }, backoffDelayMs(attempt, DEFAULT_WRITE_BACKOFF));
  }, []);
  useEffect(() => {
    scheduleSubmitRetryRef.current = scheduleSubmitRetry;
  }, [scheduleSubmitRetry]);

  // Time expired: stop the session exactly once, and never show negative time.
  // The submission travels the idempotent server flow; a network failure at
  // zero schedules a bounded retry (see the submit handler) rather than
  // abandoning the paper.
  useEffect(() => {
    if (!attempt || closed || loading) return;
    if (timed && remainingSeconds === 0 && !autoSubmitStarted.current) {
      autoSubmitStarted.current = true;
      void submit('timer');
    }
  }, [attempt, closed, loading, remainingSeconds, submit, timed]);

  const endTest = useCallback(async () => {
    if (sessionActionInFlight.current) return;
    if (!legacyProtocol.current) return;
    sessionActionInFlight.current = true;
    setSubmitting(true);
    setActionError('');
    try {
      if (pendingAnswers.current) writePending(attemptId, pendingAnswers.current, currentAccount.current);
      await abandonConfiguredCbt(attemptId);
      // The server confirmed the closure; the recovery data has served its
      // purpose and goes only now.
      const doneAccountId = currentAccount.current;
      if (doneAccountId) void clearCbtRecoveryJournal(doneAccountId, attemptId);
      writePending(attemptId, null);
      setClosed('cancelled');
      navigateInApp(attempt?.mode === 'practice' ? '/cbt?ended=practice' : '/cbt?ended=mock', { replace: true });
    } catch (error) {
      setActionError(userFacingError(error, 'The test could not be ended. Check your connection and try again.'));
    } finally {
      sessionActionInFlight.current = false;
      setSubmitting(false);
    }
  }, [attempt?.mode, attemptId, journalWrite]);

  /** A conflicted position resolved by an explicit click: this device's value stands. */
  const resolveConflict = useCallback((position: string) => {
    setConflicts((current) => current.filter((item) => item.position !== position));
    if (flushMerge.current) {
      const blocked = new Set([...flushMerge.current.blocked].filter((item) => item !== position));
      flushMerge.current = { server: flushMerge.current.server, base: flushMerge.current.base, blocked };
    }
  }, []);

  /** Explicit bulk choice: keep every answer made on this device and save it. */
  const resolveConflictsKeepDevice = useCallback(() => {
    setConflicts([]);
    if (flushMerge.current) flushMerge.current = { server: flushMerge.current.server, base: flushMerge.current.base, blocked: new Set() };
    queueSave(answers, index);
  }, [answers, index, queueSave]);

  /** Explicit bulk choice: use the answers saved to the account; device values stand down. */
  const resolveConflictsUseSaved = useCallback(() => {
    const merge = flushMerge.current;
    setConflicts([]);
    if (!merge) return;
    flushMerge.current = { server: merge.server, base: merge.base, blocked: new Set() };
    const next = { ...answers };
    for (const item of conflicts) {
      const key = Number(item.position);
      const saved = merge.server[key];
      if (saved === undefined) delete next[key];
      else next[key] = saved;
    }
    setAnswers(next);
    // Any other unconfirmed intent is re-queued as one explicit snapshot.
    queueSave(next, index);
  }, [answers, conflicts, index, queueSave]);

  const choose = useCallback((optionIndex: number) => {
    if (closed) return;
    if (v2Paper) {
      if ((!timed || remainingSeconds > 0) && questions[index]) {
        void writer.choose(questions[index], optionIndex);
      }
      return;
    }
    if (!legacyProtocol.current && !journalHydrated.current) return;
    // An explicit click on a conflicted question is the student's explicit
    // choice: that position stops being held and this device's value stands.
    const position = String(questions[index]?.position ?? '');
    if (position && conflicts.some((item) => item.position === position)) resolveConflict(position);
    setAnswers((current) => {
      const next = { ...current, [questions[index].position]: optionIndex };
      queueSave(next, index);
      return next;
    });
  }, [closed, conflicts, index, questions, queueSave, remainingSeconds, resolveConflict, timed, v2Paper, writer]);

  const clearAnswer = useCallback(() => {
    if (closed) return;
    if (v2Paper) { if ((!timed || remainingSeconds > 0) && questions[index]) void writer.choose(questions[index], null); return; }
    if (!legacyProtocol.current && !journalHydrated.current) return;
    const position = String(questions[index]?.position ?? '');
    if (position && conflicts.some((item) => item.position === position)) resolveConflict(position);
    setAnswers((current) => {
      const next = { ...current };
      delete next[questions[index].position];
      queueSave(next, index);
      return next;
    });
  }, [closed, conflicts, index, questions, queueSave, remainingSeconds, resolveConflict, timed, v2Paper, writer]);

  const goTo = useCallback((nextIndex: number) => {
    if (nextIndex < 0 || nextIndex >= questions.length) return;
    setIndex(nextIndex);
    if (attempt) queueSave(pendingAnswers.current || answers, nextIndex, true);
  }, [answers, attempt, queueSave, questions.length]);

  const toggleMark = useCallback((position: number) => {
    if (v2Paper) {
      const question = questions.find((item) => item.position === position);
      if (!question || writer.phase !== 'active' || writer.busy || writer.rows.some((row) => ['pending', 'conflicted', 'closed'].includes(row.status)) || (timed && remainingSeconds <= 0)) return;
      void writer.markForReview(question, !writer.reviewMarks[position]);
      return;
    }
    setMarked((current) => {
      const next = { ...current, [position]: !current[position] };
      writeFlags(attemptId, next);
      return next;
    });
  }, [attemptId, questions, remainingSeconds, timed, v2Paper, writer]);

  // Shortcuts are optional; when enabled, mappings are A–D=answer, N/P=next/previous,
  // R=review mark, S=submit confirmation and Y=calculator (when server-permitted).
  useEffect(() => {
    if (!shortcutsEnabled || confirmKind || calcOpen || paletteOpen || loading || loadError || !attempt || !questions[index]) return;
    const onKey = (event: KeyboardEvent) => {
      const target = event.target instanceof HTMLElement ? event.target : null;
      if (!isCbtShortcutContextSafe(target, event)) return;
      const action = resolveCbtShortcut(event.key, attempt.calculatorAllowed);
      if (!action) return;
      if (action.type === 'answer' && action.option < questions[index].options.length) choose(action.option);
      else if (action.type === 'next') goTo(index + 1);
      else if (action.type === 'previous') goTo(index - 1);
      else if (action.type === 'review') toggleMark(questions[index].position);
      else if (action.type === 'submit') setConfirmKind('submit');
      else if (action.type === 'calculator') setCalcOpen(true);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [attempt, calcOpen, choose, confirmKind, goTo, index, loadError, loading, paletteOpen, questions, shortcutsEnabled, toggleMark]);

  const unansweredDialog = useRef<HTMLDialogElement | null>(null);

  useEffect(() => {
    if (confirmKind === 'submit' && submitDialog.current && !submitDialog.current.open) submitDialog.current.showModal();
    if (confirmKind === 'end' && endDialog.current && !endDialog.current.open) endDialog.current.showModal();
    if (confirmKind === 'unanswered' && unansweredDialog.current && !unansweredDialog.current.open) unansweredDialog.current.showModal();
  }, [confirmKind]);

  const bySubject = useMemo(() => {
    const groups = new Map<string, CbtQuestionPayload[]>();
    questions.forEach((question) => {
      const list = groups.get(question.subject) || [];
      list.push(question);
      groups.set(question.subject, list);
    });
    return Array.from(groups.entries());
  }, [questions]);

  // Compact student identity (initials) - never push the question content aside.
  const studentInitials = useMemo(() => {
    const name = (user?.name || 'Student').trim();
    const parts = name.split(/\s+/).filter(Boolean);
    if (parts.length >= 2) return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase();
    return (parts[0]?.slice(0, 2) || 'ST').toUpperCase();
  }, [user?.name]);
  const studentDisplayName = useMemo(() => {
    const name = (user?.name || 'Student').trim();
    const parts = name.split(/\s+/).filter(Boolean);
    return parts.length > 2 ? `${parts[0]} ${parts[parts.length - 1][0]}.` : name;
  }, [user?.name]);


  if (loading) {
    return (
      <div className="er-exam-shell">
        <ConnectionBanner />
        <div className="er-exam-loading" role="status">
          <WaveLoader decorative />
          <span>Preparing your paper…</span>
          {loadPhase === 'stalled' && (
            <button type="button" className="hub-outline-btn" onClick={() => void load()}>
              Try again
            </button>
          )}
        </div>
        <SiteFooter />
      </div>
    );
  }

  if (v2Paper && user?.id?.toLowerCase() !== v2Owner) {
    return <div className="er-exam-shell"><div className="er-exam-centred" role="alert">The signed-in account changed. Reopen the attempt with the original account; local work is preserved.</div><SiteFooter /></div>;
  }

  if (loadError || !attempt) {
    return (
      <div className="er-exam-shell">
        <ConnectionBanner />
        <div className="er-exam-centred">
          {loadError instanceof CbtProtocolUnavailableError ? (
            <div className="er-state er-state-error" role="alert">
              <div><strong>This CBT session cannot be opened safely</strong><p>{loadError instanceof CbtJournalStorageError ? 'Browser storage is unavailable or requires review.' : 'The session protocol is unavailable.'} Keep local work and contact EduReach.</p></div>
              <a className="hub-outline-btn" href="/cbt">Back to the CBT Centre</a>
            </div>
          ) : (
            <ErrorState error={loadError} onRetry={() => void load()} action={<a className="hub-outline-btn" href="/cbt">Back to the CBT Centre</a>} />
          )}
        </div>
        <SiteFooter />
      </div>
    );
  }

  if (closed || attempt.status !== 'in_progress') {
    const state = closed || attempt.status;
    return (
      <div className="er-exam-shell">
        <div className="er-exam-centred">
          <div className="er-exam-closed" role="status">
            <CheckCircle2 size={26} aria-hidden="true" />
            <h1>
              {state === 'submitted' ? 'Your paper was submitted' :
                state === 'expired' ? 'The time for this paper ran out' :
                  'This session was ended'}
            </h1>
            <p>
              {state === 'submitted'
                ? 'The result is ready.'
                : state === 'expired'
                  ? 'An examination is scored within its own time, so nothing was submitted. You can start a fresh session whenever you are ready.'
                  : 'Answers you had saved are kept with the session. Practice sessions can be restarted, and an examination record stays in your history.'}
            </p>
            <div className="er-exam-closed-actions">
              <a className="hub-primary-btn" href={`/cbt/results/${encodeURIComponent(attempt.id)}`}>View result</a>
              <a className="hub-outline-btn" href="/cbt">Back to the CBT Centre</a>
            </div>
          </div>
        </div>
        <SiteFooter />
      </div>
    );
  }

  const question = questions[index];
  const selected = visibleAnswers[question?.position];
  const isMarked = Boolean(visibleMarks[question?.position]);
  const timeAlmostUp = countdown.timeAlmostUp;
  const progressPercent = countdown.progressPercent;
  const isLastQuestion = index === questions.length - 1;
  const unansweredCount = questions.length - answeredCount;
  const v2SubmittingBlocked = Boolean(v2Paper && (writer.phase !== 'active' || (timed && remainingSeconds <= 0) || writer.rows.some(row => ['pending', 'conflicted', 'closed'].includes(row.status))));
  // A pending answer means the server has not confirmed the last change. Do not
  // let a candidate stack another answer on top of it: review the pending row
  // first (the same rule the submit control already enforces).
  const v2OptionBlocked = Boolean(
    v2Paper &&
      (writer.phase !== 'active' ||
        (timed && remainingSeconds <= 0) ||
        writer.rows.some(row => ['pending', 'conflicted', 'closed'].includes(row.status))),
  );
  const currentSubjectEntry = subjectPlan.length > 1
    ? subjectPlan.find((plan) => question?.position >= plan.first && question?.position <= plan.last)
    : null;
  const togglePad = () => {
    setPadOpen((current) => {
      const next = !current;
      try { localStorage.setItem('edureach-cbt-jamb-pad', String(next)); } catch { /* preference is page-local */ }
      return next;
    });
  };
  // JAMB lets a candidate submit from any question (with confirmation);
  // the unanswered warning still intervenes first when answers are missing.
  function openSubmitFlow() {
    if (v2SubmittingBlocked || submitting) return;
    setConfirmKind(unansweredCount > 0 ? 'unanswered' : 'submit');
  }
  function handlePrimaryAction() {
    if (isLastQuestion) {
      // Final question: check for unanswered before confirming.
      if (unansweredCount > 0) {
        setConfirmKind('unanswered');
      } else {
        setConfirmKind('submit');
      }
    } else {
      goTo(index + 1);
    }
  }

  return (
    <div className="er-exam-shell">
      <ConnectionBanner />

      <header className="er-exam-bar">
        <div className="er-exam-bar-left">
          <div className="er-exam-candidate" aria-label={`Candidate ${studentDisplayName}, ${attempt.mode === 'mock' ? 'mock examination' : 'practice'}${attempt.programme ? `, ${attempt.programme}` : ''}`}>
            <div className="er-exam-candidate-avatar" aria-hidden="true">{studentInitials}</div>
            <div className="er-exam-candidate-meta">
              <strong>{studentDisplayName}</strong>
              <span>
                {attempt.mode === 'mock' ? 'Mock examination' : 'Practice'}
                {attempt.programme ? ` · ${attempt.programme}` : ''}
              </span>
            </div>
          </div>
        </div>

        <div className="er-exam-bar-controls">
          <div className="er-exam-timer" role="timer" aria-live="off" aria-label={timed ? `${formatClock(remainingSeconds)} remaining` : 'No time limit'}>
            <Clock3 size={15} aria-hidden="true" />
            <b className={timeAlmostUp ? 'is-critical' : ''}>{timed ? formatClock(remainingSeconds) : 'No limit'}</b>
            <span>{timed ? 'remaining' : 'time limit'}</span>
            {timed && <i className="er-exam-timer-track" aria-hidden="true"><span style={{ width: `${progressPercent}%` }} /></i>}
          </div>

          {/* Threshold announcements only; the ticking clock itself stays silent. */}
          <span className="er-visually-hidden" role="status">{clockNotice}</span>

          <button type="button" className="er-exam-tool" onClick={() => attempt.calculatorAllowed && setCalcOpen(true)} disabled={!attempt.calculatorAllowed} aria-label={attempt.calculatorAllowed ? 'Open permitted calculator' : 'Calculator unavailable for this examination'} title={attempt.calculatorAllowed ? 'Calculator permitted by examination settings' : 'Calculator not permitted by examination settings'}>
            <Calculator size={15} /> <span className="er-exam-tool-label">{attempt.calculatorAllowed ? 'Calculator' : 'Calculator unavailable'}</span>
          </button>
          <button type="button" className="er-exam-tool" onClick={() => setPaletteOpen((current) => !current)} aria-expanded={paletteOpen} aria-controls="er-exam-question-navigator" aria-label="Toggle question navigator">
            <Grid3X3 size={15} /> <span className="er-exam-tool-label">Questions</span>
          </button>
          <button type="button" className="er-exam-tool" onClick={togglePad} aria-expanded={padOpen} aria-controls="er-exam-jamb-pad" aria-label="Toggle JAMB 8-key pad" title="JAMB 8-key pad: A–E answer · P previous · N next · S submit · R clear">
            <Keyboard size={15} /> <span className="er-exam-tool-label">JAMB pad</span>
          </button>
          <button type="button" className="er-exam-end" style={{ backgroundColor: '#B14933', color: '#ffffff', border: '2px solid #8f3727', boxShadow: '0 2px 8px rgba(0,0,0,0.22)', minHeight: 40, padding: '8px 14px', borderRadius: 8 }} onClick={() => setConfirmKind('end')} disabled={Boolean(v2Paper)} aria-label="End test" title={v2Paper ? 'Ending without submitting is unavailable for this attempt' : undefined}>
            <LogOut size={15} /> <span className="er-exam-tool-label">End Test</span>
          </button>
        </div>
      </header>

      <main className="er-exam-main">
        {recoveryNotice && !v2Paper && <p className="hub-form-error" role="note">{recoveryNotice}</p>}
        {conflicts.length > 0 && !v2Paper && (
          <div className="hub-form-error" role="note">
            <p>
              {conflicts.length === 1 ? 'Question' : 'Questions'} {conflicts.map((item) => item.position).join(', ')}{' '}
              {conflicts.length === 1 ? 'has' : 'have'} two different answers: this device and your saved account. Re-select an answer to confirm it, or choose which answers to keep before submitting.
            </p>
            <p>
              <button type="button" className="hub-outline-btn" onClick={resolveConflictsKeepDevice}>Keep this device&apos;s answers</button>{' '}
              <button type="button" className="hub-outline-btn" onClick={resolveConflictsUseSaved}>Use the saved account answers</button>
            </p>
          </div>
        )}
        {v2Paper && <section aria-label="Writing session and recovery" className="hub-form-error">
          <p role="status">{writer.phase === 'loading' ? 'Confirming writing session…' : writer.phase === 'active' ? 'Writing session confirmed by the server.' : 'Writing is paused.'} {writer.message}</p>
          <p>Submit when the writing session is confirmed and every answer is saved. Ending this attempt without submitting is unavailable. Another device’s offline journal cannot be discovered automatically: export it there first, then take over here and import the recovery file for review. Exporting never deletes the old device’s pending answers.</p>
          {writer.phase !== 'active' && writer.hasSnapshot && <section aria-label="Read-only recovery preview">
            <h2>Read-only recovery preview</h2>
            <p>These are the last confirmed server answers, not confirmation that pending local work is saved. Review unsaved answers separately below.</p>
            <ol>{questions.map(item => <li key={item.id}>{item.text}: {visibleAnswers[item.position] === undefined ? 'No answer' : item.options[visibleAnswers[item.position]]}</li>)}</ol>
          </section>}
          {timed && remainingSeconds <= 0 && <p>Time has expired; no further answers can be entered. Pending work remains in this browser.</p>}
          {writer.phase !== 'expired' && <button type="button" className="hub-outline-btn" disabled={writer.busy || writer.phase === 'loading'} onClick={() => { if (window.confirm('Take over writing on this tab? Any other active writer will be revoked. Unsaved work on other devices must be reviewed separately.')) void writer.takeover(); }}>Take over writing</button>}
          {(writer.phase === 'error' || (writer.phase === 'active' && writer.rows.some(row => row.status === 'pending'))) && <button type="button" className="hub-outline-btn" disabled={writer.busy} onClick={() => writer.phase === 'error' ? void load() : void writer.retry()}>Retry connection</button>}
          {writer.rows.some(row => row.status === 'pending') && <button type="button" className="hub-outline-btn" disabled={writer.busy} onClick={() => void writer.exportRecovery().then(packet => {
            const blob = new Blob([JSON.stringify(packet, null, 2)], { type: 'application/json' });
            const url = URL.createObjectURL(blob); const link = document.createElement('a');
            link.href = url; link.download = `edureach-cbt-recovery-${attempt.id}.json`; link.click(); URL.revokeObjectURL(url);
          }).catch(() => setActionError('The recovery file could not be created. Pending answers remain on this device.'))}>Export device-only pending answers</button>}
          <label>Import a recovery file from another device <input type="file" accept="application/json,.json" disabled={writer.busy || writer.phase !== 'active'} onChange={event => {
            const file = event.currentTarget.files?.[0]; event.currentTarget.value = '';
            if (!file) return;
            void file.text().then(text => writer.importRecovery(text)).catch(() => setActionError('Recovery file could not be reviewed. Keep the file and the original device journal unchanged.'));
          }} /></label>
          {writer.recovery.map(item => {
            const question = questions[item.position - 1];
            const label = (value: number | null) => value === null ? 'No answer' : question?.options[value] ?? 'Unavailable';
            const exact = item.reviewedRevision === item.expectedRevision && item.serverAnswer === item.baseAnswer;
            return <div key={item.sourceOperationKey}>
              <p>Recovery item for question {item.position}: device-only answer {label(item.selected)}; its original saved base was {label(item.baseAnswer)} at revision {item.expectedRevision}. Current server answer is {label(item.serverAnswer)} at revision {item.reviewedRevision}. {item.alreadyRecovered ? 'This source operation was already recovered on this device.' : exact ? 'The operation identity and base version still match.' : 'The version or saved answer changed; recovery must be applied as a new answer after review.'}</p>
              {!item.alreadyRecovered && <button type="button" className="hub-outline-btn" disabled={writer.busy || writer.phase !== 'active'} onClick={() => {
                if (exact) void writer.applyRecovery(item.sourceOperationKey, false);
                else if (window.confirm(`Apply this device-only answer over the currently confirmed answer for question ${item.position}? This creates a new versioned operation and does not change the exam deadline.`)) void writer.applyRecovery(item.sourceOperationKey, true);
              }}>{exact ? 'Recover this pending operation' : 'Apply as a new answer'}</button>}
              {item.alreadyRecovered && <button type="button" className="hub-outline-btn" onClick={() => writer.clearRecovery()}>Close recovery review</button>}
            </div>;
          })}
          {writer.recovery.length > 0 && <button type="button" className="hub-outline-btn" disabled={writer.busy} onClick={() => writer.clearRecovery()}>Close recovery review</button>}
          {writer.rows.filter(row => row.status === 'pending' || row.status === 'conflicted' || row.status === 'closed').map(row => {
            const item = questions[row.position - 1];
            const label = (value: number | null) => value === null ? 'No answer' : item?.options[value] ?? 'Unavailable';
            return <div key={row.operationKey}>
              <p>Question {row.position}: local answer {label(row.selected)} — {row.status === 'pending' ? 'not confirmed saved; review required if the session changed' : row.status === 'closed' ? 'attempt closed; not saved' : `server answer ${label(row.lastServerAnswer)} (revision ${row.lastServerRevision})`}.</p>
              {row.status === 'pending' && writer.phase === 'active' && <button type="button" className="hub-outline-btn" disabled={writer.busy} onClick={() => void writer.review(row.operationKey)}>Review this pending answer</button>}
              {row.status === 'conflicted' && writer.phase === 'active' && <>
                <button type="button" className="hub-outline-btn" disabled={writer.busy} onClick={() => void writer.resolve(row, 'server')}>Keep server answer</button>
                <button type="button" className="hub-outline-btn" disabled={writer.busy} onClick={() => void writer.resolve(row, 'local')}>Apply my local answer</button>
              </>}
            </div>;
          })}
        </section>}

        {subjectPlan.length > 1 && (
          <div
            className="er-exam-subject-tabs"
            role="tablist"
            aria-label="Exam subjects"
            aria-orientation="horizontal"
            onKeyDown={handleSubjectTabKeys}
          >
            {subjectPlan.map((entry) => {
              const answeredInBlock = questions.filter((item) =>
                item.position >= entry.first && item.position <= entry.last && visibleAnswers[item.position] !== undefined
              ).length;
              const current = Boolean(question && question.position >= entry.first && question.position <= entry.last);
              return (
                <button
                  key={entry.subject}
                  type="button"
                  role="tab"
                  aria-selected={current}
                  tabIndex={current ? 0 : -1}
                  className={current ? 'er-exam-subject-tab is-current' : 'er-exam-subject-tab'}
                  onClick={() => goTo(entry.first - 1)}
                >
                  <span>{entry.subject}</span>
                  <small>{answeredInBlock}/{entry.questions} answered</small>
                </button>
              );
            })}
          </div>
        )}
        <div className="er-exam-layout">
          <div className="er-exam-paper">
          <div className="er-exam-question-head">
            <div className="er-exam-subject-context">
              <span className="er-exam-subject-name er-exam-subject-pill">{(question?.subject || '').toUpperCase()}</span>
              {currentSubjectEntry ? (
                <span className="er-exam-position">
                  {currentSubjectEntry.subject} · Question {question.position - currentSubjectEntry.first + 1} of {currentSubjectEntry.questions}
                  <em> · Question {index + 1} of {questions.length}</em>
                </span>
              ) : (
                <span className="er-exam-position">
                  Question {index + 1} of {questions.length}
                </span>
              )}
            </div>
            <span className="er-exam-save-state" role="status">
              {v2Paper ? (
                writer.rows.some(row => row.status === 'conflicted')
                  ? 'review required'
                  : writer.rows.some(row => row.status === 'pending' || row.status === 'closed')
                    ? 'not yet saved'
                    : writer.phase !== 'active'
                      ? 'writing paused'
                      : writer.rows.some(row => row.status === 'acknowledged' || row.status === 'resolved-server' || row.status === 'superseded')
                        ? 'saved'
                        : ''
              ) : <>
                {saveState === 'saving' && <><WaveLoader variant="inline" decorative /> saving…</>}
                {saveState === 'saved' && <span className="er-visually-hidden">saved</span>}
                {saveState === 'pending' && <><AlertTriangle size={13} /> not yet saved; keep this page open</>}
                {saveState === 'error' && <><AlertTriangle size={13} /> not saved</>}
              </>}
            </span>
          </div>

          <article className="er-exam-question">
            <div className="er-exam-shortcut-help" aria-label="Keyboard shortcut instructions">
              <label><input type="checkbox" checked={shortcutsEnabled} onChange={(event) => { setShortcutsEnabled(event.target.checked); try { localStorage.setItem('edureach-cbt-shortcuts-enabled', String(event.target.checked)); } catch { /* preference is page-local */ } }} /> Enable keyboard shortcuts</label>
              {shortcutsEnabled && <span>A–E answer · N/P next or previous · R mark for review · S open submit confirmation · Y calculator only when permitted. The on-screen JAMB pad (top bar) mirrors the JAMB 8-key device. Shortcuts pause in fields, dialogs, and interactive controls.</span>}
            </div>
            {question?.sharedPassage && <section className="er-exam-shared-passage" aria-label="Shared reading passage"><h2>Reading passage</h2><p>{question.sharedPassage}</p></section>}
            {question?.figures?.map((figure, figureIndex) => <CbtFigure key={`${question.id}-figure-${figureIndex}`} figure={figure} index={figureIndex} />)}
            <h1>{question?.text}</h1>
            <div className="er-exam-options" role="radiogroup" aria-label="Answer options">
              {question?.options.map((option, optionIndex) => {
                const letter = String.fromCharCode(65 + optionIndex);
                const isSelected = selected === optionIndex;
                return (
                  <button
                    key={letter}
                    type="button"
                    role="radio"
                    aria-checked={isSelected}
                    disabled={v2OptionBlocked}
                    className={isSelected ? 'er-exam-option is-selected' : 'er-exam-option'}
                    onClick={() => choose(optionIndex)}
                  >
                    <span className="er-exam-option-letter">{letter}</span>
                    <span className="er-exam-option-text">{option}</span>
                    {isSelected && <CheckCircle2 size={16} className="er-exam-option-check" aria-hidden="true" />}
                  </button>
                );
              })}
            </div>
          </article>

          <div className="er-exam-question-actions">
            <button
              type="button"
              className="er-exam-ghost"
              onClick={() => goTo(index - 1)}
              disabled={index === 0}
              aria-label={index === 0 ? 'Previous question — you are on the first question' : 'Previous question'}
              title={index === 0 ? 'You are on the first question' : undefined}
            >
              <ArrowLeft size={15} /> Previous
            </button>
            <button
              type="button"
              className={isMarked ? 'er-exam-mark is-on' : 'er-exam-mark'}
              aria-pressed={isMarked}
              onClick={() => toggleMark(question.position)}
              disabled={Boolean(v2Paper && (writer.phase !== 'active' || writer.busy || writer.rows.some((row) => ['pending', 'conflicted', 'closed'].includes(row.status)))) || Boolean(timed && remainingSeconds <= 0)}
              title={v2Paper ? 'Review markers are saved with the active server writing session.' : 'Review marker is saved in this browser for legacy sessions.'}
            >
              <Flag size={15} /> {isMarked ? 'Marked for review' : 'Mark for review'}
            </button>
            {selected !== undefined && (
              <button type="button" className="er-exam-ghost" onClick={clearAnswer} disabled={v2OptionBlocked}>
                <Eraser size={15} /> Clear answer
              </button>
            )}
            {isLastQuestion ? (
              <button type="button" className="er-exam-next er-exam-submit-primary" disabled={v2SubmittingBlocked || submitting} title={v2SubmittingBlocked ? 'Submit after every answer is saved and the writing session is active.' : undefined} onClick={handlePrimaryAction}>
                Submit Examination <Send size={15} />
              </button>
            ) : (
              <button type="button" className="er-exam-next" onClick={handlePrimaryAction}>
                Next <ArrowRight size={15} />
              </button>
            )}
            {!isLastQuestion && (
              <button type="button" className="er-exam-submit-anytime" disabled={v2SubmittingBlocked || submitting} title={v2SubmittingBlocked ? 'Submit after every answer is saved and the writing session is active.' : undefined} onClick={openSubmitFlow}>
                <Send size={15} /> Submit
              </button>
            )}
          </div>

          {actionError && <div className="hub-form-error" role="alert">{actionError}</div>}
        </div>
          <aside id="er-exam-question-navigator" className={paletteOpen ? 'er-exam-palette is-open' : 'er-exam-palette'} aria-label="Question navigator">
            <div className="er-exam-palette-head">
              <strong>Question navigator</strong>
              <button type="button" className="er-exam-palette-close" onClick={() => setPaletteOpen(false)} aria-label="Close navigator"><X size={16} /></button>
            </div>
            <p className="er-exam-palette-legend">
              <span className="is-answered">{answeredCount} answered</span>
              <span className="is-unanswered">{questions.length - answeredCount} unanswered</span>
              {markedCount > 0 && <span className="is-marked">{markedCount} marked</span>}
              {answeredAndMarkedCount > 0 && <span className="is-both">{answeredAndMarkedCount} answered + marked</span>}
            </p>
            {bySubject.map(([subject, list]) => (
              <div key={subject} className="er-exam-palette-group">
                <h3>{subject}</h3>
                <div className="er-exam-palette-grid">
                  {list.map((item, subjectIndex) => {
                    const position = item.position;
                    const isAnswered = visibleAnswers[position] !== undefined;
                    const isMarkedItem = Boolean(visibleMarks[position]);
                    const isCurrent = item.position === question?.position;
                    const classes = ['er-exam-palette-cell'];
                    if (isAnswered) classes.push('is-answered');
                    else classes.push('is-unanswered');
                    if (isMarkedItem) classes.push('is-marked');
                    if (isCurrent) classes.push('is-current');
                    return (
                      <button
                        key={position}
                        type="button"
                        className={classes.join(' ')}
                        aria-current={isCurrent ? 'true' : undefined}
                        aria-label={'Question ' + (subjectIndex + 1) + ' of ' + list.length + ' in ' + subject + (isCurrent ? ', current question' : '') + ', ' + (isAnswered ? 'answered' : 'unanswered') + (isMarkedItem ? ', marked for review' : '')}
                        onClick={() => { goTo(questions.indexOf(item)); setPaletteOpen(false); }}
                      >
                        {subjectIndex + 1}
                      </button>
                    );
                  })}
                </div>
              </div>
            ))}
            <button type="button" className="hub-primary-btn er-exam-palette-submit" disabled={v2SubmittingBlocked || submitting} title={v2SubmittingBlocked ? 'Submit after every answer is saved and the writing session is active.' : undefined} onClick={() => { setPaletteOpen(false); setConfirmKind('submit'); }}>
              <Send size={15} /> Submit paper
            </button>
          </aside>
        </div>
      </main>

      {/* Unanswered questions warning: return or submit anyway. */}
      <dialog
        ref={unansweredDialog}
        className="er-confirm"
        onClose={() => setConfirmKind((current) => current === 'unanswered' ? null : current)}
        aria-labelledby="er-unanswered-title"
      >
        <div className="er-confirm-body">
          <h2 id="er-unanswered-title">You have {unansweredCount} unanswered question{unansweredCount === 1 ? '' : 's'}</h2>
          <p>
            You have answered <strong>{answeredCount}</strong> of <strong>{questions.length}</strong> questions.
            {markedCount > 0 && <> <strong>{markedCount}</strong> question{markedCount === 1 ? '' : 's'} marked for review.</>}
            Unanswered questions score zero.
          </p>
          <div className="er-confirm-actions">
            <button
              type="button"
              className="hub-outline-btn"
              onClick={() => { setConfirmKind(null); unansweredDialog.current?.close(); }}
            >
              Return to questions
            </button>
            <button
              type="button"
              className="hub-primary-btn"
              onClick={() => {
                setConfirmKind(null);
                unansweredDialog.current?.close();
                setConfirmKind('submit');
              }}
            >
              Submit anyway
            </button>
          </div>
        </div>
      </dialog>

      {/* Final submit confirmation: concise, states what happens next. */}
      <dialog
        ref={submitDialog}
        className="er-confirm"
        onClose={() => setConfirmKind((current) => current === 'submit' ? null : current)}
        aria-labelledby="er-submit-title"
      >
        <div className="er-confirm-body">
          <h2 id="er-submit-title">Submit examination?</h2>
          <p>
            You have answered <strong>{answeredCount}</strong> of <strong>{questions.length}</strong> questions.
            {markedCount > 0 && <> <strong>{markedCount}</strong> marked for review.</>}
          </p>
          <p>
            Once submitted, you cannot return to this examination.
            {unansweredCount > 0 && <> Unanswered questions will score zero.</>}
          </p>
          <div className="er-confirm-actions">
            <button type="button" className="hub-outline-btn" onClick={() => { setConfirmKind(null); submitDialog.current?.close(); }}>Cancel</button>
            <button
              type="button"
              className="hub-primary-btn"
              disabled={submitting || v2SubmittingBlocked}
              onClick={() => { setConfirmKind(null); submitDialog.current?.close(); void submit('manual'); }}
            >
              {submitting ? 'Submitting…' : 'Submit Examination'}
            </button>
          </div>
        </div>
      </dialog>

      {/* End Test: distinct from Submit, and explicit about what is kept. */}
      <dialog ref={endDialog} className="er-confirm" onClose={() => setConfirmKind((current) => current === 'end' ? null : current)} aria-labelledby="er-end-title">
        <div className="er-confirm-body">
          <h2 id="er-end-title">End this test now?</h2>
          <p>
            Ending leaves the examination without scoring it. {answeredCount > 0
              ? `${answeredCount} question${answeredCount === 1 ? '' : 's'} answered. Changes that have not been saved may be lost.`
              : 'Nothing has been answered yet.'}
          </p>
          <p>
            {attempt.mode === 'practice'
              ? 'This is a practice session: it will appear in your practice history where you can restart it or delete it.'
              : 'This is a mock examination: it will be recorded as ended, and a fresh mock can be started from the CBT Centre.'}
          </p>
          <div className="er-confirm-actions">
            <button type="button" className="hub-outline-btn" onClick={() => { setConfirmKind(null); endDialog.current?.close(); }}>Continue the test</button>
            <button
              type="button"
              className="er-danger-btn"
              disabled={submitting}
              onClick={() => { setConfirmKind(null); endDialog.current?.close(); void endTest(); }}
            >
              End test without submitting
            </button>
          </div>
        </div>
      </dialog>

      {padOpen && (
        <div id="er-exam-jamb-pad" className="er-exam-jamb-pad" role="group" aria-label="JAMB 8-key pad">
          <div className="er-exam-jamb-pad-head">
            <strong>JAMB 8-key pad</strong>
            <button type="button" onClick={togglePad} aria-label="Close JAMB pad"><X size={14} /></button>
          </div>
          <div className="er-exam-jamb-pad-grid">
            {(question?.options ?? []).map((_option, optionIndex) => {
              const letter = String.fromCharCode(65 + optionIndex);
              const isPadSelected = selected === optionIndex;
              return (
                <button key={letter} type="button" className={isPadSelected ? 'is-selected' : undefined} aria-pressed={isPadSelected} aria-label={`Select option ${letter}`} disabled={v2OptionBlocked} onClick={() => choose(optionIndex)}>{letter}</button>
              );
            })}
            <button type="button" aria-label="Previous question (P)" disabled={index === 0} onClick={() => goTo(index - 1)}>P</button>
            <button type="button" aria-label="Next question (N)" onClick={handlePrimaryAction}>N</button>
            <button type="button" className="er-exam-jamb-pad-submit" aria-label="Submit examination (S)" disabled={v2SubmittingBlocked || submitting} onClick={openSubmitFlow}>S</button>
            <button type="button" aria-label="Clear answer (R)" disabled={v2OptionBlocked || selected === undefined} onClick={clearAnswer}>R</button>
          </div>
          <p className="er-exam-jamb-pad-hint">A–E answer · P previous · N next · S submit · R clear — like the JAMB eight-key device.</p>
        </div>
      )}

      {calcOpen && <ScientificCalculator onClose={() => setCalcOpen(false)} />}
      <SiteFooter />
    </div>
  );
}
