// @ts-nocheck
import { Buffer } from 'node:buffer';
import { fail, options } from '../_shared/cors.ts';
import { serviceClient, PERMISSIONS, type Permission } from '../_shared/auth.ts';
import { sanitizeUpload, UPLOAD_NAME_PATTERN } from '../_shared/media.ts';

async function validToken(token: string): Promise<boolean> {
  const { data, error } = await serviceClient.rpc('validate_internal_secret', {
    p_name: 'realm_bootstrap_token',
    p_value: token,
  });
  return !error && data === true;
}

async function createAdmins(admins: Array<{ email: string; permissions: string[] }>) {
  const results: Array<{ email: string; userId: string; invited: boolean }> = [];
  for (const entry of admins) {
    const email = String(entry.email || '').trim().toLowerCase();
    if (!email) continue;
    const permissions = (entry.permissions || []).filter((value) => PERMISSIONS.includes(value as Permission));
    let userId = '';
    let invited = false;
    const { data: invite, error: inviteError } = await serviceClient.auth.admin.inviteUserByEmail(email, {
      redirectTo: 'https://the-realm-cfw.github.io/admin.html',
    });
    if (!inviteError && invite.user) {
      userId = invite.user.id;
      invited = true;
    } else {
      const { data: users, error: listError } = await serviceClient.auth.admin.listUsers({ page: 1, perPage: 1000 });
      if (listError) throw listError;
      const found = users.users.find((user) => String(user.email || '').toLowerCase() === email);
      if (!found) throw inviteError || new Error('ADMIN_INVITE_FAILED');
      userId = found.id;
    }
    const { error } = await serviceClient.from('admin_users').upsert({
      user_id: userId,
      email,
      permissions,
      disabled: false,
      updated_at: new Date().toISOString(),
    }, { onConflict: 'user_id' });
    if (error) throw error;
    results.push({ email, userId, invited });
  }
  return results;
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return options(req, 'POST, OPTIONS');
  if (req.method !== 'POST') return fail(req, 405, 'METHOD_NOT_ALLOWED', 'الطريقة غير مدعومة.');
  try {
    const body = await req.json();
    if (!await validToken(String(body.token || ''))) return fail(req, 401, 'UNAUTHORIZED', 'رمز الترحيل غير صالح.');

    if (body.action === 'metadata') {
      const content = body.content;
      const revision = Number(body.revision || 0);
      if (!content || !Number.isInteger(revision)) throw new Error('INVALID_MIGRATION_PAYLOAD');
      const { error: contentError } = await serviceClient.from('site_content').upsert({
        id: 1, content, revision, updated_at: body.updatedAt || new Date().toISOString(),
      }, { onConflict: 'id' });
      if (contentError) throw contentError;

      const revisions = Array.isArray(body.revisions) ? body.revisions : [];
      if (revisions.length) {
        const { error } = await serviceClient.from('content_revisions').upsert(revisions.map((item: Record<string, unknown>) => ({
          revision: Number(item.revision),
          content: item.content,
          created_at: item.created_at,
        })), { onConflict: 'revision' });
        if (error) throw error;
      }

      const applications = Array.isArray(body.applications) ? body.applications : [];
      if (applications.length) {
        const { error } = await serviceClient.from('applications').upsert(applications.map((item: Record<string, unknown>) => ({
          id: item.id, created_at: item.created_at, status: item.status, email: item.email,
          answers_json: item.answers_json, origin_ip: item.origin_ip, decided_at: item.decided_at,
          decision_note: item.decision_note, mail_status: item.mail_status, mail_error: item.mail_error,
          webhook_status: item.webhook_status, webhook_error: item.webhook_error, message_id: item.message_id,
          webhook_url: null,
        })), { onConflict: 'id' });
        if (error) throw error;
      }

      const settings = body.settings || {};
      const configRows = [
        { key: 'activation_public_url', value: String(settings.activation_public_url || 'https://the-realm-cfw.github.io') },
        { key: 'activation_mail_provider', value: String(settings.activation_mail_provider || '') },
        { key: 'activation_mail_from', value: String(settings.activation_mail_from || '') },
      ];
      const { error: configError } = await serviceClient.from('app_config').upsert(configRows, { onConflict: 'key' });
      if (configError) throw configError;
      if (settings.activation_webhook_url) await serviceClient.rpc('set_app_secret', { p_name: 'discord_webhook_url', p_value: settings.activation_webhook_url });
      if (settings.activation_decision_secret) await serviceClient.rpc('set_app_secret', { p_name: 'decision_secret', p_value: settings.activation_decision_secret });
      if (settings.activation_mail_api_key) await serviceClient.rpc('set_app_secret', { p_name: 'mail_api_key', p_value: settings.activation_mail_api_key });

      const admins = await createAdmins(Array.isArray(body.admins) ? body.admins : []);
      return Response.json({ ok: true, revision, revisions: revisions.length, applications: applications.length, admins });
    }

    if (body.action === 'file') {
      const fileName = String(body.fileName || '');
      if (!UPLOAD_NAME_PATTERN.test(fileName)) return fail(req, 400, 'INVALID_FILE_NAME', 'اسم ملف الترحيل غير صالح.');
      const sanitized = sanitizeUpload(Buffer.from(String(body.dataBase64 || ''), 'base64'));
      const { error } = await serviceClient.storage.from('site-media').upload('uploads/' + fileName, sanitized.buffer, {
        contentType: sanitized.mime, upsert: true,
      });
      if (error) throw error;
      return Response.json({ ok: true, fileName, size: sanitized.size, mime: sanitized.mime });
    }

    return fail(req, 400, 'INVALID_ACTION', 'إجراء الترحيل غير معروف.');
  } catch (error) {
    console.error('[realm-bootstrap]', error);
    return fail(req, 500, 'BOOTSTRAP_FAILED', error instanceof Error ? error.message : String(error));
  }
});


