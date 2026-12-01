import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));

export const APP_DIR = path.resolve(here, '..');
export const SRC_DIR = path.join(APP_DIR, 'src');
export const DIST_DIR = path.join(APP_DIR, 'dist');
export const DEFAULT_DATA_DIR = path.join(APP_DIR, 'data');
export const SEED_FILE = path.join(SRC_DIR, 'seed.json');

export const DEFAULT_PASSWORD = 'realm123';
export const SESSION_TTL_MS = 12 * 60 * 60 * 1000;
export const MAX_JSON_BYTES = 2 * 1024 * 1024;
export const MAX_UPLOAD_BYTES = 5 * 1024 * 1024;
export const MAX_APPLICATION_BYTES = 64 * 1024;
export const MAX_ANSWERS = 30;
export const MAX_ANSWER_LENGTH = 4000;
export const APPLICATION_RATE_LIMIT = { max: 3, windowMs: 60 * 60 * 1000 };
export const DECISION_TOKEN_TTL_MS = 14 * 24 * 60 * 60 * 1000;
export const UPLOAD_MIME_TYPES = ['image/png', 'image/jpeg', 'image/webp', 'image/gif'];

export function normalizeBasePath(value) {
  if (!value || value === '/') return '';
  let base = String(value).trim();
  if (!base.startsWith('/')) base = '/' + base;
  base = base.replace(/\/+$/, '');
  if (base === '' || base === '/') return '';
  if (!/^\/[A-Za-z0-9._~!$&'()*+,;=:@%\/-]+$/.test(base)) {
    throw new Error('BASE_PATH غير صالح.');
  }
  return base;
}

export function resolveDataDir(value) {
  if (!value) return DEFAULT_DATA_DIR;
  return path.isAbsolute(value) ? path.normalize(value) : path.resolve(APP_DIR, value);
}

export function readEnvConfig(env = process.env) {
  const portRaw = Number(env.PORT || 3000);
  const port = Number.isFinite(portRaw) && portRaw > 0 && portRaw < 65536 ? portRaw : 3000;
  return {
    port,
    host: env.HOST || '127.0.0.1',
    dataDir: resolveDataDir(env.DATA_DIR),
    basePath: normalizeBasePath(env.BASE_PATH || ''),
    cookieSecure: env.COOKIE_SECURE === '1' || env.COOKIE_SECURE === 'true',
    trustProxy: env.TRUST_PROXY === '1' || env.TRUST_PROXY === 'true',
    defaultPassword: env.ADMIN_PASSWORD || DEFAULT_PASSWORD,
    webhookUrl: env.ACTIVATION_WEBHOOK_URL || '',
    mailProvider: env.MAIL_PROVIDER || '',
    mailApiKey: env.MAIL_API_KEY || '',
    mailFrom: env.MAIL_FROM || '',
    publicUrl: env.PUBLIC_URL || '',
    decisionSecret: env.DECISION_SECRET || '',
  };
}
