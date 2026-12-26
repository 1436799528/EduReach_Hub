import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { evaluateStagingEnv, STAGING_PROJECT_REF } from '../scripts/staging-check';
import { PRODUCTION_PROJECT_REF } from '../scripts/env-check';

// The staging environment is configuration, and configuration drifts silently:
// a rewrite that stops matching `/api/*`, a CSP copy that stops matching
// `_headers`, or a template that starts pointing at production. These checks
// pin the contract the runbook (`docs/operations/STAGING_ENVIRONMENT.md`)
// describes, in the same command that gates every other change.

const ROOT = join(fileURLToPath(new URL('.', import.meta.url)), '..');
// Normalise line endings for the same reason headers.test.ts does: a Windows
// checkout must not turn a correct file into a failing assertion.
const read = (path: string): string => readFileSync(join(ROOT, path), 'utf8').replace(/\r\n?/g, '\n');

const STAGING_ENV: NodeJS.ProcessEnv = {
  VITE_SUPABASE_URL: `https://${STAGING_PROJECT_REF}.supabase.co`,
  VITE_SUPABASE_PUBLISHABLE_KEY: 'sb_publishable_example',
  SUPABASE_SERVICE_ROLE_KEY: 'server-only-example',
  EDUREACH_SITE_URL: 'https://edureach-hub-staging.vercel.app',
};

test('a correctly configured staging environment passes', () => {
  const verdict = evaluateStagingEnv(STAGING_ENV);
  assert.equal(verdict.ok, true, JSON.stringify(verdict.checks));
  assert.equal(verdict.reference, STAGING_PROJECT_REF);
});

test('pointing staging at the PRODUCTION project fails closed', () => {
  const verdict = evaluateStagingEnv({
    ...STAGING_ENV,
    VITE_SUPABASE_URL: `https://${PRODUCTION_PROJECT_REF}.supabase.co`,
  });
  assert.equal(verdict.ok, false);
  assert.equal(verdict.onlyMissing, false, 'a production reference is a hard failure, never "unconfigured"');
  assert.ok(verdict.checks.some((check) => check.name === 'staging-supabase-url' && check.state === 'fail'));
});

test('missing variables are failures, but classed as unconfigured', () => {
  const verdict = evaluateStagingEnv({});
  assert.equal(verdict.ok, false);
  assert.equal(verdict.onlyMissing, true);
});

test('a server credential behind a VITE_ prefix fails', () => {
  const verdict = evaluateStagingEnv({ ...STAGING_ENV, VITE_SUPABASE_SERVICE_ROLE_KEY: 'must-not-ship' });
  assert.equal(verdict.ok, false);
  assert.ok(verdict.checks.some((check) => check.name === 'no-secret-in-browser-env' && check.state === 'fail'));
});

test('claiming the production origin fails', () => {
  const verdict = evaluateStagingEnv({ ...STAGING_ENV, EDUREACH_SITE_URL: 'https://edureachhub.netlify.app' });
  assert.equal(verdict.ok, false);
  assert.ok(verdict.checks.some((check) => check.name === 'staging-site-url' && check.state === 'fail'));
});

test('the Vercel staging adapter exists and delegates to the Express app', () => {
  const entry = read('api/index.ts');
  assert.match(entry, /from '\.\.\/server'/);
  assert.match(entry, /export default function handler/);
  assert.match(entry, /__path/, 'the rewrite path-restoration must stay documented in code');
  assert.ok(existsSync(join(ROOT, 'api/[...path].ts')), 'catch-all twin is required for direct /api/* calls');
});

test('vercel.json builds the same bundle and routes /api before the SPA fallback', () => {
  const config = JSON.parse(read('vercel.json')) as {
    buildCommand?: string;
    outputDirectory?: string;
    rewrites?: { source: string; destination: string }[];
  };
  assert.equal(config.buildCommand, 'npm run build');
  assert.equal(config.outputDirectory, 'dist');
  const rewrites = config.rewrites ?? [];
  const apiIndex = rewrites.findIndex((rewrite) => rewrite.source === '/api/:path*');
  const fallbackIndex = rewrites.findIndex((rewrite) => rewrite.destination === '/index.html');
  assert.ok(apiIndex >= 0, 'an /api/:path* rewrite is required');
  assert.ok(fallbackIndex > apiIndex, 'the SPA fallback must come after the API rewrite');
  assert.match(rewrites[apiIndex].destination, /__path=/);
});

test('vercel.json staging headers keep the production CSP and forbid indexing', () => {
  const config = JSON.parse(read('vercel.json')) as {
    headers?: { source: string; headers: { key: string; value: string }[] }[];
  };
  const wildcard = (config.headers ?? []).find((block) => block.source === '/(.*)');
  assert.ok(wildcard, 'a /(.*) header block is required');
  const byKey = new Map(wildcard.headers.map((header) => [header.key.toLowerCase(), header.value]));

  const netlifyCsp = /^\s{2}Content-Security-Policy:\s*(.+)$/m.exec(read('public/_headers'))?.[1].trim();
  assert.ok(netlifyCsp, 'public/_headers CSP not found');
  assert.equal(byKey.get('content-security-policy'), netlifyCsp, 'the Vercel CSP copy has drifted from _headers');

  for (const required of ['x-content-type-options', 'referrer-policy', 'permissions-policy', 'x-frame-options', 'strict-transport-security']) {
    assert.ok(byKey.has(required), `vercel.json is missing ${required}`);
  }
  assert.match(byKey.get('x-robots-tag') ?? '', /noindex/, 'staging must never be indexed');
});

test('the staging env template names every variable and carries no credential', () => {
  const template = read('.env.staging.example');
  for (const name of ['VITE_SUPABASE_URL', 'VITE_SUPABASE_PUBLISHABLE_KEY', 'SUPABASE_SERVICE_ROLE_KEY', 'EDUREACH_SITE_URL']) {
    assert.ok(template.includes(`${name}=`), `.env.staging.example does not name ${name}`);
  }
  assert.ok(template.includes(`https://${STAGING_PROJECT_REF}.supabase.co`), 'template must point at the staging project');
  // Scoped to assignment lines: the header comment legitimately NAMES the
  // production reference to warn against it; no assignment may use it.
  const assignments = template
    .split('\n')
    .filter((line) => /^[A-Z_]+=/.test(line))
    .join('\n');
  assert.ok(!assignments.includes(PRODUCTION_PROJECT_REF), 'template assignments must never point at production');
  assert.ok(!/sb_secret_[A-Za-z0-9_-]{8,}|sb_publishable_[A-Za-z0-9_-]{8,}/.test(template), 'template carries a real-looking key');
  assert.ok(!/^VITE_[A-Z_]*SERVICE_ROLE/m.test(template), 'no VITE_-prefixed server credential');
});

test('a staging verification workflow exists and never receives production secrets', () => {
  const workflow = read('.github/workflows/staging.yml');
  assert.match(workflow, /staging:check/);
  assert.match(workflow, /STAGING_SUPABASE_SERVICE_ROLE_KEY/, 'workflow must read the staging-scoped secret name');
  assert.ok(!/secrets\.SUPABASE_SERVICE_ROLE_KEY/.test(workflow), 'workflow must not use the production secret name');
  assert.ok(!workflow.includes('--allow-unconfigured'), 'workflow must run strict now that the STAGING_* secrets exist');
});
