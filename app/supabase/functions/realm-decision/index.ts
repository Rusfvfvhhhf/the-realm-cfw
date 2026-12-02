// @ts-nocheck
import { json, fail, options, isOriginAllowed } from '../_shared/cors.ts';
import { serviceClient } from '../_shared/auth.ts';
import { previewDecision, submitDecisionToken } from '../_shared/applications.ts';

function clientIp(req: Request): string {
  return ((req.headers.get('cf-connecting-ip') || req.headers.get('x-real-ip') || req.headers.get('x-forwarded-for') || '').split(',')[0].trim()) || 'unknown';
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return options(req, 'GET, POST, OPTIONS');
  if (!['GET', 'POST'].includes(req.method)) return fail(req, 405, 'METHOD_NOT_ALLOWED', 'الطريقة غير مدعومة.');
  if (!isOriginAllowed(req)) return fail(req, 403, 'ORIGIN_FORBIDDEN', 'أصل الطلب غير مسموح.');

  const ip = clientIp(req);
  const { data: limit } = await serviceClient.rpc('consume_rate_limit', {
    p_key: ip, p_bucket: 'decision', p_max: 20, p_window_ms: 15 * 60 * 1000, p_block_ms: 15 * 60 * 1000,
  });
  if (limit?.blocked) return fail(req, 429, 'RATE_LIMITED', 'محاولات كثيرة. حاول بعد قليل.', { retryAfter: limit.retryAfter });

  try {
    if (req.method === 'GET') {
      const token = new URL(req.url).searchParams.get('t') || '';
      const result = await previewDecision(token);
      if (!result.ok) {
        const message = result.error === 'expired' ? 'انتهت صلاحية الرابط.' : 'الرابط غير صالح.';
        return fail(req, 400, String(result.error || 'INVALID_TOKEN'), message);
      }
      return json(req, 200, result);
    }

    const body = await req.json();
    const result = await submitDecisionToken(String(body.token || ''), String(body.note || ''));
    if (!result.ok) {
      if (result.code === 'ALREADY_DECIDED') return fail(req, 409, result.code, 'تم اتخاذ قرار لهذا الطلب بالفعل.');
      if (result.code === 'NOT_FOUND') return fail(req, 404, result.code, 'الطلب غير موجود.');
      return fail(req, 400, String(result.code || 'DECISION_FAILED'), 'الرابط غير صالح أو منتهي.');
    }
    return json(req, 200, result);
  } catch (error) {
    console.error('[realm-decision]', error);
    return fail(req, 500, 'INTERNAL_ERROR', 'تعذر تنفيذ القرار.');
  }
});

