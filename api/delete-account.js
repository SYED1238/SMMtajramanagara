/**
 * Node / Vercel Serverless Customer Account Deletion Endpoint
 * POST /api/delete-account
 *
 * Parity partner: functions/api/delete-account.js
 * Core shared logic: api/_accountDeletion.js
 */
import { handleAccountDeletionRequest } from './_accountDeletion.js';
import { invalidateOrderActionMemoryCache, purgeKitchenPollEdgeCache } from './order-action.js';

async function readNodeRequestBody(req) {
  if (req?.body !== undefined && req?.body !== null) {
    if (typeof req.body === 'string') {
      try {
        return JSON.parse(req.body);
      } catch {
        return {};
      }
    }
    if (typeof req.body === 'object') {
      return req.body;
    }
  }

  const method = String(req?.method || 'GET').toUpperCase();
  if (method === 'GET' || method === 'HEAD' || method === 'OPTIONS') {
    return {};
  }

  if (req && typeof req.on === 'function' && !req.readableEnded) {
    const raw = await new Promise((resolve) => {
      let data = '';
      req.on('data', (chunk) => {
        data += chunk;
        if (data.length > 1024 * 64) {
          resolve('');
        }
      });
      req.on('end', () => resolve(data));
      req.on('error', () => resolve(''));
    });
    if (raw) {
      try {
        return JSON.parse(raw);
      } catch {
        return {};
      }
    }
  }

  return {};
}

export default async function handler(req, res) {
  const parsedBody = await readNodeRequestBody(req);
  const proto = req?.headers?.['x-forwarded-proto'] || 'https';
  const host = req?.headers?.host || 'smmtaj-ramanagara.foodbliz.in';
  const rawUrl = req?.url || '/api/delete-account';
  const requestUrl = rawUrl.startsWith('http') ? rawUrl : `${proto}://${host}${rawUrl}`;

  const result = await handleAccountDeletionRequest({
    method: req?.method || 'GET',
    req,
    headers: req?.headers || {},
    body: parsedBody,
    requestUrl,
    env: typeof process !== 'undefined' ? process.env : {},
    onMutationSuccess: async () => {
      invalidateOrderActionMemoryCache();
      await purgeKitchenPollEdgeCache(req, null);
    }
  });

  if (result.headers && typeof result.headers === 'object') {
    for (const [k, v] of Object.entries(result.headers)) {
      if (v !== undefined && v !== null) {
        res.setHeader(k, v);
      }
    }
  }

  if (result.body === null || result.body === undefined) {
    return res.status(result.status).end();
  }
  return res.status(result.status).json(result.body);
}
