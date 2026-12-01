import { createHash, randomBytes, scrypt as scryptCallback, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';

const scrypt = promisify(scryptCallback);
const KEY_LENGTH = 64;
const SCRYPT_N = 16384;
const SCRYPT_R = 8;
const SCRYPT_P = 1;
const MAX_PASSWORD_LENGTH = 128;
const MIN_PASSWORD_LENGTH = 8;

export { MIN_PASSWORD_LENGTH, MAX_PASSWORD_LENGTH };

export function validatePasswordStrength(password) {
  if (typeof password !== 'string') return 'كلمة المرور مطلوبة.';
  if (password.length < MIN_PASSWORD_LENGTH) return 'كلمة المرور يجب ألا تقل عن ' + MIN_PASSWORD_LENGTH + ' أحرف.';
  if (password.length > MAX_PASSWORD_LENGTH) return 'كلمة المرور طويلة جداً.';
  return '';
}

export async function hashPassword(password) {
  const salt = randomBytes(16);
  const key = await scrypt(password, salt, KEY_LENGTH, {
    N: SCRYPT_N,
    r: SCRYPT_R,
    p: SCRYPT_P,
    maxmem: 64 * 1024 * 1024,
  });
  return [
    'scrypt',
    SCRYPT_N,
    SCRYPT_R,
    SCRYPT_P,
    salt.toString('base64'),
    Buffer.from(key).toString('base64'),
  ].join('$');
}

export async function verifyPassword(password, stored) {
  if (typeof password !== 'string' || typeof stored !== 'string') return false;
  const parts = stored.split('$');
  if (parts.length !== 6 || parts[0] !== 'scrypt') return false;
  const n = Number(parts[1]);
  const r = Number(parts[2]);
  const p = Number(parts[3]);
  if (!Number.isFinite(n) || !Number.isFinite(r) || !Number.isFinite(p)) return false;

  let salt;
  let expected;
  try {
    salt = Buffer.from(parts[4], 'base64');
    expected = Buffer.from(parts[5], 'base64');
  } catch {
    return false;
  }
  if (!salt.length || !expected.length) return false;

  try {
    const derived = Buffer.from(
      await scrypt(password, salt, expected.length, {
        N: n,
        r,
        p,
        maxmem: 128 * 1024 * 1024,
      })
    );
    return derived.length === expected.length && timingSafeEqual(derived, expected);
  } catch {
    return false;
  }
}

export async function ensureAdminPassword(store, defaultPassword) {
  const existing = store.getSetting('password_hash');
  if (existing) {
    return { isDefault: store.getSetting('password_is_default') === '1' };
  }
  const password = defaultPassword || 'realm123';
  const hash = await hashPassword(password);
  store.setSetting('password_hash', hash);
  store.setSetting('password_updated_at', new Date().toISOString());
  store.setSetting('password_is_default', password === 'realm123' ? '1' : '0');
  return { isDefault: password === 'realm123' };
}

export async function changeAdminPassword(store, currentPassword, newPassword) {
  const stored = store.getSetting('password_hash');
  if (!stored) return { ok: false, message: 'لم يتم تهيئة كلمة المرور بعد.' };

  const currentOk = await verifyPassword(currentPassword, stored);
  if (!currentOk) return { ok: false, code: 'CURRENT_PASSWORD_WRONG', message: 'كلمة المرور الحالية غير صحيحة.' };

  const strength = validatePasswordStrength(newPassword);
  if (strength) return { ok: false, code: 'WEAK_PASSWORD', message: strength };

  if (currentPassword === newPassword) {
    return { ok: false, code: 'SAME_PASSWORD', message: 'كلمة المرور الجديدة مطابقة للحالية.' };
  }

  const hash = await hashPassword(newPassword);
  store.setSetting('password_hash', hash);
  store.setSetting('password_updated_at', new Date().toISOString());
  store.setSetting('password_is_default', '0');
  return { ok: true };
}

export function createSessionToken() {
  return randomBytes(32).toString('base64url');
}

export function hashToken(token) {
  return createHash('sha256').update(String(token)).digest('hex');
}

export function sessionExpiry(ttlMs) {
  return Date.now() + ttlMs;
}

export function validateSession(store, token) {
  if (!token) return null;
  const tokenHash = hashToken(token);
  const session = store.findSession(tokenHash);
  if (!session) return null;
  const now = Date.now();
  if (session.expiresAt <= now) {
    store.deleteSession(tokenHash);
    return null;
  }
  if (now - session.lastSeen > 5 * 60 * 1000) {
    store.touchSession(tokenHash, now);
  }
  return session;
}

export function createLoginLimiter(options = {}) {
  const maxAttempts = options.maxAttempts || 5;
  const windowMs = options.windowMs || 15 * 60 * 1000;
  const blockMs = options.blockMs || 15 * 60 * 1000;
  const entries = new Map();

  function normalize(ip) {
    return String(ip || 'unknown');
  }

  function check(ip) {
    const key = normalize(ip);
    const now = Date.now();
    const entry = entries.get(key);
    if (!entry) return { blocked: false, retryAfter: 0 };
    if (entry.blockedUntil && entry.blockedUntil > now) {
      return { blocked: true, retryAfter: Math.ceil((entry.blockedUntil - now) / 1000) };
    }
    if (entry.firstAt + windowMs < now) {
      entries.delete(key);
      return { blocked: false, retryAfter: 0 };
    }
    return { blocked: false, retryAfter: 0 };
  }

  function fail(ip) {
    const key = normalize(ip);
    const now = Date.now();
    let entry = entries.get(key);
    if (!entry || entry.firstAt + windowMs < now) {
      entry = { count: 0, firstAt: now, blockedUntil: 0 };
    }
    entry.count += 1;
    if (entry.count >= maxAttempts) {
      entry.blockedUntil = now + blockMs;
    }
    entries.set(key, entry);
    if (entries.size > 5000) {
      for (const [keyName, value] of entries) {
        if (value.firstAt + windowMs < now && (!value.blockedUntil || value.blockedUntil < now)) {
          entries.delete(keyName);
        }
      }
    }
    return { blocked: Boolean(entry.blockedUntil && entry.blockedUntil > now) };
  }

  function success(ip) {
    entries.delete(normalize(ip));
  }

  function cleanup(now = Date.now()) {
    for (const [key, entry] of entries) {
      if (entry.firstAt + windowMs < now && (!entry.blockedUntil || entry.blockedUntil < now)) {
        entries.delete(key);
      }
    }
  }

  return { check, fail, success, cleanup };
}
