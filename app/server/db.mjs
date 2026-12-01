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

CREATE TABLE IF NOT EXISTS rate_limit_buckets (
  key TEXT PRIMARY KEY,
  bucket TEXT NOT NULL,
  window_start INTEGER NOT NULL,
  count INTEGER NOT NULL,
  blocked_until INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_rate_limit_buckets_updated
  ON rate_limit_buckets(updated_at);

CREATE TABLE IF NOT EXISTS outbox_jobs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  application_id TEXT NOT NULL,
  kind TEXT NOT NULL,
  payload_json TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending',
  attempts INTEGER NOT NULL DEFAULT 0,
  max_attempts INTEGER NOT NULL DEFAULT 3,
  next_attempt_at INTEGER NOT NULL,
  locked_at INTEGER,
  last_error TEXT NOT NULL DEFAULT '',
  idempotency_key TEXT NOT NULL UNIQUE,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  FOREIGN KEY (application_id) REFERENCES applications(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_outbox_jobs_due
  ON outbox_jobs(status, next_attempt_at, id);

CREATE TABLE IF NOT EXISTS audit_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  event_type TEXT NOT NULL,
  subject_id TEXT NOT NULL,
  detail_json TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_audit_log_created ON audit_log(created_at DESC);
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

  // A process that stopped while a worker was running leaves a locked row.
  // Requeue it on startup so notifications are not stranded forever.
  db.prepare("UPDATE outbox_jobs SET status = 'pending', locked_at = NULL, updated_at = ? WHERE status = 'running'").run(Date.now());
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
      "UPDATE applications SET status = ?, decided_at = ?, decision_note = ?, mail_status = ?, mail_error = ? WHERE id = ? AND status = 'pending'"
    ),
    setApplicationMail: db.prepare(
      'UPDATE applications SET mail_status = ?, mail_error = ? WHERE id = ?'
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
    getRateBucket: db.prepare('SELECT * FROM rate_limit_buckets WHERE key = ?'),
    insertRateBucket: db.prepare(
      'INSERT INTO rate_limit_buckets (key, bucket, window_start, count, blocked_until, updated_at) VALUES (?, ?, ?, ?, ?, ?)'
    ),
    updateRateBucket: db.prepare(
      'UPDATE rate_limit_buckets SET window_start = ?, count = ?, blocked_until = ?, updated_at = ? WHERE key = ?'
    ),
    deleteRateBucket: db.prepare('DELETE FROM rate_limit_buckets WHERE key = ?'),
    pruneRateBuckets: db.prepare('DELETE FROM rate_limit_buckets WHERE updated_at < ?'),
    insertOutboxJob: db.prepare(
      `INSERT OR IGNORE INTO outbox_jobs
       (application_id, kind, payload_json, status, attempts, max_attempts, next_attempt_at,
        locked_at, last_error, idempotency_key, created_at, updated_at)
       VALUES (?, ?, ?, 'pending', 0, ?, ?, NULL, '', ?, ?, ?)`
    ),
    claimOutboxJob: db.prepare(
      `UPDATE outbox_jobs
       SET status = 'running', attempts = attempts + 1, locked_at = ?, updated_at = ?
       WHERE id = (
         SELECT id FROM outbox_jobs
         WHERE status = 'pending' AND next_attempt_at <= ?
         ORDER BY next_attempt_at ASC, id ASC
         LIMIT 1
       )
       RETURNING *`
    ),
    finishOutboxJob: db.prepare(
      `UPDATE outbox_jobs
       SET status = ?, next_attempt_at = ?, locked_at = NULL, last_error = ?, updated_at = ?
       WHERE id = ?`
    ),
    listOutboxJobs: db.prepare('SELECT * FROM outbox_jobs ORDER BY id DESC LIMIT ?'),
    insertAudit: db.prepare(
      'INSERT INTO audit_log (event_type, subject_id, detail_json, created_at) VALUES (?, ?, ?, ?)'
    ),
    pruneAudit: db.prepare(
      'DELETE FROM audit_log WHERE id NOT IN (SELECT id FROM audit_log ORDER BY id DESC LIMIT 10000)'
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

  function toOutboxJob(row) {
    if (!row) return null;
    let payload = {};
    try {
      payload = JSON.parse(row.payload_json);
    } catch {
      payload = {};
    }
    return {
      id: Number(row.id),
      applicationId: row.application_id,
      kind: row.kind,
      payload,
      status: row.status,
      attempts: Number(row.attempts),
      maxAttempts: Number(row.max_attempts),
      nextAttemptAt: Number(row.next_attempt_at),
      lastError: row.last_error || '',
      idempotencyKey: row.idempotency_key,
      createdAt: Number(row.created_at),
      updatedAt: Number(row.updated_at),
    };
  }

  function insertOutboxJob(job, now = Date.now()) {
    statements.insertOutboxJob.run(
      String(job.applicationId),
      String(job.kind),
      JSON.stringify(job.payload || {}),
      Math.max(1, Math.min(10, Number(job.maxAttempts) || 3)),
      Number(job.nextAttemptAt || now),
      String(job.idempotencyKey),
      now,
      now
    );
  }

  function createApplication({ id, createdAt, email, answers, originIp, webhookStatus = 'skipped', jobs = [] }) {
    const now = Date.now();
    db.exec('BEGIN IMMEDIATE');
    try {
      statements.insertApplication.run(
        id,
        createdAt,
        'pending',
        String(email || ''),
        JSON.stringify(answers || []),
        String(originIp || ''),
        String(webhookStatus || 'skipped')
      );
      jobs.forEach((job) => insertOutboxJob({ ...job, applicationId: id }, now));
      db.exec('COMMIT');
    } catch (error) {
      try { db.exec('ROLLBACK'); } catch { /* already rolled back */ }
      throw error;
    }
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

  function finalizeApplication({ id, status, note = '', jobs = [], mailStatus = 'queued' }) {
    const now = new Date().toISOString();
    const epoch = Date.now();
    db.exec('BEGIN IMMEDIATE');
    try {
      const result = statements.decideApplication.run(
        String(status),
        now,
        String(note || ''),
        String(mailStatus || ''),
        '',
        String(id)
      );
      if (Number(result.changes) !== 1) {
        db.exec('COMMIT');
        return null;
      }
      jobs.forEach((job) => insertOutboxJob({ ...job, applicationId: id }, epoch));
      db.exec('COMMIT');
    } catch (error) {
      try { db.exec('ROLLBACK'); } catch { /* already rolled back */ }
      throw error;
    }
    return getApplication(id);
  }

  function decideApplication(id, status, note, mail) {
    return finalizeApplication({
      id,
      status,
      note,
      jobs: [],
      mailStatus: mail && mail.status ? mail.status : '',
    });
  }

  function setApplicationMail(id, status, error) {
    statements.setApplicationMail.run(String(status || ''), String(error || ''), String(id));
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

  function consumeRateLimit({ key, bucket, max, windowMs, blockMs = windowMs, now = Date.now() }) {
    const identifier = String(bucket) + ':' + String(key || 'unknown');
    const maximum = Math.max(1, Number(max) || 1);
    const window = Math.max(1, Number(windowMs) || 1);
    const block = Math.max(1, Number(blockMs) || window);
    let row;

    db.exec('BEGIN IMMEDIATE');
    try {
      row = statements.getRateBucket.get(identifier);
      if (!row) {
        statements.insertRateBucket.run(identifier, String(bucket), now, 1, 0, now);
        db.exec('COMMIT');
        return { allowed: true, blocked: false, retryAfter: 0, remaining: maximum - 1 };
      }

      const blockedUntil = Number(row.blocked_until) || 0;
      if (blockedUntil > now) {
        db.exec('COMMIT');
        return { allowed: false, blocked: true, retryAfter: Math.ceil((blockedUntil - now) / 1000), remaining: 0 };
      }

      let windowStart = Number(row.window_start);
      let count = Number(row.count);
      if (windowStart + window <= now) {
        windowStart = now;
        count = 0;
      }

      if (count >= maximum) {
        const nextBlock = now + block;
        statements.updateRateBucket.run(windowStart, count, nextBlock, now, identifier);
        db.exec('COMMIT');
        return { allowed: false, blocked: true, retryAfter: Math.ceil(block / 1000), remaining: 0 };
      }

      count += 1;
      statements.updateRateBucket.run(windowStart, count, 0, now, identifier);
      db.exec('COMMIT');
      return {
        allowed: true,
        blocked: false,
        retryAfter: 0,
        remaining: Math.max(0, maximum - count),
      };
    } catch (error) {
      try { db.exec('ROLLBACK'); } catch { /* already rolled back */ }
      throw error;
    }
  }

  function resetRateLimit(bucket, key) {
    statements.deleteRateBucket.run(String(bucket) + ':' + String(key || 'unknown'));
  }

  function pruneRateLimits(retentionMs = 24 * 60 * 60 * 1000, now = Date.now()) {
    statements.pruneRateBuckets.run(now - retentionMs);
  }

  function claimOutboxJob(now = Date.now()) {
    return toOutboxJob(statements.claimOutboxJob.get(now, now, now));
  }

  function finishOutboxJob(id, { status, nextAttemptAt = Date.now(), lastError = '', now = Date.now() }) {
    statements.finishOutboxJob.run(String(status), Number(nextAttemptAt), String(lastError || ''), now, Number(id));
  }

  function listOutboxJobs(limit = 100) {
    return statements.listOutboxJobs.all(Math.max(1, Math.min(500, Number(limit) || 100))).map(toOutboxJob);
  }

  function appendAudit(eventType, subjectId, detail = {}) {
    const safeDetail = String(JSON.stringify(detail || {})).slice(0, 4096);
    statements.insertAudit.run(String(eventType), String(subjectId || ''), safeDetail, new Date().toISOString());
    if (Math.random() < 0.02) statements.pruneAudit.run();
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
    consumeRateLimit,
    resetRateLimit,
    pruneRateLimits,
    finalizeApplication,
    setApplicationMail,
    claimOutboxJob,
    finishOutboxJob,
    listOutboxJobs,
    appendAudit,
    decideApplication,
    setApplicationWebhook,
    setApplicationMessage,
    deleteApplication,
    readSeed,
    close,
  };
}
