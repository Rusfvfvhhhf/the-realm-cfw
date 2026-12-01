import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import process from 'node:process';
import { spawnSync } from 'node:child_process';

const ROOT = process.cwd();
const SKIP = new Set(['node_modules', 'data', 'dist']);
const CHECKED_EXTENSIONS = new Set(['.js', '.mjs']);
const failures = [];

async function walk(directory, output = []) {
  const entries = await readdir(directory, { withFileTypes: true });
  for (const entry of entries) {
    if (SKIP.has(entry.name)) continue;
    const target = path.join(directory, entry.name);
    if (entry.isDirectory()) await walk(target, output);
    else if (entry.isFile()) output.push(target);
  }
  return output;
}

function relative(file) {
  return path.relative(ROOT, file).split(path.sep).join('/');
}

const files = await walk(ROOT);
const sourceFiles = files.filter((file) => CHECKED_EXTENSIONS.has(path.extname(file)));

for (const file of sourceFiles) {
  const result = spawnSync(process.execPath, ['--check', file], { encoding: 'utf8' });
  if (result.status !== 0) {
    failures.push(relative(file) + ': syntax check failed\n' + (result.stderr || result.stdout));
  }
}

for (const file of files.filter((entry) => path.extname(entry) === '.json' && !relative(entry).startsWith('package-lock.json'))) {
  try {
    JSON.parse(await readFile(file, 'utf8'));
  } catch (error) {
    failures.push(relative(file) + ': invalid JSON: ' + error.message);
  }
}

const productionFiles = files.filter((file) => {
  const name = relative(file);
  return (name.startsWith('src/') || name.startsWith('server/')) && CHECKED_EXTENSIONS.has(path.extname(file));
});

const rules = [
  ['literal default credential', new RegExp(['realm', '123'].join(''), 'i'), 'Remove built-in credentials.'],
  ['request-header decision origin', /x-forwarded-host/i, 'Decision origins must come from configured PUBLIC_URL only.'],
  ['javascript URL scheme', /\bjavascript:/i, 'Only http/https URLs may be accepted.'],
  ['dynamic code execution', /\b(eval|new Function|document\.write|insertAdjacentHTML|outerHTML)\b/, 'Avoid executable string sinks.'],
  ['hard-coded Discord webhook', /discord\.com\/api\/webhooks\/\d{5,}/i, 'Never commit webhook URLs.'],
  ['hard-coded API credential', /(?:re_[A-Za-z0-9]{20,}|xkeysib-[A-Za-z0-9-]{20,}|ghp_[A-Za-z0-9]{20,})/, 'Never commit API credentials.'],
];

for (const file of productionFiles) {
  const text = await readFile(file, 'utf8');
  for (const [label, pattern, guidance] of rules) {
    if (pattern.test(text)) failures.push(relative(file) + ': ' + label + '. ' + guidance);
  }
}

const adminSource = await readFile(path.join(ROOT, 'src', 'admin.js'), 'utf8');
const innerHtmlAssignments = (adminSource.match(/\.innerHTML\s*=/g) || []).length;
if (innerHtmlAssignments && !adminSource.includes('function esc(value)')) {
  failures.push('src/admin.js: innerHTML sinks exist without an escaping helper.');
}
for (const match of adminSource.matchAll(/\.innerHTML\s*=\s*([A-Za-z_$][\w.$]*)\s*;/g)) {
  const rhs = match[1];
  if (rhs === 'state.saving') continue;
  failures.push('src/admin.js: direct dynamic innerHTML assignment from ' + rhs + ' needs an explicit escaping review.');
}

const httpSource = await readFile(path.join(ROOT, 'server', 'http.mjs'), 'utf8');
const appSource = await readFile(path.join(ROOT, 'server', 'app.mjs'), 'utf8');
if (!httpSource.includes('export function safeResolve') || !appSource.includes('H.safeResolve')) {
  failures.push('server: public file paths must pass through safeResolve.');
}
if (!appSource.includes('resolveUploadPath')) {
  failures.push('server: uploaded file names must pass through resolveUploadPath.');
}
if (!httpSource.includes('createTrustedProxyResolver') || !appSource.includes('createTrustedProxyResolver')) {
  failures.push('server: forwarded client addresses require a trusted proxy resolver.');
}

if (failures.length) {
  console.error('Security static checks failed:');
  failures.forEach((failure) => console.error(' - ' + failure));
  process.exitCode = 1;
} else {
  console.log('Security static checks passed for ' + sourceFiles.length + ' code files and ' + innerHtmlAssignments + ' innerHTML sinks.');
}
