/**
 * Cloudflare Worker Entrypoint for SMM Taj Imperia (Ramanagara)
 * Routes /api/* to server handlers, maps clean portal/compliance URLs, and serves static assets via env.ASSETS.
 */
import { onRequest as adminAuth } from './functions/api/admin-auth.js';
import { onRequest as adminStore } from './functions/api/admin-store.js';
import { onRequest as cashfreeCreateOrder } from './functions/api/cashfree-create-order.js';
import { onRequest as cashfreeGenerateQr } from './functions/api/cashfree-generate-qr.js';
import { onRequest as cashfreePayout } from './functions/api/cashfree-payout.js';
import { onRequest as cashfreeWebhook } from './functions/api/cashfree-webhook.js';
import { onRequest as checkout } from './functions/api/checkout.js';
import { onRequest as customerEmail } from './functions/api/customer-email.js';
import { onRequest as dineIn } from './functions/api/dine-in.js';
import { onRequest as inventory } from './functions/api/inventory.js';
import { onRequest as olaMaps } from './functions/api/ola-maps.js';
import { onRequest as orderAction } from './functions/api/order-action.js';
import { onRequest as parcel } from './functions/api/parcel.js';
import { onRequest as pushSubscribe } from './functions/api/push-subscribe.js';
import { onRequest as r2Audio } from './functions/api/r2-audio.js';
import { onRequest as deleteAccount } from './functions/api/delete-account.js';
import { onRequest as r2Delete } from './functions/api/r2-delete.js';
import { onRequest as r2Image } from './functions/api/r2-image.js';
import { onRequest as r2List } from './functions/api/r2-list.js';
import { onRequest as r2Upload } from './functions/api/r2-upload.js';
import { onRequest as r2Video } from './functions/api/r2-video.js';

const API_ROUTES = {
  '/api/admin-auth': adminAuth,
  '/api/admin-store': adminStore,
  '/api/cashfree-create-order': cashfreeCreateOrder,
  '/api/cashfree-generate-qr': cashfreeGenerateQr,
  '/api/cashfree-payout': cashfreePayout,
  '/api/cashfree-webhook': cashfreeWebhook,
  '/api/checkout': checkout,
  '/api/customer-email': customerEmail,
  '/api/delete-account': deleteAccount,
  '/api/dine-in': dineIn,
  '/api/inventory': inventory,
  '/api/ola-maps': olaMaps,
  '/api/order-action': orderAction,
  '/api/parcel': parcel,
  '/api/push-subscribe': pushSubscribe,
  '/api/r2-audio': r2Audio,
  '/api/r2-delete': r2Delete,
  '/api/r2-image': r2Image,
  '/api/r2-list': r2List,
  '/api/r2-upload': r2Upload,
  '/api/r2-video': r2Video
};

const CLEAN_HTML_ROUTES = {
  '/admin': '/admin.html',
  '/waiter': '/waiter.html',
  '/kitchen-in': '/kitchen-in.html',
  '/owner': '/owner.html',
  '/delivery': '/delivery.html',
  '/corner': '/corner.html',
  '/about': '/about.html',
  '/contact': '/contact.html',
  '/pricing': '/pricing.html',
  '/terms': '/terms.html',
  '/privacy': '/privacy.html',
  '/refund': '/refund.html',
  '/shipping': '/shipping.html',
  '/delete-account': '/delete-account.html',
  '/poster': '/qr-standee.html',
  '/rider-qr': '/rider-qr-standee.html',
  '/rider-apk': '/rider-qr-standee.html'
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

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    const cleanPath = url.pathname.replace(/\/+$/, '') || '/';
    const handler = API_ROUTES[cleanPath];

    if (handler) {
      const response = await handler({
        request,
        env,
        ctx,
        waitUntil: (promise) => {
          if (ctx && typeof ctx.waitUntil === 'function') {
            ctx.waitUntil(promise);
          }
        },
        next: () => (env?.ASSETS ? env.ASSETS.fetch(request) : new Response('Not found', { status: 404 }))
      });

      return withApiSecurityHeaders(response);
    }

    if (cleanPath.startsWith('/api/')) {
      return withApiSecurityHeaders(new Response(JSON.stringify({ error: `API route not found: ${cleanPath}` }), {
        status: 404,
        headers: {
          'Content-Type': 'application/json',
          'Cache-Control': 'no-store'
        }
      }));
    }

    if (url.pathname.startsWith('/menu/')) {
      let decodedPath = null;
      try {
        decodedPath = decodeURIComponent(url.pathname);
      } catch {
        decodedPath = null;
      }
      const rel = decodedPath && decodedPath.startsWith('/menu/') ? decodedPath.slice('/menu/'.length) : '';
      const isValidMenuPath = Boolean(
        decodedPath &&
        rel &&
        rel.length <= 256 &&
        !url.pathname.includes('\0') &&
        !decodedPath.includes('\0') &&
        !url.pathname.includes('\\') &&
        !decodedPath.includes('\\') &&
        !url.pathname.includes('..') &&
        !decodedPath.includes('..') &&
        !rel.includes('%') &&
        !rel.includes('//') &&
        !decodedPath.includes('/./') &&
        /^[a-zA-Z0-9_\-./() ]+$/.test(rel) &&
        !rel.startsWith('/') &&
        !rel.endsWith('/') &&
        /\.(?:svg|html?|xhtml|xml|js|mjs)$/i.test(rel) === false
      );
      if (!isValidMenuPath) {
        return new Response(JSON.stringify({ error: 'Invalid menu asset path' }), {
          status: 400,
          headers: {
            'Content-Type': 'application/json',
            'X-Content-Type-Options': 'nosniff',
            'Cache-Control': 'no-store'
          }
        });
      }
      const encodedRel = rel.split('/').map(encodeURIComponent).join('/');
      const r2Base = String(env?.VITE_R2_PUBLIC_URL || env?.R2_PUBLIC_URL || 'https://pub-b0b0f422540f4cb688789661718a9dd5.r2.dev').replace(/\/+$/, '');
      const r2Res = await fetch(`${r2Base}/menu/${encodedRel}`, {
        headers: { 'User-Agent': 'SMMTajWorker/1.0' }
      }).catch(() => null);
      if (r2Res && r2Res.ok) {
        const ct = String(r2Res.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
        if (ct && /(?:html|svg|xml|javascript|ecmascript)/.test(ct)) {
          return new Response(JSON.stringify({ error: 'Unsupported asset content type' }), {
            status: 415,
            headers: {
              'Content-Type': 'application/json',
              'X-Content-Type-Options': 'nosniff',
              'Cache-Control': 'no-store'
            }
          });
        }
        const safeHeaders = new Headers(r2Res.headers);
        safeHeaders.set('X-Content-Type-Options', 'nosniff');
        safeHeaders.set('Content-Security-Policy', "default-src 'none'; sandbox");
        return new Response(r2Res.body, { status: r2Res.status, headers: safeHeaders });
      }
      if (env && env.ASSETS) {
        const assetUrl = new URL(url.origin);
        assetUrl.pathname = `/images/${encodedRel}`;
        const localAssetRes = await env.ASSETS.fetch(new Request(assetUrl.toString(), { method: request.method }));
        if (localAssetRes.ok) return localAssetRes;
      }
    }

    if (url.pathname.startsWith('/assets/') && env?.ASSETS) {
      const assetResponse = await env.ASSETS.fetch(request);
      const contentType = (assetResponse.headers.get('content-type') || '').toLowerCase();
      if (assetResponse.status === 200 && contentType.includes('text/html')) {
        return new Response('Static asset not found', {
          status: 404,
          headers: {
            'Content-Type': 'text/plain; charset=utf-8',
            'Cache-Control': 'no-store'
          }
        });
      }
      return assetResponse;
    }

    if (env && env.ASSETS) {
      const mappedHtml = CLEAN_HTML_ROUTES[cleanPath];
      if (mappedHtml) {
        const mappedUrl = new URL(url.toString());
        mappedUrl.pathname = mappedHtml;
        const assetRes = await env.ASSETS.fetch(new Request(mappedUrl.toString(), request));
        if (['/admin', '/waiter', '/kitchen-in', '/owner', '/delivery', '/corner'].includes(cleanPath)) {
          const out = new Response(assetRes.body, assetRes);
          out.headers.set('X-Robots-Tag', 'noindex, nofollow');
          return out;
        }
        return assetRes;
      }
      return env.ASSETS.fetch(request);
    }

    return new Response('Assets binding not configured', { status: 404 });
  }
};
