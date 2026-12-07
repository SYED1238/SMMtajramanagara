/**
 * Cloudflare Pages / Workers Customer Account Deletion Endpoint
 * POST /api/delete-account
 *
 * Parity partner: api/delete-account.js
 * Core shared logic: functions/api/_accountDeletion.js
 */
import { hydrateEnv } from './_adapter.js';
import { handleAccountDeletionRequest } from './_accountDeletion.js';
import { invalidateOrderActionMemoryCache, purgeKitchenPollEdgeCache } from './order-action.js';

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

  const result = await handleAccountDeletionRequest({
    method,
    req: request,
    headers: request?.headers || {},
    body: parsedBody,
    requestUrl: request?.url || '',
    env: context?.env || (typeof process !== 'undefined' ? process.env : {}),
    onMutationSuccess: async () => {
      invalidateOrderActionMemoryCache();
      await purgeKitchenPollEdgeCache(request, context);
    }
  });

  const headers = new Headers(result.headers || {});
  if (result.body === null || result.body === undefined) {
    return new Response(null, {
      status: result.status,
      headers
    });
  }

  if (!headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }

  return new Response(JSON.stringify(result.body), {
    status: result.status,
    headers
  });
}
