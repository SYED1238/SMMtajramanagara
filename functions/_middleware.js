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
  '/api/delete-account',
  '/api/ola-maps',
  '/api/order-action',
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

export async function onRequest(context) {
  const { request, env, next } = context;
  const url = new URL(request.url);
  const cleanPath = url.pathname.replace(/\/+$/, '') || '/';

  if (cleanPath.startsWith('/api/')) {
    if (!KNOWN_API_ROUTES.has(cleanPath)) {
      return new Response(JSON.stringify({ error: `API route not found: ${cleanPath}` }), {
        status: 404,
        headers: {
          'Content-Type': 'application/json',
          'X-Robots-Tag': 'noindex, nofollow'
        }
      });
    }

    const res = await next();
    const out = new Response(res.body, res);
    out.headers.set('X-Robots-Tag', 'noindex, nofollow');
    return out;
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

  return next();
}
