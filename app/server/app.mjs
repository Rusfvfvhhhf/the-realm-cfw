import http from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import path from 'node:path';

import {
  DIST_DIR,
  SEED_FILE,
  SESSION_TTL_MS,
  MAX_JSON_BYTES,
  MAX_UPLOAD_BYTES,
  MAX_APPLICATION_BYTES,
  MAX_ANSWERS,
  MAX_ANSWER_LENGTH,
  APPLICATION_RATE_LIMIT,
  normalizeBasePath,
  parseTrustedProxyCidrs,
  normalizePublicUrl,
  assertSecureRuntimeConfig,
  MIN_DECISION_SECRET_LENGTH,
} from './config.mjs';
import { openDatabase } from './db.mjs';
import {
  ensureAdminPassword,
  changeAdminPassword,
  createSessionToken,
  hashToken,
  validateSession,
  verifyPassword,
} from './auth.mjs';
import { validateContent, ValidationError } from './validate.mjs';
import { saveUpload, mimeForUpload, resolveUploadPath } from './uploads.mjs';
import { sendMail, sendWebhook, editWebhookMessage } from './mailer.mjs';
import {
  signDecision,
  readDecision,
  publicBaseUrl,
  issueDecisionCsrf,
  verifyDecisionCsrf,
  isStrongDecisionSecret,
} from './decisions.mjs';
import { randomUUID } from 'node:crypto';
import { createOutboxWorker } from './outbox.mjs';
import * as H from './http.mjs';

const COOKIE_NAME = 'realm_admin';
const LOGIN_PATH = '/api/admin/login';

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export async function createApp(options = {}) {
  const dataDir = options.dataDir;
  const host = options.host || '127.0.0.1';
  const basePath = normalizeBasePath(options.basePath || '');
  const cookieSecureOption = Boolean(options.cookieSecure);
  const trustedProxyCidrs = parseTrustedProxyCidrs(options.trustedProxyCidrs || []);
  const trustProxy = Boolean(options.trustProxy || trustedProxyCidrs.length > 0);
  const publicUrlOption = normalizePublicUrl(options.publicUrl || '');
  assertSecureRuntimeConfig({
    host,
    cookieSecure: cookieSecureOption,
    publicUrl: publicUrlOption,
    trustProxy,
    trustedProxyCidrs,
  });

  const store = await openDatabase({ dataDir });
  let passwordState;
  try {
    passwordState = await ensureAdminPassword(store, options.adminPassword || '');
    const seed = validateContent(JSON.parse(await readFile(SEED_FILE, 'utf8')));
    await store.seedContent(seed);
    store.purgeExpiredSessions();
  } catch (error) {
    store.close();
    throw error;
  }

  const isTrustedProxy = H.createTrustedProxyResolver(trustedProxyCidrs);
  const pageCache = new Map();
  const hashCache = new Map();

  /* Activation settings live in the settings table (editable from the panel)
     and fall back to environment variables so a fresh install can start
     without touching the database. */
  const DEFAULTS = {
    webhookUrl: options.webhookUrl || '',
    mailProvider: options.mailProvider || '',
    mailApiKey: options.mailApiKey || '',
    mailFrom: options.mailFrom || '',
    publicUrl: publicUrlOption,
    decisionSecret: options.decisionSecret || '',
  };

  function readConfig() {
    return {
      webhookUrl: store.getSetting('activation_webhook_url') || DEFAULTS.webhookUrl,
      mailProvider: store.getSetting('activation_mail_provider') || DEFAULTS.mailProvider,
      mailApiKey: store.getSetting('activation_mail_api_key') || DEFAULTS.mailApiKey,
      mailFrom: store.getSetting('activation_mail_from') || DEFAULTS.mailFrom,
      publicUrl: store.getSetting('activation_public_url') || DEFAULTS.publicUrl,
      decisionSecret: store.getSetting('activation_decision_secret') || DEFAULTS.decisionSecret,
    };
  }

  function maskSecret(value) {
    const text = String(value || '');
    if (!text) return '';
    if (text.length <= 8) return '••••';
    return text.slice(0, 4) + '••••' + text.slice(-4);
  }

  function configView() {
    const cfg = readConfig();
    return {
      webhookUrl: cfg.webhookUrl,
      publicUrl: cfg.publicUrl || '',
      decisionSecretMask: cfg.decisionSecret ? maskSecret(cfg.decisionSecret) : '',
      hasDecisionSecret: Boolean(cfg.decisionSecret),
      hasWebhook: Boolean(cfg.webhookUrl),
      mailProvider: cfg.mailProvider,
      mailFrom: cfg.mailFrom,
      hasMailKey: Boolean(cfg.mailApiKey),
      mailKeyMask: cfg.mailApiKey ? maskSecret(cfg.mailApiKey) : '',
      mailReady: Boolean(['resend', 'brevo'].includes(String(cfg.mailProvider).toLowerCase()) && cfg.mailApiKey && cfg.mailFrom),
      webhookReady: Boolean(cfg.webhookUrl),
      decisionReady: Boolean(cfg.publicUrl && isStrongDecisionSecret(cfg.decisionSecret)),
    };
  }

  async function templateInfo(fileName) {
    const filePath = path.join(DIST_DIR, fileName);
    const info = await stat(filePath);
    const key = fileName + ':' + info.mtimeMs;
    const cached = hashCache.get(key);
    if (cached) return cached;
    const html = await readFile(filePath, 'utf8');
    const hashes = H.extractInlineHashes(html);
    const record = { html, hashes, mtimeMs: info.mtimeMs };
    if (hashCache.size > 12) hashCache.clear();
    hashCache.set(key, record);
    return record;
  }

  function clearPageCache() {
    pageCache.clear();
  }

  function secureCookie(req) {
    return (
      cookieSecureOption ||
      Boolean(req.socket && req.socket.encrypted)
    );
  }

  function cookiePath() {
    return basePath || '/';
  }

  function setSessionCookie(req, res, token) {
    res.setHeader(
      'Set-Cookie',
      H.serializeCookie(COOKIE_NAME, token, {
        path: cookiePath(),
        maxAge: Math.floor(SESSION_TTL_MS / 1000),
        secure: secureCookie(req),
        sameSite: 'Strict',
      })
    );
  }

  function clearSessionCookie(req, res) {
    res.setHeader(
      'Set-Cookie',
      H.serializeCookie(COOKIE_NAME, '', {
        path: cookiePath(),
        maxAge: 0,
        secure: secureCookie(req),
        sameSite: 'Strict',
      })
    );
  }

  function readSession(req) {
    const cookies = H.parseCookies(req.headers.cookie);
    return validateSession(store, cookies[COOKIE_NAME]);
  }

  function requireSession(req, res) {
    const session = readSession(req);
    if (!session) {
      H.sendError(res, 401, 'يجب تسجيل الدخول للوصول إلى لوحة التحكم.', 'UNAUTHENTICATED');
      return null;
    }
    return session;
  }

  function stripBase(pathname) {
    if (!basePath) return pathname;
    if (pathname === basePath) return '/';
    if (pathname.startsWith(basePath + '/')) return pathname.slice(basePath.length);
    return null;
  }

  function isApi(pathname) {
    return pathname === '/api' || pathname.startsWith('/api/');
  }

  async function serveHtmlPage(req, res, fileName, content, revision) {
    let template;
    try {
      template = await templateInfo(fileName);
    } catch {
      throw new H.HttpError(503, 'لم يتم بناء الموقع بعد. شغّل npm run build.', 'BUILD_MISSING');
    }

    const cacheKey = fileName + ':' + (revision || 0) + ':' + basePath + ':' + template.mtimeMs;
    let page = pageCache.get(cacheKey);
    if (!page) {
      const output = H.injectPage(template.html, { content, basePath });
      page = Buffer.from(output, 'utf8');
      if (pageCache.size > 16) pageCache.clear();
      pageCache.set(cacheKey, page);
    }

    H.setCsp(res, { hashes: template.hashes });
    H.sendBuffer(req, res, 200, page, {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': fileName === 'admin.html' ? 'no-store' : 'no-cache',
    });
  }

  function sendJsonCached(req, res, statusCode, payload, cacheControl) {
    const body = Buffer.from(JSON.stringify(payload), 'utf8');
    H.sendBuffer(req, res, statusCode, body, {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': cacheControl || 'no-cache',
    });
  }

  async function handleLogin(req, res) {
    H.requireCsrf(req, cookieSecureOption);
    const ip = H.getClientIp(req, isTrustedProxy);
    const limit = store.consumeRateLimit({
      key: ip,
      bucket: 'admin-login',
      max: 5,
      windowMs: 15 * 60 * 1000,
      blockMs: 15 * 60 * 1000,
    });
    if (limit.blocked) {
      store.appendAudit('login.rate_limited', hashToken(ip).slice(0, 16), { bucket: 'admin-login' });
      res.setHeader('Retry-After', String(limit.retryAfter || 900));
      H.sendError(res, 429, 'محاولات دخول كثيرة. حاول بعد ' + Math.ceil((limit.retryAfter || 900) / 60) + ' دقيقة.', 'RATE_LIMITED');
      return;
    }

    let body;
    try {
      body = await H.readJsonBody(req, 16 * 1024);
    } catch (error) {
      if (error instanceof H.HttpError) throw error;
      throw new H.HttpError(400, 'طلب غير صالح.', 'INVALID_BODY');
    }

    const password = typeof body.password === 'string' ? body.password : '';
    const stored = store.getSetting('password_hash');
    const ok = await verifyPassword(password, stored);

    if (!ok) {
      await delay(180);
      H.sendError(res, 401, 'كلمة المرور غير صحيحة.', 'INVALID_CREDENTIALS');
      return;
    }

    store.resetRateLimit('admin-login', ip);
    const token = createSessionToken();
    store.createSession(hashToken(token), Date.now() + SESSION_TTL_MS);
    setSessionCookie(req, res, token);
    H.sendJson(res, 200, { ok: true });
  }

  async function handlePasswordChange(req, res) {
    const session = requireSession(req, res);
    if (!session) return;

    const body = await H.readJsonBody(req, 16 * 1024);
    const currentPassword = typeof body.currentPassword === 'string' ? body.currentPassword : '';
    const newPassword = typeof body.newPassword === 'string' ? body.newPassword : '';

    const result = await changeAdminPassword(store, currentPassword, newPassword);
    if (!result.ok) {
      H.sendJson(res, 400, { error: result.code || 'PASSWORD_CHANGE_FAILED', message: result.message });
      return;
    }

    const cookies = H.parseCookies(req.headers.cookie);
    const oldToken = cookies[COOKIE_NAME];
    if (oldToken) {
      const oldHash = hashToken(oldToken);
      store.deleteOtherSessions(oldHash);
      store.deleteSession(oldHash);
    } else {
      store.deleteAllSessions();
    }
    const newToken = createSessionToken();
    store.createSession(hashToken(newToken), Date.now() + SESSION_TTL_MS);
    setSessionCookie(req, res, newToken);
    H.sendJson(res, 200, { ok: true });
  }

  async function handleUpload(req, res) {
    const session = requireSession(req, res);
    if (!session) return;

    const contentType = String(req.headers['content-type'] || '').toLowerCase();
    if (contentType && !contentType.startsWith('image/') && !contentType.startsWith('application/octet-stream')) {
      throw new H.HttpError(415, 'نوع الملف غير مدعوم.', 'UNSUPPORTED_MEDIA_TYPE');
    }

    const buffer = await H.readBody(req, MAX_UPLOAD_BYTES);
    const saved = await saveUpload(store.uploadDir, buffer);
    H.sendJson(res, 201, { ok: true, ...saved });
  }

  async function handleContentSave(req, res) {
    const session = requireSession(req, res);
    if (!session) return;

    const body = await H.readJsonBody(req, MAX_JSON_BYTES);
    const baseRevision = Number(body.baseRevision);
    if (!Number.isInteger(baseRevision) || baseRevision < 1) {
      throw new H.HttpError(400, 'رقم إصدار المحتوى غير صالح.', 'INVALID_REVISION');
    }

    let content;
    try {
      content = validateContent(body.content);
    } catch (error) {
      if (error instanceof ValidationError) {
        H.sendJson(res, 400, {
          error: 'VALIDATION_ERROR',
          message: error.message,
          field: error.field,
        });
        return;
      }
      throw error;
    }

    try {
      const result = await store.saveContent(content, baseRevision);
      clearPageCache();
      H.sendJson(res, 200, { ok: true, revision: result.revision, updatedAt: result.updatedAt });
    } catch (error) {
      if (error && error.code === 'REVISION_CONFLICT') {
        H.sendJson(res, 409, {
          error: 'REVISION_CONFLICT',
          message: 'عُدّلت البيانات من جلسة أخرى. أعد تحميل المحتوى قبل الحفظ.',
          currentRevision: error.currentRevision,
        });
        return;
      }
      throw error;
    }
  }

  function answerText(answers) {
    return (Array.isArray(answers) ? answers : [])
      .map((answer) => (answer.label || 'سؤال') + '\n' + String(answer.value || ''))
      .join('\n\n');
  }

  async function handleApplicationSubmit(req, res) {
    H.requireCsrf(req, cookieSecureOption);

    const ip = H.getClientIp(req, isTrustedProxy);
    const limit = store.consumeRateLimit({
      key: ip,
      bucket: 'activation',
      max: APPLICATION_RATE_LIMIT.max,
      windowMs: APPLICATION_RATE_LIMIT.windowMs,
      blockMs: APPLICATION_RATE_LIMIT.windowMs,
    });
    if (limit.blocked) {
      store.appendAudit('activation.rate_limited', hashToken(ip).slice(0, 16), { bucket: 'activation' });
      res.setHeader('Retry-After', String(limit.retryAfter || Math.ceil(APPLICATION_RATE_LIMIT.windowMs / 1000)));
      H.sendError(res, 429, 'تم إرسال عدة طلبات من نفس الجهاز. حاول بعد ساعة.', 'RATE_LIMITED');
      return;
    }

    const body = await H.readJsonBody(req, MAX_APPLICATION_BYTES);
    const form = store.getContentRow();
    if (!form) throw new H.HttpError(500, 'لا يوجد محتوى محفوظ.', 'CONTENT_MISSING');

    const questions = [];
    (form.content.activation.form.parts || []).forEach((part) => {
      part.questions.forEach((question) => questions.push({ ...question, partTitle: part.title }));
    });

    const rawAnswers = body && Array.isArray(body.answers) ? body.answers : null;
    if (!rawAnswers) throw new H.HttpError(400, 'لا توجد أجوبة في الطلب.', 'ANSWERS_REQUIRED');
    if (rawAnswers.length > MAX_ANSWERS) {
      throw new H.HttpError(400, 'عدد الأجوبة يتجاوز الحد المسموح.', 'TOO_MANY_ANSWERS');
    }

    const byId = new Map();
    rawAnswers.forEach((entry) => {
      if (!entry || typeof entry.id !== 'string') return;
      const value = typeof entry.value === 'string' ? entry.value.trim() : '';
      const cleaned = value.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '').slice(0, MAX_ANSWER_LENGTH);
      byId.set(entry.id, cleaned);
    });

    const answers = [];
    let email = '';
    const missing = [];
    questions.forEach((question) => {
      const value = byId.get(question.id) || '';
      if (question.required && !value) missing.push(question.label.replace(/\s*\*$/, ''));
      if (question.type === 'email' && value) {
        if (!email) email = value;
        else if (!email.includes(value)) email = email + ', ' + value;
      }
      answers.push({ id: question.id, label: question.label, type: question.type, value, part: question.partTitle });
    });

    if (missing.length) {
      H.sendJson(res, 400, {
        error: 'MISSING_ANSWERS',
        message: 'بعض الحقول المطلوبة فارغة.',
        fields: missing.slice(0, 30),
      });
      return;
    }

    const emailPattern = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
    if (!email || !emailPattern.test(email)) {
      H.sendJson(res, 400, { error: 'INVALID_EMAIL', message: 'أدخل بريداً إلكترونياً صالحاً.', fields: ['البريد الإلكتروني'] });
      return;
    }

    const applicationId = randomUUID();
    const cfg = readConfig();
    const base = publicBaseUrl(cfg.publicUrl);
    const acceptToken = signDecision(cfg.decisionSecret, { applicationId, decision: 'accepted' });
    const rejectToken = signDecision(cfg.decisionSecret, { applicationId, decision: 'rejected' });
    const link = (token, label) =>
      base && token
        ? { type: 2, style: 5, url: base + '/decide?t=' + encodeURIComponent(token), label }
        : null;
    const buttons = [link(acceptToken, 'قبول'), link(rejectToken, 'رفض')].filter(Boolean);
    const fields = answers.map((answer) => ({
      name: answer.label.replace(/\s*\*$/, '').slice(0, 256),
      value: (answer.value || '—').slice(0, 1024),
      inline: false,
    }));
    const webhookPayload = {
      username: 'The Realm Cfw — طلبات التفعيل',
      content: 'طلب تفعيل جديد من ' + (form.content.general.siteName || 'The Realm Cfw') + ' — ' + email,
      nonce: applicationId.slice(0, 25),
      enforce_nonce: true,
      embeds: [
        {
          title: 'طلب تفعيل جديد',
          color: 0xc1121f,
          timestamp: new Date().toISOString(),
          fields: fields.slice(0, 25),
          footer: { text: 'رقم الطلب ' + applicationId.slice(0, 8) },
        },
      ],
      components: buttons.length ? [{ type: 1, components: buttons }] : undefined,
    };
    const jobs = cfg.webhookUrl
      ? [{
          kind: 'webhook:create',
          payload: { payload: webhookPayload },
          idempotencyKey: 'webhook:create:' + applicationId,
        }]
      : [];

    const application = store.createApplication({
      id: applicationId,
      createdAt: new Date().toISOString(),
      email,
      answers,
      originIp: ip,
      webhookStatus: cfg.webhookUrl ? 'queued' : 'skipped',
      jobs,
    });

    H.sendJson(res, 201, { ok: true, id: application.id });
  }

  async function handleConfigGet(req, res) {
    const session = requireSession(req, res);
    if (!session) return;
    H.sendJson(res, 200, configView());
  }

  async function handleConfigSave(req, res) {
    const session = requireSession(req, res);
    if (!session) return;
    H.requireCsrf(req, cookieSecureOption);

    const body = await H.readJsonBody(req, 16 * 1024);
    const webhookUrl = typeof body.webhookUrl === 'string' ? body.webhookUrl.trim() : '';
    if (webhookUrl) {
      let parsed;
      try {
        parsed = new URL(webhookUrl);
      } catch {
        H.sendJson(res, 400, { error: 'INVALID_WEBHOOK', message: 'رابط الـ Webhook غير صالح.' });
        return;
      }
      if (parsed.protocol !== 'https:') {
        H.sendJson(res, 400, { error: 'INVALID_WEBHOOK', message: 'يجب أن يكون رابط الـ Webhook بـ https.' });
        return;
      }
    }

    const provider = String(body.mailProvider || '').toLowerCase().trim();
    if (provider && !['resend', 'brevo'].includes(provider)) {
      H.sendJson(res, 400, { error: 'INVALID_PROVIDER', message: 'مزوّد البريد يجب أن يكون resend أو brevo.' });
      return;
    }
    const mailFrom = typeof body.mailFrom === 'string' ? body.mailFrom.trim() : '';
    if (mailFrom && !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(mailFrom)) {
      H.sendJson(res, 400, { error: 'INVALID_FROM', message: 'عنوان المرسل غير صالح.' });
      return;
    }

    let publicUrl = typeof body.publicUrl === 'string' ? body.publicUrl.trim() : '';
    if (publicUrl) {
      try {
        publicUrl = normalizePublicUrl(publicUrl, { required: true });
      } catch {
        H.sendJson(res, 400, { error: 'INVALID_PUBLIC_URL', message: 'رابط الموقع العام يجب أن يكون HTTPS صالحاً.' });
        return;
      }
    }
    let decisionSecret = '';
    if (typeof body.decisionSecret === 'string' && body.decisionSecret.trim()) {
      decisionSecret = body.decisionSecret.trim();
      if (decisionSecret.length < MIN_DECISION_SECRET_LENGTH) {
        H.sendJson(res, 400, {
          error: 'WEAK_DECISION_SECRET',
          message: 'المفتاح السري يجب أن يكون ' + MIN_DECISION_SECRET_LENGTH + ' حرفاً على الأقل.',
        });
        return;
      }
    }

    store.setSetting('activation_webhook_url', webhookUrl);
    store.setSetting('activation_mail_provider', provider);
    store.setSetting('activation_mail_from', mailFrom);
    if (typeof body.mailApiKey === 'string' && body.mailApiKey.trim()) {
      store.setSetting('activation_mail_api_key', body.mailApiKey.trim());
    }
    if (body.clearMailKey === true) store.setSetting('activation_mail_api_key', '');
    store.setSetting('activation_public_url', publicUrl);
    if (decisionSecret) store.setSetting('activation_decision_secret', decisionSecret);

    if (body.testWebhook === true && webhookUrl) {
      const probe = await sendWebhook(webhookUrl, {
        username: 'The Realm Cfw — طلبات التفعيل',
        content: 'رسالة تجربة من لوحة التحكم. إن وصلتك هذه الرسالة فالـ Webhook يعمل.',
        embeds: [{ title: 'تجربة الاتصال', color: 0x16a34a, timestamp: new Date().toISOString() }],
      });
      H.sendJson(res, 200, { ok: true, test: probe, ...configView() });
      return;
    }

    H.sendJson(res, 200, { ok: true, test: null, ...configView() });
  }

  async function handleTestWebhook(req, res) {
    const session = requireSession(req, res);
    if (!session) return;
    H.requireCsrf(req, cookieSecureOption);
    const cfg = readConfig();
    if (!cfg.webhookUrl) {
      H.sendJson(res, 400, { error: 'NO_WEBHOOK', message: 'أضف رابط Webhook أولاً.' });
      return;
    }
    const result = await sendWebhook(cfg.webhookUrl, {
      username: 'The Realm Cfw — طلبات التفعيل',
      content: 'رسالة تجربة من لوحة التحكم. إن وصلتك هذه الرسالة فالـ Webhook يعمل.',
      embeds: [{ title: 'تجربة الاتصال', color: 0x16a34a, timestamp: new Date().toISOString() }],
    });
    H.sendJson(res, result.ok ? 200 : 502, {
      ok: result.ok,
      message: result.ok ? 'وصلت رسالة التجربة إلى Discord.' : 'فشل إرسال رسالة التجربة.',
      error: result.error || '',
    });
  }

  async function handleApplicationsList(req, res, url) {
    const session = requireSession(req, res);
    if (!session) return;
    const limit = Number(url.searchParams.get('limit') || 100);
    const items = store.listApplications(limit);
    const counts = store.countApplications();
    H.sendJson(res, 200, { items, counts });
  }

  function applicationMessage(status, siteName, note) {
    const name = siteName || 'The Realm Cfw';
    if (status === 'accepted') {
      return {
        subject: 'تم قبول طلب التفعيل — ' + name,
        text:
          'مرحباً،\n\nيسرنا إبلاغك بأن طلب التفعيل الخاص بك في ' + name + ' قد تم قبوله.\n' +
          (note ? 'ملاحظة الإدارة: ' + note + '\n' : '') +
          '\nستجد خطوات الدخول وروابط التفعيل في الموقع.\n\nمع تحيات إدارة ' + name,
      };
    }
    return {
      subject: 'بخصوص طلب التفعيل — ' + name,
      text:
        'مرحباً،\n\nشكراً لتقديمك على التفعيل في ' + name + '.\n' +
        'لم يُقبل الطلب هذه المرة.\n' +
        (note ? 'ملاحظة الإدارة: ' + note + '\n' : '') +
        '\nيمكنك قراءة الشروط وتقديم طلب جديد في أي وقت.\n\nمع تحيات إدارة ' + name,
    };
  }

  async function decideByToken(token) {
    const cfg = readConfig();
    const verdict = readDecision(cfg.decisionSecret, token);
    if (!verdict.ok) return { ok: false, status: 400, verdict };
    return { ok: true, status: 200, verdict, cfg };
  }

  function decisionPage(res, status, title, message) {
    const html = '<!DOCTYPE html><html lang="ar" dir="rtl"><head><meta charset="UTF-8">' +
      '<meta name="viewport" content="width=device-width,initial-scale=1">' +
      '<title>' + escapeHtml(title) + '</title>' +
      '<style>body{margin:0;min-height:100vh;display:grid;place-items:center;background:#0f172a;color:#f8fafc;' +
      'font-family:Cairo,Tajawal,sans-serif;padding:24px}main{max-width:520px;text-align:center;border:1px solid rgba(193,18,31,.35);' +
      'border-radius:20px;padding:32px;background:#1e0f26}h1{font-size:1.5rem;margin:0 0 12px;color:#f6677c}p{line-height:1.9;color:#d9d3dc}</style>' +
      '</head><body><main><h1>' + escapeHtml(title) + '</h1><p>' + escapeHtml(message) + '</p></main></body></html>';
    res.writeHead(status, {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'no-store',
      'Referrer-Policy': 'no-referrer',
      'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'",
      'X-Frame-Options': 'DENY',
    });
    res.end(html);
  }

  function escapeHtml(value) {
    return String(value).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }

  function decisionText(status, note) {
    return status === 'accepted' ? 'تم قبول الطلب.' : 'تم رفض الطلب.';
  }

  function queueDecision(application, status, note, cfg) {
    const row = store.getContentRow();
    const siteName = row && row.content.general ? row.content.general.siteName : 'The Realm Cfw';
    const message = applicationMessage(status, siteName, note);
    const jobs = [
      {
        kind: 'mail:decision',
        payload: {
          to: application.email,
          subject: message.subject,
          text: message.text,
          html: '<p>' + escapeHtml(message.text).replace(/\n/g, '<br>') + '</p>',
        },
        idempotencyKey: 'mail:decision:' + application.id + ':' + status,
      },
    ];

    if (application.messageId && application.webhookUrl) {
      jobs.push({
        kind: 'webhook:edit',
        payload: {
          webhookUrl: application.webhookUrl,
          messageId: application.messageId,
          payload: {
            content:
              (status === 'accepted' ? 'قُبل الطلب — ' : 'رُفض الطلب — ') + application.email +
              ' · ' + siteName,
            components: [],
            embeds: [
              {
                title: status === 'accepted' ? 'تم قبول الطلب' : 'تم رفض الطلب',
                color: status === 'accepted' ? 0x22c55e : 0xc1121f,
                timestamp: new Date().toISOString(),
                description:
                  'القرار: ' + decisionText(status, note) + '\n' +
                  (note ? 'ملاحظة: ' + note + '\n' : '') +
                  'البريد: قيد الإرسال',
                footer: { text: 'رقم الطلب ' + application.id.slice(0, 8) },
              },
            ],
          },
        },
        idempotencyKey: 'webhook:edit:' + application.id + ':' + status,
      });
    }

    const updated = store.finalizeApplication({
      id: application.id,
      status,
      note,
      jobs,
      mailStatus: 'queued',
    });
    if (updated) {
      store.appendAudit('decision.finalized', application.id, {
        status,
        jobs: jobs.map((job) => job.kind),
      });
      return { jobs };
    }
    return null;
  }

  function mailLabel(status) {
    if (status === 'sent') return 'أُرسل';
    if (status === 'failed') return 'فشل الإرسال';
    if (status === 'not_configured') return 'غير مُهيّأ';
    return 'لا قرار';
  }

  async function executeOutboxJob(job) {
    if (job.kind === 'webhook:create') {
      const cfg = readConfig();
      if (!cfg.webhookUrl) return { ok: false, skipped: true, error: 'Webhook غير مُهيّأ.' };
      const result = await sendWebhook(cfg.webhookUrl, job.payload.payload || {});
      return { ...result, webhookUrl: cfg.webhookUrl };
    }

    if (job.kind === 'webhook:edit') {
      return editWebhookMessage(job.payload.webhookUrl, job.payload.messageId, job.payload.payload || {});
    }

    if (job.kind === 'mail:decision') {
      const cfg = readConfig();
      if (!cfg.mailProvider || !cfg.mailApiKey || !cfg.mailFrom) {
        return { ok: false, skipped: true, error: 'مزوّد البريد غير مُهيّأ.' };
      }
      return sendMail({
        provider: cfg.mailProvider,
        apiKey: cfg.mailApiKey,
        from: cfg.mailFrom,
        to: job.payload.to,
        subject: job.payload.subject,
        text: job.payload.text,
        html: job.payload.html,
        idempotencyKey: job.idempotencyKey,
      });
    }

    return { ok: false, error: 'نوع وظيفة الإشعار غير معروف: ' + job.kind };
  }

  async function onOutboxJobResult(job, result, status) {
    if (status !== 'sent') {
      store.appendAudit('outbox.' + status, String(job.id), {
        kind: job.kind,
        applicationId: job.applicationId,
        error: String(result.error || '').slice(0, 300),
      });
    }
    if (job.kind === 'webhook:create') {
      const mapped = status === 'sent' ? 'sent' : status === 'skipped' ? 'skipped' : status === 'retrying' ? 'retrying' : 'failed';
      store.setApplicationWebhook(job.applicationId, mapped, result.error || '');
      if (result.ok && result.messageId) {
        store.setApplicationMessage(job.applicationId, result.messageId, result.webhookUrl || readConfig().webhookUrl);
      }
      return;
    }
    if (job.kind === 'mail:decision') {
      const mapped = status === 'sent' ? 'sent' : status === 'skipped' ? 'not_configured' : status === 'retrying' ? 'retrying' : 'failed';
      store.setApplicationMail(job.applicationId, mapped, result.error || '');
    }
  }

  const outboxWorker = createOutboxWorker(store, {
    runJob: executeOutboxJob,
    onResult: onOutboxJobResult,
    timeoutMs: options.outboxTimeoutMs || 10_000,
    pollIntervalMs: options.outboxPollIntervalMs || 1_000,
  });

  /* GET /decide?t=… is opened from the Discord button; it never decides on
     its own, it only shows a confirmation form so a chat preview cannot
     trigger a decision. */
  async function handleDecidePage(req, res, url) {
    const checked = await decideByToken(url.searchParams.get('t'));
    if (!checked.ok) {
      const map = {
        secret: 'الروابط معطّلة: لم يُضبط المفتاح السري في اللوحة.',
        expired: 'انتهت صلاحية الرابط. افتح رسالة Discord الأحدث أو أعد إرسالها من اللوحة.',
        signature: 'الرابط غير صالح.',
        format: 'الرابط غير صالح.',
        payload: 'الرابط غير صالح.',
      };
      decisionPage(res, 400, 'تعذر فتح الرابط', map[checked.verdict.error] || 'الرابط غير صالح.');
      return;
    }

    const application = store.getApplication(checked.verdict.applicationId);
    if (!application) {
      decisionPage(res, 404, 'الطلب غير موجود', 'ربما حُذف الطلب من قاعدة البيانات.');
      return;
    }
    if (application.status !== 'pending') {
      decisionPage(res, 409, 'تم القرار سابقاً', 'هذا الطلب ' + (application.status === 'accepted' ? 'مقبول' : 'مرفوض') + ' بالفعل.');
      return;
    }

    const status = checked.verdict.decision;
    const heading = status === 'accepted' ? 'تأكيد قبول الطلب' : 'تأكيد رفض الطلب';
    const csrf = issueDecisionCsrf(checked.cfg.decisionSecret, cookieSecureOption);
    const html = '<!DOCTYPE html><html lang="ar" dir="rtl"><head><meta charset="UTF-8">' +
      '<meta name="viewport" content="width=device-width,initial-scale=1">' +
      '<meta name="robots" content="noindex">' +
      '<title>' + heading + '</title>' +
      '<style>body{margin:0;min-height:100vh;display:grid;place-items:center;background:#0f172a;color:#f8fafc;' +
      'font-family:Cairo,Tajawal,sans-serif;padding:24px}main{max-width:560px;text-align:center;border:1px solid rgba(193,18,31,.35);' +
      'border-radius:20px;padding:32px;background:#1e0f26}h1{font-size:1.45rem;margin:0 0 10px;color:#f6677c}' +
      'p{line-height:1.9;color:#d9d3dc}.actions{display:flex;gap:12px;justify-content:center;margin-top:22px;flex-wrap:wrap}' +
      'button{border:0;border-radius:12px;padding:14px 26px;font:inherit;font-weight:800;cursor:pointer}' +
      '.ok{background:#16a34a;color:#fff}.no{background:#c1121f;color:#fff}</style>' +
      '</head><body><main><h1>' + heading + '</h1>' +
      '<p>البريد: ' + escapeHtml(application.email) + '<br>الطلب: ' + escapeHtml(application.id.slice(0, 8)) + '</p>' +
      '<form method="POST" action="' + (basePath || '') + '/decide">' +
      '<input type="hidden" name="t" value="' + escapeHtml(url.searchParams.get('t')) + '">' +
      '<input type="hidden" name="csrf" value="' + escapeHtml(csrf.token) + '">' +
      '<div class="actions"><button class="' + (status === 'accepted' ? 'ok' : 'no') + '" type="submit">تأكيد ' +
      (status === 'accepted' ? 'القبول' : 'الرفض') + '</button></div></form></main></body></html>';
    res.writeHead(200, {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'no-store',
      'Referrer-Policy': 'no-referrer',
      'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'",
      'X-Frame-Options': 'DENY',
      'Set-Cookie': csrf.header,
    });
    res.end(html);
  }

  async function handleDecideAction(req, res) {
    const body = await H.readRawForm(req, 16 * 1024);
    const token = String((body && body.t) || '');
    const checked = await decideByToken(token);
    if (!checked.ok) {
      decisionPage(res, 400, 'تعذر تنفيذ القرار', 'الرابط غير صالح أو منتهي.');
      return;
    }
    if (!verifyDecisionCsrf(req, body && body.csrf, checked.cfg.decisionSecret)) {
      decisionPage(res, 403, 'تعذر تنفيذ القرار', 'انتهت صلاحية التأكيد. أعد فتح رابط Discord.');
      return;
    }
    const application = store.getApplication(checked.verdict.applicationId);
    if (!application) {
      decisionPage(res, 404, 'الطلب غير موجود', 'ربما حُذف الطلب.');
      return;
    }
    const queued = queueDecision(application, checked.verdict.decision, '', checked.cfg);
    if (!queued) {
      const current = store.getApplication(application.id);
      decisionPage(res, 409, 'تم القرار سابقاً', 'هذا الطلب ' + (current && current.status === 'accepted' ? 'مقبول' : 'مرفوض') + ' بالفعل.');
      return;
    }
    decisionPage(
      res,
      200,
      checked.verdict.decision === 'accepted' ? 'تم قبول الطلب' : 'تم رفض الطلب',
      'سُجّل القرار وأُضاف إشعار البريد إلى قائمة الإرسال.'
    );
  }

  /* Decisions are made only through the signed Discord links; the session
     panel is read-only, so no admin decide route exists on purpose. */

  async function handleApplicationDelete(req, res, id) {
    const session = requireSession(req, res);
    if (!session) return;
    H.requireCsrf(req, cookieSecureOption);
    const removed = store.deleteApplication(id);
    if (!removed) {
      H.sendJson(res, 404, { error: 'NOT_FOUND', message: 'الطلب غير موجود.' });
      return;
    }
    H.sendJson(res, 200, { ok: true });
  }

  async function handleAdminApi(req, res, pathname, url) {
    if (req.method === 'GET' && pathname === '/api/admin/session') {
      const session = readSession(req);
      H.sendJson(res, 200, {
        authenticated: Boolean(session),
      });
      return true;
    }

    if (req.method === 'POST' && pathname === LOGIN_PATH) {
      await handleLogin(req, res);
      return true;
    }

    if (req.method === 'POST' && pathname === '/api/admin/logout') {
      H.requireCsrf(req, cookieSecureOption);
      const cookies = H.parseCookies(req.headers.cookie);
      if (cookies[COOKIE_NAME]) store.deleteSession(hashToken(cookies[COOKIE_NAME]));
      clearSessionCookie(req, res);
      H.sendJson(res, 200, { ok: true });
      return true;
    }

    if (req.method === 'GET' && pathname === '/api/admin/content') {
      const session = requireSession(req, res);
      if (!session) return true;
      const row = store.getContentRow();
      if (!row) throw new H.HttpError(500, 'لا يوجد محتوى محفوظ.', 'CONTENT_MISSING');
      H.sendJson(res, 200, {
        content: row.content,
        revision: row.revision,
        updatedAt: row.updatedAt,
      });
      return true;
    }

    if (req.method === 'PUT' && pathname === '/api/admin/content') {
      H.requireCsrf(req, cookieSecureOption);
      await handleContentSave(req, res);
      return true;
    }

    if (req.method === 'POST' && pathname === '/api/admin/password') {
      H.requireCsrf(req, cookieSecureOption);
      await handlePasswordChange(req, res);
      return true;
    }

    if (req.method === 'POST' && pathname === '/api/admin/upload') {
      H.requireCsrf(req, cookieSecureOption);
      await handleUpload(req, res);
      return true;
    }

    if (pathname === '/api/admin/config') {
      if (req.method === 'GET') {
        await handleConfigGet(req, res);
        return true;
      }
      if (req.method === 'PUT') {
        await handleConfigSave(req, res);
        return true;
      }
    }

    if (req.method === 'POST' && pathname === '/api/admin/config/test-webhook') {
      await handleTestWebhook(req, res);
      return true;
    }

    if (req.method === 'GET' && pathname === '/api/admin/applications') {
      await handleApplicationsList(req, res, url);
      return true;
    }

    const deleteMatch = pathname.match(/^\/api\/admin\/applications\/([A-Za-z0-9_-]+)$/);
    if (req.method === 'DELETE' && deleteMatch) {
      await handleApplicationDelete(req, res, deleteMatch[1]);
      return true;
    }

    H.sendError(res, 404, 'مسار الإدارة غير موجود.', 'NOT_FOUND');
    return true;
  }

  async function handle(req, res) {
    H.setCommonHeaders(res);
    if (cookieSecureOption) H.setHsts(res);

    let pathname;
    let parsedUrl;
    try {
      parsedUrl = new URL(req.url || '/', 'http://localhost');
      pathname = decodeURIComponent(parsedUrl.pathname);
    } catch {
      H.sendError(res, 400, 'رابط غير صالح.', 'INVALID_URL');
      return;
    }

    if (basePath && pathname === basePath) {
      res.writeHead(301, { Location: basePath + '/' });
      res.end();
      return;
    }

    const relativePath = stripBase(pathname);
    if (relativePath == null) {
      H.sendError(res, 404, 'الصفحة غير موجودة.', 'NOT_FOUND');
      return;
    }
    pathname = relativePath;

    if (req.method === 'GET' && pathname === '/health') {
      const row = store.getContentRow();
      H.sendJson(res, 200, {
        ok: true,
        hasContent: Boolean(row),
        revision: row ? row.revision : 0,
      });
      return;
    }

    if ((req.method === 'GET' || req.method === 'POST') && pathname === '/decide') {
      if (req.method === 'GET') await handleDecidePage(req, res, parsedUrl);
      else await handleDecideAction(req, res);
      return;
    }

    if (isApi(pathname)) {
      if (req.method === 'POST' && pathname === '/api/activation') {
        await handleApplicationSubmit(req, res);
        return;
      }

      if (req.method === 'GET' && pathname === '/api/site') {
        const row = store.getContentRow();
        if (!row) throw new H.HttpError(500, 'لا يوجد محتوى محفوظ.', 'CONTENT_MISSING');
        sendJsonCached(req, res, 200, {
          content: row.content,
          revision: row.revision,
          updatedAt: row.updatedAt,
        }, 'no-cache');
        return;
      }

      if (pathname.startsWith('/api/admin/')) {
        await handleAdminApi(req, res, pathname, parsedUrl);
        return;
      }

      H.sendError(res, 404, 'مسار API غير موجود.', 'NOT_FOUND');
      return;
    }

    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.setHeader('Allow', 'GET, HEAD');
      H.sendError(res, 405, 'الطريقة غير مدعومة.', 'METHOD_NOT_ALLOWED');
      return;
    }

    if (pathname === '/' || pathname === '/index.html') {
      const row = store.getContentRow();
      await serveHtmlPage(req, res, 'index.html', row ? row.content : null, row ? row.revision : 0);
      return;
    }

    if (pathname === '/admin' || pathname === '/admin/' || pathname === '/admin.html') {
      await serveHtmlPage(req, res, 'admin.html', null, store.getContentRow() ? store.getContentRow().revision : 0);
      return;
    }

    if (pathname.startsWith('/uploads/')) {
      const fileName = pathname.slice('/uploads/'.length);
      const filePath = resolveUploadPath(store.uploadDir, fileName);
      if (!filePath) throw new H.HttpError(404, 'الصورة غير موجودة.', 'NOT_FOUND');
      await H.serveFile(req, res, filePath, {
        contentType: mimeForUpload(fileName),
        cacheControl: 'public, max-age=31536000, immutable',
        headers: {
          'Content-Disposition': 'inline',
          'X-Content-Type-Options': 'nosniff',
        },
      });
      return;
    }

    const staticPath = H.safeResolve(DIST_DIR, pathname);
    if (!staticPath) throw new H.HttpError(404, 'الملف غير موجود.', 'NOT_FOUND');

    let fileInfo;
    try {
      fileInfo = await stat(staticPath);
    } catch {
      throw new H.HttpError(404, 'الملف غير موجود.', 'NOT_FOUND');
    }
    if (!fileInfo.isFile()) throw new H.HttpError(404, 'الملف غير موجود.', 'NOT_FOUND');

    if (staticPath.endsWith('.html')) {
      await serveHtmlPage(req, res, path.basename(staticPath), null);
      return;
    }

    const isFont = /[/\\]fonts[/\\]/.test(staticPath) || staticPath.endsWith('.woff2') || staticPath.endsWith('.woff');
    await H.serveFile(req, res, staticPath, {
      cacheControl: isFont ? 'public, max-age=31536000, immutable' : 'public, max-age=3600',
    });
  }

  const server = http.createServer((req, res) => {
    Promise.resolve()
      .then(() => handle(req, res))
      .catch((error) => {
        if (res.headersSent) {
          res.destroy();
          return;
        }
        if (error instanceof H.HttpError) {
          H.sendError(res, error.statusCode, error.message, error.code);
          return;
        }
        if (error instanceof ValidationError) {
          H.sendJson(res, 400, {
            error: 'VALIDATION_ERROR',
            message: error.message,
            field: error.field,
          });
          return;
        }
        if (error && Number.isInteger(error.statusCode) && error.statusCode >= 400 && error.statusCode < 600) {
          H.sendError(res, error.statusCode, error.message || 'تعذر تنفيذ الطلب.', error.code || 'REQUEST_ERROR');
          return;
        }
        console.error('[realm] request failed:', error && error.message ? error.message : error);
        H.sendError(res, 500, 'حدث خطأ غير متوقع في الخادم.', 'INTERNAL_ERROR');
      });
  });

  const cleanupTimer = setInterval(() => {
    try {
      store.purgeExpiredSessions();
      store.pruneRateLimits();
    } catch {
      /* cleanup is best-effort */
    }
  }, 60 * 60 * 1000);
  cleanupTimer.unref();
  if (options.startOutboxWorker !== false) outboxWorker.start();

  return {
    server,
    store,
    basePath,
    passwordState,
    outboxWorker,
    async listen(port = 0, host = '127.0.0.1') {
      assertSecureRuntimeConfig({
        host,
        cookieSecure: cookieSecureOption,
        publicUrl: publicUrlOption,
        trustProxy,
        trustedProxyCidrs,
      });
      await new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(port, host, () => {
          server.off('error', reject);
          resolve();
        });
      });
      return server.address();
    },
    async close() {
      clearInterval(cleanupTimer);
      await outboxWorker.stop();
      await new Promise((resolve) => {
        if (!server.listening) {
          resolve();
          return;
        }
        server.close(() => resolve());
        if (typeof server.closeAllConnections === 'function') server.closeAllConnections();
      });
      store.close();
    },
  };
}
