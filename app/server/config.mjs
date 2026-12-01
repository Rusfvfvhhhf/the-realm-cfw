import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));

export const APP_DIR = path.resolve(here, '..');
export const SRC_DIR = path.join(APP_DIR, 'src');
export const DIST_DIR = path.join(APP_DIR, 'dist');
export const DEFAULT_DATA_DIR = path.join(APP_DIR, 'data');
export const SEED_FILE = path.join(SRC_DIR, 'seed.json');

export const SESSION_TTL_MS = 12 * 60 * 60 * 1000;
export const MAX_JSON_BYTES = 2 * 1024 * 1024;
export const MAX_UPLOAD_BYTES = 5 * 1024 * 1024;
export const MAX_APPLICATION_BYTES = 64 * 1024;
export const MAX_ANSWERS = 30;
export const MAX_ANSWER_LENGTH = 4000;
export const APPLICATION_RATE_LIMIT = { max: 3, windowMs: 60 * 60 * 1000 };
export const DECISION_TOKEN_TTL_MS = 14 * 24 * 60 * 60 * 1000;
export const UPLOAD_MIME_TYPES = ['image/png', 'image/jpeg', 'image/webp', 'image/gif'];
export const MAX_IMAGE_PIXELS = 40_000_000;
export const MAX_IMAGE_DIMENSION = 8192;
export const MIN_DECISION_SECRET_LENGTH = 32;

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

export function parseTrustedProxyCidrs(value) {
  const values = Array.isArray(value)
    ? value
    : String(value || '')
        .split(',')
        .map((item) => item.trim())
        .filter(Boolean);

  return values.map((entry) => {
    const text = String(entry).trim();
    const slash = text.lastIndexOf('/');
    const address = slash === -1 ? text : text.slice(0, slash);
    const family = net.isIP(address);
    if (!family) throw new Error('TRUSTED_PROXY_CIDRS contains an invalid IP address: ' + text);

    const maxPrefix = family === 4 ? 32 : 128;
    const prefix = slash === -1 ? maxPrefix : Number(text.slice(slash + 1));
    if (!Number.isInteger(prefix) || prefix < 0 || prefix > maxPrefix) {
      throw new Error('TRUSTED_PROXY_CIDRS contains an invalid CIDR: ' + text);
    }
    return address + '/' + prefix;
  });
}

export function isLoopbackHost(host) {
  const value = String(host || '').trim().toLowerCase().replace(/^\[|\]$/g, '').replace(/^::ffff:/, '');
  if (value === 'localhost' || value === '::1') return true;
  if (value.startsWith('127.')) return true;
  return false;
}

export function normalizePublicUrl(value, { required = false } = {}) {
  const text = String(value || '').trim();
  if (!text) {
    if (required) throw new Error('PUBLIC_URL is required for a network-accessible deployment.');
    return '';
  }

  let parsed;
  try {
    parsed = new URL(text);
  } catch {
    throw new Error('PUBLIC_URL must be a valid HTTPS URL.');
  }
  if (parsed.protocol !== 'https:' || parsed.username || parsed.password) {
    throw new Error('PUBLIC_URL must use HTTPS and must not contain credentials.');
  }
  parsed.hash = '';
  parsed.search = '';
  return parsed.toString().replace(/\/+$/, '');
}

export function assertSecureRuntimeConfig({
  host = '127.0.0.1',
  cookieSecure = false,
  publicUrl = '',
  trustProxy = false,
  trustedProxyCidrs = [],
} = {}) {
  if (trustProxy && trustedProxyCidrs.length === 0) {
    throw new Error('TRUST_PROXY requires an explicit TRUSTED_PROXY_CIDRS allowlist.');
  }

  if (isLoopbackHost(host)) return;
  if (!cookieSecure) {
    throw new Error('COOKIE_SECURE=1 is required when listening on a non-loopback host.');
  }
  if (!publicUrl) {
    throw new Error('PUBLIC_URL is required when listening on a non-loopback host.');
  }
  normalizePublicUrl(publicUrl, { required: true });
}

export function readEnvConfig(env = process.env) {
  const portRaw = Number(env.PORT || 3000);
  const port = Number.isFinite(portRaw) && portRaw > 0 && portRaw < 65536 ? portRaw : 3000;
  const trustedProxyCidrs = parseTrustedProxyCidrs(env.TRUSTED_PROXY_CIDRS || '');
  return {
    port,
    host: env.HOST || '127.0.0.1',
    dataDir: resolveDataDir(env.DATA_DIR),
    basePath: normalizeBasePath(env.BASE_PATH || ''),
    cookieSecure: env.COOKIE_SECURE === '1' || env.COOKIE_SECURE === 'true',
    trustProxy: env.TRUST_PROXY === '1' || env.TRUST_PROXY === 'true',
    trustedProxyCidrs,
    adminPassword: env.ADMIN_PASSWORD || '',
    webhookUrl: env.ACTIVATION_WEBHOOK_URL || '',
    mailProvider: env.MAIL_PROVIDER || '',
    mailApiKey: env.MAIL_API_KEY || '',
    mailFrom: env.MAIL_FROM || '',
    publicUrl: env.PUBLIC_URL || '',
    decisionSecret: env.DECISION_SECRET || '',
  };
}
