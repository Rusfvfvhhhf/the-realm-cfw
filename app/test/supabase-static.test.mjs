import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import path from 'node:path';

const root = process.cwd();

test('static frontend uses Supabase functions instead of the archived Node API', async () => {
  const main = await readFile(path.join(root, 'src', 'main.js'), 'utf8');
  const admin = await readFile(path.join(root, 'src', 'admin.js'), 'utf8');
  assert.match(main, /realm-activation/);
  assert.match(admin, /realm-admin/);
  assert.doesNotMatch(main, /fetch\(withBase\('\/api\//);
  assert.doesNotMatch(admin, /fetch\(withBase\('\/api\/admin\/login/);
});

test('browser sources never contain a server-side Supabase secret', async () => {
  for (const file of ['main.js', 'admin.js', 'decision.js']) {
    const source = await readFile(path.join(root, 'src', file), 'utf8');
    assert.doesNotMatch(source, /SUPABASE_SERVICE_ROLE_KEY|SUPABASE_SECRET_KEYS|sb_secret_/);
  }
});

test('build injects only public Supabase settings and ships the browser SDK', async () => {
  const build = await readFile(path.join(root, 'build.mjs'), 'utf8');
  assert.match(build, /__SUPABASE_URL__/);
  assert.match(build, /__SUPABASE_PUBLISHABLE_KEY__/);
  assert.match(build, /vendor.*supabase\.js/s);
  assert.doesNotMatch(build, /service_role/i);
});

test('package version is pinned for the Supabase browser client', async () => {
  const pkg = JSON.parse(await readFile(path.join(root, 'package.json'), 'utf8'));
  assert.match(pkg.dependencies['@supabase/supabase-js'], /^2\.120\.0$/);
});
