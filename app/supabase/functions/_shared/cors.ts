// @ts-nocheck
const PRODUCTION_ORIGIN = 'https://the-realm-cfw.github.io';
const LOCAL_ORIGINS = new Set([
  'http://127.0.0.1:3000',
  'http://localhost:3000',
  'http://127.0.0.1:4173',
  'http://localhost:4173',
]);

export function allowedOrigin(req: Request): string | null {
  const origin = req.headers.get('origin') || '';
  if (origin === PRODUCTION_ORIGIN || LOCAL_ORIGINS.has(origin)) return origin;
  return null;
}

export function corsHeaders(req: Request, methods = 'GET, POST, PUT, DELETE, OPTIONS'): HeadersInit {
  const origin = allowedOrigin(req);
  const headers: Record<string, string> = {
    'Access-Control-Allow-Methods': methods,
    'Access-Control-Allow-Headers': 'authorization, apikey, content-type, x-csrf, x-realm-token, x-realm-secret',
    'Access-Control-Max-Age': '86400',
    'Vary': 'Origin',
  };
  if (origin) {
    headers['Access-Control-Allow-Origin'] = origin;
    headers['Access-Control-Allow-Credentials'] = 'true';
  }
  return headers;
}

export function json(req: Request, status: number, payload: unknown, extraHeaders: HeadersInit = {}): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      ...corsHeaders(req),
      ...extraHeaders,
    },
  });
}

export function fail(req: Request, status: number, error: string, message: string, extra: Record<string, unknown> = {}): Response {
  return json(req, status, { error, message, ...extra });
}

export function options(req: Request, methods?: string): Response {
  return new Response(null, { status: 204, headers: corsHeaders(req, methods) });
}

export function isOriginAllowed(req: Request): boolean {
  return Boolean(allowedOrigin(req));
}

