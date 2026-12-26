import react from '@vitejs/plugin-react';
import path from 'path';
import { defineConfig, loadEnv } from 'vite';
import { describeClientExposures, findClientExposures } from './scripts/client-secret-guard';
import { clientSupabaseEnv } from './scripts/client-env-check';

// These Lucide icons are consumed only by route-lazy screens in the current
// route graph. Keep the static entry's icons out of this shared lazy chunk.
const ROUTE_LAZY_ICONS = new Set([
  'check',
  'plus',
  'upload',
  'download',
  'external-link',
  'pencil',
  'eye',
  'lock',
  'circle-question-mark',
  'database',
  'file-up',
  'chromium',
  'lock-keyhole',
  'phone',
  'camera',
  'copy',
  'smartphone',
  'sparkles',
  'globe',
  'mail',
  'alarm-clock',
  'bookmark',
  'key-round',
  'monitor-play',
  'shield',
  'square-pen',
  'loader-circle',
  'eraser',
  'flag',
  'grid-3x3',
  'send',
  'sliders-horizontal',
  'rotate-ccw',
  'chevron-left',
  'chevron-right',
  'share-2',
  'life-buoy',
  'message-square-plus',
  'tag',
  'users',
  'shield-question-mark',
  'clipboard-list',
  'badge-check',
  'calendar-clock',
  'map-pin',
  'list-checks',
  'trash-2',
  'eye-off',
  'clock-3',
  'link-2',
  'link-2-off',
  'user-round',
  'bookmark-plus',
  'chevron-down',
  'shield-alert',
  'pause',
  'play',
]);

export default defineConfig(({ mode }) => {
  // Hosts such as Netlify commonly hold the public project URL and anon key
  // under their unprefixed names. Vite only inlines `VITE_*`, so without this
  // the browser bundle looked unconfigured even though the deployment had the
  // values; the build then refused to publish. Only the two public values are
  // inlined, and a privileged key is still refused below.
  const client = clientSupabaseEnv({ ...loadEnv(mode, process.cwd(), ''), ...process.env });
  const define: Record<string, string> = {};
  if (client.url) define['import.meta.env.VITE_SUPABASE_URL'] = JSON.stringify(client.url);
  if (client.key) {
    define['import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY'] = JSON.stringify(client.key);
    define['import.meta.env.VITE_SUPABASE_ANON_KEY'] = JSON.stringify(client.key);
  }

  return {
    define,
    plugins: [
      react(),
      {
        name: 'reject-privileged-client-values',
        // Vite has already loaded the selected mode's env files and applied its
        // precedence rules here, but has not yet bundled or served client code.
        configResolved(config) {
          // Vite has already resolved every env source (process, `.env`, mode
          // files) by now. Report the variable and the rule, never the value: this
          // message is printed in build logs and CI summaries.
          const exposures = findClientExposures(config.env);
          if (exposures.length > 0) {
            throw new Error(
              'A privileged or private value was found in client-exposed configuration. Remove it from VITE_ variables before starting Vite.\n' +
                describeClientExposures(exposures).join('\n'),
            );
          }
        },
      },
    ],
    resolve: {
      alias: {
        '@': path.resolve(__dirname, '.'),
      },
    },
    build: {
      // Build-only minification reduces shipped bytes without changing the budgets.
      minify: 'terser' as const,
      // Keep the shipped bundle inside the static first-load budget. These are
      // semantics-preserving terser passes; error logging is deliberately kept.
      terserOptions: {
        compress: {
          passes: 3,
          hoist_funs: true,
          inline: 3,
          reduce_vars: true,
          pure_getters: true,
          toplevel: true,
          ecma: 2020,
          drop_console: true,
        },
        mangle: { toplevel: true },
      },
      chunkSizeWarningLimit: 600,
      rollupOptions: {
        output: {
          // Group lazy admin screens for better cross-screen compression. The
          // group remains dynamically loaded, outside the public critical path.
          onlyExplicitManualChunks: true,
          manualChunks(id) {
            if (/node_modules\/(react|react-dom|scheduler)\//.test(id)) return 'react';
            if (id.includes('/node_modules/@supabase/')) return 'supabase';
            if (/\/pages\/Admin[^/]+Page\.tsx$/.test(id)) return 'admin-pages';
            const icon = id.match(/\/lucide-react\/dist\/esm\/icons\/([^/]+)\.js$/)?.[1];
            if (icon && ROUTE_LAZY_ICONS.has(icon)) return 'shared-icons';
          },
        },
      },
    },
    server: {
      allowedHosts: true as const,
      // HMR can be disabled in environments that set DISABLE_HMR.
      hmr: process.env.DISABLE_HMR !== 'true',
      watch: process.env.DISABLE_HMR === 'true' ? null : {},
    },
  };
});
