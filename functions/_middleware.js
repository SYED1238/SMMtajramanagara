/**
 * Cloudflare Pages Middleware for SMM Taj Imperia (Ramanagara)
 * Handles clean HTML aliases (/poster, /rider-qr, /rider-apk), API 404 JSON responses,
 * and X-Robots-Tag noindex headers for /api/* routes.
 */

const KNOWN_API_ROUTES = new Set([
  '/api/admin-auth',
  '/api/admin-store',
  '/api/cashfree-create-order',
  '/api/cashfree-generate-qr',
  '/api/cashfree-payout',
  '/api/cashfree-webhook',
  '/api/checkout',
  '/api/customer-email',
  '/api/delete-account',
  '/api/inventory',
  '/api/ola-maps',
  '/api/order-action',
  '/api/push-subscribe',
  '/api/r2-audio',
  '/api/r2-delete',
  '/api/r2-image',
  '/api/r2-list',
  '/api/r2-upload',
  '/api/r2-video'
]);

const CLEAN_ALIAS_PATHS = {
  '/poster': ['/qr-standee', '/qr-standee.html'],
  '/rider-qr': ['/rider-qr-standee', '/rider-qr-standee.html'],
  '/rider-apk': ['/rider-qr-standee', '/rider-qr-standee.html']
};

const API_SECURITY_HEADERS = {
  'Strict-Transport-Security': 'max-age=31536000; includeSubDomains; preload',
  'X-Content-Type-Options': 'nosniff',
  'X-Robots-Tag': 'noindex, nofollow',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'strict-origin-when-cross-origin'
};

function withApiSecurityHeaders(response) {
  if (!(response instanceof Response)) return response;
  const headers = new Headers(response.headers);
  for (const [key, value] of Object.entries(API_SECURITY_HEADERS)) {
    headers.set(key, value);
  }
  const body = (response.status === 204 || response.status === 304) ? null : response.body;
  return new Response(body, {
    status: response.status,
    statusText: response.statusText,
    headers
  });
}

export async function onRequest(context) {
  const { request, env, next } = context;
  const url = new URL(request.url);
  const cleanPath = url.pathname.replace(/\/+$/, '') || '/';

  if (cleanPath.startsWith('/api/')) {
    if (!KNOWN_API_ROUTES.has(cleanPath)) {
      return withApiSecurityHeaders(new Response(JSON.stringify({ error: `API route not found: ${cleanPath}` }), {
        status: 404,
        headers: {
          'Content-Type': 'application/json',
          'Cache-Control': 'no-store'
        }
      }));
    }

    const res = await next();
    return withApiSecurityHeaders(res);
  }

  const aliasTargets = CLEAN_ALIAS_PATHS[cleanPath];
  if (aliasTargets && env?.ASSETS) {
    for (const targetPath of aliasTargets) {
      const targetUrl = new URL(url.toString());
      targetUrl.pathname = targetPath;
      const assetRes = await env.ASSETS.fetch(new Request(targetUrl.toString(), request));
      if (assetRes.ok) {
        return assetRes;
      }
    }
  }

  if (url.pathname.startsWith('/assets/')) {
    const res = await next();
    const contentType = (res.headers.get('content-type') || '').toLowerCase();
    if (res.status === 200 && contentType.includes('text/html')) {
      return new Response('Static asset not found', {
        status: 404,
        headers: {
          'Content-Type': 'text/plain; charset=utf-8',
          'Cache-Control': 'no-store'
        }
      });
    }
    return res;
  }

  return next();
}
