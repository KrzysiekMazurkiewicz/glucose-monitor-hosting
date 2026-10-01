import { build } from 'esbuild';
await build({
  entryPoints: ['adapter-entry.ts'], bundle: true, format: 'esm', platform: 'node', outfile: 'dist/adapter.mjs',
  tsconfig: 'tsconfig.adapter.json', define: { 'import.meta.env': '{}' }, logLevel: 'warning',
});
console.log('adapter bundle OK');
