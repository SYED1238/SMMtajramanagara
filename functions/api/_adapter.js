/**
 * Cloudflare Worker / Pages Functions Request/Response & Environment Adapter
 * SMM Taj Imperia — Standardized Web Request handling, CORS resolution, and env hydration.
 */

export const ALLOWED_ORIGINS = [
  'https://smmtaj-ramanagara.foodbliz.in',
  'https://smmtaj-ramanagara.pages.dev',
  'https://smm-taj.foodbliz01.workers.dev',
  'https://smmtaj-ramanagara.motionauralis.workers.dev',
  'http://localhost:5173',
  'http://127.0.0.1:5173',
  'http://localhost:4173',
  'http://127.0.0.1:4173',
  'http://localhost:3000',
  'http://localhost:8788',
  'http://127.0.0.1:8788'
];

export function isOriginAllowed(origin) {
  if (!origin) return false;
  if (ALLOWED_ORIGINS.includes(origin)) return true;
  try {
    const url = new URL(origin);
    const host = url.hostname.toLowerCase();
    if (
      host === 'smmtaj-ramanagara.foodbliz.in' ||
      host === 'smmtaj-ramanagara.pages.dev' ||
      host.endsWith('.smmtaj-ramanagara.pages.dev') ||
      host === 'smm-taj.foodbliz01.workers.dev' ||
      host === 'smmtaj-ramanagara.motionauralis.workers.dev' ||
      host === 'localhost' ||
      host === '127.0.0.1'
    ) {
      return true;
    }
  } catch {}
  return false;
}

export function hydrateEnv(context) {
  if (context && context.env && typeof process !== 'undefined' && process.env) {
    for (const [k, v] of Object.entries(context.env)) {
      if (typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean') {
        process.env[k] = String(v);
      }
    }
  }
}

export function getClientIp(request) {
  if (!request) return '';
  return (
    request.headers.get('cf-connecting-ip') ||
    request.headers.get('x-real-ip') ||
    request.headers.get('x-forwarded-for')?.split(',')[0]?.trim() ||
    ''
  );
}

export function jsonResponse(data, status = 200, customHeaders = {}) {
  const headers = new Headers({
    'Content-Type': 'application/json',
    'Cache-Control': 'no-store, no-cache, must-revalidate'
  });
  if (customHeaders) {
    const entries = (typeof customHeaders?.entries === 'function')
      ? customHeaders.entries()
      : Object.entries(customHeaders);
    for (const [k, v] of entries) {
      if (v !== undefined && v !== null) {
        headers.set(k, v);
      }
    }
  }
  return new Response(JSON.stringify(data), { status, headers });
}

export function handleCors(request, allowedMethods = 'POST, OPTIONS', extraHeaders = '') {
  const origin = request.headers.get('origin');
  const headers = new Headers();
  if (origin && isOriginAllowed(origin)) {
    headers.set('Access-Control-Allow-Origin', origin);
    headers.set('Access-Control-Allow-Methods', allowedMethods);
    const allowHeaders = extraHeaders
      ? `Content-Type, Authorization, x-admin-token, ${extraHeaders}`
      : 'Content-Type, Authorization, x-admin-token';
    headers.set('Access-Control-Allow-Headers', allowHeaders);
    headers.set('Access-Control-Allow-Credentials', 'true');
  }
  return headers;
}
