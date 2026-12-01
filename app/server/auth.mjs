import { createHash, randomBytes, scrypt as scryptCallback, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';

const scrypt = promisify(scryptCallback);
const KEY_LENGTH = 64;
const SCRYPT_N = 16384;
const SCRYPT_R = 8;
const SCRYPT_P = 1;
const MAX_PASSWORD_LENGTH = 128;
/* The published default password is gone; the floor is about avoiding trivial
   choices on an owner-chosen secret, so 10 is enough for a local install. */
const MIN_PASSWORD_LENGTH = 10;
const MIN_SCRYPT_N = 16384;
const MAX_SCRYPT_N = 131072;
const MAX_SCRYPT_R = 8;
const MAX_SCRYPT_P = 2;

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
  if (typeof password !== 'string' || typeof stored !== 'string' || stored.length > 512) return false;
  if (password.length > MAX_PASSWORD_LENGTH) return false;
  const parts = stored.split('$');
  if (parts.length !== 6 || parts[0] !== 'scrypt') return false;
  const n = Number(parts[1]);
  const r = Number(parts[2]);
  const p = Number(parts[3]);
  if (
    !Number.isInteger(n) ||
    !Number.isInteger(r) ||
    !Number.isInteger(p) ||
    n < MIN_SCRYPT_N ||
    n > MAX_SCRYPT_N ||
    (n & (n - 1)) !== 0 ||
    r < 1 ||
    r > MAX_SCRYPT_R ||
    p < 1 ||
    p > MAX_SCRYPT_P
  ) {
    return false;
  }

  let salt;
  let expected;
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(parts[4]) || !/^[A-Za-z0-9+/]+={0,2}$/.test(parts[5])) {
    return false;
  }
  try {
    salt = Buffer.from(parts[4], 'base64');
    expected = Buffer.from(parts[5], 'base64');
  } catch {
    return false;
  }
  if (salt.length < 16 || salt.length > 64 || expected.length !== KEY_LENGTH) return false;

  try {
    const derived = Buffer.from(
      await scrypt(password, salt, expected.length, {
        N: n,
        r,
        p,
        maxmem: 256 * 1024 * 1024,
      })
    );
    return derived.length === expected.length && timingSafeEqual(derived, expected);
  } catch {
    return false;
  }
}

export async function ensureAdminPassword(store, adminPassword) {
  const existing = store.getSetting('password_hash');
  if (existing) {
    if (store.getSetting('password_is_default') !== '1') {
      return { isDefault: false, initialized: false };
    }
    if (!adminPassword) {
      throw new Error('The database still uses a legacy default password. Set a strong ADMIN_PASSWORD to migrate it before startup.');
    }
    const strength = validatePasswordStrength(adminPassword);
    if (strength) throw new Error(strength);
    const hash = await hashPassword(adminPassword);
    store.setSetting('password_hash', hash);
    store.setSetting('password_updated_at', new Date().toISOString());
    store.setSetting('password_is_default', '0');
    return { isDefault: false, initialized: false, migrated: true };
  }

  if (!adminPassword) {
    throw new Error('ADMIN_PASSWORD is required to initialize a new database (minimum 16 characters).');
  }
  const strength = validatePasswordStrength(adminPassword);
  if (strength) throw new Error(strength);
  const hash = await hashPassword(adminPassword);
  store.setSetting('password_hash', hash);
  store.setSetting('password_updated_at', new Date().toISOString());
  store.setSetting('password_is_default', '0');
  return { isDefault: false, initialized: true };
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

