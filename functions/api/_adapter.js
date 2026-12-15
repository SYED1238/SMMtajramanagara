/**
 * Cloudflare Worker / Pages Functions Request/Response & Environment Adapter
 * SMM Taj Imperia — Standardized Web Request handling, CORS resolution, and env hydration.
 */

import {
  PROD_ALLOWED_ORIGINS,
  DEV_ALLOWED_ORIGINS,
  ALLOWED_ORIGINS,
  isOriginAllowed
} from './_auth.js';

export {
  PROD_ALLOWED_ORIGINS,
  DEV_ALLOWED_ORIGINS,
  ALLOWED_ORIGINS,
  isOriginAllowed
};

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

export function handleCors(request, allowedMethods = 'POST, OPTIONS', extraHeaders = '', env = null) {
  const origin = request.headers.get('origin');
  const headers = new Headers();
  if (origin && isOriginAllowed(origin, env)) {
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
