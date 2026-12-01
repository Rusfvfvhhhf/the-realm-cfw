const PROVIDERS = new Set(['resend', 'brevo']);
const REQUEST_TIMEOUT_MS = 10_000;

export function supportedProviders() {
  return ['resend', 'brevo'];
}

/**
 * Sends a plain-text/HTML email through an HTTPS API provider.
 * No SMTP client and no npm dependency: Node's built-in fetch only.
 * Returns { ok, provider, error } and never throws.
 */
export async function sendMail({ provider, apiKey, from, to, subject, text, html, idempotencyKey = '' }) {
  const name = String(provider || '').toLowerCase().trim();
  if (!PROVIDERS.has(name)) {
    return { ok: false, provider: name, error: 'مزوّد البريد غير مدعوم (resend أو brevo).' };
  }
  if (!apiKey) return { ok: false, provider: name, error: 'مفتاح API للبريد غير مُهيّأ.' };
  if (!from) return { ok: false, provider: name, error: 'عنوان المرسل MAIL_FROM غير مُهيّأ.' };
  if (!to) return { ok: false, provider: name, error: 'لا يوجد بريد مستلم.' };

  try {
    if (name === 'resend') {
      const response = await fetch('https://api.resend.com/emails', {
        method: 'POST',
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
        headers: {
          Authorization: 'Bearer ' + apiKey,
          'Content-Type': 'application/json',
          ...(idempotencyKey ? { 'Idempotency-Key': String(idempotencyKey) } : {}),
        },
        body: JSON.stringify({ from, to: [to], subject, text, html }),
      });
      if (response.ok) return { ok: true, provider: name, error: '' };
      const detail = await safeText(response);
      return { ok: false, provider: name, error: 'Resend: ' + (detail || ('HTTP ' + response.status)) };
    }

    const response = await fetch('https://api.brevo.com/v3/smtp/email', {
      method: 'POST',
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      headers: {
        'api-key': apiKey,
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      body: JSON.stringify({
        sender: { email: from },
        to: [{ email: to }],
        subject,
        textContent: text,
        htmlContent: html,
      }),
    });
    if (response.ok) return { ok: true, provider: name, error: '' };
    const detail = await safeText(response);
    return { ok: false, provider: name, error: 'Brevo: ' + (detail || ('HTTP ' + response.status)) };
  } catch (error) {
    return { ok: false, provider: name, error: 'تعذر الاتصال بمزوّد البريد: ' + (error && error.message ? error.message : String(error)) };
  }
}

async function safeText(response) {
  try {
    const raw = await response.text();
    return raw.slice(0, 400);
  } catch {
    return '';
  }
}

/**
 * Posts the activation payload to a Discord (or compatible) webhook URL.
 * Returns { ok, error } and never throws; the caller decides whether a
 * failure should surface to the applicant.
 */
export async function sendWebhook(url, payload) {
  const target = String(url || '').trim();
  if (!target) return { ok: false, skipped: true, error: '' };

  let parsed;
  try {
    parsed = new URL(target);
  } catch {
    return { ok: false, error: 'رابط الـ Webhook غير صالح.' };
  }
  if (parsed.protocol !== 'https:') return { ok: false, error: 'يُسمح بروابط https فقط للـ Webhook.' };

  try {
    /* wait=true makes Discord answer with the created message so the id can
       be stored and the message edited after a decision. */
    const endpoint = parsed.toString();
    const withWait = parsed.search ? endpoint + '&wait=true' : endpoint + '?wait=true';
    const response = await fetch(withWait, {
      method: 'POST',
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify(payload),
    });
    if (response.ok || response.status === 204) {
      let messageId = '';
      if (response.status !== 204) {
        try {
          const data = await response.json();
          messageId = data && typeof data.id === 'string' ? data.id : '';
        } catch {
          messageId = '';
        }
      }
      return { ok: true, error: '', messageId };
    }
    return { ok: false, error: 'Webhook HTTP ' + response.status + ' ' + (await safeText(response)).slice(0, 240) };
  } catch (error) {
    return { ok: false, error: 'تعذر إرسال الـ Webhook: ' + (error && error.message ? error.message : String(error)) };
  }
}

/**
 * Edits a message previously posted through a Discord webhook so the channel
 * shows the decision (and disables the buttons). Returns { ok, error }.
 */
export async function editWebhookMessage(url, messageId, payload) {
  const target = String(url || '').trim();
  if (!target || !messageId) return { ok: false, error: '' };
  let parsed;
  try {
    parsed = new URL(target);
  } catch {
    return { ok: false, error: 'رابط الـ Webhook غير صالح.' };
  }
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
    return { ok: false, error: 'تعذر تعديل رسالة الـ Webhook: ' + (error && error.message ? error.message : String(error)) };
  }
}
