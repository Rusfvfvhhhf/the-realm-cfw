import { DatabaseSync } from 'node:sqlite';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';

import { normalizeStoredContent } from './validate.mjs';

const SCHEMA = `
CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS content (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  json TEXT NOT NULL,
  revision INTEGER NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS content_revisions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  revision INTEGER NOT NULL,
  json TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS sessions (
  token_hash TEXT PRIMARY KEY,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  last_seen INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_sessions_expires ON sessions(expires_at);

CREATE TABLE IF NOT EXISTS applications (
  id TEXT PRIMARY KEY,
  created_at TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending',
  email TEXT NOT NULL,
  answers_json TEXT NOT NULL,
  origin_ip TEXT,
  decided_at TEXT,
  decision_note TEXT,
  mail_status TEXT,
  mail_error TEXT,
  webhook_status TEXT,
  webhook_error TEXT,
  message_id TEXT,
  webhook_url TEXT
);

CREATE INDEX IF NOT EXISTS idx_applications_created ON applications(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_applications_status ON applications(status);
`;

/** Adds columns that older databases lack; safe to run on every start. */
function migrate(db) {
  const columns = db.prepare('PRAGMA table_info(applications)').all().map((row) => row.name);
  const additions = [
    ['message_id', 'TEXT'],
    ['webhook_url', 'TEXT'],
  ];
  additions.forEach(([name, type]) => {
    if (!columns.includes(name)) {
      db.exec('ALTER TABLE applications ADD COLUMN ' + name + ' ' + type);
    }
  });
}

export async function openDatabase({ dataDir }) {
  await mkdir(dataDir, { recursive: true });
  const uploadDir = path.join(dataDir, 'uploads');
  await mkdir(uploadDir, { recursive: true });
  const dbFile = path.join(dataDir, 'realm.db');
  const snapshotFile = path.join(dataDir, 'snapshot.json');

  const db = new DatabaseSync(dbFile);
  db.exec('PRAGMA journal_mode = WAL;');
  db.exec('PRAGMA foreign_keys = ON;');
  db.exec('PRAGMA busy_timeout = 5000;');
  db.exec(SCHEMA);
  migrate(db);

  const statements = {
    getSetting: db.prepare('SELECT value FROM settings WHERE key = ?'),
    setSetting: db.prepare(
      'INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value'
    ),
    getContent: db.prepare('SELECT json, revision, updated_at FROM content WHERE id = 1'),
    insertContent: db.prepare(
      'INSERT INTO content (id, json, revision, updated_at) VALUES (1, ?, ?, ?)'
    ),
    updateContent: db.prepare(
      'UPDATE content SET json = ?, revision = ?, updated_at = ? WHERE id = 1 AND revision = ?'
    ),
    insertRevision: db.prepare(
      'INSERT INTO content_revisions (revision, json, created_at) VALUES (?, ?, ?)'
    ),
    pruneRevisions: db.prepare(
      'DELETE FROM content_revisions WHERE id NOT IN (SELECT id FROM content_revisions ORDER BY id DESC LIMIT 20)'
    ),
    getRecentRevisions: db.prepare(
      'SELECT id, revision, created_at FROM content_revisions ORDER BY id DESC LIMIT 10'
    ),
    createSession: db.prepare(
      'INSERT INTO sessions (token_hash, created_at, expires_at, last_seen) VALUES (?, ?, ?, ?)'
    ),
    findSession: db.prepare(
      'SELECT token_hash, created_at, expires_at, last_seen FROM sessions WHERE token_hash = ?'
    ),
    touchSession: db.prepare('UPDATE sessions SET last_seen = ? WHERE token_hash = ?'),
    deleteSession: db.prepare('DELETE FROM sessions WHERE token_hash = ?'),
    deleteOtherSessions: db.prepare('DELETE FROM sessions WHERE token_hash <> ?'),
    deleteAllSessions: db.prepare('DELETE FROM sessions'),
    purgeExpiredSessions: db.prepare('DELETE FROM sessions WHERE expires_at <= ?'),
    countSessions: db.prepare('SELECT COUNT(*) AS total FROM sessions'),
    insertApplication: db.prepare(
      'INSERT INTO applications (id, created_at, status, email, answers_json, origin_ip, webhook_status) VALUES (?, ?, ?, ?, ?, ?, ?)'
    ),
    getApplication: db.prepare('SELECT * FROM applications WHERE id = ?'),
    listApplications: db.prepare('SELECT * FROM applications ORDER BY created_at DESC LIMIT ?'),
    countApplications: db.prepare('SELECT COUNT(*) AS total FROM applications'),
    countPending: db.prepare("SELECT COUNT(*) AS total FROM applications WHERE status = 'pending'"),
    decideApplication: db.prepare(
      'UPDATE applications SET status = ?, decided_at = ?, decision_note = ?, mail_status = ?, mail_error = ? WHERE id = ?'
    ),
    setApplicationWebhook: db.prepare(
      'UPDATE applications SET webhook_status = ?, webhook_error = ? WHERE id = ?'
    ),
    setApplicationMessage: db.prepare(
      'UPDATE applications SET message_id = ?, webhook_url = ? WHERE id = ?'
    ),
    deleteApplication: db.prepare('DELETE FROM applications WHERE id = ?'),
    recentApplicationsSince: db.prepare(
      'SELECT COUNT(*) AS total FROM applications WHERE created_at >= ? AND origin_ip = ?'
    ),
  };

  async function writeSnapshot(content) {
    const tmp = snapshotFile + '.tmp';
    await writeFile(tmp, JSON.stringify(content, null, 2), 'utf8');
    await rm(snapshotFile, { force: true });
    await rename(tmp, snapshotFile);
  }

  function getSetting(key) {
    const row = statements.getSetting.get(key);
    return row ? row.value : null;
  }

  function setSetting(key, value) {
    statements.setSetting.run(key, String(value));
  }

  function hasContent() {
    return Boolean(statements.getContent.get());
  }

  function getContentRow() {
    const row = statements.getContent.get();
    if (!row) return null;
    return {
      content: normalizeStoredContent(JSON.parse(row.json)),
      revision: Number(row.revision),
      updatedAt: row.updated_at,
    };
  }

  async function seedContent(content) {
    if (hasContent()) return getContentRow();
    const now = new Date().toISOString();
    const json = JSON.stringify(content);
    db.exec('BEGIN IMMEDIATE');
    try {
      statements.insertContent.run(json, 1, now);
      statements.insertRevision.run(1, json, now);
      db.exec('COMMIT');
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
    await writeSnapshot(content);
    return { content, revision: 1, updatedAt: now };
  }

  async function saveContent(content, baseRevision) {
    const json = JSON.stringify(content);
    const now = new Date().toISOString();
    let revision = 0;

    db.exec('BEGIN IMMEDIATE');
    try {
      const current = statements.getContent.get();
      if (!current) throw new Error('CONTENT_MISSING');
      if (Number(current.revision) !== Number(baseRevision)) {
        const conflict = new Error('REVISION_CONFLICT');
        conflict.code = 'REVISION_CONFLICT';
        conflict.currentRevision = Number(current.revision);
        throw conflict;
      }
      revision = Number(current.revision) + 1;
      const result = statements.updateContent.run(json, revision, now, Number(baseRevision));
      if (Number(result.changes) !== 1) {
        const conflict = new Error('REVISION_CONFLICT');
        conflict.code = 'REVISION_CONFLICT';
        conflict.currentRevision = Number(current.revision);
        throw conflict;
      }
      statements.insertRevision.run(revision, json, now);
      statements.pruneRevisions.run();
      db.exec('COMMIT');
    } catch (error) {
      try { db.exec('ROLLBACK'); } catch { /* already rolled back */ }
      throw error;
    }

    await writeSnapshot(content);
    return { revision, updatedAt: now };
  }

  function createSession(tokenHash, expiresAt, now = Date.now()) {
    statements.createSession.run(tokenHash, now, expiresAt, now);
  }

  function findSession(tokenHash) {
    const row = statements.findSession.get(tokenHash);
    if (!row) return null;
    return {
      tokenHash: row.token_hash,
      createdAt: Number(row.created_at),
      expiresAt: Number(row.expires_at),
      lastSeen: Number(row.last_seen),
    };
  }

  function touchSession(tokenHash, now = Date.now()) {
    statements.touchSession.run(now, tokenHash);
  }

  function deleteSession(tokenHash) {
    statements.deleteSession.run(tokenHash);
  }

  function deleteOtherSessions(tokenHash) {
    statements.deleteOtherSessions.run(tokenHash);
  }

  function deleteAllSessions() {
    statements.deleteAllSessions.run();
  }

  function purgeExpiredSessions(now = Date.now()) {
    statements.purgeExpiredSessions.run(now);
  }

  function countSessions() {
    const row = statements.countSessions.get();
    return row ? Number(row.total) : 0;
  }

  function toApplication(row) {
    if (!row) return null;
    let answers = [];
    try {
      answers = JSON.parse(row.answers_json);
    } catch {
      answers = [];
    }
    return {
      id: row.id,
      createdAt: row.created_at,
      status: row.status,
      email: row.email,
      answers: Array.isArray(answers) ? answers : [],
      originIp: row.origin_ip || '',
      decidedAt: row.decided_at || '',
      decisionNote: row.decision_note || '',
      mailStatus: row.mail_status || '',
      mailError: row.mail_error || '',
      webhookStatus: row.webhook_status || '',
      webhookError: row.webhook_error || '',
      messageId: row.message_id || '',
      webhookUrl: row.webhook_url || '',
    };
  }

  function createApplication({ id, createdAt, email, answers, originIp }) {
    statements.insertApplication.run(
      id,
      createdAt,
      'pending',
      String(email || ''),
      JSON.stringify(answers || []),
      String(originIp || ''),
      'pending'
    );
    return toApplication(statements.getApplication.get(id));
  }

  function getApplication(id) {
    return toApplication(statements.getApplication.get(String(id)));
  }

  function listApplications(limit = 100) {
    const rows = statements.listApplications.all(Math.max(1, Math.min(500, Number(limit) || 100)));
    return rows.map(toApplication);
  }

  function countApplicationsSince(sinceIso, ip) {
    const row = statements.recentApplicationsSince.get(String(sinceIso), String(ip || ''));
    return row ? Number(row.total) : 0;
  }

  function countApplications() {
    const total = statements.countApplications.get();
    const pending = statements.countPending.get();
    return { total: total ? Number(total.total) : 0, pending: pending ? Number(pending.total) : 0 };
  }

  function decideApplication(id, status, note, mail) {
    const now = new Date().toISOString();
    statements.decideApplication.run(
      String(status),
      now,
      String(note || ''),
      mail && mail.status ? String(mail.status) : '',
      mail && mail.error ? String(mail.error) : '',
      String(id)
    );
    return getApplication(id);
  }

  function setApplicationWebhook(id, status, error) {
    statements.setApplicationWebhook.run(String(status || ''), String(error || ''), String(id));
  }

  function setApplicationMessage(id, messageId, webhookUrl) {
    statements.setApplicationMessage.run(String(messageId || ''), String(webhookUrl || ''), String(id));
  }

  function deleteApplication(id) {
    return Number(statements.deleteApplication.run(String(id)).changes) > 0;
  }

  async function readSeed(file) {
    return JSON.parse(await readFile(file, 'utf8'));
  }

  function close() {
    try { db.close(); } catch { /* already closed */ }
  }

  return {
    db,
    dbFile,
    snapshotFile,
    uploadDir,
    getSetting,
    setSetting,
    hasContent,
    getContentRow,
    seedContent,
    saveContent,
    writeSnapshot,
    createSession,
    findSession,
    touchSession,
    deleteSession,
    deleteOtherSessions,
    deleteAllSessions,
    purgeExpiredSessions,
    countSessions,
    createApplication,
    getApplication,
    listApplications,
    countApplications,
    countApplicationsSince,
    decideApplication,
    setApplicationWebhook,
    setApplicationMessage,
    deleteApplication,
    readSeed,
    close,
  };
}
