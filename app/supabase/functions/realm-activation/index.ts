// @ts-nocheck
import { json, fail, options, isOriginAllowed } from '../_shared/cors.ts';
import { serviceClient, audit } from '../_shared/auth.ts';
import { submitApplication } from '../_shared/applications.ts';

function clientIp(req: Request): string {
  const forwarded = (req.headers.get('cf-connecting-ip') || req.headers.get('x-real-ip') || req.headers.get('x-forwarded-for') || '').split(',')[0].trim();
  return forwarded || 'unknown';
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return options(req, 'POST, OPTIONS');
  if (req.method !== 'POST') return fail(req, 405, 'METHOD_NOT_ALLOWED', 'الطريقة غير مدعومة.');
  if (!isOriginAllowed(req)) return fail(req, 403, 'ORIGIN_FORBIDDEN', 'أصل الطلب غير مسموح.');

  try {
    const ip = clientIp(req);
    const { data: limit, error: limitError } = await serviceClient.rpc('consume_rate_limit', {
      p_key: ip,
      p_bucket: 'activation',
      p_max: 3,
      p_window_ms: 60 * 60 * 1000,
      p_block_ms: 60 * 60 * 1000,
    });
    if (limitError) throw limitError;
    if (limit?.blocked) {
      await audit('activation.rate_limited', ip, { bucket: 'activation' });
      return fail(req, 429, 'RATE_LIMITED', 'تم إرسال عدة طلبات من نفس الجهاز. حاول بعد ساعة.', { retryAfter: limit.retryAfter });
    }

    const body = await req.json();
    const result = await submitApplication(body?.answers, ip);
    return json(req, 201, { ok: true, id: result.id });
  } catch (error) {
    const code = error && typeof error === 'object' && 'code' in error ? String((error as { code: string }).code) : '';
    const message = error instanceof Error ? error.message : String(error);
    const fields = error && typeof error === 'object' && 'fields' in error ? (error as { fields: string[] }).fields : undefined;
    if (code === 'MISSING_ANSWERS') return fail(req, 400, code, 'بعض الحقول المطلوبة فارغة.', { fields });
    if (code === 'INVALID_EMAIL') return fail(req, 400, code, 'أدخل بريداً إلكترونياً صالحاً.', { fields });
    if (code === 'ANSWERS_REQUIRED' || code === 'TOO_MANY_ANSWERS') return fail(req, 400, code, message);
    console.error('[realm-activation]', error);
    return fail(req, 500, 'INTERNAL_ERROR', 'تعذر إرسال الطلب. حاول لاحقاً.');
  }
});

