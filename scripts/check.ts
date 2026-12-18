// Everything CI runs: typecheck, unit tests, extension build. Fails fast on the first broken step.
// Usage: bun run check [--install]
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';

const root = resolve(import.meta.dir, '..');
const run = (label: string, cmd: string[]) => {
  console.log(`\n▶ ${label}: ${cmd.join(' ')}`);
  const started = performance.now();
  const { exitCode } = Bun.spawnSync(cmd, { cwd: root, stdio: ['inherit', 'inherit', 'inherit'] });
  if (exitCode !== 0) {
    console.error(`\n✖ ${label} failed (exit ${exitCode}).`);
    process.exit(exitCode || 1);
  }
  console.log(`✔ ${label} (${((performance.now() - started) / 1000).toFixed(1)}s)`);
};

// A fresh git worktree has no node_modules, and tsc then reports only "TS2688: Cannot find type definition file
// for 'bun'". Say what is actually wrong instead.
const missing = ['@types/bun', '@types/chrome'].filter(name => !existsSync(resolve(root, 'node_modules', name)));
if (missing.length) {
  if (!process.argv.includes('--install')) {
    console.error('Missing node_modules (worktree?) — run "bun install" first.');
    process.exit(1);
  }
  run('install', ['bun', 'install', '--frozen-lockfile']);
}
run('typecheck', ['bun', 'run', 'typecheck']);
run('test', ['bun', 'run', 'test']);
run('build', ['bun', 'run', 'extension:build']);
console.log('\nAll checks passed.');
