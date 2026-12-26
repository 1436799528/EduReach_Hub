import http from 'k6/http';
import { fail, sleep } from 'k6';
import { Counter, Rate, Trend } from 'k6/metrics';
import { SharedArray } from 'k6/data';

const users = new SharedArray('synthetic V2 load users', () => {
  const path = __ENV.CBT_V2_USERS_FILE;
  if (!path) throw new Error('Set CBT_V2_USERS_FILE to a local, untracked JSON array of synthetic student tokens.');
  const parsed = JSON.parse(open(path));
  if (
    !Array.isArray(parsed) ||
    parsed.length === 0 ||
    parsed.some(
      (row) =>
        !row ||
        typeof row.accountId !== 'string' ||
        !/^[0-9a-f-]{36}$/i.test(row.accountId) ||
        typeof row.accessToken !== 'string' ||
        row.accessToken.split('.').length !== 3,
    )
  ) {
    throw new Error('User fixture must contain unique {accountId, accessToken} synthetic students.');
  }
  const ids = parsed.map((row) => row.accountId.toLowerCase());
  if (new Set(ids).size !== ids.length) throw new Error('Synthetic accountId values must be unique.');
  return parsed;
});

const base = __ENV.CBT_V2_BASE_URL;
const examId = __ENV.CBT_V2_EXAM_ID;
const vus = Number(__ENV.CBT_V2_VUS);
const targetConfirm = __ENV.CBT_V2_TARGET_CONFIRM;
if (!base || !examId || !/^[0-9a-f-]{36}$/i.test(examId))
  throw new Error('Set CBT_V2_BASE_URL and a synthetic CBT_V2_EXAM_ID.');
if (![100, 500, 1000].includes(vus)) throw new Error('CBT_V2_VUS must be exactly 100, 500, or 1000.');
const target = new URL(base);
if (
  target.protocol !== 'https:' ||
  !/staging|preview/i.test(target.host) ||
  !targetConfirm ||
  targetConfirm !== `staging:${target.host}`
) {
  throw new Error(
    `Refusing target. Use HTTPS staging only and explicitly set CBT_V2_TARGET_CONFIRM=staging:${target.host}.`,
  );
}
if (users.length < vus) throw new Error(`Need at least ${vus} distinct synthetic users; fixture has ${users.length}.`);

const lifecycleMs = new Trend('cbt_v2_lifecycle_ms', true);
const startMs = new Trend('cbt_v2_start_ms', true);
const sessionMs = new Trend('cbt_v2_session_ms', true);
const stateMs = new Trend('cbt_v2_state_ms', true);
const answerMs = new Trend('cbt_v2_answer_ms', true);
const finalizeMs = new Trend('cbt_v2_finalize_ms', true);
const errors = new Rate('cbt_v2_lifecycle_error_rate');
const failures = new Counter('cbt_v2_lifecycle_failures');
const savedAnswers = new Counter('cbt_v2_server_confirmed_answers');
const answerReplays = new Counter('cbt_v2_answer_replays');
const submissionReplays = new Counter('cbt_v2_submission_replays');
const completed = new Counter('cbt_v2_completed_students');

export const options = {
  scenarios: {
    one_synthetic_attempt_per_student: {
      executor: 'per-vu-iterations',
      vus,
      iterations: 1,
      maxDuration: '15m',
      gracefulStop: '30s',
    },
  },
  thresholds: {
    cbt_v2_lifecycle_error_rate: ['rate<0.01'],
    cbt_v2_lifecycle_ms: ['p(95)<5000', 'p(99)<10000'],
    cbt_v2_server_confirmed_answers: [`count>=${vus}`],
    cbt_v2_submission_replays: [`count>=${vus}`],
  },
  discardResponseBodies: false,
};

function uuid() {
  const hex = () =>
    Math.floor(Math.random() * 0x100000000)
      .toString(16)
      .padStart(8, '0');
  return `${hex()}-${hex().slice(0, 4)}-4${hex().slice(0, 3)}-a${hex().slice(0, 3)}-${hex().slice(0, 12)}`;
}
function request(method, path, token, body, metric) {
  const response = http.request(
    method,
    `${base.replace(/\/$/, '')}${path}`,
    body === undefined ? null : JSON.stringify(body),
    {
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: 'application/json',
        ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
      },
      tags: { protocol: 'cbt-v2', stage: metric },
      timeout: '30s',
    },
  );
  if (metric)
    ({ start: startMs, session: sessionMs, state: stateMs, answer: answerMs, finalize: finalizeMs })[metric]?.add(
      response.timings.duration,
    );
  return response;
}
function json(response, stage) {
  try {
    return response.json();
  } catch {
    errors.add(1);
    failures.add(1, { stage });
    fail(`${stage}: invalid JSON status ${response.status}`);
  }
}
function expect(ok, stage, message) {
  errors.add(ok ? 0 : 1);
  if (!ok) {
    failures.add(1, { stage });
    fail(message);
  }
  return ok;
}

export default function () {
  const started = Date.now();
  const user = users[__VU - 1];
  let response = request(
    'POST',
    `/api/cbt/exams/${examId}/attempts`,
    user.accessToken,
    {
      mode: 'practice',
      subjects: ['Mathematics'],
      questionCount: 5,
      durationMinutes: 30,
    },
    'start',
  );
  expect([200, 201].includes(response.status), 'start', `start failed: HTTP ${response.status}`);
  const startBody = json(response, 'start');
  const attemptId = startBody?.attempt?.id;
  expect(
    typeof attemptId === 'string' && startBody?.paper?.protocol?.version === 2,
    'start',
    'start did not confirm a stored V2 attempt and paper',
  );

  let paper = startBody.paper;
  if (!paper?.questions?.length) {
    response = request('GET', `/api/cbt/attempts/${attemptId}/paper`, user.accessToken, undefined, null);
    expect(response.status === 200, 'paper', `paper read failed: HTTP ${response.status}`);
    paper = json(response, 'paper');
    expect(
      paper?.protocol?.version === 2 && Array.isArray(paper.questions) && paper.questions.length > 0,
      'paper',
      'paper protocol or question list is invalid',
    );
  }

  const requestKey = uuid();
  response = request(
    'POST',
    `/api/cbt/v2/attempts/${attemptId}/session`,
    user.accessToken,
    { protocol: 2, requestKey, takeover: false },
    'session',
  );
  let session = json(response, 'session');
  if (response.status === 409 && session?.outcome === 'takeover_required') {
    response = request(
      'POST',
      `/api/cbt/v2/attempts/${attemptId}/session`,
      user.accessToken,
      { protocol: 2, requestKey: uuid(), takeover: true },
      'session',
    );
    session = json(response, 'takeover');
  }
  expect(
    response.status === 200 && ['created', 'resumed', 'taken_over'].includes(session?.outcome),
    'session',
    `session was not confirmed: HTTP ${response.status}`,
  );

  response = request('GET', `/api/cbt/v2/attempts/${attemptId}/state`, user.accessToken, undefined, 'state');
  expect(response.status === 200, 'state', `state sync failed: HTTP ${response.status}`);
  const state = json(response, 'state');
  expect(
    state?.protocol === 2 && Array.isArray(state.questionIds) && state.questionIds.length === paper.questions.length,
    'state',
    'server state does not match the frozen paper',
  );

  const operationKey = uuid();
  const selected = (__VU + __ITER) % 4;
  const answerBody = {
    protocol: 2,
    expectedRevision: state.revision,
    operationKey,
    questionId: state.questionIds[0],
    selected,
    sessionId: session.sessionId,
    sessionGeneration: session.generation,
  };
  response = request('PATCH', `/api/cbt/v2/attempts/${attemptId}/answer`, user.accessToken, answerBody, 'answer');
  const accepted = json(response, 'answer');
  expect(
    response.status === 200 && ['accepted', 'replayed'].includes(accepted?.outcome),
    'answer',
    `answer was not accepted: HTTP ${response.status}`,
  );
  const answerRevision = accepted.acceptedRevision;
  const duplicate = request(
    'PATCH',
    `/api/cbt/v2/attempts/${attemptId}/answer`,
    user.accessToken,
    answerBody,
    'answer',
  );
  const replay = json(duplicate, 'answer-replay');
  expect(
    duplicate.status === 200 && replay?.outcome === 'replayed' && replay.acceptedRevision === answerRevision,
    'answer-replay',
    'duplicate answer did not replay the original acknowledgement',
  );
  answerReplays.add(1);

  response = request('GET', `/api/cbt/v2/attempts/${attemptId}/state`, user.accessToken, undefined, 'state');
  expect(response.status === 200, 'persistence', `answer persistence read failed: HTTP ${response.status}`);
  const persisted = json(response, 'persistence');
  expect(
    persisted?.revision === answerRevision && persisted?.answers?.['1'] === selected,
    'persistence',
    'accepted answer was not present in the server state',
  );
  savedAnswers.add(1);

  const finalizeBody = {
    protocol: 2,
    expectedRevision: answerRevision,
    operationKey: uuid(),
    sessionId: session.sessionId,
    sessionGeneration: session.generation,
  };
  response = request('POST', `/api/cbt/v2/attempts/${attemptId}/finalize`, user.accessToken, finalizeBody, 'finalize');
  const submitted = json(response, 'finalize');
  expect(
    response.status === 200 && ['submitted', 'replayed', 'already_submitted'].includes(submitted?.outcome),
    'finalize',
    `submission failed: HTTP ${response.status}`,
  );
  const duplicateFinalize = request(
    'POST',
    `/api/cbt/v2/attempts/${attemptId}/finalize`,
    user.accessToken,
    finalizeBody,
    'finalize',
  );
  const duplicateResult = json(duplicateFinalize, 'finalize-replay');
  expect(
    duplicateFinalize.status === 200 &&
      duplicateResult?.outcome === 'replayed' &&
      JSON.stringify(duplicateResult.result) === JSON.stringify(submitted.result),
    'finalize-replay',
    'duplicate submission did not return the stored result',
  );
  submissionReplays.add(1);
  completed.add(1);
  lifecycleMs.add(Date.now() - started);
  sleep(0.01);
}

export function handleSummary(data) {
  const summary = {
    targetHost: target.host,
    vus,
    iterations: data.metrics.iterations?.values?.count ?? null,
    httpRequests: data.metrics.http_reqs?.values?.count ?? null,
    httpRequestRate: data.metrics.http_reqs?.values?.rate ?? null,
    checks: data.metrics.checks?.values ?? null,
    errors: data.metrics.cbt_v2_lifecycle_failures?.values?.count ?? null,
    confirmedAnswerWrites: data.metrics.cbt_v2_server_confirmed_answers?.values?.count ?? null,
    duplicateAnswerReplays: data.metrics.cbt_v2_answer_replays?.values?.count ?? null,
    duplicateSubmissionReplays: data.metrics.cbt_v2_submission_replays?.values?.count ?? null,
    lifecycle: data.metrics.cbt_v2_lifecycle_ms?.values ?? null,
    start: data.metrics.cbt_v2_start_ms?.values ?? null,
    session: data.metrics.cbt_v2_session_ms?.values ?? null,
    state: data.metrics.cbt_v2_state_ms?.values ?? null,
    answer: data.metrics.cbt_v2_answer_ms?.values ?? null,
    finalize: data.metrics.cbt_v2_finalize_ms?.values ?? null,
    note: 'Client-side metrics only. Pair with staging DB connection telemetry and verify no fixtures or user data were reused.',
  };
  const output = __ENV.CBT_V2_SUMMARY_FILE;
  return output ? { [output]: JSON.stringify(summary, null, 2) } : { stdout: JSON.stringify(summary, null, 2) };
}
