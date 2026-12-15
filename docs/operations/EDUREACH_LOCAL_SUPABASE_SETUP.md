# EduReach local Supabase setup (disposable development only)

**Scope:** Run the Supabase CLI stack on a developer workstation for local integration work. This guide is not a staging or production procedure. Do not link this checkout to a hosted project, paste credentials into tickets/chat, or use a hosted database for the steps below.

## Important repository state

At the time of this guide, this checkout has 113 files in `supabase/migrations/`, but no `supabase/config.toml` and no `supabase/seed.sql`. The local CLI project configuration therefore has to be initialized and reviewed before services can start. `supabase init` only creates local CLI configuration; it does **not** start containers, make services healthy, apply migrations, or seed data. There is no automatic synthetic CBT bank seed in the repository.

The migration checklist is a source-listing check, not evidence that PostgreSQL accepted the migrations:

```sh
npm run migrations:checklist
```

It should report that all 113 migration files are listed. Some migration filenames share version prefixes; inspect/reconcile any duplicate-version complaint from the CLI with `docs/operations/SUPABASE_MIGRATION_HISTORY_RECONCILIATION.md`. Do not fabricate migration ledger rows or use `migration repair` to get past a failed reset.

## Prerequisites

- Node.js `>=22.12.0` and npm (see `package.json`).
- Supabase CLI invoked with `npx --yes supabase`; no global CLI install is required.
- A running Docker-compatible container runtime with enough free disk and memory for the local Supabase services. Docker Desktop is the supported straightforward option for Windows/WSL 2.
- Git checkout and an isolated local environment. Never use `supabase link` for this workflow.

### Windows and WSL 2

1. Install/enable WSL 2 and an Ubuntu (or other supported Linux) distribution. In an elevated PowerShell if needed:

   ```powershell
   wsl --install -d Ubuntu
   wsl --set-version Ubuntu 2
   wsl --list --verbose
   ```

   If WSL is already installed, verify the chosen distro shows version `2`.
2. Install Docker Desktop for Windows, choose the WSL 2 engine, and enable WSL integration for the distro that will run the checkout and CLI.
3. Start Docker Desktop, then open that WSL distro and verify Docker is usable **from the same WSL shell** that will run Supabase:

   ```sh
   docker version
   docker info
   ```

   If these fail, fix Docker Desktop/WSL integration first. Do not install a second competing daemon in WSL as a workaround. Keep the repository and commands in one environment (all WSL or all native Linux), not a mixture of Windows paths and WSL paths.

### Linux / macOS

Install and start Docker Engine (Linux) or Docker Desktop (macOS), then verify `docker version` and `docker info` in the terminal that will run the CLI. Podman may work in some environments, but Docker is the documented path; the runtime must be reachable to the Supabase CLI.

## Initialize, configure, and start the local stack

Run commands from the repository root. First check the working tree and the existing Supabase directory; this repository already contains migrations, so do not overwrite or regenerate them.

```sh
git status --short
npx --yes supabase --version
npx --yes supabase init
```

`supabase init` should add the missing `supabase/config.toml` while retaining the existing `supabase/migrations/` tree. Review its output and the new configuration before proceeding. If it proposes changing existing migration files or cannot preserve them, stop and investigate rather than forcing initialization. Keep configuration local/uncommitted unless the project owner separately decides to add a reviewed shared config.

After confirming that Docker is available and the CLI project configuration is for local services only:

```sh
npx --yes supabase start
npx --yes supabase status
```

The first start can download images and take several minutes. Continue only when `supabase status` reports the expected local API, database, Studio, Auth, and REST endpoints as running/healthy. Typical local endpoints are API `http://127.0.0.1:54321`, PostgreSQL `127.0.0.1:54322`, and Studio `http://127.0.0.1:54323`; use the actual values reported by the CLI if the generated configuration chooses different ports.

Do not treat a successful `supabase init` as a running stack. Do not treat a running container as proof that Auth, PostgREST, or PostgreSQL is healthy.

## Apply migrations only to the disposable local database

1. Confirm the project is the local CLI project: inspect `npx --yes supabase status` and verify loopback endpoints. Verify no remote project is linked. Do not run this section with hosted credentials or a remote database URL.
2. Run the file-listing preflight:

   ```sh
   npm run migrations:checklist
   ```
3. Once the target is positively identified as this disposable local stack, reset/apply the checked-in migrations:

   ```sh
   npx --yes supabase db reset
   ```

   `db reset` is destructive to the target database. Use it only on the disposable local stack. Never add `--linked`, never run it against a hosted project, and do not substitute `supabase db push` here. This repository has no `seed.sql`, so a successful reset should not be interpreted as having created CBT questions or a candidate account. If the CLI reports duplicate migration versions, a SQL failure, or an unexpected target, stop; preserve the error and reconcile the migration history using the runbook above. Do not edit the ledger to make the reset appear successful.
4. Check the CLI status again and, if available, use local `psql`/`pg_isready` to verify the database. A CLI reset exit code is useful evidence, but does not by itself prove that application API routes, authorization, RLS, or exam lifecycle behavior are correct.

## Local application environment

Copy the placeholder template and keep the real local values only in the ignored `.env` file:

```sh
cp .env.example .env
```

Obtain the local API URL and local public key from the local CLI status output, then set these **public** build/development values in `.env`:

```dotenv
VITE_SUPABASE_URL=http://127.0.0.1:54321
VITE_SUPABASE_PUBLISHABLE_KEY=<local public/anon key from this local stack>
```

The template also contains `VITE_SUPABASE_ANON_KEY` as a legacy public alias. Use one browser-key name, not multiple conflicting values. For server API routes that require elevated database access, set `SUPABASE_SERVICE_ROLE_KEY` to the **local stack's** service-role key in `.env` only. It bypasses RLS: never put it in any `VITE_*` variable, browser storage, a source file, a report, or a command transcript. Never use a hosted key here. `.env*` files are git-ignored; confirm `git status --short` does not list the populated file.

The CLI can print local keys in its environment output. Treat that output as secret-bearing: do not copy it into a document, commit it, or share it. Use only the local public/anon key in the browser; keep the service-role key server-only. No credentials belong in this guide.

## Synthetic CBT data and rehearsal

There is no default sample bank or seed data. For an integration rehearsal:

- Use reserved synthetic identities (for example, unique `@example.invalid` addresses), synthetic profile names, and invented questions/answers with clear test-only wording. Do not import real candidate records, live question content, or credentials.
- Create separate synthetic candidate accounts for owner-isolation checks and a local-only administrator if the scenario requires one. Use the local Auth flow/Studio; keep outbound email disabled or captured locally.
- Create a local-only exam bank and question set using the reviewed local admin workflow or a separately reviewed disposable-only seed. Include at least one verified/published synthetic item only when a test needs a playable paper. Never publish real questions as part of a test.
- Keep the test bank and identities confined to the local database. Remove them through the disposable local reset when appropriate.

For the real Auth/PostgREST/PostgreSQL lifecycle rehearsal, first review every precondition and acknowledgement in [`CBT_REAL_SUPABASE_CHECKLIST.md`](CBT_REAL_SUPABASE_CHECKLIST.md). That runner has strict target, system-identity, migration-history, rollback, and disposable-environment checks. Its `PASS` is target/run-specific; unit tests, PGlite fixtures, CLI health, and the browser walkthrough with intercepted requests are not substitutes for that live rehearsal.

## Health checks and app startup

With the local stack running, verify both CLI-reported status and service reachability. Example checks using the default ports:

```sh
npx --yes supabase status
pg_isready -h 127.0.0.1 -p 54322
curl -fsS http://127.0.0.1:54321/auth/v1/health
```

PostgREST can also be checked with the local public key (HTTP status only is printed):

```sh
set -a
. ./.env
set +a
curl -sS -o /dev/null -w 'PostgREST HTTP %{http_code}\n' \
  -H "apikey: $VITE_SUPABASE_PUBLISHABLE_KEY" \
  http://127.0.0.1:54321/rest/v1/
```

Then run the application in a second terminal:

```sh
npm ci
npm run dev
```

The server normally listens on port 3000. Check process liveness and configured database readiness separately:

```sh
curl -i http://127.0.0.1:3000/api/health
curl -i http://127.0.0.1:3000/api/health/ready
```

`/api/health` reports process health; `/api/health/ready` checks application readiness against the configured backend/schema and may correctly return non-ready if migrations or required local environment are incomplete. Neither endpoint alone is proof of CBT persistence, RLS correctness, or end-to-end exam behavior.

## Shutdown and cleanup

Stop the local stack when finished:

```sh
npx --yes supabase stop
```

This stops local services; it does not make this a hosted environment and may preserve local Docker volumes for a later restart. For destructive cleanup/reset, first verify the target again with `supabase status`, then use only the disposable local workflow. Do not manually delete Docker volumes unless the exact local project/volume identity has been reviewed. Keep `.env` private; remove local credentials from the file when no longer needed and never commit it.

## Troubleshooting

| Symptom | Safe action |
| --- | --- |
| `docker: command not found`, Docker socket unavailable, or Podman not found | Start/install Docker Desktop or Docker Engine; on Windows verify WSL 2 integration from the actual WSL distro. Re-run `docker version` and `docker info` there. No Supabase service has started until the CLI reports it. |
| `supabase start` fails or hangs while pulling images | Check Docker is healthy, disk/memory are available, and the CLI is not blocked by a stale container. Read `supabase status`; do not claim health based on `init` or partial logs. |
| `supabase/config.toml` is missing | Run `npx --yes supabase init` once at the repository root and review its changes. Preserve the existing migrations. |
| Migration reset fails or reports duplicate versions | Stop before any repair. Save the exact local-only error, review `SUPABASE_MIGRATION_HISTORY_RECONCILIATION.md`, and reconcile files/versions with maintainers. Do not fabricate ledger entries, ignore migration failures, or point the CLI at staging/production. |
| Browser says Supabase is not configured | Confirm `.env` has the local API origin and public key, restart Vite after editing, and ensure the URL is the project origin without `/rest/v1`. Missing/invalid values may lead to fallback preview behavior; that is not backend connectivity. |
| `npm run dev` works but `/api/health/ready` is not ready | Inspect local server logs without sharing keys, verify the API and DB are healthy, required migrations are applied, and server-only local key is configured only in `.env`. A process-health response is not backend readiness. |
| A local test passes with stubs but a backend test fails | Preserve the failure as integration evidence. Check schema/RLS/API parity and request/response shapes against the local stack; do not replace live calls with fixtures and describe them as live validation. |

## Evidence boundary

Local CLI service health, migration execution, fixture/unit tests, synthetic browser tests, and a real Supabase lifecycle rehearsal are distinct evidence classes. Record which exact class each check belongs to. Nothing in this guide authorizes staging/production access or hosted migration execution.
