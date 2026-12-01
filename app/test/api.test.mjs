import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { createApp } from '../server/app.mjs';
import { signDecision } from '../server/decisions.mjs';

let app;
let dataDir;
let base;
let cookie;
let revision;

const PNG = Buffer.from(
  '89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000a49444154789c63000100000500010d0a2db4',
  'hex'
);

async function start() {
  app = await createApp({
    dataDir,
    basePath: '',
    cookieSecure: false,
    trustProxy: false,
    host: '127.0.0.1',
    adminPassword: 'realm123456',
  });
  const address = await app.listen(0, '127.0.0.1');
  base = 'http://127.0.0.1:' + address.port;
}

async function login(password = 'realm123456') {
  const response = await fetch(base + '/api/admin/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-CSRF': '1' },
    body: JSON.stringify({ password }),
  });
  const setCookie = response.headers.get('set-cookie') || '';
  return { response, cookie: setCookie.split(';')[0] };
}

function adminHeaders(extra) {
  return { cookie, 'X-CSRF': '1', ...(extra || {}) };
}

before(async () => {
  dataDir = await mkdtemp(path.join(tmpdir(), 'realm-test-'));
  await start();
});

after(async () => {
  await app.close();
  await rm(dataDir, { recursive: true, force: true });
});

test('seeds real site content and serves the public API', async () => {
  const response = await fetch(base + '/api/site');
  assert.equal(response.status, 200);
  const data = await response.json();
  assert.equal(data.content.general.siteName, 'The Realm Cfw');
  assert.equal(data.content.rulesGroups.length, 1);
  assert.equal(data.content.rulesGroups[0].categories.length, 13);
  assert.equal(
    data.content.rulesGroups[0].categories.reduce((total, category) => total + category.laws.length, 0),
    42
  );
  assert.equal(data.content.sections.items.length, 7);
  assert.ok(Array.isArray(data.content.store));
  assert.ok(Array.isArray(data.content.servers));
  assert.equal(data.content.founders.length, 3);
});

test('serves the public page with injected data and hash-based CSP', async () => {
  const response = await fetch(base + '/');
  assert.equal(response.status, 200);
  const html = await response.text();
  assert.match(html, /<template id="site-data">/);
  assert.doesNotMatch(html, /<script id="site-data"/);
  assert.match(html, /The Realm Cfw/);
  const csp = response.headers.get('content-security-policy') || '';
  assert.match(csp, /sha256-/);
  assert.doesNotMatch(csp, /nonce-/);
  assert.match(csp, /font-src 'self'/);
  assert.doesNotMatch(csp, /fonts.googleapis.com/);
});

test('serves compressed pages and supports ETag revalidation', async () => {
  const response = await fetch(base + '/', { headers: { 'Accept-Encoding': 'gzip' } });
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('content-encoding'), 'gzip');
  assert.equal(response.headers.get('cache-control'), 'no-cache');
  const etag = response.headers.get('etag');
  assert.ok(etag);

  const revalidated = await fetch(base + '/', { headers: { 'If-None-Match': etag } });
  assert.equal(revalidated.status, 304);

  const api = await fetch(base + '/api/site', { headers: { 'Accept-Encoding': 'br' } });
  assert.equal(api.status, 200);
  assert.equal(api.headers.get('content-encoding'), 'br');
  assert.ok(api.headers.get('etag'));
});

test('serves the admin page', async () => {
  const response = await fetch(base + '/admin');
  assert.equal(response.status, 200);
  const html = await response.text();
  assert.match(html, /لوحة التحكم/);
  assert.match(html, /fonts\/cairo-variable-arabic.woff2/);
});

test('serves self-hosted fonts with immutable caching', async () => {
  const response = await fetch(base + '/fonts/cairo-variable-arabic.woff2');
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('content-type'), 'font/woff2');
  assert.match(response.headers.get('cache-control') || '', /immutable/);
});

test('blocks admin content without a session', async () => {
  const response = await fetch(base + '/api/admin/content');
  assert.equal(response.status, 401);
});

test('rejects a wrong password and reports the anonymous session', async () => {
  const session = await fetch(base + '/api/admin/session');
  assert.equal((await session.json()).authenticated, false);

  const wrong = await fetch(base + '/api/admin/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-CSRF': '1' },
    body: JSON.stringify({ password: 'definitely-wrong' }),
  });
  assert.equal(wrong.status, 401);
});

test('rejects a POST without the CSRF header', async () => {
  const response = await fetch(base + '/api/admin/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ password: 'realm123456' }),
  });
  assert.equal(response.status, 403);
});

test('logs in with the configured password', async () => {
  const result = await login();
  assert.equal(result.response.status, 200);
  assert.match(result.cookie, /^realm_admin=/);
  cookie = result.cookie;

  const session = await fetch(base + '/api/admin/session', { headers: { cookie } });
  const data = await session.json();
  assert.equal(data.authenticated, true);
});

test('reads and saves content with optimistic revision control', async () => {
  const read = await fetch(base + '/api/admin/content', { headers: { cookie } });
  assert.equal(read.status, 200);
  const payload = await read.json();
  revision = payload.revision;

  const content = payload.content;
  content.general.siteName = 'The Realm Cfw Updated';
  content.store.push({
    id: 'test-product',
    name: 'منتج اختبار',
    description: 'وصف',
    price: '20 ريال',
    purchaseUrl: 'https://example.com/buy',
    imageUrl: '',
  });

  const saveResponse = await fetch(base + '/api/admin/content', {
    method: 'PUT',
    headers: adminHeaders({ 'Content-Type': 'application/json' }),
    body: JSON.stringify({ baseRevision: revision, content }),
  });
  assert.equal(saveResponse.status, 200);
  const saved = await saveResponse.json();
  assert.equal(saved.revision, revision + 1);
  revision = saved.revision;

  const stale = await fetch(base + '/api/admin/content', {
    method: 'PUT',
    headers: adminHeaders({ 'Content-Type': 'application/json' }),
    body: JSON.stringify({ baseRevision: revision - 1, content }),
  });
  assert.equal(stale.status, 409);
});

test('rejects invalid content with a field error', async () => {
  const read = await fetch(base + '/api/admin/content', { headers: { cookie } });
  const payload = await read.json();
  const content = payload.content;
  content.general.siteName = '';
  const response = await fetch(base + '/api/admin/content', {
    method: 'PUT',
    headers: adminHeaders({ 'Content-Type': 'application/json' }),
    body: JSON.stringify({ baseRevision: payload.revision, content }),
  });
  assert.equal(response.status, 400);
  const data = await response.json();
  assert.equal(data.error, 'VALIDATION_ERROR');
  assert.equal(data.field, 'general.siteName');
});


async function readAdminContent() {
  const response = await fetch(base + '/api/admin/content', { headers: { cookie } });
  assert.equal(response.status, 200);
  return response.json();
}

async function saveAdminContent(payload, content) {
  const response = await fetch(base + '/api/admin/content', {
    method: 'PUT',
    headers: adminHeaders({ 'Content-Type': 'application/json' }),
    body: JSON.stringify({ baseRevision: payload.revision, content }),
  });
  return response;
}

test('migrates legacy rules into a single rules group', async () => {
  const payload = await readAdminContent();
  const content = payload.content;
  content.rules = content.rulesGroups[0].categories;
  delete content.rulesGroups;

  const response = await saveAdminContent(payload, content);
  assert.equal(response.status, 200);
  revision = (await response.json()).revision;

  const fresh = await readAdminContent();
  assert.equal(fresh.content.rules, undefined);
  assert.equal(fresh.content.rulesGroups.length, 1);
  assert.equal(fresh.content.rulesGroups[0].categories.length, 13);
});

test('accepts multiple rules groups and keeps their order', async () => {
  const payload = await readAdminContent();
  const content = payload.content;
  content.rulesGroups.push({
    id: 'group-roleplay',
    title: 'قوانين الرول بلي',
    description: 'قواعد تمثيل الأدوار',
    categories: [
      { id: 'rp-general', title: 'عام', laws: [{ id: 'rp-law-1', text: 'احترم الجميع.' }] },
    ],
  });

  const response = await saveAdminContent(payload, content);
  assert.equal(response.status, 200);
  revision = (await response.json()).revision;

  const fresh = await readAdminContent();
  assert.equal(fresh.content.rulesGroups.length, 2);
  assert.equal(fresh.content.rulesGroups[1].title, 'قوانين الرول بلي');
  assert.equal(fresh.content.rulesGroups[1].categories[0].laws.length, 1);
});

test('rejects a rules group without a title', async () => {
  const payload = await readAdminContent();
  const content = payload.content;
  content.rulesGroups[1].title = '   ';

  const response = await saveAdminContent(payload, content);
  assert.equal(response.status, 400);
  const data = await response.json();
  assert.equal(data.field, 'rulesGroups[1].title');
});

test('creates a custom section, hides a built-in one and keeps home visible', async () => {
  const payload = await readAdminContent();
  const content = payload.content;

  content.sections.items.push({
    id: 'custom-about',
    kind: 'custom',
    label: 'عننا',
    visible: true,
    title: 'من نحن',
    description: 'تعريف بالسيرفر',
    blocks: [
      { id: 'block-text', type: 'text', text: 'نص تعريفي' },
      { id: 'block-list', type: 'list', items: ['أولاً', 'ثانياً'] },
      {
        id: 'block-cards',
        type: 'cards',
        cards: [
          { id: 'card-1', title: 'بطاقة', text: 'وصف', imageUrl: 'https://example.com/a.png' },
        ],
      },
    ],
  });

  const store = content.sections.items.find((item) => item.id === 'store');
  store.visible = false;
  store.label = 'المتجر الرسمي';

  const home = content.sections.items.find((item) => item.id === 'home');
  home.visible = false;

  const response = await saveAdminContent(payload, content);
  assert.equal(response.status, 200);
  revision = (await response.json()).revision;

  const fresh = await readAdminContent();
  const items = fresh.content.sections.items;
  assert.equal(items.length, 8);

  const custom = items.find((item) => item.id === 'custom-about');
  assert.equal(custom.kind, 'custom');
  assert.equal(custom.blocks.length, 3);
  assert.equal(custom.blocks[1].items.length, 2);

  const hiddenStore = items.find((item) => item.id === 'store');
  assert.equal(hiddenStore.visible, false);
  assert.equal(hiddenStore.label, 'المتجر الرسمي');

  assert.equal(items.find((item) => item.id === 'home').visible, true);
});

test('rejects unknown block types and duplicate custom section ids', async () => {
  const payload = await readAdminContent();
  const content = payload.content;
  const custom = content.sections.items.find((item) => item.id === 'custom-about');
  custom.blocks.push({ id: 'bad-block', type: 'video', text: 'x' });

  const invalid = await saveAdminContent(payload, content);
  assert.equal(invalid.status, 400);
  assert.match((await invalid.json()).field, /blocks\[3\]\.type$/);

  custom.blocks.pop();
  content.sections.items.push({ ...custom, id: 'custom-about' });
  const duplicate = await saveAdminContent(payload, content);
  assert.equal(duplicate.status, 200);
  revision = (await duplicate.json()).revision;

  const fresh = await readAdminContent();
  assert.equal(fresh.content.sections.items.filter((item) => item.id === 'custom-about').length, 1);
});

test('limits custom sections to ten', async () => {
  const payload = await readAdminContent();
  const content = payload.content;
  for (let index = 0; index < 10; index += 1) {
    content.sections.items.push({
      id: 'extra-' + index,
      kind: 'custom',
      label: 'إضافي ' + index,
      visible: true,
      title: 'إضافي ' + index,
      description: '',
      blocks: [{ id: 'extra-block-' + index, type: 'text', text: 'نص' }],
    });
  }

  const response = await saveAdminContent(payload, content);
  assert.equal(response.status, 400);
  const data = await response.json();
  assert.equal(data.field, 'sections.items');
});

test('accepts per-page banners and per-element typography', async () => {
  const payload = await readAdminContent();
  const content = payload.content;

  const rules = content.sections.items.find((item) => item.id === 'rules');
  rules.banner = {
    imageUrl: '/uploads/banner.png',
    height: 'tall',
    overlay: 70,
    position: 'top',
    showTitle: true,
  };
  rules.typography = {
    title: { family: 'Tajawal', size: 44, weight: 800 },
    description: { size: 20 },
    nav: { weight: 700 },
  };

  const home = content.sections.items.find((item) => item.id === 'home');
  home.typography = { title: { family: 'Changa', size: 60 }, button: { weight: 900 } };

  const category = content.rulesGroups[0].categories[0];
  category.typography = { family: 'Almarai', size: 19, weight: 700 };
  category.laws[0].typography = { size: 18 };

  content.customization.typography.globals.law = { family: 'Noto Kufi Arabic', size: 17, weight: 400 };
  content.customization.typography.globals.sectionTitle = { size: 40, weight: 900 };

  const response = await saveAdminContent(payload, content);
  assert.equal(response.status, 200);
  revision = (await response.json()).revision;

  const fresh = await readAdminContent();
  const savedRules = fresh.content.sections.items.find((item) => item.id === 'rules');
  assert.equal(savedRules.banner.height, 'tall');
  assert.equal(savedRules.banner.overlay, 70);
  assert.equal(savedRules.typography.title.family, 'Tajawal');
  assert.equal(savedRules.typography.title.size, 44);
  assert.equal(fresh.content.rulesGroups[0].categories[0].typography.family, 'Almarai');
  assert.equal(fresh.content.customization.typography.globals.law.size, 17);

  const homeSaved = fresh.content.sections.items.find((item) => item.id === 'home');
  assert.equal(homeSaved.banner.imageUrl, fresh.content.general.bannerUrl);

  const untouched = fresh.content.sections.items.filter((item) => !['home', 'rules'].includes(item.id));
  assert.ok(untouched.every((item) => item.typography === undefined || Object.keys(item.typography).length > 0));
  assert.ok(untouched.every((item) => !Object.prototype.hasOwnProperty.call(item, 'typography') || item.typography !== null));
});

test('rejects unsupported fonts, sizes and banner heights', async () => {
  const payload = await readAdminContent();
  const content = payload.content;
  const rules = content.sections.items.find((item) => item.id === 'rules');
  rules.typography.title.family = 'Comic Sans MS';
  let response = await saveAdminContent(payload, content);
  assert.equal(response.status, 400);
  assert.match((await response.json()).field, /typography\.title\.family$/);

  rules.typography.title.family = 'Cairo';
  rules.typography.title.size = 120;
  response = await saveAdminContent(payload, content);
  assert.equal(response.status, 400);
  assert.match((await response.json()).field, /typography\.title\.size$/);

  rules.typography.title.size = 40;
  rules.banner.height = 'huge';
  response = await saveAdminContent(payload, content);
  assert.equal(response.status, 400);
  assert.match((await response.json()).field, /banner\.height$/);
});


test('exposes the activation form and accepts a valid application', async () => {
  const site = await (await fetch(base + '/api/site')).json();
  const form = site.content.activation.form;
  assert.ok(Array.isArray(form.parts) && form.parts.length >= 1);
  assert.ok(form.parts.some((part) => part.questions.some((question) => question.type === 'email')));

  const answers = form.parts
    .flatMap((part) => part.questions)
    .map((question) => ({ id: question.id, value: question.type === 'email' ? 'player@example.com' : 'جواب تجريبي' }));
  const response = await fetch(base + '/api/activation', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-CSRF': '1' },
    body: JSON.stringify({ answers }),
  });
  assert.equal(response.status, 201);
  const created = await response.json();
  assert.ok(created.id);

  const list = await fetch(base + '/api/admin/applications', { headers: { cookie } });
  assert.equal(list.status, 200);
  const data = await list.json();
  assert.equal(data.counts.pending, 1);
  const stored = data.items.find((item) => item.id === created.id);
  assert.ok(stored);
  assert.equal(stored.email, 'player@example.com');
  assert.equal(stored.status, 'pending');
  assert.equal(stored.webhookStatus, 'skipped');
});

test('rejects activation submissions with missing or invalid email answers', async () => {
  const site = await (await fetch(base + '/api/site')).json();
  const form = site.content.activation.form;
  const questions = form.parts.flatMap((part) => part.questions);

  const empty = questions.map((question) => ({ id: question.id, value: '' }));
  let response = await fetch(base + '/api/activation', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-CSRF': '1' },
    body: JSON.stringify({ answers: empty }),
  });
  assert.equal(response.status, 400);
  const missing = await response.json();
  assert.equal(missing.error, 'MISSING_ANSWERS');
  assert.ok(Array.isArray(missing.fields) && missing.fields.length > 0);

  const badEmail = questions.map((question) => ({
    id: question.id,
    value: question.type === 'email' ? 'not-an-email' : 'x',
  }));
  response = await fetch(base + '/api/activation', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-CSRF': '1' },
    body: JSON.stringify({ answers: badEmail }),
  });
  assert.equal(response.status, 400);
  assert.equal((await response.json()).error, 'INVALID_EMAIL');
});

test('saves integration settings and decides an application through a signed link', async () => {
  const secret = 'test-decision-secret-0123456789abcdef';
  const config = await fetch(base + '/api/admin/config', { headers: { cookie } });
  assert.equal(config.status, 200);
  const before = await config.json();
  assert.equal(before.hasWebhook, false);

  const save = await fetch(base + '/api/admin/config', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json', 'X-CSRF': '1', cookie },
    body: JSON.stringify({
      webhookUrl: 'https://example.com/hook',
      mailProvider: 'resend',
      mailFrom: 'no-reply@example.com',
      mailApiKey: 're_test_key',
      publicUrl: 'https://example.com',
      decisionSecret: secret,
    }),
  });
  assert.equal(save.status, 200);
  const saved = await save.json();
  assert.equal(saved.hasWebhook, true);
  assert.equal(saved.hasDecisionSecret, true);
  assert.equal(saved.mailProvider, 'resend');
  assert.equal(saved.hasMailKey, true);
  assert.ok(!saved.mailKeyMask.includes('test_key') || saved.mailKeyMask.includes('••••'));

  const rejectedConfig = await fetch(base + '/api/admin/config', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json', 'X-CSRF': '1', cookie },
    body: JSON.stringify({ webhookUrl: 'http://insecure.example' }),
  });
  assert.equal(rejectedConfig.status, 400);

  const list = await (await fetch(base + '/api/admin/applications', { headers: { cookie } })).json();
  const pending = list.items.find((item) => item.status === 'pending');
  assert.ok(pending);

  const acceptToken = signDecision(secret, { applicationId: pending.id, decision: 'accepted' });
  const page = await fetch(base + '/decide?t=' + encodeURIComponent(acceptToken));
  assert.equal(page.status, 200);
  const html = await page.text();
  assert.match(html, /تأكيد قبول الطلب/);
  const csrf = (html.match(/name="csrf" value="([^"]+)"/) || [])[1];
  assert.ok(csrf);
  const pageCookie = (page.headers.get('set-cookie') || '').split(';')[0];
  assert.ok(pageCookie);

  const forged = await fetch(base + '/decide?t=' + encodeURIComponent(acceptToken.slice(0, -3) + 'AAA'));
  assert.equal(forged.status, 400);

  const decision = await fetch(base + '/decide', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', cookie: pageCookie },
    body: new URLSearchParams({ t: acceptToken, csrf }).toString(),
  });
  assert.equal(decision.status, 200);
  assert.match(await decision.text(), /تم قبول الطلب/);

  const after = await (await fetch(base + '/api/admin/applications', { headers: { cookie } })).json();
  const decided = after.items.find((item) => item.id === pending.id);
  assert.equal(decided.status, 'accepted');
  assert.ok(['failed', 'not_configured', 'queued'].includes(decided.mailStatus));

  const again = await fetch(base + '/decide?t=' + encodeURIComponent(acceptToken));
  assert.equal(again.status, 409);
});

test('saves an edited activation form and rejects one without an email question', async () => {
  const payload = await readAdminContent();
  const content = payload.content;
  const form = content.activation.form;
  form.parts[0].questions.push({ id: 'q-extra', label: 'سؤال إضافي؟', type: 'text', required: false });
  const response = await saveAdminContent(payload, content);
  assert.equal(response.status, 200);
  revision = (await response.json()).revision;

  const fresh = await readAdminContent();
  const saved = fresh.content.activation.form.parts[0].questions.find((q) => q.id === 'q-extra');
  assert.ok(saved);
  assert.equal(saved.required, false);

  const broken = fresh.content;
  broken.activation.form.parts.forEach((part) => {
    part.questions = part.questions.filter((question) => question.type !== 'email');
  });
  const bad = await saveAdminContent(fresh, broken);
  assert.equal(bad.status, 400);
  assert.match((await bad.json()).message, /بريد/);
});


test('mirrors saved content into the public page', async () => {
  const api = await fetch(base + '/api/site');
  const data = await api.json();
  assert.equal(data.content.general.siteName, 'The Realm Cfw Updated');

  const page = await fetch(base + '/');
  const html = await page.text();
  assert.match(html, /The Realm Cfw Updated/);
});

test('uploads a valid PNG and serves it back', async () => {
  const response = await fetch(base + '/api/admin/upload', {
    method: 'POST',
    headers: adminHeaders({ 'Content-Type': 'image/png' }),
    body: PNG,
  });
  assert.equal(response.status, 201);
  const data = await response.json();
  assert.match(data.url, /^\/uploads\/[0-9a-f-]{36}\.png$/);

  const image = await fetch(base + data.url);
  assert.equal(image.status, 200);
  assert.equal(image.headers.get('content-type'), 'image/png');
  assert.equal(image.headers.get('x-content-type-options'), 'nosniff');
});

test('rejects uploads that are not real images', async () => {
  const response = await fetch(base + '/api/admin/upload', {
    method: 'POST',
    headers: adminHeaders({ 'Content-Type': 'image/png' }),
    body: Buffer.from('this is not an image'),
  });
  assert.equal(response.status, 415);
});

test('rejects oversized uploads', async () => {
  const response = await fetch(base + '/api/admin/upload', {
    method: 'POST',
    headers: adminHeaders({ 'Content-Type': 'image/png' }),
    body: Buffer.alloc(5 * 1024 * 1024 + 1),
  });
  assert.equal(response.status, 413);
});

test('rejects uploads without a session', async () => {
  const response = await fetch(base + '/api/admin/upload', {
    method: 'POST',
    headers: { 'X-CSRF': '1', 'Content-Type': 'image/png' },
    body: PNG,
  });
  assert.equal(response.status, 401);
});

test('blocks path traversal attempts', async () => {
  const attempts = ['/../server/app.mjs', '/%2e%2e/package.json', '/uploads/..%2f..%2fpackage.json'];
  for (const attempt of attempts) {
    const response = await fetch(base + attempt);
    assert.ok([400, 404].includes(response.status), attempt + ' -> ' + response.status);
  }
});

test('changes the password, ends other sessions and rejects the old password', async () => {
  const response = await fetch(base + '/api/admin/password', {
    method: 'POST',
    headers: adminHeaders({ 'Content-Type': 'application/json' }),
    body: JSON.stringify({ currentPassword: 'realm123456', newPassword: 'realm98765432' }),
  });
  assert.equal(response.status, 200);

  const freshCookie = (response.headers.get('set-cookie') || '').split(';')[0];
  assert.match(freshCookie, /^realm_admin=/);
  cookie = freshCookie;

  const oldLogin = await login('realm123456');
  assert.equal(oldLogin.response.status, 401);

  const newLogin = await login('realm98765432');
  assert.equal(newLogin.response.status, 200);
  cookie = newLogin.cookie;
});

test('keeps content across a server restart', async () => {
  await app.close();
  await start();

  const response = await fetch(base + '/api/site');
  const data = await response.json();
  assert.equal(data.content.general.siteName, 'The Realm Cfw Updated');
  assert.equal(data.content.store.length, 1);

  const result = await login('realm98765432');
  assert.equal(result.response.status, 200);
  cookie = result.cookie;
});

test('rejects a weak replacement password', async () => {
  const response = await fetch(base + '/api/admin/password', {
    method: 'POST',
    headers: adminHeaders({ 'Content-Type': 'application/json' }),
    body: JSON.stringify({ currentPassword: 'realm98765432', newPassword: 'short' }),
  });
  assert.equal(response.status, 400);
  const data = await response.json();
  assert.equal(data.error, 'WEAK_PASSWORD');
});

test('logs out and clears the session cookie', async () => {
  const response = await fetch(base + '/api/admin/logout', {
    method: 'POST',
    headers: adminHeaders({ 'Content-Type': 'application/json' }),
    body: '{}',
  });
  assert.equal(response.status, 200);

  const session = await fetch(base + '/api/admin/session', { headers: { cookie } });
  assert.equal((await session.json()).authenticated, false);
});

test('rate limits repeated failed logins', async () => {
  const statuses = [];
  for (let attempt = 0; attempt < 8; attempt += 1) {
    const response = await fetch(base + '/api/admin/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-CSRF': '1' },
      body: JSON.stringify({ password: 'nope-' + attempt }),
    });
    statuses.push(response.status);
  }
  assert.ok(statuses.includes(429), 'expected a 429, got ' + statuses.join(','));
});
