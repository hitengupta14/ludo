// Bundles the pinned supabase-js into vendor/, so the site needs no CDN and no build step.
import { build } from 'esbuild';
import { readFileSync } from 'node:fs';

const { version } = JSON.parse(readFileSync(new URL('../node_modules/@supabase/supabase-js/package.json', import.meta.url), 'utf8'));
await build({
  stdin: { contents: "export { createClient } from '@supabase/supabase-js';", resolveDir: process.cwd() },
  outfile: 'vendor/supabase.js', bundle: true, format: 'esm', minify: true, target: 'es2022', platform: 'browser',
  legalComments: 'none', banner: { js: `/* @supabase/supabase-js ${version} (MIT). Regenerate with: npm run vendor */` },
});
