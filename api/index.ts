import type { IncomingMessage, ServerResponse } from 'node:http';
import { app } from '../server';

/**
 * Vercel staging entry point for the same Express app Netlify serves in
 * production (`netlify/functions/api.ts`).
 *
 * This file exists for the staging environment only. Production remains
 * Netlify (`docs/DEPLOYMENT_DECISION.md`); the Vercel project that builds this
 * code is `edureach-hub-staging`, is pointed at the staging Supabase project,
 * and must never receive production keys. See
 * `docs/operations/STAGING_ENVIRONMENT.md`.
 *
 * Why the wrapper: `vercel.json` rewrites every `/api/*` request to this
 * function as `/api/index?__path=<original-path>`, because a plain rewrite to
 * `/api/index` would erase the path the Express router needs. The wrapper
 * restores the original URL before handing over, and passes untouched URLs
 * through (direct function calls, and the `api/[...path].ts` catch-all).
 *
 * `server.ts` already refuses to bind a listener when `VERCEL` is set, so
 * importing `app` here cannot start a second server inside the function.
 */
function restoreOriginalPath(req: IncomingMessage): void {
  if (!req.url) return;
  const queryStart = req.url.indexOf('?');
  const pathname = queryStart >= 0 ? req.url.slice(0, queryStart) : req.url;
  if (pathname !== '/api/index' && pathname !== '/api/index/') return;

  const params = new URLSearchParams(queryStart >= 0 ? req.url.slice(queryStart + 1) : '');
  const forwarded = params.get('__path');
  if (forwarded === null) return;

  params.delete('__path');
  const rest = params.toString();
  const clean = forwarded.replace(/^\/+/, '');
  // The `/api/:path*` rewrite captures the path WITHOUT the `/api` prefix, so
  // this normally prepends it. The `clean.startsWith('api/')` guard keeps the
  // restoration idempotent for direct calls that already carry the prefix.
  const restored = !clean ? '/api' : clean === 'api' || clean.startsWith('api/') ? `/${clean}` : `/api/${clean}`;
  req.url = `${restored}${rest ? `?${rest}` : ''}`;
}

export default function handler(req: IncomingMessage, res: ServerResponse): void {
  restoreOriginalPath(req);
  app(req, res);
}
