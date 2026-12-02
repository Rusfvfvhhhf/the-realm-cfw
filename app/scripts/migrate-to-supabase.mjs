import { DatabaseSync } from 'node:sqlite';
import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const appDir = path.resolve(here, '..');
const dataDir = process.env.DATA_DIR ? path.resolve(process.env.DATA_DIR) : path.join(appDir, 'data');
const supabaseUrl = String(process.env.SUPABASE_URL || '').trim().replace(/\/+$/, '');
const publishableKey = String(process.env.SUPABASE_PUBLISHABLE_KEY || '').trim();
const bootstrapToken = String(process.env.SUPABASE_BOOTSTRAP_TOKEN || '').trim();

if (!supabaseUrl || !publishableKey || !bootstrapToken) {
  console.error('SUPABASE_URL وSUPABASE_PUBLISHABLE_KEY وSUPABASE_BOOTSTRAP_TOKEN مطلوبة.');
  process.exit(1);
}

const storageBase = supabaseUrl + '/storage/v1/object/public/site-media/uploads/';

function rewriteUploads(value) {
  if (typeof value === 'string') {
    return value.startsWith('/uploads/') ? storageBase + value.slice('/uploads/'.length) : value;
  }
  if (Array.isArray(value)) return value.map(rewriteUploads);
  if (value && typeof value === 'object') {
    const result = {};
    for (const [key, entry] of Object.entries(value)) result[key] = rewriteUploads(entry);
    return result;
  }
  return value;
}

async function call(payload) {
  const response = await fetch(supabaseUrl + '/functions/v1/realm-bootstrap', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json',
      apikey: publishableKey,
      Authorization: 'Bearer ' + publishableKey,
    },
    body: JSON.stringify(payload),
  });
  const text = await response.text();
  let data;
  try { data = JSON.parse(text); } catch { data = { message: text.slice(0, 500) }; }
  if (!response.ok) throw new Error(data.message || data.error || ('HTTP ' + response.status));
  return data;
}

const db = new DatabaseSync(path.join(dataDir, 'realm.db'), { readOnly: true });
const contentRow = db.prepare('SELECT json, revision, updated_at FROM content WHERE id = 1').get();
if (!contentRow) throw new Error('No content row found in SQLite.');
const revisions = db.prepare('SELECT revision, json, created_at FROM content_revisions ORDER BY revision').all();
const applications = db.prepare('SELECT * FROM applications ORDER BY created_at').all();
const settings = {};
for (const row of db.prepare('SELECT key, value FROM settings').all()) settings[row.key] = row.value;
db.close();

const content = rewriteUploads(JSON.parse(contentRow.json));
const migrationRevisions = revisions.map((row) => ({
  revision: row.revision,
  content: rewriteUploads(JSON.parse(row.json)),
  created_at: row.created_at,
}));
const migrationApplications = applications.map((row) => ({
  id: row.id,
  created_at: row.created_at,
  status: row.status,
  email: row.email,
  answers_json: JSON.parse(row.answers_json),
  origin_ip: row.origin_ip,
  decided_at: row.decided_at,
  decision_note: row.decision_note,
  mail_status: row.mail_status,
  mail_error: row.mail_error,
  webhook_status: row.webhook_status,
  webhook_error: row.webhook_error,
  message_id: row.message_id,
}));

const metadata = await call({
  action: 'metadata',
  token: bootstrapToken,
  content,
  revision: contentRow.revision,
  updatedAt: contentRow.updated_at,
  revisions: migrationRevisions,
  applications: migrationApplications,
  settings,
  admins: [
    { email: 'mohamadaboassaf17@gmail.com', permissions: ['content.read','content.write','media.write','applications.read','applications.decide','integrations.read','integrations.write','admins.manage'] },
    { email: 'xmxm25004@gmail.com', permissions: ['content.read','content.write','media.write','applications.read','applications.decide','integrations.read','integrations.write','admins.manage'] },
  ],
});
console.log('Metadata migrated:', JSON.stringify(metadata));

const uploadDir = path.join(dataDir, 'uploads');
const files = await readdir(uploadDir, { withFileTypes: true });
let migratedFiles = 0;
for (const entry of files) {
  if (!entry.isFile()) continue;
  const buffer = await readFile(path.join(uploadDir, entry.name));
  await call({ action: 'file', token: bootstrapToken, fileName: entry.name, dataBase64: buffer.toString('base64') });
  migratedFiles += 1;
  console.log('Uploaded', entry.name, buffer.length);
}

console.log('Migration complete:', { contentRevision: contentRow.revision, revisions: migrationRevisions.length, applications: migrationApplications.length, files: migratedFiles });
