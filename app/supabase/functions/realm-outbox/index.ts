// @ts-nocheck
import { json, fail, options } from '../_shared/cors.ts';
import { serviceClient } from '../_shared/auth.ts';
import { runOutbox } from '../_shared/outbox.ts';

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return options(req, 'POST, OPTIONS');
  if (req.method !== 'POST') return fail(req, 405, 'METHOD_NOT_ALLOWED', 'الطريقة غير مدعومة.');
  const token = req.headers.get('x-realm-secret') || '';
  const { data: valid, error } = await serviceClient.rpc('validate_internal_secret', {
    p_name: 'realm_outbox_token',
    p_value: token,
  });
  if (error || valid !== true) return fail(req, 401, 'UNAUTHORIZED', 'طلب جدولة غير موثّق.');
  try {
    await serviceClient.rpc('requeue_interrupted_outbox_jobs');
    return json(req, 200, { ok: true, ...(await runOutbox(20)) });
  } catch (error) {
    console.error('[realm-outbox]', error);
    return fail(req, 500, 'INTERNAL_ERROR', 'تعذر تشغيل قائمة الإرسال.');
  }
});

