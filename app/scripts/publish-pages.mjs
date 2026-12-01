import { spawnSync } from 'node:child_process';
import { cp, mkdtemp, rm, mkdir } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import process from 'node:process';

/**
 * Publishes the freshly built site to the GitHub Pages repository.
 *
 * Dashboard edits live in data/realm.db; build.mjs folds them into
 * dist/index.html through data/snapshot.json. This script then replaces the
 * Pages repository content with dist plus the uploads it references, so the
 * public site matches the local build.
 */

const here = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dist = path.join(here, 'dist');
const uploads = path.join(here, 'data', 'uploads');
const owner = process.env.PAGES_OWNER || 'the-realm-cfw';
const repo = process.env.PAGES_REPO || owner + '.github.io';
const remote = 'https://github.com/' + owner + '/' + repo + '.git';
const branch = process.env.PAGES_BRANCH || 'main';

function run(args, cwd) {
  const result = spawnSync(args[0], args.slice(1), { cwd, stdio: 'inherit' });
  if (result.status !== 0) {
    throw new Error(args.join(' ') + ' exited with ' + result.status);
  }
}

if (!existsSync(dist)) {
  console.error('dist is missing. Run "npm run build" first.');
  process.exit(1);
}

const staging = await mkdtemp(path.join(tmpdir(), 'realm-pages-'));
try {
  await cp(dist, staging, { recursive: true });
  if (existsSync(uploads)) {
    await mkdir(path.join(staging, 'uploads'), { recursive: true });
    await cp(uploads, path.join(staging, 'uploads'), { recursive: true });
  }

  run(['git', 'init', '-b', branch], staging);
  run(['git', 'remote', 'add', 'origin', remote], staging);
  run(['git', 'add', '-A'], staging);
  run([
    'git',
    '-c', 'user.name=' + owner,
    '-c', 'user.email=' + owner + '@users.noreply.github.com',
    'commit', '-q', '-m', 'publish: ' + new Date().toISOString(),
  ], staging);
  run(['git', 'push', '-f', 'origin', branch], staging);

  console.log('Published to https://' + owner + '.github.io/');
} finally {
  await rm(staging, { recursive: true, force: true });
}
