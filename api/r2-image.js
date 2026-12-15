import crypto from 'crypto';
import https from 'https';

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

const ALLOWED_EXPLICIT_KEYS = new Set([]);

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
  return hmac(kService, 'aws4_request');
}

/**
 * AWS Signature Version 4 RFC 3986 URI encoding
 * Requires ( to be %28 and ) to be %29, preserving forward slashes
 */
function awsUriEncode(str) {
  return encodeURIComponent(str).replace(/[!'()*]/g, c => '%' + c.charCodeAt(0).toString(16).toUpperCase()).replace(/%2F/g, '/');
}

export default async function handler(req, res) {
  try {
    if (req.method === 'OPTIONS') {
      res.setHeader('Allow', 'GET, HEAD, OPTIONS');
      res.setHeader('Access-Control-Allow-Methods', 'GET, HEAD, OPTIONS');
      res.setHeader('Access-Control-Allow-Origin', '*');
      return res.status(200).end();
    }

  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.setHeader('Allow', 'GET, HEAD, OPTIONS');
    return res.status(405).json({ error: 'Method Not Allowed' });
  }

  const { key } = req.query;
  if (!key || typeof key !== 'string') {
    return res.status(400).json({ error: 'Missing image key parameter' });
  }

  let decodedKey = '';
  try {
    decodedKey = decodeURIComponent(key.trim());
  } catch {
    return res.status(400).json({ error: 'Invalid image key encoding' });
  }

  // Security: Prevent directory traversal or URI manipulation - only serve public dish, category, corner, profile, homepage & explicitly allowlisted images
  const cleanKey = decodedKey.replace(/^\/+/, '');
  const isAllowedFolder = cleanKey.startsWith('menu/') || cleanKey.startsWith('dishes/') || cleanKey.startsWith('categories/') || cleanKey.startsWith('corners/') || cleanKey.startsWith('profile/') || cleanKey.startsWith('homepage/');
  const isAllowedExplicit = ALLOWED_EXPLICIT_KEYS.has(cleanKey);
  if (
    (!isAllowedFolder && !isAllowedExplicit) ||
    key.includes('\0') || decodedKey.includes('\0') ||
    key.includes('\\') || decodedKey.includes('\\') ||
    key.includes('..') || cleanKey.includes('..') ||
    cleanKey.includes('%') || cleanKey.includes('//') || cleanKey.includes('/./') ||
    cleanKey.endsWith('/') ||
    /\.(svg|html?|xhtml|xml|js|mjs)$/i.test(cleanKey) ||
    !/^[a-zA-Z0-9_\-./() ]+$/.test(cleanKey)
  ) {
    return res.status(400).json({ error: 'Invalid image key' });
  }

  const R2_CONFIG = getR2Config(req.__testEnv || process.env);
  if (!R2_CONFIG.ACCESS_KEY_ID || !R2_CONFIG.SECRET_ACCESS_KEY || !R2_CONFIG.HOST || !R2_CONFIG.BUCKET_NAME) {
    return res.status(503).json({ error: 'Storage credentials not configured' });
  }

  const date = new Date();
  const amzDate = date.toISOString().replace(/[:-]|\.\d{3}/g, '');
  const dateStamp = amzDate.substring(0, 8);
  const credentialScope = `${dateStamp}/${R2_CONFIG.REGION}/${R2_CONFIG.SERVICE}/aws4_request`;

  const canonicalUri = `/${R2_CONFIG.BUCKET_NAME}/${awsUriEncode(cleanKey)}`;
  const payloadHash = sha256Hex('');

  const canonicalHeaders = `host:${R2_CONFIG.HOST}\nx-amz-content-sha256:${payloadHash}\nx-amz-date:${amzDate}\n`;
  const signedHeaders = 'host;x-amz-content-sha256;x-amz-date';

  const reqMethod = req.method === 'HEAD' ? 'HEAD' : 'GET';
  const canonicalRequest = `${reqMethod}\n${canonicalUri}\n\n${canonicalHeaders}\n${signedHeaders}\n${payloadHash}`;
  const stringToSign = `AWS4-HMAC-SHA256\n${amzDate}\n${credentialScope}\n${sha256Hex(canonicalRequest)}`;

  const signingKey = getSigningKey(R2_CONFIG.SECRET_ACCESS_KEY, dateStamp, R2_CONFIG.REGION, R2_CONFIG.SERVICE);
  const signature = crypto.createHmac('sha256', signingKey).update(stringToSign).digest('hex');

  const authorizationHeader = `AWS4-HMAC-SHA256 Credential=${R2_CONFIG.ACCESS_KEY_ID}/${credentialScope}, SignedHeaders=${signedHeaders}, Signature=${signature}`;

  const options = {
    hostname: R2_CONFIG.HOST,
    path: canonicalUri,
    method: reqMethod,
    headers: {
      'host': R2_CONFIG.HOST,
      'x-amz-date': amzDate,
      'x-amz-content-sha256': payloadHash,
      'Authorization': authorizationHeader
    }
  };

  return new Promise((resolve) => {
    const r2Req = https.request(options, (r2Res) => {
      if (r2Res.statusCode >= 200 && r2Res.statusCode < 300) {
        const upstreamCt = String(r2Res.headers['content-type'] || '').split(';')[0].trim().toLowerCase();
        if (upstreamCt && /(?:html|svg|xml|javascript|ecmascript)/.test(upstreamCt)) {
          r2Res.resume();
          if (!res.headersSent) {
            res.setHeader('X-Content-Type-Options', 'nosniff');
            res.status(415).json({ error: 'Unsupported image content type' });
          }
          return resolve();
        }
        const safeContentType = upstreamCt.startsWith('image/') ? upstreamCt : 'image/jpeg';
        if (!res.headersSent) {
          res.setHeader('Content-Type', safeContentType);
          res.setHeader('X-Content-Type-Options', 'nosniff');
          res.setHeader('Content-Security-Policy', "default-src 'none'; sandbox");
          res.setHeader('Access-Control-Allow-Origin', '*');
          if (r2Res.headers['content-length']) {
            res.setHeader('Content-Length', r2Res.headers['content-length']);
          }
          if (r2Res.headers['etag']) {
            res.setHeader('ETag', r2Res.headers['etag']);
          }
          // Cache-Control: 1-year browser & Global Edge CDN cache
          res.setHeader('Cache-Control', 'public, max-age=31536000, s-maxage=31536000, immutable');
          res.setHeader('CDN-Cache-Control', 'public, s-maxage=31536000, immutable');
          res.setHeader('Vercel-CDN-Cache-Control', 'public, s-maxage=31536000, immutable');
          res.status(r2Res.statusCode);
        }
        if (req.method === 'HEAD') {
          r2Res.resume();
          res.end();
          return resolve();
        }
        r2Res.pipe(res);
        r2Res.on('end', () => resolve());
        r2Res.on('error', (err) => {
          console.error('[R2 Image Stream Pipe Error]:', err);
          if (!res.headersSent) {
            res.status(502).json({ error: 'Stream error while retrieving image' });
          }
          resolve();
        });
      } else {
        r2Res.resume();
        if (!res.headersSent) {
          res.status(r2Res.statusCode || 404).json({ error: 'Image not found in storage' });
        }
        resolve();
      }
    });

    r2Req.setTimeout(8000, () => {
      r2Req.destroy(new Error('Cloudflare R2 image retrieval timeout (8s)'));
    });

    r2Req.on('error', (err) => {
      console.error('[R2 Image Proxy Error]:', err);
      if (!res.headersSent) {
        res.status(502).json({ error: 'Failed to retrieve image from storage' });
      }
      resolve();
    });

    req.on('close', () => {
      r2Req.destroy();
      resolve();
    });

    r2Req.end();
  });
  } catch (err) {
    console.error('[R2 Image Uncaught Error]:', err);
    if (!res.headersSent) {
      return res.status(500).json({ error: 'Internal server error processing image request' });
    }
  }
}
