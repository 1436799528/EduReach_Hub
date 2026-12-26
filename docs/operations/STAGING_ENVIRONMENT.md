# Staging environment — what exists, how to use it, what is still outstanding

Status: **created 26 December 2026.** Production remains Netlify
(`docs/DEPLOYMENT_DECISION.md`); staging is hosted on Vercel and pointed at its
own Supabase project. This page is the operator's map of every piece: which
tool holds what, the exact variable names, how to verify, and — honestly —
which parts still need a human step before they can be called done.

Companion pages: [`ENVIRONMENTS.md`](ENVIRONMENTS.md) (which database each
environment uses, variable presence), [`STAGING_VERIFICATION_RUNBOOK.md`](STAGING_VERIFICATION_RUNBOOK.md)
(the ordered live-check procedure), [`../DEPLOYMENT_DECISION.md`](../DEPLOYMENT_DECISION.md)
(why production is Netlify and why Vercel is staging-only).

## 1. Topology

| Piece | Staging | Production (unchanged) |
|---|---|---|
| Host | Vercel project `edureach-hub-staging` → `https://edureach-hub-staging.vercel.app` | Netlify site → `https://edureachhub.netlify.app` |
| API runtime | Vercel Node function `api/index.ts` (same Express app as Netlify's `netlify/functions/api.ts`) | Netlify Function (`serverless-http`) |
| Static | `dist/` built by `npm run build`, served by Vercel with the SPA rewrite in `vercel.json` | `dist/` on Netlify with the generated redirects in `netlify.toml` |
| Database | Supabase `EduReach-Hub-Staging` (`kilkvajanoesqtzclsrs`, eu-central-1), restored from pause on 26 Dec 2026 | Supabase `EduReach-V1` (`gjdfatwcoosyuhakrrhh`, eu-west-1) |
| Scheduled newsroom | not scheduled on staging | `@daily` on Netlify |
| Indexing | forbidden: `X-Robots-Tag: noindex, nofollow` on every staging response (`vercel.json`) | indexable |

The `api/index.ts` adapter exists because Vercel rewrites `/api/*` to
`/api/index?__path=…` and the wrapper restores the original path before the
Express router sees it (`api/[...path].ts` is the catch-all twin for direct
calls). `server.ts` already refused to bind a listener on hosted runtimes
(`VERCEL` is in that guard), so no server change was needed.

**Guardrail that makes this safe as a second platform:** the Vercel staging
project may only ever hold *staging* credentials. Production keys must never
be pasted into it, and its deployments are never promoted — promotion is a
merge to `main`, which Netlify builds for production. `npm run staging:check`
fails closed if the configured Supabase reference is the production one.

## 2. Tool inventory (where each professional tool lives)

| Tool | What was set up | Where |
|---|---|---|
| Supabase | Staging project restored from pause (`INACTIVE → COMING_UP → ACTIVE_HEALTHY`); dedicated server key `staging_service_role`; Auth `site_url` + redirect allow-list set to the staging origin | Project `kilkvajanoesqtzclsrs` |
| Vercel | Staging project `edureach-hub-staging` git-linked to `1436799528/EduReach_Hub`; env vars (staging values only) for production + preview targets of that project; builds from `vercel.json` | `vercel.json`, `api/` |
| GitHub | `Staging verification` workflow (weekly + manual): env-contract check with the staging-scoped secrets, then a live health probe of the staging origin | `.github/workflows/staging.yml` |
| GitHub secrets | `STAGING_VITE_SUPABASE_URL`, `STAGING_VITE_SUPABASE_PUBLISHABLE_KEY`, `STAGING_SUPABASE_SERVICE_ROLE_KEY` — names only here; set by the operator on 26 Dec 2026, and the workflow now runs strict (no `--allow-unconfigured`), so a missing secret or a wrong-project reference fails the job | Repository settings → Secrets |
| Gmail | Labels `EduReach/Staging`, `EduReach/Deploys`, `EduReach/Alerts` for triaging deploy and alert mail; a staging-ready notification is sent to the maintainer mailbox | Gmail labels |
| Google Drive | Folder `EduReach Hub — Staging & Operations` holding this document's companion status note and exports | Drive |
| Google Sheets | `EduReach Hub — Staging Tracker`: environment inventory, deploy log and verification checklist, kept current per release | Sheets |
| Google Slides | `EduReach Hub — Staging Environment`: the four-slide status deck (topology, guardrails, verification, outstanding items) | Slides |
| Repo gates | `tests/staging-environment.test.ts` pins the adapter, rewrites, header parity and template; `npm run staging:check` is the operator gate | `npm test`, `npm run staging:check` |

Left deliberately untouched: the other Vercel projects (`edu-reach-hub-qxsw`,
`edureach-hub-backend`) belong to a different repository/integration and are
not part of this environment, and the inactive Supabase project `ArbsOdd` is
not an environment.

## 3. Verify it yourself

```bash
npm run staging:check -- --env-only        # contract only (names + project ref, never values)
npm run staging:check -- --url https://edureach-hub-staging.vercel.app
npm run staging:check -- --url https://edureach-hub-staging.vercel.app --strict-ready
curl -s https://edureach-hub-staging.vercel.app/api/health/ready
```

`/api/health` must answer 200. `/api/health/ready` reports each check by name;
a 503 there lists what is missing (see §5) — that is the probe doing its job,
not a broken deploy. Full live verification (accounts, CBT attempts, uploads,
authorization boundaries) follows `STAGING_VERIFICATION_RUNBOOK.md` §6–§8,
against staging only.

Local staging runs: `cp .env.staging.example .env.staging`, fill the two
staging keys, then `npm run dev` with that file loaded
(`STAGING_PROJECT_REF` guard: `scripts/env-check.ts --require-staging`).

## 4. Deploy and promotion flow

```
PR branch ──► Vercel preview deployment (staging DB) ──► QA on the preview URL
     │                                                          │
     └──────────── review + merge to main ──────────────────────┤
                                                                ▼
                          Netlify builds main ──► PRODUCTION (prod DB)
                          Vercel production deploy of the staging project
                          tracks main too (same commit, staging DB, noindex)
```

Rollback of staging is a redeploy of the previous commit on Vercel; rollback
of production remains Netlify's **Publish deploy**. Supabase migrations are
forward-only in both environments.

## 5. Outstanding items (not hidden, not blocking the above)

| Item | State |
|---|---|
| Staging migration ledger replay | The staging project's ledger holds far fewer entries than the repository's migration files; its schema contains the core tables and `cbt_attempts.protocol`, but a ledger replay (or schema-dump restore) is still required before staging can certify migrations. Procedure: `STAGING_VERIFICATION_RUNBOOK.md`; do not improvise a push. |
| Production `cbt_attempts.protocol` | Still missing on `EduReach-V1` (pre-existing, tracked in `ENVIRONMENTS.md` §7). Unaffected by this staging work; needs its own reviewed maintenance-window change. |
| Staging SMTP | Supabase mailer autoconfirm stays `false` per `ENVIRONMENTS.md` §5; signup-confirmation mail needs real SMTP before email-flow QA. |
| GitHub staging secrets | ✅ Done 26 Dec 2026: operator set the three `STAGING_*` secrets (and `SUPABASE_SERVICE_ROLE_KEY` on Vercel, sensitive type, Production + Preview — presence verified); `--allow-unconfigured` removed from `staging.yml`, so the contract and probe run strict. Readiness is fatal only when dispatched with `strict_ready=true`. |
| Netlify deploy trigger | Still unverified from GitHub (no Netlify check on commits); confirm in the Netlify dashboard. |
| Custom domain | Staging runs on `*.vercel.app`; a `staging.` subdomain can be attached later — if so, add it to the Supabase Auth allow-list and `EDUREACH_SITE_URL`. |
