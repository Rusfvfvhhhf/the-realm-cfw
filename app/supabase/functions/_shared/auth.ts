// @ts-nocheck
import { createClient } from 'npm:@supabase/supabase-js@2.120.0';
import { fail } from './cors.ts';

export const PERMISSIONS = [
  'content.read',
  'content.write',
  'media.write',
  'applications.read',
  'applications.decide',
  'integrations.read',
  'integrations.write',
  'admins.manage',
] as const;

export type Permission = typeof PERMISSIONS[number];

export type AdminIdentity = {
  userId: string;
  email: string;
  permissions: Permission[];
};

function envSecret(): string {
  const direct = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
  if (direct) return direct;
  const keys = JSON.parse(Deno.env.get('SUPABASE_SECRET_KEYS') || '{}');
  if (keys.default) return keys.default;
  throw new Error('Supabase secret key is unavailable.');
}

export const supabaseUrl = Deno.env.get('SUPABASE_URL') || '';
export const serviceClient = createClient(supabaseUrl, envSecret(), {
  auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
});

export async function requireAdmin(req: Request, permission: Permission): Promise<
  | { ok: true; admin: AdminIdentity }
  | { ok: false; response: Response }
> {
  const auth = req.headers.get('authorization') || '';
  const token = auth.toLowerCase().startsWith('bearer ') ? auth.slice(7).trim() : '';
  if (!token) {
    return { ok: false, response: fail(req, 401, 'UNAUTHENTICATED', 'يجب تسجيل الدخول.') };
  }

  const { data, error } = await serviceClient.auth.getUser(token);
  if (error || !data.user) {
    return { ok: false, response: fail(req, 401, 'UNAUTHENTICATED', 'انتهت الجلسة. سجّل الدخول مجددًا.') };
  }

  const { data: row, error: rowError } = await serviceClient
    .from('admin_users')
    .select('user_id,email,permissions,disabled')
    .eq('user_id', data.user.id)
    .maybeSingle();

  if (rowError || !row || row.disabled) {
    return { ok: false, response: fail(req, 403, 'FORBIDDEN', 'هذا الحساب لا يملك صلاحية الوصول إلى اللوحة.') };
  }

  const permissions = Array.isArray(row.permissions) ? row.permissions as Permission[] : [];
  if (!permissions.includes(permission)) {
    return { ok: false, response: fail(req, 403, 'FORBIDDEN', 'لا تملك الصلاحية المطلوبة لهذه العملية.') };
  }

  return {
    ok: true,
    admin: {
      userId: data.user.id,
      email: String(row.email || data.user.email || ''),
      permissions,
    },
  };
}

export async function getAdminIdentity(req: Request): Promise<
  | { ok: true; admin: AdminIdentity }
  | { ok: false; response: Response }
> {
  const auth = req.headers.get('authorization') || '';
  const token = auth.toLowerCase().startsWith('bearer ') ? auth.slice(7).trim() : '';
  if (!token) {
    return { ok: false, response: fail(req, 401, 'UNAUTHENTICATED', 'يجب تسجيل الدخول.') };
  }
  const { data, error } = await serviceClient.auth.getUser(token);
  if (error || !data.user) {
    return { ok: false, response: fail(req, 401, 'UNAUTHENTICATED', 'انتهت الجلسة. سجّل الدخول مجددًا.') };
  }
  const { data: row, error: rowError } = await serviceClient
    .from('admin_users')
    .select('user_id,email,permissions,disabled')
    .eq('user_id', data.user.id)
    .maybeSingle();
  if (rowError || !row || row.disabled) {
    return { ok: false, response: fail(req, 403, 'FORBIDDEN', 'هذا الحساب لا يملك صلاحية الوصول إلى اللوحة.') };
  }
  return {
    ok: true,
    admin: {
      userId: data.user.id,
      email: String(row.email || data.user.email || ''),
      permissions: Array.isArray(row.permissions) ? row.permissions as Permission[] : [],
    },
  };
}

export async function audit(
  eventType: string,
  subjectId: string,
  detail: Record<string, unknown> = {},
  actorId: string | null = null,
) {
  await serviceClient.from('audit_log').insert({
    event_type: eventType,
    subject_id: String(subjectId),
    detail_json: detail,
    actor_id: actorId,
  });
}

