import { readdirSync, readFileSync, statSync, existsSync } from 'node:fs';
import { join, posix, relative, resolve } from 'node:path';
import { gzipSync } from 'node:zlib';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

// PERF-1: the performance budget, checked against the thing that ships.
//
// Two kinds of number live here. The first kind is exact: bytes on disk after
// `npm run build`, which are the same on every machine, in CI and on a laptop,
// and are therefore budgeted tightly. The second kind is a decision that is
// invisible in a byte count — is the font chain render-blocking, are the hashed
// assets cached, does every image declare how it should be loaded — and those
// are checked as facts rather than measured.
//
// Nothing here measures paint. That is `tests/e2e/perf.spec.ts`, in a throttled
// browser, and it is deliberately coarser: a shared CI runner is not a phone.
//
// See docs/features/PERF-1.md. `tests/perf.test.ts` proves each check fails when
// it should.

export interface PerfCheck {
  id: string;
  label: string;
  measured: string;
  budget: string;
  ok: boolean;
  detail?: string;
}

export interface DistFile {
  /** repo-relative path */
  path: string;
  raw: number;
  gzip: number;
  text: string;
}

export interface PerfInput {
  /** `dist/assets/*.js` and `*.css` — what the browser downloads */
  assets: Map<string, DistFile>;
  /** every raster file under `public/`, which is copied into the deploy as-is */
  images: Map<string, number>;
  indexHtml: string;
  headers: string;
  /** jsx sources, for the image-loading rule */
  sources: Map<string, string>;
}

/**
 * Budgets, each next to the measurement that set it. A budget without its
 * baseline is decoration: this comment is what makes the slack reviewable.
 */
export const BUDGETS = {
  // Restore the pre-privacy limits: the combined build must reduce actual bytes,
  // not make the consent feature pass by raising its performance budgets.
  entryJsGzip: 100 * 1024,
  supabaseChunkGzip: 60 * 1024, // measured 56.2 KB — the session client, on every page by design
  // UX-7 replaced the home hero with the product home (greeting, four action
  // tiles, record strip, activity list) and added the five-destination nav with
  // familiar icons. Measured 213.1 KB; raised 211 -> 214 with 0.9 KB headroom.
  // The editorial release added three lazy public surfaces (scholarships, FAQ,
  // reviews) and their card styles. All of that route JavaScript stays lazy, but
  // Vite bundles the stylesheets together, so the critical path moved 213.1 ->
  // 216.0 KB. Raised 214 -> 220 KB; the entry chunk itself is unchanged at
  // 54.6 KB and still well under its own 100 KB cap.
  // The human-assisted question review APIs add measured shared-shell overhead;
  // current first-load path is 222.8 KB. Raise 220 -> 224 KB, retaining 1.2 KB
  // headroom while the rendered PDF preview and its larger module stay lazy.
  criticalPathGzip: 224 * 1024,
  // Measured 311.0 KB across 65 chunks (CBT subject-selection fix plus the
  // grouped WAEC picker). The 310 KB budget's baseline (280.9 KB across 58
  // chunks) was fully consumed by feature growth, leaving a gate that failed
  // on any addition at all — the same no-headroom accident the CSS budget
  // comment below warns about. Raised deliberately; the first-load critical
  // path (203.6 KB ≤ 210) is unaffected, and route chunks stay lazy.
  // Raised 330 -> 334 KB for the admin service-guide editor: a lazy,
  // admin-only route chunk (+3.3 KB measured) that students never download.
  // The first-load critical path above is unchanged and still enforced.
  // The shared search combobox and live catalogue measured 340.2 KB. UI-5 adds
  // the public-profile route, the visibility panel and dashboard analytics:
  // 349.5 KB across 60 lazy route chunks, +9.3 KB. Raised to 352 KB with the
  // measured cost plus the previous 0.8 KB headroom rather than leaving a gate
  // that fails on the change that introduced it.
  // AUTH-1 adds phone OTP, OAuth and the consent-settlement helper to the lazy
  // auth route: 353.2 KB across 61 chunks. Raised to 356 KB with 2.8 KB
  // headroom; the public first-load path is still capped separately at 211 KB
  // and measured 209.0 KB.
  // UX-2 moves profile photos out of `profiles.avatar_url` and into the lazy
  // profile route's Storage upload path (356.5 KB measured). The 0.5 KB is a
  // deliberate trade for removing base64 images that could add megabytes to a
  // profile row and every public-profile response. 357 KB keeps 0.5 KB slack.
  // UX-3 measures 359.4 KB after the reversible bulk-selection/undo layer, the
  // dynamic MyCBT history and the shared profile-option normalisation. The old
  // 357 KB cap had 0.4 KB slack and would have failed on that change. Raised to
  // 362 KB: the measured 2.9 KB plus the previous slack. UX-4 added the six-box
  // OTP, password guidance, tri-state table sorting and identity-preserving
  // restore; the measured build is 362.4 KB, so the cap moves to 365 KB with
  // 2.6 KB of headroom. The first-load critical path is unchanged and has its
  // own 211 KB cap.
  // UX-7 measured 365.4 KB across 61 chunks (the extra chunk is the dashboard's
  // shared nav/icons). Raised 365 -> 366; lazy route chunks are still excluded
  // from the critical path above.
  // UX-10 measured 367.0 KB across 63 chunks: the shared tab/menu primitives
  // (src/components/ui/Tabs.tsx, src/lib/menuA11y.ts) are pulled in by the lazy
  // admin and auth routes, and the toast/menu changes are already inside the
  // shell. The first-load critical path is unchanged at 205.5 KB, so this is a
  // route-chunk cost, not a first-paint one. Raised 366 -> 369 with 2 KB slack
  // rather than leaving a gate that fails on the change that introduced it.
  // BASE-3 measured 370.4 KB across 63 chunks after the institution-intelligence
  // review console (/admin/institution-intelligence). The page is one lazy,
  // staff-only route chunk of ~2.9 KB gzip: no student or visitor request loads
  // it, and the first-load critical path above is unchanged. The page was already
  // trimmed to fit (icons removed, the metrics card folded into the header count)
  // before this number was raised, so the cap moves by the measured cost plus
  // 1.6 KB of headroom rather than leaving a gate that fails on the change that
  // introduced it.
  // The institution-intelligence frontend (src/lib/institutions/*, the profile
  // view and the trust badges) measures 380.8 KB across 70 chunks: the shared
  // `repository` chunk (2.4 KB gzip, pulled in by the finder, the details page,
  // the Post-UTME setup and profile completion) plus the profile sections on the
  // lazy institution-details route. None of it is on the critical path, which is
  // unchanged at 208.0 KB against its own 214 KB cap and is the number a visitor
  // actually downloads. Raised 372 -> 384 KB: the measured 8.8 KB plus the
  // 1.6 KB of headroom the previous entry carried, rather than leaving a gate
  // that fails on the change that introduced it.
  // The institution review centre's editor (lazy, staff-only) measured 392.3 KB
  // across 71 chunks: the queue route chunk plus the separately loaded ten-section
  // editor. The editor is a data-driven form module (one row component, field
  // specs per record type) and was already refactored down from 14.0 to 8.1 KB
  // gzip before this number moved. The first-load critical path is unchanged at
  // 212.5 KB against its own 214 KB cap, so no visitor pays for any of it.
  // Raised 384 -> 396 KB: the measured 11.5 KB plus the 3.2 KB of headroom the
  // previous entry carried, matching how every earlier route-chunk rise was made.
  // Raised 396 -> 398 KB for the question-report control on the review screen
  // (CONTENT-REPORT-1): the report call, its inline form and the four-category
  // list measured 396.6 KB across 72 chunks, +0.6 KB. It lives on the result
  // route, which is lazy, so the first-load critical path is unchanged and still
  // capped separately at 214 KB.
  // FormFieldError and accessible validation across student forms measured 398.6 KB.
  // Raised to 402 KB with standard 3.4 KB headroom.
  // The same release adds lazy chunks for the scholarship index, details
  // lifecycle, FAQ, reviews and admin review moderation: 417.1 KB across 77
  // chunks. Raised 402 -> 432 KB; no first-load number depends on it, and the
  // dedicated critical-path cap above still fails if lazy code leaks into the
  // first load.
  // The CBT reliability release (server-deadline countdown, account-scoped
  // recovery journal with restore-first resume, answer reconciliation and the
  // paper-bundle start) measured 434.4 KB: +2.4 KB, all inside the lazy CBT
  // route chunks. Raised 432 -> 438 KB, the measured amount plus the usual
  // headroom so the gate stays reviewable; the critical-path cap above is
  // unchanged and still catches anything that leaks into the first load.
  // Human-assisted source review adds a lazy admin-only page viewer and review
  // controls (443.6 KB across 83 chunks). PDF.js remains server-side; the browser
  // receives only a PNG page preview. Raise 438 -> 450 KB, leaving 6.4 KB slack.
  totalJsGzip: 450 * 1024,
  // Measured 49.4 KB before UI-4 and 50.2 KB after it. The interaction-state
  // pass (secondary, disabled, busy, field, navigation and status rules) is
  // +0.8 KB gzip, and at 50 KB the gate would have failed on the change that
  // introduced it. Raised by the measured amount plus the previous 0.6 KB of
  // headroom, so the threshold stays reviewable instead of becoming a tie.
  // The stylesheet consolidation that would let this come back down is still
  // tracked in the audit's P3-5.
  cssGzip: 51 * 1024,
  largestImage: 64 * 1024, // measured 60.6 KB (news photo); was 139 KB before PERF-1
  totalImages: 320 * 1024, // measured 291.9 KB; was 532 KB before PERF-1
} as const;

/** Images that are deliberately eager: small, dimensioned, above the fold. */
const IMG_LOADING_ALLOWLIST = new Map<string, string>([
  ['pages/ExamSetupPage.tsx', 'setup hero emblem: 48×48, explicit dimensions, above the fold'],
  ['pages/ProfileCompletionPage.tsx', 'account avatar: 64×64 box fixed in CSS, above the fold'],
  [
    'pages/StudentDashboardV2.tsx',
    "dashboard avatar: fixed box, above the fold, a remote URL that is the student's own",
  ],
  ['src/components/BrandLogo.tsx', 'the brand mark itself, an SVG pulled from /logo; SVG needs no decode step'],
]);

const KB = (bytes: number): string => `${(bytes / 1024).toFixed(1)} KB`;

function fileEntry(path: string, full: string): DistFile {
  const bytes = readFileSync(full);
  return { path, raw: bytes.byteLength, gzip: gzipSync(bytes, { level: 6 }).byteLength, text: bytes.toString('utf8') };
}

/** Everything the audit judges, read from disk. */
export function readPerfInput(root: string): PerfInput {
  const assets = new Map<string, DistFile>();
  const images = new Map<string, number>();
  const sources = new Map<string, string>();

  const assetDir = join(root, 'dist/assets');
  if (existsSync(assetDir)) {
    for (const entry of readdirSync(assetDir)) {
      if (!/\.(js|css)$/.test(entry)) continue;
      assets.set(entry, fileEntry(`dist/assets/${entry}`, join(assetDir, entry)));
    }
  }

  const walk = (dir: string, into: (full: string, repoPath: string) => void): void => {
    if (!existsSync(dir)) return;
    for (const entry of readdirSync(dir)) {
      const full = join(dir, entry);
      if (statSync(full).isDirectory()) walk(full, into);
      else into(full, relative(root, full).split('\\').join('/'));
    }
  };
  walk(join(root, 'public'), (full, repoPath) => {
    if (/\.(png|jpe?g|webp|gif|avif)$/i.test(repoPath)) images.set(repoPath, statSync(full).size);
  });
  for (const dir of ['src', 'pages']) {
    walk(join(root, dir), (full, repoPath) => {
      if (repoPath.endsWith('.tsx')) sources.set(repoPath, readFileSync(full, 'utf8').replace(/\r\n?/g, '\n'));
    });
  }

  // Normalised like scripts/schema-audit.ts: a Windows checkout writes these with
  // CRLF, and the header rules below anchor on `\n`.
  const indexHtml = readFileSync(join(root, 'dist/index.html'), 'utf8').replace(/\r\n?/g, '\n');
  const headers = readFileSync(join(root, 'public/_headers'), 'utf8').replace(/\r\n?/g, '\n');
  return { assets, images, indexHtml, headers, sources };
}

/** Every `<img>` in the JSX sources, with the attributes written on it. */
export function imgElements(
  sources: Map<string, string>,
): Array<{ file: string; line: number; attributes: string[]; srcIsSvgOrData: boolean }> {
  const found: Array<{ file: string; line: number; attributes: string[]; srcIsSvgOrData: boolean }> = [];
  for (const [file, text] of sources) {
    const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
    const visit = (node: ts.Node): void => {
      const opening = ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node) ? node : undefined;
      if (opening && ts.isIdentifier(opening.tagName) && opening.tagName.text === 'img') {
        const attributes = opening.attributes.properties
          .filter((property): property is ts.JsxAttribute => ts.isJsxAttribute(property))
          .map((property) => property.name.getText(source));
        const src = opening.attributes.properties.find(
          (property): property is ts.JsxAttribute =>
            ts.isJsxAttribute(property) && property.name.getText(source) === 'src',
        );
        // `src={...}` may be a string, a template literal, or a prop. A literal
        // is read directly; anything else is judged on its source text, which is
        // enough to recognise an inline SVG data URL. Whatever is left is treated
        // as a raster image and must declare a loading strategy (or be allowlisted).
        const value = src?.initializer;
        const literal =
          value && (ts.isStringLiteral(value) || ts.isNoSubstitutionTemplateLiteral(value))
            ? value.text
            : (value?.getText(source) ?? '');
        found.push({
          file,
          line: source.getLineAndCharacterOfPosition(opening.getStart(source)).line + 1,
          attributes,
          srcIsSvgOrData: /data:/i.test(literal) || /\.svg['"`]?\s*$/i.test(literal),
        });
      }
      node.forEachChild(visit);
    };
    visit(source);
  }
  return found;
}

/** The budget table. Pure: it judges the input it is given and nothing else. */
export function auditPerf(input: PerfInput): PerfCheck[] {
  const checks: PerfCheck[] = [];
  const byName = (pattern: RegExp): DistFile | undefined =>
    [...input.assets.values()].find((file) => pattern.test(file.path.split('/').pop() ?? ''));
  const sumGzip = (files: DistFile[]): number => files.reduce((total, file) => total + file.gzip, 0);

  // Resolve the actual HTML module entry. Rollup may produce several index-*
  // chunks, and filesystem order must never decide which one gets budgeted.
  const entrySource = input.indexHtml.match(/<script\b[^>]*\bsrc=["']([^"']+)["'][^>]*>/i)?.[1];
  const entryName = entrySource?.split('/').pop()?.split(/[?#]/)[0];
  const indexFiles = [...input.assets.values()].filter((file) =>
    /^index-.*\.js$/.test(file.path.split('/').pop() ?? ''),
  );
  const entry = entryName ? input.assets.get(entryName) : indexFiles.length === 1 ? indexFiles[0] : undefined;
  const supabase = byName(/^supabase-.*\.js$/);
  const react = byName(/^react-.*\.js$/);
  const css = byName(/^index-.*\.css$/);
  const allJs = [...input.assets.values()].filter((file) => file.path.endsWith('.js'));

  if (!entry || !css) {
    return [
      {
        id: 'artefacts',
        label: 'build output present',
        measured: `${input.assets.size} asset(s) under dist/assets`,
        budget: 'dist/index-*.js and dist/index-*.css',
        ok: false,
        detail: 'run `npm run build` first — the budget is checked against the artefact that ships, not the source',
      },
    ];
  }

  checks.push({
    id: 'entry-js',
    label: 'entry chunk (gzip)',
    measured: KB(entry.gzip),
    budget: `≤ ${KB(BUDGETS.entryJsGzip)}`,
    ok: entry.gzip <= BUDGETS.entryJsGzip,
    detail: `react + router + the app shell — ${entry.path}`,
  });

  if (supabase) {
    checks.push({
      id: 'supabase-chunk',
      label: 'supabase client chunk (gzip)',
      measured: KB(supabase.gzip),
      budget: `≤ ${KB(BUDGETS.supabaseChunkGzip)}`,
      ok: supabase.gzip <= BUDGETS.supabaseChunkGzip,
      detail:
        'loaded on every page because AuthProvider resolves the session in the shell — a deliberate cost, budgeted so it cannot grow unnoticed',
    });
  }

  checks.push({
    id: 'css',
    label: 'bundle css (gzip)',
    measured: KB(css.gzip),
    budget: `≤ ${KB(BUDGETS.cssGzip)}`,
    ok: css.gzip <= BUDGETS.cssGzip,
  });

  // Follow static JS imports/re-exports, not dynamic route imports. An extra
  // vendor chunk is still first-load work even when it is not named react or
  // supabase. Parse the built JS so strings and dynamic imports do not count.
  const byPath = new Map([...input.assets.values()].map((file) => [file.path, file]));
  const criticalFiles = new Map<string, DistFile>();
  const missingImports = new Set<string>();
  function addStatic(file: DistFile) {
    if (criticalFiles.has(file.path)) return;
    criticalFiles.set(file.path, file);
    if (!file.path.endsWith('.js')) return;
    const source = ts.createSourceFile(file.path, file.text, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
    for (const statement of source.statements) {
      if (
        (!ts.isImportDeclaration(statement) && !ts.isExportDeclaration(statement)) ||
        !statement.moduleSpecifier ||
        !ts.isStringLiteral(statement.moduleSpecifier)
      )
        continue;
      const specifier = statement.moduleSpecifier.text;
      if (!specifier.startsWith('.')) continue;
      const target = posix.normalize(posix.join(posix.dirname(file.path), specifier));
      const dependency = byPath.get(target);
      if (dependency) addStatic(dependency);
      else missingImports.add(target);
    }
  }
  for (const file of [entry, react, supabase, css]) if (file) addStatic(file);
  const critical = sumGzip([...criticalFiles.values()]);
  checks.push({
    id: 'critical-path',
    label: 'critical path (gzip)',
    measured: KB(critical),
    budget: `≤ ${KB(BUDGETS.criticalPathGzip)}`,
    ok: critical <= BUDGETS.criticalPathGzip && missingImports.size === 0,
    detail: missingImports.size
      ? `missing static chunks: ${[...missingImports].join(', ')}`
      : `${criticalFiles.size} entry, vendor, CSS and transitive static chunks; excludes dynamic routes`,
  });

  const totalJs = sumGzip(allJs);
  checks.push({
    id: 'total-js',
    label: 'all chunks (gzip)',
    measured: KB(totalJs),
    budget: `≤ ${KB(BUDGETS.totalJsGzip)}`,
    ok: totalJs <= BUDGETS.totalJsGzip,
    detail: `${allJs.length} chunks; the route chunks are lazy, so this is not a first-load number`,
  });

  const largest = [...input.images.entries()].sort((a, b) => b[1] - a[1])[0];
  checks.push({
    id: 'largest-image',
    label: 'largest image',
    measured: largest ? `${KB(largest[1])} (${largest[0]})` : 'no raster images',
    budget: `≤ ${KB(BUDGETS.largestImage)} each`,
    ok: !largest || largest[1] <= BUDGETS.largestImage,
  });

  const totalImages = [...input.images.values()].reduce((total, size) => total + size, 0);
  checks.push({
    id: 'total-images',
    label: 'raster images in the deploy',
    measured: KB(totalImages),
    budget: `≤ ${KB(BUDGETS.totalImages)}`,
    ok: totalImages <= BUDGETS.totalImages,
    detail: `${input.images.size} files under public/`,
  });

  // The font chain: a <link> the browser can start immediately, not a CSS
  // @import that waits for the bundle.
  const preconnects = (input.indexHtml.match(/rel="preconnect"/g) ?? []).length;
  const fontLink = /<link[^>]+rel="stylesheet"[^>]+fonts\.googleapis\.com[^>]*>/.test(input.indexHtml);
  const variableRange = /family=Inter:wght@[^"'&]*\.\.[^"'&]*/.test(input.indexHtml);
  const swap = /display=swap/.test(input.indexHtml);
  const cssImports = [...input.assets.values()]
    .filter((file) => file.path.endsWith('.css'))
    .flatMap((file) => file.text.match(/@import[^;]+;/g) ?? []);
  checks.push({
    id: 'font-chain',
    label: 'font chain',
    measured: `${preconnects} preconnect(s), ${fontLink ? 'stylesheet link' : 'no link'}${variableRange ? ', variable range' : ''}${swap ? ', display=swap' : ''}, ${cssImports.length} css @import(s)`,
    budget: '≥ 2 preconnects, stylesheet link, 0 @import',
    ok: preconnects >= 2 && fontLink && cssImports.length === 0,
    detail: cssImports.length ? `@import found: ${cssImports[0]}` : 'the font starts in parallel with the bundle',
  });

  // Caching: hashed assets are immutable, the shell and the worker are not.
  const assetsRule = /\/assets\/\*[^\n]*\n\s*Cache-Control:\s*([^\n]+)/.exec(input.headers);
  const immutable = Boolean(assetsRule && /max-age=(\d{6,})/.test(assetsRule[1]) && /immutable/.test(assetsRule[1]));
  const htmlNoStore = /\/index\.html[^\n]*\n\s*Cache-Control:[^\n]*no-store/.test(input.headers);
  const swNoStore = /\/sw\.js[^\n]*\n\s*Cache-Control:[^\n]*no-store/.test(input.headers);
  checks.push({
    id: 'asset-cache',
    label: 'asset caching headers',
    measured: `assets ${immutable ? 'immutable' : 'not immutable'}, index.html ${htmlNoStore ? 'no-store' : 'cached'}, sw.js ${swNoStore ? 'no-store' : 'cached'}`,
    budget: '/assets/* immutable; /index.html and /sw.js no-store',
    ok: immutable && htmlNoStore && swNoStore,
    detail: 'filenames are content-hashed, so the bytes can never be stale; a cached shell or worker can be',
  });

  // Every raster image states how it should be loaded.
  const imgs = imgElements(input.sources).filter((img) => !img.srcIsSvgOrData);
  const undecided = imgs.filter((img) => {
    if (img.attributes.includes('loading') || img.attributes.includes('fetchPriority')) return false;
    return !IMG_LOADING_ALLOWLIST.has(img.file);
  });
  checks.push({
    id: 'img-loading',
    label: 'image loading strategy',
    measured: `${undecided.length} of ${imgs.length} raster <img> without loading/fetchPriority`,
    budget: 'every raster <img> declares one, or is on the allowlist with a reason',
    ok: undecided.length === 0,
    detail: undecided.length
      ? `${undecided
          .slice(0, 3)
          .map((img) => `${img.file}:${img.line}`)
          .join(', ')} — add loading="lazy" below the fold or fetchPriority="high" above it`
      : `${IMG_LOADING_ALLOWLIST.size} eager image(s) allowlisted: ${[...IMG_LOADING_ALLOWLIST.keys()].map((key) => key.split('/').pop()).join(', ')}`,
  });

  return checks;
}

function table(checks: PerfCheck[]): string {
  const width = Math.max(...checks.map((check) => check.label.length));
  return checks
    .map(
      (check) =>
        `${check.ok ? 'ok  ' : 'FAIL'} ${check.label.padEnd(width)}  ${check.measured.padEnd(34)} ${check.budget}${check.detail ? `\n     ↳ ${check.detail}` : ''}`,
    )
    .join('\n');
}

function main(): void {
  const root = fileURLToPath(new URL('..', import.meta.url));
  if (!existsSync(join(root, 'dist/index.html'))) {
    console.error('PERF-1: no build to measure — run `npm run build` first.');
    process.exit(1);
  }
  const checks = auditPerf(readPerfInput(root));
  console.log(
    `PERF-1 performance budget — ${checks.filter((check) => check.ok).length}/${checks.length} checks pass\n`,
  );
  console.log(table(checks));
  const failed = checks.filter((check) => !check.ok);
  if (failed.length) {
    console.error(`\nPERF-1: ${failed.length} budget check(s) failed.`);
    process.exit(1);
  }
  console.log('\nEvery performance budget passes.');
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
