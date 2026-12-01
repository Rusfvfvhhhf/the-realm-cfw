import { createReadStream } from 'node:fs';
import { stat, readFile } from 'node:fs/promises';
import path from 'node:path';
import { createHash } from 'node:crypto';
import net from 'node:net';
import { brotliCompressSync, gzipSync, constants as zlibConstants } from 'node:zlib';
import { MAX_JSON_BYTES } from './config.mjs';

export class HttpError extends Error {
  constructor(statusCode, message, code) {
    super(message);
    this.name = 'HttpError';
    this.statusCode = statusCode;
    this.code = code || 'HTTP_ERROR';
  }
}

export function sendJson(res, statusCode, payload, extraHeaders = {}) {
  const body = Buffer.from(JSON.stringify(payload), 'utf8');
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': body.length,
    'Cache-Control': 'no-store',
    ...extraHeaders,
  });
  res.end(body);
}

export function sendText(res, statusCode, text, extraHeaders = {}) {
  const body = Buffer.from(String(text), 'utf8');
  res.writeHead(statusCode, {
    'Content-Type': 'text/plain; charset=utf-8',
    'Content-Length': body.length,
    'Cache-Control': 'no-store',
    ...extraHeaders,
  });
  res.end(body);
}

export function sendError(res, statusCode, message, code) {
  sendJson(res, statusCode, { error: code || 'ERROR', message });
}

export function setCommonHeaders(res) {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('Permissions-Policy', 'geolocation=(), microphone=(), camera=()');
  res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
  res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
  res.setHeader('X-XSS-Protection', '0');
}

export function setHsts(res) {
  res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
}

export function normalizeNewlines(text) {
  return String(text).replace(/\r\n?/g, '\n');
}

export function sha256Base64(text) {
  return createHash('sha256').update(normalizeNewlines(text), 'utf8').digest('base64');
}

export function extractInlineHashes(html) {
  const scripts = [];
  const styles = [];
  const scriptPattern = /<script(?![^>]*\ssrc=)[^>]*>([\s\S]*?)<\/script>/gi;
  const stylePattern = /<style[^>]*>([\s\S]*?)<\/style>/gi;
  let match;
  while ((match = scriptPattern.exec(html))) scripts.push(match[1]);
  while ((match = stylePattern.exec(html))) styles.push(match[1]);
  return {
    scripts: scripts.map((body) => 'sha256-' + sha256Base64(body)),
    styles: styles.map((body) => 'sha256-' + sha256Base64(body)),
  };
}

export function setCsp(res, { hashes, nonce } = {}) {
  const scriptSources = ["'self'"];
  const styleSources = ["'self'"];
  if (hashes && hashes.scripts && hashes.scripts.length) {
    scriptSources.push(...hashes.scripts.map((hash) => "'" + hash + "'"));
  } else if (nonce) {
    scriptSources.push("'nonce-" + nonce + "'");
  }
  if (hashes && hashes.styles && hashes.styles.length) {
    styleSources.push(...hashes.styles.map((hash) => "'" + hash + "'"));
  } else if (nonce) {
    styleSources.push("'nonce-" + nonce + "'");
  }
  const policy = [
    "default-src 'self'",
    'script-src ' + scriptSources.join(' '),
    'style-src ' + styleSources.join(' '),
    "font-src 'self'",
    "img-src 'self' data: blob: https:",
    "connect-src 'self'",
    "form-action 'self'",
    "base-uri 'none'",
    "object-src 'none'",
    "frame-ancestors 'none'",
  ].join('; ');
  res.setHeader('Content-Security-Policy', policy);
}

export function etagFor(buffer) {
  return '"' + createHash('sha1').update(buffer).digest('hex') + '"';
}

export function isNotModified(req, etag) {
  const header = String(req.headers['if-none-match'] || '');
  if (!header) return false;
  return header.split(',').some((value) => value.trim() === etag || value.trim() === 'W/' + etag);
}

export function acceptsEncoding(req, name) {
  const header = String(req.headers['accept-encoding'] || '').toLowerCase();
  if (name === 'br') return /\bbr\b/.test(header);
  if (name === 'gzip') return /\bgzip\b/.test(header);
  if (name === 'deflate') return /\bdeflate\b/.test(header);
  return false;
}

export function sendBuffer(req, res, statusCode, body, headers = {}) {
  const type = String(headers['Content-Type'] || '');
  const compressible = /^(text\/|application\/(json|javascript|xml)|image\/svg\+xml)/i.test(type);
  const etag = headers.ETag || etagFor(body);
  const baseHeaders = {
    'Cache-Control': 'no-cache',
    Vary: 'Accept-Encoding',
    ...headers,
    ETag: etag,
  };

  if (isNotModified(req, etag) && statusCode === 200) {
    res.writeHead(304, baseHeaders);
    res.end();
    return;
  }

  let payload = body;
  let encoding = '';
  if (compressible && body.length > 512 && req.method !== 'HEAD') {
    if (acceptsEncoding(req, 'br')) {
      try {
        payload = brotliCompressSync(body, {
          params: { [zlibConstants.BROTLI_PARAM_QUALITY]: 5 },
        });
        encoding = 'br';
      } catch {
        payload = body;
      }
    } else if (acceptsEncoding(req, 'gzip')) {
      payload = gzipSync(body, { level: 6 });
      encoding = 'gzip';
    }
  }

  const outHeaders = { ...baseHeaders, 'Content-Length': payload.length };
  if (encoding) outHeaders['Content-Encoding'] = encoding;
  res.writeHead(statusCode, outHeaders);
  if (req.method === 'HEAD') {
    res.end();
    return;
  }
  res.end(payload);
}

export async function readBody(req, limit = MAX_JSON_BYTES) {
  const lengthHeader = req.headers['content-length'];
  if (lengthHeader != null) {
    const declared = Number(lengthHeader);
    if (Number.isFinite(declared) && declared > limit) {
      throw new HttpError(413, 'حجم الطلب أكبر من الحد المسموح.', 'PAYLOAD_TOO_LARGE');
    }
  }

  const chunks = [];
  let total = 0;
  for await (const chunk of req) {
    total += chunk.length;
    if (total > limit) {
      throw new HttpError(413, 'حجم الطلب أكبر من الحد المسموح.', 'PAYLOAD_TOO_LARGE');
    }
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

export async function readJsonBody(req, limit = MAX_JSON_BYTES) {
  const contentType = String(req.headers['content-type'] || '');
  if (!contentType.toLowerCase().includes('application/json')) {
    throw new HttpError(415, 'نوع الطلب يجب أن يكون application/json.', 'UNSUPPORTED_MEDIA_TYPE');
  }
  const buffer = await readBody(req, limit);
  if (!buffer.length) {
    throw new HttpError(400, 'الطلب فارغ.', 'EMPTY_BODY');
  }
  try {
    return JSON.parse(buffer.toString('utf8'));
  } catch {
    throw new HttpError(400, 'صيغة JSON غير صالحة.', 'INVALID_JSON');
  }
}

/** Reads an application/x-www-form-urlencoded body as a flat string map. */
export async function readRawForm(req, limit = 16 * 1024) {
  const contentType = String(req.headers['content-type'] || '');
  if (!contentType.toLowerCase().includes('application/x-www-form-urlencoded')) {
    throw new HttpError(415, 'يجب إرسال النموذج كـ application/x-www-form-urlencoded.', 'UNSUPPORTED_MEDIA_TYPE');
  }
  const buffer = await readBody(req, limit);
  const params = new URLSearchParams(buffer.toString('utf8'));
  const out = {};
  for (const [key, value] of params.entries()) out[key] = value;
  return out;
}

export function parseCookies(header) {
  const cookies = {};
  if (!header) return cookies;
  String(header).split(';').forEach((part) => {
    const index = part.indexOf('=');
    if (index === -1) return;
    const name = part.slice(0, index).trim();
    const value = part.slice(index + 1).trim();
    if (!name) return;
    try {
      cookies[name] = decodeURIComponent(value);
    } catch {
      cookies[name] = value;
    }
  });
  return cookies;
}

export function serializeCookie(name, value, options = {}) {
  const parts = [name + '=' + encodeURIComponent(value)];
  parts.push('Path=' + (options.path || '/'));
  parts.push('HttpOnly');
  parts.push('SameSite=' + (options.sameSite || 'Strict'));
  if (options.maxAge != null) parts.push('Max-Age=' + Math.floor(options.maxAge));
  if (options.expires) parts.push('Expires=' + options.expires.toUTCString());
  if (options.secure) parts.push('Secure');
  return parts.join('; ');
}

function normalizeIp(value) {
  let text = String(value || '').trim();
  if (!text) return '';
  if (text.startsWith('[') && text.includes(']')) text = text.slice(1, text.indexOf(']'));
  if (/^\d{1,3}(?:\.\d{1,3}){3}:\d+$/.test(text)) text = text.slice(0, text.lastIndexOf(':'));
  return text.replace(/^::ffff:/i, '');
}

export function createTrustedProxyResolver(cidrs = []) {
  if (!cidrs.length) return () => false;
  const blockList = new net.BlockList();
  cidrs.forEach((cidr) => {
    const text = String(cidr);
    const slash = text.lastIndexOf('/');
    const address = slash === -1 ? text : text.slice(0, slash);
    const family = net.isIP(address);
    if (!family) throw new Error('Invalid trusted proxy address: ' + text);
    const maxPrefix = family === 4 ? 32 : 128;
    const prefix = slash === -1 ? maxPrefix : Number(text.slice(slash + 1));
    blockList.addSubnet(address, prefix, family === 4 ? 'ipv4' : 'ipv6');
  });

  return function isTrustedProxy(address) {
    const value = normalizeIp(address);
    const family = net.isIP(value);
    if (!family) return false;
    return blockList.check(value, family === 4 ? 'ipv4' : 'ipv6');
  };
}

export function getClientIp(req, isTrustedProxy = () => false) {
  const remoteAddress = normalizeIp(req.socket && req.socket.remoteAddress ? req.socket.remoteAddress : 'unknown');
  if (!remoteAddress || !isTrustedProxy(remoteAddress)) return remoteAddress || 'unknown';

  const forwarded = String(req.headers['x-forwarded-for'] || '');
  if (!forwarded) return remoteAddress;

  const hops = forwarded.split(',').map(normalizeIp).filter(Boolean);
  for (let index = hops.length - 1; index >= 0; index -= 1) {
    const hop = hops[index];
    if (!net.isIP(hop) || isTrustedProxy(hop)) continue;
    return hop;
  }
  return remoteAddress;
}

export function isSameOrigin(req, cookieSecure) {
  const origin = req.headers.origin;
  const fetchSite = req.headers['sec-fetch-site'];
  if (fetchSite && fetchSite !== 'same-origin' && fetchSite !== 'none') return false;
  if (!origin) return true;
  const host = req.headers.host;
  if (!host) return false;
  const allowed = new Set([(cookieSecure ? 'https://' : 'http://') + host]);
  return allowed.has(String(origin));
}

export function requireCsrf(req, cookieSecure) {
  const header = String(req.headers['x-csrf'] || '');
  if (header !== '1') {
    throw new HttpError(403, 'طلب غير مصرح به (CSRF).', 'CSRF_REQUIRED');
  }
  if (!isSameOrigin(req, cookieSecure)) {
    throw new HttpError(403, 'مصدر الطلب غير مطابق.', 'ORIGIN_MISMATCH');
  }
}

export function rewriteMetaBasePath(html, basePath) {
  const safe = String(basePath || '').replace(/"/g, '&quot;');
  return html.replace(
    /<meta name="base-path" content="[^"]*">/,
    '<meta name="base-path" content="' + safe + '">'
  );
}

export function injectSiteData(html, content) {
  const json = JSON.stringify(content)
    .replace(/</g, '\\u003c')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029');
  const tag = '<template id="site-data">' + json + '</template>';

  if (/<template id="site-data"[^>]*>[\s\S]*?<\/template>/.test(html)) {
    return html.replace(
      /<template id="site-data"[^>]*>[\s\S]*?<\/template>/,
      tag
    );
  }
  if (html.includes('<!--__SITE_DATA__-->')) {
    return html.replace('<!--__SITE_DATA__-->', tag);
  }
  return html.replace('</body>', tag + '\n</body>');
}

export function addNonces(html, nonce) {
  return html
    .replace(/<script(?![^>]*\snonce=)/gi, '<script nonce="' + nonce + '"')
    .replace(/<style(?![^>]*\snonce=)/gi, '<style nonce="' + nonce + '"');
}

export function injectPage(html, { content, nonce, basePath }) {
  let output = rewriteMetaBasePath(html, basePath);
  if (basePath) output = output.replace(/__BASE_PATH__/g, basePath);
  if (content) output = injectSiteData(output, content);
  if (nonce) output = addNonces(output, nonce);
  return output;
}

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.txt': 'text/plain; charset=utf-8',
};

export function mimeForPath(filePath) {
  return MIME_TYPES[path.extname(filePath).toLowerCase()] || 'application/octet-stream';
}

export async function serveFile(req, res, filePath, options = {}) {
  let info;
  try {
    info = await stat(filePath);
  } catch {
    throw new HttpError(404, 'الملف غير موجود.', 'NOT_FOUND');
  }
  if (!info.isFile()) throw new HttpError(404, 'الملف غير موجود.', 'NOT_FOUND');

  const contentType = options.contentType || mimeForPath(filePath);
  const etag = '"' + info.size + '-' + Math.round(info.mtimeMs).toString(16) + '"';
  const cacheControl = options.cacheControl || 'public, max-age=3600';
  const common = {
    'Content-Type': contentType,
    'Cache-Control': cacheControl,
    'Last-Modified': info.mtime.toUTCString(),
    Vary: 'Accept-Encoding',
    ETag: etag,
    ...(options.headers || {}),
  };

  if (isNotModified(req, etag)) {
    res.writeHead(304, common);
    res.end();
    return;
  }

  const textLike = /^(text\/|application\/(json|javascript|xml)|image\/svg\+xml)/i.test(contentType);
  if (textLike && req.method !== 'HEAD' && req.headers['accept-encoding']) {
    const body = await readFile(filePath);
    sendBuffer(req, res, 200, body, { ...common, 'Content-Type': contentType, 'Cache-Control': cacheControl });
    return;
  }

  res.writeHead(200, {
    ...common,
    'Content-Length': info.size,
  });

  if (req.method === 'HEAD') {
    res.end();
    return;
  }

  await new Promise((resolve, reject) => {
    const stream = createReadStream(filePath);
    stream.on('error', reject);
    stream.on('end', resolve);
    res.on('close', () => stream.destroy());
    stream.pipe(res);
  });
}

export function safeResolve(root, requestPath) {
  let decoded;
  try {
    decoded = decodeURIComponent(requestPath);
  } catch {
    return null;
  }
  if (decoded.includes('\0') || decoded.includes('\\') || decoded.includes('..')) return null;
  const normalized = path.posix.normalize(decoded);
  if (!normalized.startsWith('/')) return null;
  const target = path.resolve(root, '.' + normalized);
  const rootResolved = path.resolve(root) + path.sep;
  if (target !== path.resolve(root) && !target.startsWith(rootResolved)) return null;
  return target;
}
