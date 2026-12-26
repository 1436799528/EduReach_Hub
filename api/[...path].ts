/**
 * Catch-all twin of `api/index.ts`.
 *
 * Vercel's filesystem routing sends `/api/<anything>` here when no rewrite is
 * involved; the handler itself lives in `./index` so the path-restoration and
 * the Express app are defined exactly once.
 */
import handler from './index';

export default handler;
