import { build } from 'esbuild';
await build({
  entryPoints: ['src/server/index.ts'],
  bundle: true,
  platform: 'node',
  target: 'node22',
  format: 'cjs',
  outdir: 'dist/server',
  outExtension: { '.js': '.cjs' },
  external: ['ssh2'],
  sourcemap: true,
});
