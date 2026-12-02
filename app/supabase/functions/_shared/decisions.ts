// @ts-nocheck
const TTL_MS = 14 * 24 * 60 * 60 * 1000;
const encoder = new TextEncoder();

function base64urlFromBytes(bytes: Uint8Array): string {
  let binary = '';
  bytes.forEach((byte) => binary += String.fromCharCode(byte));
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

function bytesFromBase64url(value: string): Uint8Array {
  const padded = value.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - value.length % 4) % 4);
  const binary = atob(padded);
  return Uint8Array.from(binary, (char) => char.charCodeAt(0));
}

async function hmac(secret: string, payload: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    'raw',
    encoder.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const signature = await crypto.subtle.sign('HMAC', key, encoder.encode(payload));
  return base64urlFromBytes(new Uint8Array(signature));
}

export function isStrongDecisionSecret(secret: string): boolean {
  return String(secret || '').length >= 32;
}

export async function signDecision(
  secret: string,
  { applicationId, decision, now = Date.now() }: { applicationId: string; decision: 'accepted' | 'rejected'; now?: number },
): Promise<string> {
  if (!isStrongDecisionSecret(secret)) return '';
  const payload = base64urlFromBytes(encoder.encode(JSON.stringify({ id: applicationId, d: decision, e: now + TTL_MS })));
  return payload + '.' + await hmac(secret, payload);
}

export type DecisionVerdict =
  | { ok: true; applicationId: string; decision: 'accepted' | 'rejected'; expiresAt: number }
  | { ok: false; error: 'secret' | 'format' | 'signature' | 'payload' | 'expired' };

export async function readDecision(secret: string, token: string): Promise<DecisionVerdict> {
  if (!isStrongDecisionSecret(secret)) return { ok: false, error: 'secret' };
  const text = String(token || '');
  const dot = text.lastIndexOf('.');
  if (dot <= 0) return { ok: false, error: 'format' };
  const payload = text.slice(0, dot);
  const mac = text.slice(dot + 1);
  const expected = await hmac(secret, payload);
  if (mac.length !== expected.length) return { ok: false, error: 'signature' };
  let mismatch = 0;
  for (let index = 0; index < mac.length; index += 1) mismatch |= mac.charCodeAt(index) ^ expected.charCodeAt(index);
  if (mismatch !== 0) return { ok: false, error: 'signature' };

  let parsed: { id?: unknown; d?: unknown; e?: unknown };
  try {
    parsed = JSON.parse(new TextDecoder().decode(bytesFromBase64url(payload)));
  } catch {
    return { ok: false, error: 'payload' };
  }
  if (
    typeof parsed.id !== 'string' ||
    !/^[A-Za-z0-9_-]{1,80}$/.test(parsed.id) ||
    (parsed.d !== 'accepted' && parsed.d !== 'rejected') ||
    typeof parsed.e !== 'number' ||
    parsed.e < Date.now()
  ) {
    return { ok: false, error: typeof parsed.e === 'number' && parsed.e < Date.now() ? 'expired' : 'payload' };
  }
  return { ok: true, applicationId: parsed.id, decision: parsed.d, expiresAt: parsed.e };
}

export function decisionUrl(publicUrl: string, token: string): string {
  const base = String(publicUrl || '').replace(/\/+$/, '');
  return base + '/decision.html?t=' + encodeURIComponent(token);
}

export function normalizePublicUrl(value: string): string {
  const parsed = new URL(String(value || '').trim());
  if (parsed.protocol !== 'https:' || parsed.username || parsed.password) throw new Error('INVALID_PUBLIC_URL');
  return parsed.toString().replace(/\/+$/, '');
}

