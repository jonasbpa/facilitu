#!/usr/bin/env node
// Development loop for the NestJS apps: compile with tsc (which emits the decorator metadata
// Nest needs, unlike esbuild-style transpilers), then run dist/main.js under `node --watch`,
// which restarts whenever tsc rewrites the output. Loads .env when present.
//
// Usage, from an app folder: facilitoo-nest-dev
import { spawn, spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { join } from 'node:path';

const cwd = process.cwd();
const tsc = createRequire(join(cwd, 'package.json')).resolve('typescript/bin/tsc');
const project = ['-p', 'tsconfig.build.json'];

const initial = spawnSync(process.execPath, [tsc, ...project], { cwd, stdio: 'inherit' });
if (initial.status !== 0) {
  process.exit(initial.status ?? 1);
}

const children = [
  spawn(process.execPath, [tsc, ...project, '--watch', '--preserveWatchOutput'], {
    cwd,
    stdio: 'inherit',
  }),
  spawn(process.execPath, ['--watch', '--env-file-if-exists=.env', 'dist/main.js'], {
    cwd,
    stdio: 'inherit',
  }),
];

function stop(signal) {
  for (const child of children) child.kill(signal);
}
process.on('SIGINT', () => stop('SIGINT'));
process.on('SIGTERM', () => stop('SIGTERM'));
for (const child of children) {
  child.on('exit', (code) => {
    stop('SIGTERM');
    process.exitCode = code ?? 0;
  });
}
