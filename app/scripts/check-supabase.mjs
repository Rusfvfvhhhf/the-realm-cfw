import { randomUUID } from 'node:crypto';

const url = String(process.env.SUPABASE_URL || '').replace(/\/+$/, '');
const publishable = String(process.env.SUPABASE_PUBLISHABLE_KEY || '');
const secret = String(process.env.SUPABASE_SERVICE_ROLE_KEY || '');
if (!url || !publishable || !secret) {
  console.error('SUPABASE_URL وSUPABASE_PUBLISHABLE_KEY وSUPABASE_SERVICE_ROLE_KEY مطلوبة لهذا الاختبار.');
  process.exit(1);
}

const email = 'realm-e2e-' + Date.now() + '@example.invalid';
const password = 'TempRealm!' + randomUUID().slice(0, 12) + 'aA1';
let userId = '';
let uploadedName = '';
let token = '';
const newPassword = 'TempRealmNew!' + randomUUID().slice(0, 12) + 'aA1';
let guestUserId = '';
const guestEmail = 'realm-guest-' + Date.now() + '@example.invalid';
const guestPassword = 'TempGuest!' + randomUUID().slice(0, 12) + 'aA1';

async function request(path, options = {}) {
  const response = await fetch(url + path, options);
  const text = await response.text();
  let body = null;
  try { body = text ? JSON.parse(text) : null; } catch { body = text; }
  if (!response.ok) throw new Error((body && body.message) || (body && body.msg) || ('HTTP ' + response.status));
  return body;
}

function adminHeaders(extra = {}) {
  return { apikey: secret, Authorization: 'Bearer ' + secret, Accept: 'application/json', ...extra };
}

try {
  const created = await request('/auth/v1/admin/users', {
    method: 'POST',
    headers: adminHeaders({ 'Content-Type': 'application/json' }),
    body: JSON.stringify({ email, password, email_confirm: true }),
  });
  userId = created.id;

  await request('/rest/v1/admin_users', {
    method: 'POST',
    headers: adminHeaders({ 'Content-Type': 'application/json', Prefer: 'return=minimal' }),
    body: JSON.stringify({
      user_id: userId,
      email,
      permissions: ['content.read','content.write','media.write','applications.read','applications.decide','integrations.read','integrations.write','admins.manage'],
    }),
  });

  const login = await request('/auth/v1/token?grant_type=password', {
    method: 'POST',
    headers: { apikey: publishable, 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, password }),
  });
  token = login.access_token;

  const userHeaders = {
    apikey: publishable,
    Authorization: 'Bearer ' + token,
    Origin: 'https://the-realm-cfw.github.io',
  };
  const me = await request('/functions/v1/realm-admin?resource=me', { headers: userHeaders });
  if (!me.admin?.permissions?.includes('admins.manage')) throw new Error('me permissions failed');

  const content = await request('/functions/v1/realm-admin?resource=content', { headers: userHeaders });
  if (content.revision < 17) throw new Error('content revision mismatch');

  const config = await request('/functions/v1/realm-admin?resource=config', { headers: userHeaders });
  if (!config.hasWebhook || !config.hasDecisionSecret) throw new Error('integration flags missing');

  const applications = await request('/functions/v1/realm-admin?resource=applications', { headers: userHeaders });
  if (!Array.isArray(applications.items) || applications.counts?.total !== 1) throw new Error('applications read failed');

  const users = await request('/functions/v1/realm-admin?resource=users', { headers: userHeaders });
  if (!Array.isArray(users.items) || users.items.length < 2) throw new Error('admin users read failed');

  const png = Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000a49444154789c63000100000500010d0a2db4', 'hex');
  const upload = await request('/functions/v1/realm-admin?resource=upload', {
    method: 'POST',
    headers: { ...userHeaders, 'Content-Type': 'image/png' },
    body: png,
  });
  uploadedName = upload.fileName;
  if (!upload.url?.startsWith(url + '/storage/v1/object/public/site-media/uploads/')) throw new Error('upload URL failed');

  await request('/auth/v1/user', {
    method: 'PUT',
    headers: { apikey: publishable, Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
    body: JSON.stringify({ password: newPassword }),
  });
  await request('/auth/v1/logout?scope=global', {
    method: 'POST',
    headers: { apikey: publishable, Authorization: 'Bearer ' + token },
  });
  const oldLogin = await fetch(url + '/auth/v1/token?grant_type=password', {
    method: 'POST',
    headers: { apikey: publishable, 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, password }),
  });
  if (oldLogin.ok) throw new Error('old password still works after password change');
  const newLogin = await request('/auth/v1/token?grant_type=password', {
    method: 'POST',
    headers: { apikey: publishable, 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, password: newPassword }),
  });
  if (!newLogin.access_token) throw new Error('new password login failed');

  const guest = await request('/auth/v1/admin/users', {
    method: 'POST',
    headers: adminHeaders({ 'Content-Type': 'application/json' }),
    body: JSON.stringify({ email: guestEmail, password: guestPassword, email_confirm: true }),
  });
  guestUserId = guest.id;
  const guestLogin = await request('/auth/v1/token?grant_type=password', {
    method: 'POST',
    headers: { apikey: publishable, 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: guestEmail, password: guestPassword }),
  });
  const guestResponse = await fetch(url + '/functions/v1/realm-admin?resource=me', {
    headers: { apikey: publishable, Authorization: 'Bearer ' + guestLogin.access_token, Origin: 'https://the-realm-cfw.github.io' },
  });
  if (guestResponse.status !== 403) throw new Error('guest admin bypass detected: ' + guestResponse.status);

  console.log(JSON.stringify({ ok: true, contentRevision: content.revision, applications: applications.counts.total, admins: users.items.length, upload: true, passwordChangeWithoutOldPassword: true }));
} finally {
  if (uploadedName) {
    await fetch(url + '/storage/v1/object/site-media', {
      method: 'DELETE',
      headers: adminHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({ prefixes: ['uploads/' + uploadedName] }),
    }).catch(() => {});
  }
  if (guestUserId) {
    await fetch(url + '/auth/v1/admin/users/' + encodeURIComponent(guestUserId), {
      method: 'DELETE', headers: adminHeaders(),
    }).catch(() => {});
  }
  if (userId) {
    await fetch(url + '/rest/v1/admin_users?user_id=eq.' + encodeURIComponent(userId), {
      method: 'DELETE', headers: adminHeaders({ Prefer: 'return=minimal' }),
    }).catch(() => {});
    await fetch(url + '/auth/v1/admin/users/' + encodeURIComponent(userId), {
      method: 'DELETE', headers: adminHeaders(),
    }).catch(() => {});
  }
}
