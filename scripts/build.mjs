import { build } from 'esbuild';
await build({ entryPoints: ['src/main/index.ts', 'src/main/preload.ts', 'src/main/auth-preload.ts'], bundle: true,
  platform: 'node', target: 'node22', format: 'cjs', outdir: 'dist/main',
  outExtension: { '.js': '.cjs' }, external: ['electron', 'ssh2'], sourcemap: true });
