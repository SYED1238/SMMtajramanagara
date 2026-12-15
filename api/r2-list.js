import crypto from 'crypto';
import https from 'https';
import { verifyAdminToken, isOriginAllowed } from './_auth.js';

const ALLOWED_LIST_PREFIXES = ['menu/', 'dishes/', 'categories/', 'corners/', 'profile/', 'homepage/', 'audio/', 'sounds/', 'videos/'];

function getR2Config(env = null) {
  const e = env || (typeof process !== 'undefined' ? process.env : {});
  const ACCOUNT_ID = e?.R2_ACCOUNT_ID || '';
  const HOST = e?.R2_HOST || (ACCOUNT_ID ? `${ACCOUNT_ID}.r2.cloudflarestorage.com` : '');
  const BUCKET_NAME = e?.R2_BUCKET_NAME || '';
  const ACCESS_KEY_ID = e?.R2_ACCESS_KEY_ID || '';
  const SECRET_ACCESS_KEY = e?.R2_SECRET_ACCESS_KEY || '';
  const PUBLIC_DOMAIN = (e?.VITE_R2_PUBLIC_URL || e?.R2_PUBLIC_URL || e?.VITE_R2_PUBLIC_DOMAIN || e?.R2_PUBLIC_DOMAIN || '').replace(/\/$/, '');
  const REGION = e?.R2_REGION || 'auto';
  return {
    HOST,
    BUCKET_NAME,
    ACCESS_KEY_ID,
    SECRET_ACCESS_KEY,
    PUBLIC_DOMAIN,
    REGION,
    SERVICE: 's3'
  };
}

function hmac(key, string) {
  return crypto.createHmac('sha256', key).update(string).digest();
}

function sha256Hex(data) {
  return crypto.createHash('sha256').update(data).digest('hex');
}

function getSigningKey(secretKey, dateStamp, region, service) {
  const kDate = hmac('AWS4' + secretKey, dateStamp);
  const kRegion = hmac(kDate, region);
  const kService = hmac(kRegion, service);
  const kSigning = hmac(kService, 'aws4_request');
  return kSigning;
}

function awsUriEncode(str) {
  return encodeURIComponent(str).replace(/[!'()*]/g, c => '%' + c.charCodeAt(0).toString(16).toUpperCase());
}

function generatePresignedGetUrl(key, r2Config) {
  if (r2Config.PUBLIC_DOMAIN) {
    return `${r2Config.PUBLIC_DOMAIN}/${awsUriEncode(key).replace(/%2F/g, '/')}`;
  }
  return `/api/r2-image?key=${encodeURIComponent(key)}`;
}

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');

  const env = req.__testEnv || process.env;
  const origin = req.headers.origin;
  if (origin && isOriginAllowed(origin, env)) {
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Access-Control-Allow-Credentials', 'true');
  }

  if (req.method === 'OPTIONS') {
    res.setHeader('Access-Control-Allow-Methods', 'GET, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization, x-admin-token');
    return res.status(200).end();
  }

  if (req.method !== 'GET') {
    res.setHeader('Allow', 'GET, OPTIONS');
    return res.status(405).json({ error: 'Method not allowed' });
  }

  // Verify cryptographically signed admin session token
  const auth = verifyAdminToken(req, env);
  if (!auth.valid) {
    return res.status(401).json({ error: auth.error || 'Unauthorized: Admin session required to list storage objects' });
  }

  const R2_CONFIG = getR2Config(env);
  if (!R2_CONFIG.ACCESS_KEY_ID || !R2_CONFIG.SECRET_ACCESS_KEY || !R2_CONFIG.HOST || !R2_CONFIG.BUCKET_NAME) {
    return res.status(503).json({ error: 'R2 storage credentials not configured on server', files: [] });
  }

  try {
    // Extract and sanitize folder prefix query parameter (defaults to 'dishes/')
    const requestedPrefix = (req.query && typeof req.query.prefix === 'string' ? req.query.prefix : '') ||
      (req.url && req.url.includes('?') ? (new URL(req.url, 'http://localhost')).searchParams.get('prefix') : '') ||
      'dishes/';

    const trimmedPrefix = String(requestedPrefix).trim().replace(/^\/+/, '');
    if (trimmedPrefix.includes('..') || trimmedPrefix.includes('\\') || trimmedPrefix.includes('\0') || trimmedPrefix.includes('%')) {
      return res.status(400).json({ error: 'Invalid prefix: path traversal detected', files: [] });
    }
    let sanitizedPrefix = trimmedPrefix.replace(/[^a-zA-Z0-9_\-/]/g, '').replace(/\/+/g, '/');
    if (!sanitizedPrefix) {
      sanitizedPrefix = 'dishes/';
    } else if (!sanitizedPrefix.endsWith('/')) {
      sanitizedPrefix += '/';
    }
    if (!ALLOWED_LIST_PREFIXES.some(p => sanitizedPrefix.startsWith(p))) {
      return res.status(400).json({ error: 'Invalid prefix: listing restricted to media asset folders', files: [] });
    }

    const date = new Date();
    const amzDate = date.toISOString().replace(/[:-]|\.\d{3}/g, '');
    const dateStamp = amzDate.substring(0, 8);
    const credentialScope = `${dateStamp}/${R2_CONFIG.REGION}/${R2_CONFIG.SERVICE}/aws4_request`;

    const canonicalUri = `/${R2_CONFIG.BUCKET_NAME}`;
    const canonicalQueryString = `list-type=2&prefix=${encodeURIComponent(sanitizedPrefix)}`;
    const payloadHash = sha256Hex('');

    const canonicalHeaders = `host:${R2_CONFIG.HOST}\nx-amz-content-sha256:${payloadHash}\nx-amz-date:${amzDate}\n`;
    const signedHeaders = 'host;x-amz-content-sha256;x-amz-date';

    const canonicalRequest = `GET\n${canonicalUri}\n${canonicalQueryString}\n${canonicalHeaders}\n${signedHeaders}\n${payloadHash}`;
    const stringToSign = `AWS4-HMAC-SHA256\n${amzDate}\n${credentialScope}\n${sha256Hex(canonicalRequest)}`;

    const signingKey = getSigningKey(R2_CONFIG.SECRET_ACCESS_KEY, dateStamp, R2_CONFIG.REGION, R2_CONFIG.SERVICE);
    const signature = crypto.createHmac('sha256', signingKey).update(stringToSign).digest('hex');

    const authorizationHeader = `AWS4-HMAC-SHA256 Credential=${R2_CONFIG.ACCESS_KEY_ID}/${credentialScope}, SignedHeaders=${signedHeaders}, Signature=${signature}`;

    const listOptions = {
      hostname: R2_CONFIG.HOST,
      path: `${canonicalUri}?${canonicalQueryString}`,
      method: 'GET',
      headers: {
        'host': R2_CONFIG.HOST,
        'x-amz-date': amzDate,
        'x-amz-content-sha256': payloadHash,
        'Authorization': authorizationHeader
      }
    };

    return new Promise((resolve) => {
      const r2Req = https.request(listOptions, (r2Res) => {
        let body = '';
        r2Res.on('data', c => body += c);
        r2Res.on('end', () => {
          if (r2Res.statusCode < 200 || r2Res.statusCode >= 300) {
            res.setHeader('Content-Type', 'application/json');
            res.status(502).json({ error: 'Upstream R2 error', statusCode: r2Res.statusCode });
            return resolve();
          }

          const keys = [];
          const regex = /<Key>([^<]+)<\/Key>/g;
          let match;
          while ((match = regex.exec(body)) !== null) {
            const k = match[1]
              .replace(/&amp;/g, '&')
              .replace(/&apos;/g, "'")
              .replace(/&#39;/g, "'")
              .replace(/&quot;/g, '"')
              .replace(/&lt;/g, '<')
              .replace(/&gt;/g, '>');
            if (k.startsWith(sanitizedPrefix)) {
              keys.push(k);
            }
          }

          const files = keys.map(k => ({
            name: k.split('/').pop(),
            key: k,
            url: generatePresignedGetUrl(k, R2_CONFIG),
            directUrl: generatePresignedGetUrl(k, R2_CONFIG)
          }));

          res.setHeader('Content-Type', 'application/json');
          res.status(200).json({ files });
          resolve();
        });
      });

      r2Req.on('error', (err) => {
        res.status(500).json({ error: err.message });
        resolve();
      });

      r2Req.end();
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
}
