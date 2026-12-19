/**
 * Cloudflare Pages / Workers Parcel Management Endpoint
 * GET / POST /api/parcel
 *
 * Parity partner: api/parcel.js
 * Core shared logic: functions/api/_parcelService.js
 */
import { hydrateEnv } from './_adapter.js';
import { handleParcelRequest } from './_parcelService.js';

export async function onRequest(context) {
  hydrateEnv(context);

  const request = context?.request;
  const method = String(request?.method || 'GET').toUpperCase();

  let parsedBody = {};
  if (method === 'POST') {
    try {
      parsedBody = await request.json();
    } catch {
      parsedBody = {};
    }
  }

  const result = await handleParcelRequest({
    method,
    req: request,
    headers: request?.headers || {},
    body: parsedBody,
    requestUrl: request?.url || '',
    env: context?.env || (typeof process !== 'undefined' ? process.env : {}),
    sb: context?.sb || null
  });

  const headers = new Headers(result.headers || {});
  if (result.body === null || result.body === undefined) {
    return new Response(null, { status: result.status, headers });
  }
  if (!headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }
  return new Response(JSON.stringify(result.body), { status: result.status, headers });
}
