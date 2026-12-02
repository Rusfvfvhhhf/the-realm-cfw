// @ts-nocheck
const PROVIDERS = new Set(['resend', 'brevo']);
const REQUEST_TIMEOUT_MS = 10_000;

export function supportedProviders(): string[] {
  return ['resend', 'brevo'];
}

async function safeText(response: Response): Promise<string> {
  try { return (await response.text()).slice(0, 400); } catch { return ''; }
}

export async function sendMail(input: {
  provider: string;
  apiKey: string;
  from: string;
  to: string;
  subject: string;
  text: string;
  html: string;
  idempotencyKey?: string;
}): Promise<{ ok: boolean; provider: string; error: string }> {
  const name = String(input.provider || '').toLowerCase().trim();
  if (!PROVIDERS.has(name)) return { ok: false, provider: name, error: 'مزوّد البريد غير مدعوم (resend أو brevo).' };
  if (!input.apiKey) return { ok: false, provider: name, error: 'مفتاح API للبريد غير مُهيّأ.' };
  if (!input.from) return { ok: false, provider: name, error: 'عنوان المرسل غير مُهيّأ.' };
  if (!input.to) return { ok: false, provider: name, error: 'لا يوجد بريد مستلم.' };

  try {
    if (name === 'resend') {
      const response = await fetch('https://api.resend.com/emails', {
        method: 'POST',
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
        headers: {
          Authorization: 'Bearer ' + input.apiKey,
          'Content-Type': 'application/json',
          ...(input.idempotencyKey ? { 'Idempotency-Key': input.idempotencyKey } : {}),
        },
        body: JSON.stringify({ from: input.from, to: [input.to], subject: input.subject, text: input.text, html: input.html }),
      });
      if (response.ok) return { ok: true, provider: name, error: '' };
      return { ok: false, provider: name, error: 'Resend: ' + ((await safeText(response)) || ('HTTP ' + response.status)) };
    }

    const response = await fetch('https://api.brevo.com/v3/smtp/email', {
      method: 'POST',
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      headers: { 'api-key': input.apiKey, 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({
        sender: { email: input.from },
        to: [{ email: input.to }],
        subject: input.subject,
        textContent: input.text,
        htmlContent: input.html,
      }),
    });
    if (response.ok) return { ok: true, provider: name, error: '' };
    return { ok: false, provider: name, error: 'Brevo: ' + ((await safeText(response)) || ('HTTP ' + response.status)) };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return { ok: false, provider: name, error: 'تعذر الاتصال بمزوّد البريد: ' + message };
  }
}

export async function sendWebhook(url: string, payload: unknown): Promise<{ ok: boolean; error: string; messageId?: string; skipped?: boolean }> {
  if (!url) return { ok: false, skipped: true, error: '' };
  let parsed: URL;
  try { parsed = new URL(url); } catch { return { ok: false, error: 'رابط الـ Webhook غير صالح.' }; }
  if (parsed.protocol !== 'https:') return { ok: false, error: 'يُسمح بروابط https فقط للـ Webhook.' };
  try {
    const withWait = parsed.search ? parsed.toString() + '&wait=true' : parsed.toString() + '?wait=true';
    const response = await fetch(withWait, {
      method: 'POST',
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify(payload),
    });
    if (response.ok || response.status === 204) {
      let messageId = '';
      if (response.status !== 204) {
        try { const data = await response.json(); messageId = typeof data?.id === 'string' ? data.id : ''; } catch { messageId = ''; }
      }
      return { ok: true, error: '', messageId };
    }
    return { ok: false, error: 'Webhook HTTP ' + response.status + ' ' + (await safeText(response)).slice(0, 240) };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return { ok: false, error: 'تعذر إرسال الـ Webhook: ' + message };
  }
}

export async function editWebhookMessage(url: string, messageId: string, payload: unknown): Promise<{ ok: boolean; error: string }> {
  if (!url || !messageId) return { ok: false, error: '' };
  let parsed: URL;
  try { parsed = new URL(url); } catch { return { ok: false, error: 'رابط الـ Webhook غير صالح.' }; }
  if (parsed.protocol !== 'https:') return { ok: false, error: 'يُسمح بروابط https فقط.' };
  parsed.search = '?wait=true';
  const endpoint = parsed.toString().replace(/\/+$/, '') + '/messages/' + encodeURIComponent(messageId);
  try {
    const response = await fetch(endpoint, {
      method: 'PATCH',
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify(payload),
    });
    if (response.ok) return { ok: true, error: '' };
    return { ok: false, error: 'Webhook edit HTTP ' + response.status + ' ' + (await safeText(response)).slice(0, 240) };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return { ok: false, error: 'تعذر تعديل رسالة الـ Webhook: ' + message };
  }
}

