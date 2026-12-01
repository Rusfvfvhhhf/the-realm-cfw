import crypto from 'node:crypto';
import { MIN_DECISION_SECRET_LENGTH, normalizePublicUrl } from './config.mjs';

const TTL_MS = 14 * 24 * 60 * 60 * 1000;

function base64url(buffer) {
  return Buffer.from(buffer).toString('base64url');
}

/* A single shared secret signs links and also keys the CSRF cookie of the
   confirmation page, which is deliberately separate from the admin session. */
const COOKIE_NAME = 'realm_decide';
const COOKIE_PATH = '/decide';

export function decisionSecret(secretValue) {
  return secretValue ? String(secretValue) : '';
}

export function isStrongDecisionSecret(secretValue) {
  return String(secretValue || '').length >= MIN_DECISION_SECRET_LENGTH;
}

/**
 * A decision link carries only the application id, the intended decision and
 * an expiry; the HMAC makes the pair unforgeable and the short payload keeps
 * the Discord URL small.
 */
export function signDecision(secretValue, { applicationId, decision, now = Date.now() }) {
  const passphrase = decisionSecret(secretValue);
  if (!isStrongDecisionSecret(passphrase)) return '';
  const payload = base64url(JSON.stringify({ id: applicationId, d: decision, e: now + TTL_MS }));
  const mac = crypto.createHmac('sha256', passphrase).update(payload).digest('base64url');
  return payload + '.' + mac;
}

export function readDecision(secretValue, token) {
  const passphrase = decisionSecret(secretValue);
  if (!isStrongDecisionSecret(passphrase)) return { ok: false, error: 'secret' };
  const text = String(token || '');
  const dot = text.lastIndexOf('.');
  if (dot <= 0) return { ok: false, error: 'format' };
  const payload = text.slice(0, dot);
  const mac = text.slice(dot + 1);

  const expected = crypto.createHmac('sha256', passphrase).update(payload).digest('base64url');
  const left = Buffer.from(mac);
  const right = Buffer.from(expected);
  if (left.length !== right.length || !crypto.timingSafeEqual(left, right)) {
    return { ok: false, error: 'signature' };
  }

  let parsed;
  try {
    parsed = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
  } catch {
    return { ok: false, error: 'payload' };
  }
  if (!parsed || typeof parsed.id !== 'string' || !/^[A-Za-z0-9_-]{1,80}$/.test(parsed.id)) {
    return { ok: false, error: 'payload' };
  }
  if (parsed.d !== 'accepted' && parsed.d !== 'rejected') {
    return { ok: false, error: 'payload' };
  }
  if (typeof parsed.e !== 'number' || parsed.e < Date.now()) {
    return { ok: false, error: 'expired' };
  }
  return { ok: true, applicationId: parsed.id, decision: parsed.d, expiresAt: parsed.e };
}

export function decisionCsrf(req, secretValue) {
  const cookies = {};
  String(req.headers.cookie || '').split(';').forEach((part) => {
    const index = part.indexOf('=');
    if (index === -1) return;
    cookies[part.slice(0, index).trim()] = part.slice(index + 1).trim();
  });
  const value = cookies[COOKIE_NAME];
  if (!value) return { cookie: '', token: '' };
  const mac = crypto.createHmac('sha256', decisionSecret(secretValue)).update(value).digest('base64url').slice(0, 32);
  return { cookie: value, token: mac };
}

/** The confirmation page needs a one-time cookie; this issues a fresh one. */
export function issueDecisionCsrf(secretValue, secure) {
  const value = crypto.randomBytes(24).toString('base64url');
  const mac = crypto.createHmac('sha256', decisionSecret(secretValue)).update(value).digest('base64url').slice(0, 32);
  return {
    value,
    token: mac,
    header:
      COOKIE_NAME + '=' + value + '; Path=' + COOKIE_PATH + '; HttpOnly; SameSite=Lax' + (secure ? '; Secure' : ''),
  };
}

export function verifyDecisionCsrf(req, submitted, secretValue) {
  const expected = decisionCsrf(req, secretValue);
  if (!expected.cookie || !expected.token) return false;
  if (!submitted || String(submitted).length !== expected.token.length) return false;
  return crypto.timingSafeEqual(Buffer.from(String(submitted)), Buffer.from(expected.token));
}

/** The public origin is configuration only; request headers are never trusted. */
export function publicBaseUrl(configured) {
  try {
    return normalizePublicUrl(configured);
  } catch {
    return '';
  }
}
