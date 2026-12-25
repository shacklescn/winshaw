import { copyFileSync, mkdirSync } from 'node:fs';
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
mkdirSync('dist/server', { recursive: true });
copyFileSync('backend/pkg/winshaw_bg.wasm', 'dist/server/winshaw_bg.wasm');
