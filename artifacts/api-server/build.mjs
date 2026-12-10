import { build } from 'esbuild';
await build({
  entryPoints: ['src/index.ts'],
  bundle: true, platform: 'node', format: 'esm', target: 'node22',
  outfile: 'dist/index.mjs', sourcemap: true,
  external: ['pg', 'pg-native'],
  banner: { js: "import { createRequire } from 'node:module'; const require = createRequire(import.meta.url);" },
});
console.log('api-server build ok');
