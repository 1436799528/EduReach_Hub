/**
 * Staging environment gate.
 *
 *   npm run staging:check                              # env contract only
 *   npm run staging:check -- --url https://…           # env + live health
 *   npm run staging:check -- --url https://… --strict-ready
 *   npm run staging:check -- --allow-unconfigured      # CI before secrets exist
 *   npm run staging:check -- --json
 *
 * This is the staging twin of `prod:validate`, with one job `prod:validate`
 * does not have: proving the checkout/host is pointed at the STAGING Supabase
 * project and never at production. A write-heavy staging walkthrough against
 * the production database is the exact accident `env:check` was written to
 * prevent, so a production reference here is a hard failure, not a warning.
 *
 * Invariants (shared with prod:validate): no secret value is ever printed —
 * only variable names and the public project reference — and unreachable is
 * never reported as passing.
 */
import 'dotenv/config';
import { PRODUCTION_PROJECT_REF, STAGING_PROJECT_REF, projectReference } from './env-check';

export { STAGING_PROJECT_REF };
/** Production canonical origin. A staging deploy must never claim it. */
export const PRODUCTION_SITE_URL = 'https://edureachhub.netlify.app';

export type StagingCheckState = 'pass' | 'fail' | 'skipped';

export interface StagingCheck {
  name: string;
  state: StagingCheckState;
  detail: string;
}

export interface StagingEnvVerdict {
  ok: boolean;
  /** True when the only failures are missing variables (fixable by setting secrets). */
  onlyMissing: boolean;
  reference: string | null;
  checks: StagingCheck[];
}

const has = (env: NodeJS.ProcessEnv, ...names: string[]): string | null =>
  names.find((name) => Boolean(env[name]?.trim())) ?? null;

/** Pure: evaluate the staging env contract against a given environment. */
export function evaluateStagingEnv(env: NodeJS.ProcessEnv): StagingEnvVerdict {
  const checks: StagingCheck[] = [];
  const urlName = has(env, 'VITE_SUPABASE_URL', 'SUPABASE_URL');
  const reference = projectReference(env.VITE_SUPABASE_URL || env.SUPABASE_URL);

  if (!urlName) {
    checks.push({
      name: 'staging-supabase-url',
      state: 'fail',
      detail: 'VITE_SUPABASE_URL is not set (name only; no value shown).',
    });
  } else if (reference === PRODUCTION_PROJECT_REF) {
    checks.push({
      name: 'staging-supabase-url',
      state: 'fail',
      detail: `points at the PRODUCTION project (${PRODUCTION_PROJECT_REF}). Refusing: staging must use ${STAGING_PROJECT_REF}.`,
    });
  } else if (reference === STAGING_PROJECT_REF) {
    checks.push({
      name: 'staging-supabase-url',
      state: 'pass',
      detail: `points at the staging project (${STAGING_PROJECT_REF}).`,
    });
  } else if (reference) {
    checks.push({
      name: 'staging-supabase-url',
      state: 'fail',
      detail: `points at an unrecognised project (${reference}), neither staging (${STAGING_PROJECT_REF}) nor production. Confirm this is intentional before any write.`,
    });
  } else {
    checks.push({
      name: 'staging-supabase-url',
      state: 'fail',
      detail: 'VITE_SUPABASE_URL is set but is not a recognisable Supabase project URL.',
    });
  }

  const publishable = has(env, 'VITE_SUPABASE_PUBLISHABLE_KEY', 'VITE_SUPABASE_ANON_KEY');
  checks.push(
    publishable
      ? { name: 'staging-publishable-key', state: 'pass', detail: `${publishable} is set (value not shown).` }
      : {
          name: 'staging-publishable-key',
          state: 'fail',
          detail: 'No publishable key is set (VITE_SUPABASE_PUBLISHABLE_KEY / VITE_SUPABASE_ANON_KEY).',
        },
  );

  const service = has(env, 'SUPABASE_SERVICE_ROLE_KEY', 'SUPABASE_SECRET_KEY');
  checks.push(
    service
      ? { name: 'staging-service-role-key', state: 'pass', detail: `${service} is set server-side (value not shown).` }
      : {
          name: 'staging-service-role-key',
          state: 'fail',
          detail: 'No server key is set (SUPABASE_SERVICE_ROLE_KEY / SUPABASE_SECRET_KEY, never VITE_-prefixed).',
        },
  );

  const viteService = Object.keys(env).find((key) => /^VITE_.*(SERVICE_ROLE|SECRET_KEY)/.test(key) && env[key]?.trim());
  checks.push(
    viteService
      ? {
          name: 'no-secret-in-browser-env',
          state: 'fail',
          detail: `${viteService} would ship a server credential to browsers. Remove the VITE_ prefix now.`,
        }
      : { name: 'no-secret-in-browser-env', state: 'pass', detail: 'No server credential carries a VITE_ prefix.' },
  );

  const siteUrl = env.EDUREACH_SITE_URL?.trim();
  if (!siteUrl) {
    checks.push({
      name: 'staging-site-url',
      state: 'skipped',
      detail: 'EDUREACH_SITE_URL unset; the origin will be derived from the request. Set it on the staging host.',
    });
  } else if (siteUrl.replace(/\/$/, '') === PRODUCTION_SITE_URL) {
    checks.push({
      name: 'staging-site-url',
      state: 'fail',
      detail: `claims the production origin (${PRODUCTION_SITE_URL}). Staging must use its own origin.`,
    });
  } else {
    checks.push({
      name: 'staging-site-url',
      state: 'pass',
      detail: 'EDUREACH_SITE_URL is set and is not the production origin.',
    });
  }

  const failures = checks.filter((check) => check.state === 'fail');
  const onlyMissing = failures.every(
    (check) =>
      check.name === 'staging-publishable-key' ||
      check.name === 'staging-service-role-key' ||
      (check.name === 'staging-supabase-url' && !reference && !urlName),
  );
  return { ok: failures.length === 0, onlyMissing, reference, checks };
}

export interface StagingProbe {
  origin: string;
  healthStatus: number | null;
  readyStatus: number | null;
  readySummary: string;
}

/** Live probe: liveness must answer 200; readiness is reported verbatim. */
export async function probeStaging(origin: string): Promise<StagingProbe> {
  const base = origin.replace(/\/$/, '');
  const get = async (path: string): Promise<{ status: number; body: string }> => {
    const response = await fetch(`${base}${path}`, { signal: AbortSignal.timeout(15000) });
    return { status: response.status, body: await response.text().catch(() => '') };
  };
  const health = await get('/api/health');
  const ready = await get('/api/health/ready');
  let readySummary: string;
  try {
    const parsed = JSON.parse(ready.body) as { status?: string; checks?: Record<string, { ok?: boolean }> };
    const entries = Object.entries(parsed.checks ?? {});
    const failing = entries.filter(([, value]) => value && value.ok === false).map(([key]) => key);
    readySummary =
      `HTTP ${ready.status} status=${parsed.status ?? 'unknown'}` +
      (entries.length ? ` checks=${entries.length} failing=${failing.join(',') || 'none'}` : '');
  } catch {
    readySummary = `HTTP ${ready.status} (non-JSON body)`;
  }
  return { origin: base, healthStatus: health.status, readyStatus: ready.status, readySummary };
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const json = args.includes('--json');
  const allowUnconfigured = args.includes('--allow-unconfigured');
  const strictReady = args.includes('--strict-ready');
  const urlArg = args.find((arg) => arg.startsWith('--url='))?.slice('--url='.length);
  const origin = urlArg || process.env.STAGING_BASE_URL || process.env.PROBE_BASE_URL || null;

  const verdict = evaluateStagingEnv(process.env);
  let probe: StagingProbe | null = null;
  let probeError: string | null = null;
  if (origin && !args.includes('--env-only')) {
    try {
      probe = await probeStaging(origin);
    } catch (error) {
      probeError = error instanceof Error ? error.message.split('\n')[0] : String(error);
    }
  }

  const envOk = verdict.ok || (allowUnconfigured && verdict.onlyMissing);
  const healthOk = probe ? probe.healthStatus === 200 : true;
  const readyOk = !strictReady || !probe || probe.readyStatus === 200;
  const ok = envOk && healthOk && readyOk && !probeError;

  const report = { environment: 'staging', ok, env: verdict, probe, probeError };
  if (json) {
    console.log(JSON.stringify(report, null, 2));
  } else {
    console.log('\nEduReach staging check\n');
    for (const check of verdict.checks) {
      const marker = check.state === 'pass' ? 'pass' : check.state === 'fail' ? 'FAIL' : 'skip';
      console.log(`  ${marker.padEnd(4)} ${check.name}: ${check.detail}`);
    }
    if (probe) {
      console.log(
        `  ${probe.healthStatus === 200 ? 'pass' : 'FAIL'} health: ${probe.origin}/api/health -> HTTP ${probe.healthStatus ?? 'no response'}`,
      );
      console.log(
        `  ${probe.readyStatus === 200 ? 'pass' : 'WARN'} ready:  ${probe.origin}/api/health/ready -> ${probe.readySummary}`,
      );
    } else if (probeError) {
      console.log(`  FAIL probe: could not reach ${origin} (${probeError}). Unreachable is not passing.`);
    } else {
      console.log('  skip probe: no --url / STAGING_BASE_URL given (env-only run).');
    }
    if (!verdict.ok && allowUnconfigured && verdict.onlyMissing) {
      console.log(
        '\nWARN unconfigured: staging secrets are not set yet. Set them (docs/operations/STAGING_ENVIRONMENT.md), then drop --allow-unconfigured.',
      );
    }
    console.log(
      `\n${ok ? 'STAGING OK' : 'STAGING NOT READY'} — env ${verdict.ok ? 'pass' : 'fail'}${probe ? `, health ${probe.healthStatus === 200 ? 'pass' : 'fail'}` : ''}${strictReady && probe ? `, ready ${probe.readyStatus === 200 ? 'pass' : 'fail'}` : ''}\n`,
    );
  }
  if (!ok) process.exitCode = 1;
}

if (process.argv[1] && import.meta.url === new URL(`file://${process.argv[1]}`).href) {
  void main();
}
