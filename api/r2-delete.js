import crypto from 'crypto';
import https from 'https';
import { verifyAdminToken, isOriginAllowed } from './_auth.js';

function getR2Config(env = null) {
  const e = env || (typeof process !== 'undefined' ? process.env : {});
  const ACCOUNT_ID = e?.R2_ACCOUNT_ID || '';
  const HOST = e?.R2_HOST || (ACCOUNT_ID ? `${ACCOUNT_ID}.r2.cloudflarestorage.com` : '');
  const BUCKET_NAME = e?.R2_BUCKET_NAME || '';
  const ACCESS_KEY_ID = e?.R2_ACCESS_KEY_ID || '';
  const SECRET_ACCESS_KEY = e?.R2_SECRET_ACCESS_KEY || '';
  const REGION = e?.R2_REGION || 'auto';
  return {
    HOST,
    BUCKET_NAME,
    ACCESS_KEY_ID,
    SECRET_ACCESS_KEY,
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
  return encodeURIComponent(str).replace(/[!'()*]/g, c => '%' + c.charCodeAt(0).toString(16).toUpperCase()).replace(/%2F/g, '/');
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
    res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization, x-admin-token');
    return res.status(200).end();
  }

  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST, OPTIONS');
    return res.status(405).json({ error: 'Method not allowed' });
  }

  // Verify cryptographically signed admin session token
  const auth = verifyAdminToken(req, env);
  if (!auth.valid) {
    return res.status(401).json({ error: auth.error || 'Unauthorized: Admin session required' });
  }

  let body = req.body;
  if (typeof body === 'string') {
    try {
      body = JSON.parse(body);
    } catch {
      body = {};
    }
  }

  const rawKey = body?.key;
  if (!rawKey || typeof rawKey !== 'string') {
    return res.status(400).json({ error: 'Image key is required' });
  }

  let decodedKey = '';
  try {
    decodedKey = decodeURIComponent(rawKey.trim());
  } catch {
    return res.status(400).json({ error: 'Invalid key encoding' });
  }

  // Sanitize key: ensure only valid dishes/*, menu/*, categories/* or corners/* can be deleted
  const cleanKey = decodedKey.replace(/^\/+/, '');
  const hasAllowedFolder = cleanKey.startsWith('menu/') || cleanKey.startsWith('dishes/') || cleanKey.startsWith('categories/') || cleanKey.startsWith('corners/');
  if (
    !hasAllowedFolder ||
    rawKey.includes('\0') || decodedKey.includes('\0') ||
    rawKey.includes('\\') || decodedKey.includes('\\') ||
    rawKey.includes('..') || cleanKey.includes('..') ||
    cleanKey.includes('%') || cleanKey.includes('//') || cleanKey.includes('/./') ||
    cleanKey.endsWith('/') || cleanKey.endsWith('.') ||
    !/^[a-zA-Z0-9_\-./() ]+$/.test(cleanKey)
  ) {
    return res.status(400).json({ error: 'Invalid key: deletion restricted strictly to menu/, dishes/, categories/, and corners/' });
  }

  const R2_CONFIG = getR2Config(env);
  if (!R2_CONFIG.ACCESS_KEY_ID || !R2_CONFIG.SECRET_ACCESS_KEY || !R2_CONFIG.HOST || !R2_CONFIG.BUCKET_NAME) {
    return res.status(503).json({ error: 'R2 storage credentials not configured on server' });
  }

  try {
    const date = new Date();
    const amzDate = date.toISOString().replace(/[:-]|\.\d{3}/g, '');
    const dateStamp = amzDate.substring(0, 8);
    const credentialScope = `${dateStamp}/${R2_CONFIG.REGION}/${R2_CONFIG.SERVICE}/aws4_request`;

    const encodedKey = awsUriEncode(cleanKey);
    const canonicalUri = `/${R2_CONFIG.BUCKET_NAME}/${encodedKey}`;
    const canonicalQueryString = '';
    const payloadHash = sha256Hex('');

    const canonicalHeaders = `host:${R2_CONFIG.HOST}\nx-amz-content-sha256:${payloadHash}\nx-amz-date:${amzDate}\n`;
    const signedHeaders = 'host;x-amz-content-sha256;x-amz-date';

    const canonicalRequest = `DELETE\n${canonicalUri}\n${canonicalQueryString}\n${canonicalHeaders}\n${signedHeaders}\n${payloadHash}`;
    const stringToSign = `AWS4-HMAC-SHA256\n${amzDate}\n${credentialScope}\n${sha256Hex(canonicalRequest)}`;

    const signingKey = getSigningKey(R2_CONFIG.SECRET_ACCESS_KEY, dateStamp, R2_CONFIG.REGION, R2_CONFIG.SERVICE);
    const signature = crypto.createHmac('sha256', signingKey).update(stringToSign).digest('hex');

    const authorizationHeader = `AWS4-HMAC-SHA256 Credential=${R2_CONFIG.ACCESS_KEY_ID}/${credentialScope}, SignedHeaders=${signedHeaders}, Signature=${signature}`;

    const deleteOptions = {
      hostname: R2_CONFIG.HOST,
      path: canonicalUri,
      method: 'DELETE',
      headers: {
        'host': R2_CONFIG.HOST,
        'x-amz-date': amzDate,
        'x-amz-content-sha256': payloadHash,
        'Authorization': authorizationHeader
      }
    };

    return new Promise((resolve) => {
      const r2Req = https.request(deleteOptions, (r2Res) => {
        if (r2Res.statusCode >= 200 && r2Res.statusCode < 300) {
          res.status(200).json({ success: true, deletedKey: cleanKey });
        } else {
          res.status(r2Res.statusCode || 500).json({ error: 'Delete failed' });
        }
        resolve();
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
