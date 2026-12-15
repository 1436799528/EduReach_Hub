# CBT V2 lifecycle load rehearsal (staging only)

This plan exercises the authenticated V2 start → session → state → answer → duplicate answer → state persistence check → submit → duplicate submit path. It creates one synthetic attempt per synthetic student. It does **not** test the browser's IndexedDB/offline queue; those properties remain covered by deterministic local tests. Do not use real student accounts or production.

## Current readiness gate

The k6 driver is prepared at `scripts/load/k6/cbt-v2-lifecycle.js`. It has **not been executed**. At last read-only inspection, the connected `EduReach-Hub-Staging` project had healthy auth/db/rest services, but its migration ledger had no CBT migration rows in the recent ledger result, and its exposed CBT V2 RPC set lacked the configured start and finalize gateways required by this script. The hosted project is therefore **not ready for this workload**. Reconcile the hosted migration ledger and deploy only to a designated disposable staging project through the normal reviewed workflow first. This plan does not authorize applying migrations.

## Prerequisites

- A disposable, isolated staging Supabase project with the reviewed migration chain applied in order and the candidate start/session/answer/finalize gateways verified. The current staging inspection did not meet this requirement.
- A corresponding API deployment configured for V2 and explicitly approved for load testing. Verify its build points at the same staging project.
- k6 installed on the runner; k6 was not available in this workspace during preparation.
- A private local JSON file containing at least 1,000 unique, disposable synthetic students with valid access tokens. Never commit it, print it, or pass its contents in command history. Example shape only:

```json
[
  {"accountId":"<synthetic-auth-user-uuid>","accessToken":"<short-lived-user-jwt>"}
]
```

- A synthetic public CBT bank/exam with at least five verified Mathematics questions and no production material. The V2 start gateway currently restricts rollout to public banks.
- Staging operator approval, sufficient rate-limit allowance, and an agreed monitoring window. This request rate can produce up to roughly four writes and several reads per student, plus duplicate replay requests.

The driver requires HTTPS, one of exactly 100/500/1,000 VUs, enough unique users, and an explicit host confirmation. For added protection it should only be used with an approved staging/preview host; the string confirmation is a safety rail, not proof that a target is non-production.

## Repeatable cohort commands

Run one cohort at a time, using fresh or resettable synthetic accounts. Use a results directory outside Git and retain the k6 output plus the Supabase database telemetry export with the run timestamp and deployed commit SHA.

```sh
export CBT_V2_BASE_URL='https://<approved-staging-host>'
export CBT_V2_TARGET_CONFIRM="staging:$(node -p "new URL(process.env.CBT_V2_BASE_URL).host")"
export CBT_V2_EXAM_ID='<synthetic-public-exam-uuid>'
export CBT_V2_USERS_FILE='/secure/local/path/cbt-v2-synthetic-users.json'
export CBT_V2_SUMMARY_FILE='/secure/local/path/results/cbt-v2-100.json'
export CBT_V2_VUS=100
k6 run scripts/load/k6/cbt-v2-lifecycle.js

# Repeat with CBT_V2_VUS=500 and ...-500.json, then CBT_V2_VUS=1000 and ...-1000.json.
```

Use separate, resettable cohorts per run. Do not run the three cohorts concurrently. A successful run must complete one lifecycle per VU; failures, auth errors, protocol errors, 429s, unanswered revisions, unexpected duplicate outcomes, or missing persisted answers fail the run. The target confirmation is intentionally explicit even for staging.

## Required measurements and report

Capture each cohort independently; do not interpolate or extrapolate between them.

| Measure | Source |
|---|---|
| p50 / p95 / p99 latency for start, session, state, answer, finalize and full lifecycle | k6 custom Trends in JSON summary |
| Request throughput and iteration throughput | k6 `http_reqs` and `iterations` metrics |
| HTTP/error rate, auth failures, 429s, incomplete attempts | k6 checks/counters plus API logs |
| Answer persistence and duplicate operation replay counts | k6 state-read-after-write checks and replay counters |
| Duplicate submission replay and stored result consistency | k6 repeated finalize with identical operation identity |
| Peak/average DB connections, pool wait, CPU and query latency | Supabase/DB monitoring sampled throughout the cohort, not just before/after |
| Persistent rows and duplicate attempt/result counts | read-only post-run queries scoped to the synthetic account set |

Save the environment class, target host, commit SHA, migration-ledger snapshot, run timestamps, cohort size, k6 version, telemetry source, raw JSON and any deviations. The driver prints no access tokens or account IDs. Do not claim a result until the full run and server-side integrity checks have completed.

## Stop conditions and cleanup

Stop immediately if the target identity is uncertain, hosted V2 migrations/gateways are incomplete, errors exceed the agreed staging threshold, database connections approach the project limit, or any non-synthetic account appears in telemetry. Preserve logs and the synthetic fixture for incident review. Cleanup must be a separately reviewed, narrowly scoped staging operation; this plan intentionally contains no delete/cleanup command.
