import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { hasPrivateMetadata, stripPrivateMetadata } from '../server/uploads.mjs';

import { createApp } from '../server/app.mjs';
import { openDatabase } from '../server/db.mjs';
import { hashPassword } from '../server/auth.mjs';
import { createTrustedProxyResolver, getClientIp } from '../server/http.mjs';
import { createOutboxWorker } from '../server/outbox.mjs';
import { signDecision } from '../server/decisions.mjs';

const ADMIN_PASSWORD = 'security-test-password-0123456789';
const DECISION_SECRET = 'decision-test-secret-0123456789abcdef';
const HISTORICAL_DEFAULT = ['realm', '123'].join('');

async function temporaryDirectory(prefix) {
  return mkdtemp(path.join(tmpdir(), prefix));
}

async function startApp(options = {}) {
  const dataDir = options.dataDir || await temporaryDirectory('realm-security-');
  const app = await createApp({
    dataDir,
    basePath: '',
    cookieSecure: false,
    trustedProxyCidrs: [],
    adminPassword: ADMIN_PASSWORD,
    startOutboxWorker: false,
    ...options,
  });
  const address = await app.listen(0, '127.0.0.1');
  return {
    app,
    dataDir,
    base: 'http://127.0.0.1:' + address.port,
    async close() {
      await app.close();
      await rm(dataDir, { recursive: true, force: true });
    },
  };
}

async function login(base, password = ADMIN_PASSWORD) {
  return fetch(base + '/api/admin/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-CSRF': '1' },
    body: JSON.stringify({ password }),
  });
}

function adminCookie(response) {
  return (response.headers.get('set-cookie') || '').split(';')[0];
}

async function activationAnswers(base) {
  const site = await (await fetch(base + '/api/site')).json();
  return site.content.activation.form.parts
    .flatMap((part) => part.questions)
    .map((question) => ({
      id: question.id,
      value: question.type === 'email' ? 'race@example.com' : 'Ø¬ÙˆØ§Ø¨',
    }));
}

test('fails closed for a new database without ADMIN_PASSWORD', async () => {
  const dataDir = await temporaryDirectory('realm-no-password-');
  await assert.rejects(
    createApp({ dataDir, host: '127.0.0.1', startOutboxWorker: false }),
    /ADMIN_PASSWORD is required/
  );
  await rm(dataDir, { recursive: true, force: true });
});

test('rejects insecure network startup configuration', async () => {
  const dataDir = await temporaryDirectory('realm-network-config-');
  await assert.rejects(
    createApp({ dataDir, host: '0.0.0.0', adminPassword: ADMIN_PASSWORD, startOutboxWorker: false }),
    /COOKIE_SECURE=1 is required/
  );
  await assert.rejects(
    createApp({ dataDir, host: '127.0.0.1', adminPassword: ADMIN_PASSWORD, trustProxy: true, startOutboxWorker: false }),
    /TRUSTED_PROXY_CIDRS/
  );
  await assert.rejects(
    createApp({ dataDir, host: '127.0.0.1', adminPassword: ADMIN_PASSWORD, publicUrl: 'http://realm.example', startOutboxWorker: false }),
    /PUBLIC_URL must use HTTPS/
  );
  await rm(dataDir, { recursive: true, force: true });
});

test('migrates a legacy default-password database before accepting traffic', async () => {
  const dataDir = await temporaryDirectory('realm-legacy-password-');
  const store = await openDatabase({ dataDir });
  store.setSetting('password_hash', await hashPassword(HISTORICAL_DEFAULT));
  store.setSetting('password_is_default', '1');
  store.close();

  await assert.rejects(
    createApp({ dataDir, host: '127.0.0.1', startOutboxWorker: false }),
    /legacy default password/
  );

  const running = await startApp({ dataDir });
  try {
    assert.equal((await login(running.base, HISTORICAL_DEFAULT)).status, 401);
    assert.equal((await login(running.base, ADMIN_PASSWORD)).status, 200);
  } finally {
    await running.close();
  }
});

test('trusts forwarded IPs only from an allowlisted proxy and walks the chain from the right', () => {
  const trusted = createTrustedProxyResolver(['10.0.0.0/8']);
  const untrustedPeer = { socket: { remoteAddress: '203.0.113.10' }, headers: { 'x-forwarded-for': '198.51.100.1' } };
  const trustedPeer = {
    socket: { remoteAddress: '10.0.0.5' },
    headers: { 'x-forwarded-for': '1.2.3.4, 198.51.100.77, 10.0.0.8' },
  };
  assert.equal(getClientIp(untrustedPeer, trusted), '203.0.113.10');
  assert.equal(getClientIp(trustedPeer, trusted), '198.51.100.77');
});

test('uses configured PUBLIC_URL and ignores X-Forwarded-Host in decision links', async () => {
  const running = await startApp({
    webhookUrl: 'https://example.com/hook',
    publicUrl: 'https://realm.example',
    decisionSecret: DECISION_SECRET,
  });
  try {
    const answers = await activationAnswers(running.base);
    const response = await fetch(running.base + '/api/activation', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-CSRF': '1',
        'X-Forwarded-Host': 'attacker.example',
        Host: 'attacker.example',
      },
      body: JSON.stringify({ answers }),
    });
    assert.equal(response.status, 201);
    const jobs = running.app.store.listOutboxJobs();
    assert.equal(jobs.length, 1);
    const button = jobs[0].payload.payload.components[0].components[0];
    const parsed = new URL(button.url);
    assert.equal(parsed.origin, 'https://realm.example');
    assert.doesNotMatch(button.url, /attacker\.example/);
  } finally {
    await running.close();
  }
});

test('marks admin pages and HTTPS responses no-store with HSTS', async () => {
  const running = await startApp({
    cookieSecure: true,
    publicUrl: 'https://realm.example',
  });
  try {
    const response = await fetch(running.base + '/admin');
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('cache-control'), 'no-store');
    assert.match(response.headers.get('strict-transport-security') || '', /max-age=31536000/);
    const insecureOrigin = running.base + '/api/admin/login';
    const rejected = await fetch(insecureOrigin, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-CSRF': '1',
        Origin: 'http://127.0.0.1',
      },
      body: JSON.stringify({ password: ADMIN_PASSWORD }),
    });
    assert.equal(rejected.status, 403);
  } finally {
    await running.close();
  }
});

test('enforces login and activation limits atomically under concurrency', async () => {
  const running = await startApp();
  try {
    const loginResponses = await Promise.all(
      Array.from({ length: 10 }, (_, index) => login(running.base, 'wrong-password-' + index))
    );
    const loginStatuses = loginResponses.map((response) => response.status);
    assert.equal(loginStatuses.filter((status) => status === 401).length, 5);
    assert.equal(loginStatuses.filter((status) => status === 429).length, 5);

    const answers = await activationAnswers(running.base);
    const activationResponses = await Promise.all(
      Array.from({ length: 20 }, () => fetch(running.base + '/api/activation', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-CSRF': '1' },
        body: JSON.stringify({ answers }),
      }))
    );
    const activationStatuses = activationResponses.map((response) => response.status);
    assert.equal(activationStatuses.filter((status) => status === 201).length, 3);
    assert.equal(activationStatuses.filter((status) => status === 429).length, 17);
  } finally {
    await running.close();
  }
});

test('allows exactly one concurrent confirmation to decide an application', async () => {
  const running = await startApp({ publicUrl: 'https://realm.example', decisionSecret: DECISION_SECRET });
  try {
    const answers = await activationAnswers(running.base);
    const submitted = await fetch(running.base + '/api/activation', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-CSRF': '1' },
      body: JSON.stringify({ answers }),
    });
    const applicationId = (await submitted.json()).id;

    const acceptToken = signDecision(DECISION_SECRET, { applicationId, decision: 'accepted' });
    const rejectToken = signDecision(DECISION_SECRET, { applicationId, decision: 'rejected' });
    const acceptPage = await fetch(running.base + '/decide?t=' + encodeURIComponent(acceptToken));
    const rejectPage = await fetch(running.base + '/decide?t=' + encodeURIComponent(rejectToken));
    const acceptHtml = await acceptPage.text();
    const rejectHtml = await rejectPage.text();
    const acceptCsrf = (acceptHtml.match(/name="csrf" value="([^"]+)"/) || [])[1];
    const rejectCsrf = (rejectHtml.match(/name="csrf" value="([^"]+)"/) || [])[1];

    const confirm = (token, csrf, page) => fetch(running.base + '/decide', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        cookie: adminCookie(page),
      },
      body: new URLSearchParams({ t: token, csrf }).toString(),
    });
    const results = await Promise.all([
      confirm(acceptToken, acceptCsrf, acceptPage),
      confirm(rejectToken, rejectCsrf, rejectPage),
    ]);
    assert.deepEqual(results.map((response) => response.status).sort(), [200, 409]);
    const stored = running.app.store.getApplication(applicationId);
    assert.ok(['accepted', 'rejected'].includes(stored.status));
    assert.equal(running.app.store.listOutboxJobs().filter((job) => job.kind === 'mail:decision').length, 1);
  } finally {
    await running.close();
  }
});

test('strips GPS, serial and XMP metadata from uploads without a native dependency', async () => {
  const running = await startApp();
  try {
    const auth = await login(running.base);
    assert.equal(auth.status, 200);
    const cookie = adminCookie(auth);

    // A minimal JPEG whose APP1 segment contains EXIF-looking payload data.
    const jpeg = Buffer.from([
      0xff, 0xd8,
      0xff, 0xe1, 0x00, 0x20,
      0x45, 0x78, 0x69, 0x66, 0x00, 0x00,
      0x49, 0x49, 0x2a, 0x00, 0x08, 0x00, 0x00, 0x00,
      0x47, 0x50, 0x53, 0x4c, 0x41, 0x54, 0x49, 0x54, 0x55, 0x44, 0x45,
      0xff, 0xdb, 0x00, 0x43, 0x00,
      0xff, 0xc0, 0x00, 0x11, 0x08, 0x00, 0x01, 0x00, 0x01, 0x03, 0x01, 0x11, 0x00, 0x02, 0x11, 0x01, 0x03, 0x11, 0x01,
      0xff, 0xda, 0x00, 0x0c, 0x03, 0x01, 0x00, 0x02, 0x11, 0x03, 0x11, 0x00, 0x3f, 0x00,
      0x00, 0xff, 0xd9,
    ]);

    const upload = await fetch(running.base + '/api/admin/upload', {
      method: 'POST',
      headers: { cookie, 'X-CSRF': '1', 'Content-Type': 'image/jpeg' },
      body: jpeg,
    });
    assert.equal(upload.status, 201);
    const saved = await upload.json();
    const stored = await readFile(path.join(running.dataDir, 'uploads', saved.fileName));
    assert.equal(hasPrivateMetadata(stored, 'jpg'), false);
    assert.ok(stored.length < jpeg.length);
  } finally {
    await running.close();
  }
});
test('times out a stalled outbox handler without blocking the worker loop', async () => {
  const outcomes = [];
  const store = {
    claimOutboxJob() {
      return {
        id: 1,
        applicationId: 'app-1',
        kind: 'test',
        payload: {},
        attempts: 1,
        maxAttempts: 3,
        nextAttemptAt: 0,
      };
    },
    finishOutboxJob(id, state) {
      outcomes.push({ id, ...state });
    },
  };
  const worker = createOutboxWorker(store, {
    runJob: () => new Promise(() => {}),
    timeoutMs: 40,
  });
  const started = Date.now();
  const result = await worker.runOnce();
  assert.ok(Date.now() - started < 500);
  assert.match(result.result.error, /timed out/);
  assert.equal(outcomes[0].status, 'pending');
});


test('keeps the WebP RIFF header valid while stripping metadata', () => {
  const chunk = (type, payload) => {
    const padding = payload.length % 2 ? Buffer.from([0]) : Buffer.alloc(0);
    return Buffer.concat([Buffer.from(type, 'ascii'), Buffer.from([payload.length, 0, 0, 0]), payload, padding]);
  };
  const vp8x = chunk('VP8X', Buffer.alloc(10));
  const exif = chunk('EXIF', Buffer.from('private metadata'));
  const riffSize = 4 + vp8x.length + exif.length;
  const input = Buffer.concat([
    Buffer.from('RIFF', 'ascii'),
    Buffer.from([riffSize & 0xff, (riffSize >> 8) & 0xff, (riffSize >> 16) & 0xff, (riffSize >> 24) & 0xff]),
    Buffer.from('WEBP', 'ascii'),
    vp8x,
    exif,
  ]);
  const output = stripPrivateMetadata(input, 'webp');
  assert.equal(output.subarray(0, 4).toString('ascii'), 'RIFF');
  assert.equal(output.subarray(8, 12).toString('ascii'), 'WEBP');
  assert.equal(output.includes(Buffer.from('EXIF', 'ascii')), false);
  assert.equal(output.indexOf('WEBP'), 8);
  assert.equal(output.indexOf('WEBP', 12), -1);
  assert.equal(output.length, 12 + vp8x.length);
});
