import { copyFileSync, mkdirSync } from 'node:fs';
import { build } from 'esbuild';
await build({ entryPoints: ['src/main/index.ts', 'src/main/preload.ts', 'src/main/auth-preload.ts'], bundle: true,
  platform: 'node', target: 'node22', format: 'cjs', outdir: 'dist/main',
  outExtension: { '.js': '.cjs' }, external: ['electron', 'ssh2'], sourcemap: true });
mkdirSync('dist/main', { recursive: true });
copyFileSync('backend/pkg/winshaw_bg.wasm', 'dist/main/winshaw_bg.wasm');
