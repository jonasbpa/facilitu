#!/usr/bin/env node
// Guards against install loops and runaway node_modules trees (a past project ended up with
// billions of files after npm resolved workspace packages recursively). Dependency-free on
// purpose: it must run before anything is installed. Run from the repository root:
//
//   node scripts/check-workspace.mjs
//
// Fails when:
// - pnpm-workspace.yaml globs are anything other than `apps/*` and `packages/*`;
// - a manifest uses a `file:` / `link:` / path dependency, depends on itself or on the root, or
//   depends on a workspace package without the `workspace:` protocol;
// - a manifest has install-type lifecycle scripts (other than the root pnpm-only guard);
// - a package script (outside the root) calls `turbo`;
// - package-lock.json, npm-shrinkwrap.json or yarn.lock exists;
// - a node_modules folder exists inside a workspace package's src or dist.
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';

const root = process.cwd();
const EXPECTED_GLOBS = ['apps/*', 'packages/*'];
const ROOT_GUARD =
  "node -e \"if(!(process.env.npm_config_user_agent||'').startsWith('pnpm/')){console.error('This repository uses pnpm. Run: corepack pnpm install');process.exit(1)}\"";
const INSTALL_SCRIPTS = [
  'preinstall',
  'install',
  'postinstall',
  'preprepare',
  'prepare',
  'postprepare',
  'prepublish',
  'prepack',
  'postpack',
  'dependencies',
];
const DEPENDENCY_FIELDS = [
  'dependencies',
  'devDependencies',
  'peerDependencies',
  'optionalDependencies',
];
const FORBIDDEN_LOCKFILES = ['package-lock.json', 'npm-shrinkwrap.json', 'yarn.lock'];

const problems = [];
const fail = (message) => problems.push(message);

/** Reads the `packages:` list of pnpm-workspace.yaml without a YAML dependency. */
function readWorkspaceGlobs() {
  const file = join(root, 'pnpm-workspace.yaml');
  if (!existsSync(file)) {
    fail('pnpm-workspace.yaml is missing');
    return [];
  }
  const globs = [];
  let inPackages = false;
  for (const raw of readFileSync(file, 'utf8').split(/\r?\n/)) {
    const line = raw.replace(/#.*$/, '').trimEnd();
    if (!line.trim()) continue;
    if (/^\S/.test(line)) {
      inPackages = /^packages:\s*$/.test(line);
      if (/^packages:\s*\S/.test(line)) fail('pnpm-workspace.yaml: write packages as a list');
      continue;
    }
    if (inPackages) {
      const match = /^\s+-\s+['"]?([^'"]+)['"]?\s*$/.exec(line);
      if (match) globs.push(match[1]);
      else fail(`pnpm-workspace.yaml: unexpected line under packages: ${raw.trim()}`);
    }
  }
  return globs;
}

function readManifest(dir) {
  const file = join(dir, 'package.json');
  return JSON.parse(readFileSync(file, 'utf8'));
}

function listWorkspaceDirs(globs) {
  const dirs = [];
  for (const glob of globs) {
    const base = join(root, glob.replace(/\/\*$/, ''));
    if (!existsSync(base)) continue;
    for (const entry of readdirSync(base, { withFileTypes: true })) {
      if (entry.isDirectory() && existsSync(join(base, entry.name, 'package.json'))) {
        dirs.push(join(base, entry.name));
      }
    }
  }
  return dirs;
}

const globs = readWorkspaceGlobs();
if (JSON.stringify([...globs].sort()) !== JSON.stringify(EXPECTED_GLOBS)) {
  fail(
    `pnpm-workspace.yaml packages must be exactly ${EXPECTED_GLOBS.join(', ')}; got ${globs.join(', ') || '(none)'}`,
  );
}

const rootManifest = readManifest(root);
const workspaceDirs = listWorkspaceDirs(EXPECTED_GLOBS);
const manifests = [
  { dir: root, manifest: rootManifest, isRoot: true },
  ...workspaceDirs.map((dir) => ({ dir, manifest: readManifest(dir), isRoot: false })),
];
const workspaceNames = new Set(manifests.filter((m) => !m.isRoot).map((m) => m.manifest.name));

if (!/^pnpm@\d+\.\d+\.\d+$/.test(rootManifest.packageManager ?? '')) {
  fail('root package.json must pin "packageManager": "pnpm@<exact version>"');
}
if (rootManifest.scripts?.preinstall !== ROOT_GUARD) {
  fail('root package.json must keep the pnpm-only preinstall guard unchanged');
}

for (const { dir, manifest, isRoot } of manifests) {
  const where = relative(root, join(dir, 'package.json')) || 'package.json';

  for (const field of DEPENDENCY_FIELDS) {
    for (const [name, spec] of Object.entries(manifest[field] ?? {})) {
      if (/^(file|link|portal):/.test(spec) || /^\.{0,2}\//.test(spec) || spec === '.') {
        fail(`${where}: ${field}.${name} uses a path dependency (${spec})`);
      }
      if (name === manifest.name) fail(`${where}: ${field} depends on the package itself`);
      if (name === rootManifest.name) fail(`${where}: ${field} depends on the workspace root`);
      if (workspaceNames.has(name) && !spec.startsWith('workspace:')) {
        fail(`${where}: ${field}.${name} must use the workspace: protocol (got ${spec})`);
      }
    }
  }

  for (const [script, command] of Object.entries(manifest.scripts ?? {})) {
    if (INSTALL_SCRIPTS.includes(script) && !(isRoot && script === 'preinstall')) {
      fail(`${where}: lifecycle script "${script}" is not allowed`);
    }
    if (!isRoot && /(^|[\s;&|(])turbo(\s|$)/.test(command)) {
      fail(`${where}: script "${script}" calls turbo; only root scripts may`);
    }
  }

  if (!isRoot) {
    for (const folder of ['src', 'dist']) {
      const nested = join(dir, folder, 'node_modules');
      if (existsSync(nested) && statSync(nested).isDirectory()) {
        fail(`${relative(root, nested)} must not exist`);
      }
    }
  }
}

for (const lockfile of FORBIDDEN_LOCKFILES) {
  if (existsSync(join(root, lockfile)))
    fail(`${lockfile} must not exist: this repository uses pnpm`);
  for (const dir of workspaceDirs) {
    if (existsSync(join(dir, lockfile))) {
      fail(`${relative(root, join(dir, lockfile))} must not exist: this repository uses pnpm`);
    }
  }
}

if (problems.length > 0) {
  console.error(`Workspace check failed:\n${problems.map((p) => `  - ${p}`).join('\n')}`);
  process.exit(1);
}
console.log(`Workspace check passed: ${String(workspaceDirs.length)} packages, pnpm only.`);
