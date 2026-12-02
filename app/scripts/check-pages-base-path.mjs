import { readFile } from 'node:fs/promises';
import path from 'node:path';
import process from 'node:process';

const expected = '/the-realm-cfw';
const files = ['index.html', 'admin.html'].map((name) => path.join('..', 'site', name));
const problems = [];

for (const file of files) {
  const html = await readFile(file, 'utf8');
  const match = html.match(/<meta\s+name="base-path"\s+content="([^"]*)">/i);
  if (!match || match[1] !== expected) {
    problems.push(file + ': expected base-path "' + expected + '".');
  }
}

if (problems.length) {
  problems.forEach((problem) => console.error(problem));
  process.exit(1);
}

console.log('Pages base path check passed for index and admin.');
