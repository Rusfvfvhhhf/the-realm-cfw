import { createInterface } from 'node:readline/promises';
import process from 'node:process';

import { openDatabase } from '../server/db.mjs';
import { hashPassword, validatePasswordStrength, MIN_PASSWORD_LENGTH } from '../server/auth.mjs';
import { resolveDataDir } from '../server/config.mjs';

/**
 * Owner-only recovery path. There is deliberately no public reset endpoint,
 * so losing the password means regaining filesystem access to the database.
 * Run this on the machine that holds app/data, then restart the server.
 */

function parseArgs(argv) {
  const options = { dataDir: null, password: null, quiet: false };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === '--data-dir') options.dataDir = argv[++index];
    else if (arg === '--password') options.password = argv[++index];
    else if (arg === '--quiet') options.quiet = true;
    else if (arg === '--help' || arg === '-h') options.help = true;
  }
  return options;
}

const options = parseArgs(process.argv.slice(2));
if (options.help) {
  console.log('Usage: node scripts/reset-password.mjs [--data-dir DIR] [--password VALUE]');
  console.log('Without --password the new password is read from the terminal.');
  process.exit(0);
}

const dataDir = options.dataDir ? resolveDataDir(options.dataDir) : resolveDataDir(null);
const store = await openDatabase({ dataDir });

let next = options.password;
if (!next) {
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  next = await rl.question('New admin password (minimum ' + MIN_PASSWORD_LENGTH + ' characters): ');
  const again = await rl.question('Repeat to confirm: ');
  rl.close();
  if (next !== again) {
    console.error('The two entries do not match. Nothing changed.');
    store.close();
    process.exit(1);
  }
}

const problem = validatePasswordStrength(next);
if (problem) {
  console.error(problem + ' Nothing changed.');
  store.close();
  process.exit(1);
}

store.setSetting('password_hash', await hashPassword(next));
store.setSetting('password_updated_at', new Date().toISOString());
store.setSetting('password_is_default', '0');
/* A stolen session must not survive a recovery. */
store.deleteAllSessions();

console.log('Password updated in ' + dataDir + '.');
console.log('All existing sessions were signed out; restart the server to be safe.');
store.close();
