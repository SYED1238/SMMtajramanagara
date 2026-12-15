import crypto from 'crypto';
import https from 'https';
import { verifyAdminToken, isOriginAllowed } from './_auth.js';

export const config = {
  api: {
    bodyParser: false
  }
};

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
  return encodeURIComponent(str).replace(/[!'()*]/g, c => '%' + c.charCodeAt(0).toString(16).toUpperCase()).replace(/%2F/g, '/');
}

function generatePresignedGetUrl(key, r2Config) {
  if (r2Config.PUBLIC_DOMAIN) {
    return `${r2Config.PUBLIC_DOMAIN}/${awsUriEncode(key)}`;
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
    res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization, x-admin-token, x-key, x-filename');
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

  const R2_CONFIG = getR2Config(env);
  if (!R2_CONFIG.ACCESS_KEY_ID || !R2_CONFIG.SECRET_ACCESS_KEY || !R2_CONFIG.HOST || !R2_CONFIG.BUCKET_NAME) {
    return res.status(503).json({ error: 'R2 storage credentials not configured on server' });
  }

  // 1. Validate MIME type (SVG excluded to prevent stored XSS)
  const rawMime = (req.headers['content-type'] || 'image/jpeg').split(';')[0].trim().toLowerCase();
  const allowedMimes = ['image/jpeg', 'image/png', 'image/webp', 'image/gif'];
  if (!allowedMimes.includes(rawMime)) {
    return res.status(415).json({ error: 'Unsupported image format. Use JPEG, PNG, WEBP, or GIF.' });
  }
  const mimeType = rawMime;

  // 2. Buffer chunks with strict max size limit (10MB)
  const MAX_SIZE = 10 * 1024 * 1024;
  const declaredContentLength = Number(req.headers['content-length'] || 0);
  if (Number.isFinite(declaredContentLength) && declaredContentLength > MAX_SIZE) {
    return res.status(413).json({ error: 'Payload too large. Maximum file size is 10MB.' });
  }
  let totalLength = 0;
  const chunks = [];

  try {
    for await (const chunk of req) {
      totalLength += chunk.length;
      if (totalLength > MAX_SIZE) {
        return res.status(413).json({ error: 'Payload too large. Maximum file size is 10MB.' });
      }
      chunks.push(chunk);
    }
  } catch (streamErr) {
    console.warn('[R2 Upload] Request stream read error:', streamErr);
    return res.status(400).json({ error: 'Upload interrupted or aborted by client.' });
  }

  if (chunks.length === 0) {
    return res.status(400).json({ error: 'No file content received.' });
  }

  const buffer = Buffer.concat(chunks);

  // Validate magic bytes to prevent format spoofing
  const isJpeg = buffer.length >= 3 && buffer[0] === 0xFF && buffer[1] === 0xD8 && buffer[2] === 0xFF;
  const isPng = buffer.length >= 8 && buffer[0] === 0x89 && buffer[1] === 0x50 && buffer[2] === 0x4E && buffer[3] === 0x47 && buffer[4] === 0x0D && buffer[5] === 0x0A && buffer[6] === 0x1A && buffer[7] === 0x0A;
  const isWebp = buffer.length >= 12 && buffer.toString('ascii', 0, 4) === 'RIFF' && buffer.toString('ascii', 8, 12) === 'WEBP';
  const isGif = buffer.length >= 6 && (buffer.toString('ascii', 0, 6) === 'GIF87a' || buffer.toString('ascii', 0, 6) === 'GIF89a');

  let detectedMime = null;
  if (isJpeg) detectedMime = 'image/jpeg';
  else if (isPng) detectedMime = 'image/png';
  else if (isWebp) detectedMime = 'image/webp';
  else if (isGif) detectedMime = 'image/gif';

  if (!detectedMime) {
    return res.status(415).json({ error: 'File contents do not match valid image signature (JPEG, PNG, WEBP, GIF).' });
  }

  // Cross-verify that claimed Content-Type matches binary magic bytes
  if (mimeType !== detectedMime) {
    return res.status(415).json({ error: `Declared Content-Type (${mimeType}) does not match detected file format (${detectedMime}).` });
  }

  // 3. Sanitize key to prevent directory traversal
  const rawKey = String(req.headers['x-key'] || `dishes/dish_${Date.now()}.jpg`).trim();
  let decodedKey = rawKey;
  try {
    decodedKey = decodeURIComponent(rawKey);
  } catch {
    return res.status(400).json({ error: 'Invalid upload key encoding' });
  }
  if (
    rawKey.includes('\0') || decodedKey.includes('\0') ||
    rawKey.includes('\\') || decodedKey.includes('\\') ||
    rawKey.includes('..') || decodedKey.includes('..') ||
    decodedKey.includes('%')
  ) {
    return res.status(400).json({ error: 'Invalid upload key: path traversal detected' });
  }
  const normalizedRawKey = decodedKey.replace(/^\/+/, '');
  const folder = normalizedRawKey.startsWith('menu/')
    ? 'menu'
    : (normalizedRawKey.startsWith('corners/') ? 'corners' : (normalizedRawKey.startsWith('categories/') ? 'categories' : 'dishes'));
  const rawSegment = (normalizedRawKey.split('/').pop() || '').replace(/^\.+/, '').replace(/[^a-zA-Z0-9._-]/g, '_');
  const sanitizedFilename = (rawSegment && rawSegment !== '.' && rawSegment !== '..') ? rawSegment : `${folder}_${Date.now()}.jpg`;
  const key = `${folder}/${sanitizedFilename}`;

  const date = new Date();
  const amzDate = date.toISOString().replace(/[:-]|\.\d{3}/g, '');
  const dateStamp = amzDate.substring(0, 8);
  const credentialScope = `${dateStamp}/${R2_CONFIG.REGION}/${R2_CONFIG.SERVICE}/aws4_request`;

  const canonicalUri = `/${R2_CONFIG.BUCKET_NAME}/${awsUriEncode(key)}`;
  const payloadHash = sha256Hex(buffer);

  const canonicalHeaders = `content-type:${mimeType}\nhost:${R2_CONFIG.HOST}\nx-amz-content-sha256:${payloadHash}\nx-amz-date:${amzDate}\n`;
  const signedHeaders = 'content-type;host;x-amz-content-sha256;x-amz-date';

  const canonicalRequest = `PUT\n${canonicalUri}\n\n${canonicalHeaders}\n${signedHeaders}\n${payloadHash}`;
  const stringToSign = `AWS4-HMAC-SHA256\n${amzDate}\n${credentialScope}\n${sha256Hex(canonicalRequest)}`;

  const signingKey = getSigningKey(R2_CONFIG.SECRET_ACCESS_KEY, dateStamp, R2_CONFIG.REGION, R2_CONFIG.SERVICE);
  const signature = crypto.createHmac('sha256', signingKey).update(stringToSign).digest('hex');

  const authorizationHeader = `AWS4-HMAC-SHA256 Credential=${R2_CONFIG.ACCESS_KEY_ID}/${credentialScope}, SignedHeaders=${signedHeaders}, Signature=${signature}`;

  const putOptions = {
    hostname: R2_CONFIG.HOST,
    path: canonicalUri,
    method: 'PUT',
    headers: {
      'host': R2_CONFIG.HOST,
      'content-type': mimeType,
      'x-amz-date': amzDate,
      'x-amz-content-sha256': payloadHash,
      'Authorization': authorizationHeader,
      'Content-Length': buffer.length
    }
  };

  return new Promise((resolve) => {
    const r2Req = https.request(putOptions, (r2Res) => {
      let r2Body = '';
      r2Res.on('data', c => r2Body += c);
      r2Res.on('end', () => {
        if (r2Res.statusCode >= 200 && r2Res.statusCode < 300) {
          const permanentUrl = generatePresignedGetUrl(key, R2_CONFIG);
          res.status(200).json({ success: true, key, url: permanentUrl, directUrl: permanentUrl });
        } else {
          res.status(r2Res.statusCode || 500).json({ error: r2Body || 'R2 upload failed' });
        }
        resolve();
      });
    });

    r2Req.setTimeout(12000, () => {
      r2Req.destroy(new Error('Cloudflare R2 upload timeout (12s)'));
    });

    r2Req.on('error', (err) => {
      res.status(500).json({ error: err.message });
      resolve();
    });

    r2Req.write(buffer);
    r2Req.end();
  });
}
