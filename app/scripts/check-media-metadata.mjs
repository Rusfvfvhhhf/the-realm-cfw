import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import process from 'node:process';

import { detectImageType, hasPrivateMetadata } from '../server/uploads.mjs';

const IMAGE_EXTENSIONS = new Set(['.jpg', '.jpeg', '.png', '.webp', '.gif']);
const roots = process.argv.slice(2);
if (!roots.length) roots.push('dist', 'data/uploads');

let scanned = 0;
const offenders = [];

async function walk(directory) {
  let entries;
  try {
    entries = await readdir(directory, { withFileTypes: true });
  } catch {
    return;
  }
  for (const entry of entries) {
    const target = path.join(directory, entry.name);
    if (entry.isDirectory()) {
      await walk(target);
      continue;
    }
    const ext = path.extname(entry.name).toLowerCase();
    if (!IMAGE_EXTENSIONS.has(ext)) continue;
    scanned += 1;
    let buffer;
    try {
      buffer = await readFile(target);
    } catch {
      continue;
    }
    const detected = detectImageType(buffer);
    if (!detected) continue;
    if (hasPrivateMetadata(buffer, detected.ext)) offenders.push(target);
  }
}

for (const root of roots) await walk(root);

if (offenders.length) {
  console.error('Images still carrying private metadata:');
  offenders.forEach((file) => console.error('  ' + file));
  process.exit(1);
}
console.log('Media metadata check passed for ' + scanned + ' images.');
