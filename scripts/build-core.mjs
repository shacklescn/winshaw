import { spawnSync } from 'node:child_process';
import { existsSync, writeFileSync } from 'node:fs';
import { delimiter, resolve } from 'node:path';

const local = resolve('artifacts/rust');
if (!process.env.CARGO_HOME && existsSync(local + '/cargo/bin/cargo')) {
  process.env.RUSTUP_HOME = local + '/rustup';
  process.env.CARGO_HOME = local + '/cargo';
  process.env.PATH = process.env.CARGO_HOME + '/bin' + delimiter + process.env.PATH;
}
function run(cmd, args) {
  const result = spawnSync(cmd, args, {stdio:'inherit'});
  if (result.error) throw new Error(cmd + ' unavailable. See docs/RUST.md', {cause: result.error});
  if (result.status !== 0) process.exit(result.status || 1);
}
const cargo = ['--manifest-path','backend/Cargo.toml','--locked'];
if (process.argv.includes('--test')) run('cargo', ['test', ...cargo]);
run('cargo', ['build', ...cargo, '--target', 'wasm32-unknown-unknown', '--release']);
run('wasm-bindgen', ['--target','nodejs','--out-dir','backend/pkg','--out-name','winshaw',
  resolve(process.env.CARGO_TARGET_DIR || 'backend/target', 'wasm32-unknown-unknown/release/winshaw_core.wasm')]);
writeFileSync('backend/pkg/package.json','{"type":"commonjs"}\n');
