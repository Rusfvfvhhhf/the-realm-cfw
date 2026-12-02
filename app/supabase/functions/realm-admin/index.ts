// @ts-nocheck
import { Buffer } from 'node:buffer';
import { json, fail, options, isOriginAllowed } from '../_shared/cors.ts';
import { getAdminIdentity, requireAdmin, serviceClient, audit, PERMISSIONS, type Permission } from '../_shared/auth.ts';
import { validateContent, ValidationError } from '../_shared/validate.ts';
import { configView, saveConfig, readConfig } from '../_shared/config.ts';
import { decideApplication } from '../_shared/applications.ts';
import { sendWebhook } from '../_shared/delivery.ts';
import { sanitizeUpload } from '../_shared/media.ts';

function statusForError(error: unknown): number {
  if (error && typeof error === 'object' && 'statusCode' in error) return Number((error as { statusCode: number }).statusCode) || 400;
  return 500;
}

function messageForError(error: unknown): string {
  if (error instanceof Error) return error.message;
  return String(error || 'فشل الطلب.');
}

async function ensureManagerRemains(targetId: string) {
  const { data: managers } = await serviceClient
    .from('admin_users')
    .select('user_id')
    .eq('disabled', false)
    .contains('permissions', ['admins.manage']);
  const remaining = (managers || []).filter((row) => row.user_id !== targetId).length;
  if (remaining < 1) throw Object.assign(new Error('لا يمكن تعطيل أو نزع الإدارة عن آخر حساب إداري.'), { statusCode: 409 });
}

async function handleAdminUsers(req: Request, url: URL, admin: { userId: string }) {
  if (req.method === 'GET') {
    const { data, error } = await serviceClient.from('admin_users').select('*').order('created_at');
    if (error) throw error;
    return json(req, 200, { items: data || [] });
  }

  const body = req.method === 'POST' || req.method === 'PATCH' ? await req.json() : {};
  if (req.method === 'POST') {
    const email = String(body.email || '').trim().toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) throw Object.assign(new Error('البريد الإلكتروني غير صالح.'), { statusCode: 400 });
    const permissions = Array.isArray(body.permissions) ? body.permissions.filter((value: unknown) => PERMISSIONS.includes(value as Permission)) : [];
    let userId = '';
    const { data: invite, error: inviteError } = await serviceClient.auth.admin.inviteUserByEmail(email, {
      redirectTo: 'https://the-realm-cfw.github.io/admin.html',
    });
    if (!inviteError && invite.user) userId = invite.user.id;
    if (!userId) {
      const { data: users, error: listError } = await serviceClient.auth.admin.listUsers({ page: 1, perPage: 1000 });
      if (listError) throw listError;
      const found = users.users.find((user) => String(user.email || '').toLowerCase() === email);
      if (!found) throw inviteError || new Error('تعذر إنشاء دعوة الحساب.');
      userId = found.id;
    }
    const { error } = await serviceClient.from('admin_users').upsert({
      user_id: userId, email, permissions, disabled: false, updated_at: new Date().toISOString(),
    }, { onConflict: 'user_id' });
    if (error) throw error;
    await audit('admin_user.invited', userId, { email, permissions }, admin.userId);
    return json(req, 201, { ok: true, userId });
  }

  const id = String(body.userId || url.searchParams.get('userId') || '');
  if (!id) throw Object.assign(new Error('معرّف المستخدم مطلوب.'), { statusCode: 400 });
  if (req.method === 'DELETE') {
    await ensureManagerRemains(id);
    const { error } = await serviceClient.from('admin_users').delete().eq('user_id', id);
    if (error) throw error;
    await audit('admin_user.removed', id, {}, admin.userId);
    return json(req, 200, { ok: true });
  }
  if (req.method === 'PATCH') {
    const patch: Record<string, unknown> = { updated_at: new Date().toISOString() };
    if (typeof body.disabled === 'boolean') patch.disabled = body.disabled;
    if (Array.isArray(body.permissions)) patch.permissions = body.permissions.filter((value: unknown) => PERMISSIONS.includes(value as Permission));
    if ((patch.disabled === true || !(patch.permissions as string[] | undefined)?.includes('admins.manage')) && id !== admin.userId) {
      const { data: target } = await serviceClient.from('admin_users').select('permissions,disabled').eq('user_id', id).maybeSingle();
      if (target && !target.disabled && (target.permissions || []).includes('admins.manage')) await ensureManagerRemains(id);
    }
    if (id === admin.userId && (patch.disabled === true || !(patch.permissions as string[] | undefined)?.includes('admins.manage'))) {
      throw Object.assign(new Error('لا يمكن تعطيل حسابك أو إزالة صلاحية الإدارة عنه.'), { statusCode: 409 });
    }
    const { error } = await serviceClient.from('admin_users').update(patch).eq('user_id', id);
    if (error) throw error;
    await audit('admin_user.updated', id, patch, admin.userId);
    return json(req, 200, { ok: true });
  }
  return fail(req, 405, 'METHOD_NOT_ALLOWED', 'الطريقة غير مدعومة.');
}

async function handler(req: Request): Promise<Response> {
  if (req.method === 'OPTIONS') return options(req);
  if (req.headers.get('origin') && !isOriginAllowed(req)) return fail(req, 403, 'ORIGIN_FORBIDDEN', 'أصل الطلب غير مسموح.');
  const url = new URL(req.url);
  const resource = url.searchParams.get('resource') || '';

  if (resource === 'me') {
    const identity = await getAdminIdentity(req);
    if (!identity.ok) return identity.response;
    return json(req, 200, { authenticated: true, admin: identity.admin });
  }

  const permissionByResource: Record<string, Permission> = {
    'content:GET': 'content.read',
    'content:PUT': 'content.write',
    'upload:POST': 'media.write',
    'config:GET': 'integrations.read',
    'config:PUT': 'integrations.write',
    'applications:GET': 'applications.read',
    'applications:DELETE': 'applications.decide',
    'decision:POST': 'applications.decide',
    'users:GET': 'admins.manage',
    'users:POST': 'admins.manage',
    'users:PATCH': 'admins.manage',
    'users:DELETE': 'admins.manage',
  };
  const required = permissionByResource[resource + ':' + req.method];
  if (!required) return fail(req, 404, 'NOT_FOUND', 'مسارات الإدارة غير معروفة.');
  const auth = await requireAdmin(req, required);
  if (!auth.ok) return auth.response;

  if (resource === 'content') {
    if (req.method === 'GET') {
      const { data, error } = await serviceClient.from('site_content').select('content,revision,updated_at').eq('id', 1).maybeSingle();
      if (error) throw error;
      if (!data) return fail(req, 500, 'CONTENT_MISSING', 'لا يوجد محتوى محفوظ.');
      return json(req, 200, { content: data.content, revision: data.revision, updatedAt: data.updated_at, permissions: auth.admin.permissions });
    }
    const body = await req.json();
    const baseRevision = Number(body.baseRevision);
    if (!Number.isInteger(baseRevision) || baseRevision < 1) return fail(req, 400, 'INVALID_REVISION', 'رقم إصدار المحتوى غير صالح.');
    let content: unknown;
    try { content = validateContent(body.content); }
    catch (error) {
      if (error instanceof ValidationError) return fail(req, 400, 'VALIDATION_ERROR', error.message, { field: error.field });
      throw error;
    }
    const { data, error } = await serviceClient.rpc('save_site_content', { p_base_revision: baseRevision, p_content: content });
    if (error) {
      if (String(error.message).includes('REVISION_CONFLICT')) {
        const { data: current } = await serviceClient.from('site_content').select('revision').eq('id', 1).maybeSingle();
        return fail(req, 409, 'REVISION_CONFLICT', 'عُدّلت البيانات من جلسة أخرى. أعد تحميل المحتوى قبل الحفظ.', { currentRevision: current?.revision });
      }
      throw error;
    }
    const saved = Array.isArray(data) ? data[0] : data;
    await audit('content.saved', String(baseRevision + 1), {}, auth.admin.userId);
    return json(req, 200, { ok: true, revision: saved.revision, updatedAt: saved.updated_at });
  }

  if (resource === 'upload') {
    const body = await req.arrayBuffer();
    const sanitized = sanitizeUpload(Buffer.from(body));
    const path = 'uploads/' + sanitized.fileName;
    const { error } = await serviceClient.storage.from('site-media').upload(path, sanitized.buffer, { contentType: sanitized.mime, upsert: false });
    if (error) throw error;
    const { data } = serviceClient.storage.from('site-media').getPublicUrl(path);
    await audit('media.uploaded', sanitized.fileName, { size: sanitized.size, mime: sanitized.mime }, auth.admin.userId);
    return json(req, 201, { ok: true, fileName: sanitized.fileName, url: data.publicUrl, mime: sanitized.mime, size: sanitized.size });
  }

  if (resource === 'config') {
    if (req.method === 'GET') return json(req, 200, await configView());
    const body = await req.json();
    let cfg;
    try { cfg = await saveConfig(body); }
    catch (error) {
      const code = messageForError(error);
      const labels: Record<string, string> = {
        INVALID_WEBHOOK: 'رابط الـ Webhook غير صالح.', INVALID_PROVIDER: 'مزوّد البريد يجب أن يكون resend أو brevo.',
        INVALID_FROM: 'عنوان المرسل غير صالح.', INVALID_PUBLIC_URL: 'رابط الموقع العام يجب أن يكون HTTPS صالحاً.',
        WEAK_DECISION_SECRET: 'المفتاح السري يجب أن يكون 32 حرفاً على الأقل.',
      };
      return fail(req, 400, code, labels[code] || code);
    }
    let test = null;
    if (body.testWebhook === true && cfg.webhookUrl) {
      const result = await sendWebhook(cfg.webhookUrl, {
        username: 'The Realm Cfw — طلبات التفعيل',
        content: 'رسالة تجربة من لوحة التحكم. إن وصلتك هذه الرسالة فالـ Webhook يعمل.',
        embeds: [{ title: 'تجربة الاتصال', color: 0x16a34a, timestamp: new Date().toISOString() }],
      });
      test = result;
    }
    await audit('integrations.saved', 'config', { test: Boolean(test) }, auth.admin.userId);
    return json(req, 200, { ok: true, test, ...(await configView()) });
  }

  if (resource === 'applications') {
    if (req.method === 'GET') {
      const limit = Math.min(200, Math.max(1, Number(url.searchParams.get('limit') || 100)));
      const { data, count, error } = await serviceClient.from('applications').select('*', { count: 'exact' }).order('created_at', { ascending: false }).limit(limit);
      if (error) throw error;
      const { count: pendingCount } = await serviceClient.from('applications').select('*', { count: 'exact', head: true }).eq('status', 'pending');
      const items = (data || []).map((row: Record<string, any>) => ({
        id: row.id,
        createdAt: row.created_at,
        status: row.status,
        email: row.email,
        answers: Array.isArray(row.answers_json) ? row.answers_json : [],
        originIp: row.origin_ip,
        decidedAt: row.decided_at,
        decisionNote: row.decision_note,
        mailStatus: row.mail_status,
        mailError: row.mail_error,
        webhookStatus: row.webhook_status,
        webhookError: row.webhook_error,
        messageId: row.message_id,
      }));
      return json(req, 200, { items, counts: { total: count || 0, pending: pendingCount || 0 } });
    }
    const id = url.searchParams.get('id') || '';
    if (!id) return fail(req, 400, 'ID_REQUIRED', 'معرّف الطلب مطلوب.');
    if (req.method === 'DELETE') {
      const { error } = await serviceClient.from('applications').delete().eq('id', id);
      if (error) throw error;
      await audit('application.deleted', id, {}, auth.admin.userId);
      return json(req, 200, { ok: true });
    }
    return fail(req, 405, 'METHOD_NOT_ALLOWED', 'الطريقة غير مدعومة.');
  }

  if (resource === 'decision') {
    const body = await req.json();
    const id = String(body.id || '');
    const decision = String(body.decision || '');
    const note = String(body.note || '').slice(0, 1000);
    if (!id || !['accepted', 'rejected'].includes(decision)) return fail(req, 400, 'INVALID_DECISION', 'بيانات القرار غير صالحة.');
    const result = await decideApplication(id, decision as 'accepted' | 'rejected', note, auth.admin);
    if (!result.ok) return fail(req, result.code === 'NOT_FOUND' ? 404 : 409, result.code || 'DECISION_FAILED', result.code === 'ALREADY_DECIDED' ? 'تم اتخاذ قرار لهذا الطلب بالفعل.' : 'الطلب غير موجود.');
    return json(req, 200, result);
  }

  if (resource === 'users') return handleAdminUsers(req, url, auth.admin);
  return fail(req, 404, 'NOT_FOUND', 'مسار الإدارة غير موجود.');
}

Deno.serve(async (req) => {
  try { return await handler(req); }
  catch (error) {
    console.error('[realm-admin]', error);
    return fail(req, statusForError(error), 'INTERNAL_ERROR', statusForError(error) === 500 ? 'حدث خطأ داخلي.' : messageForError(error));
  }
});



