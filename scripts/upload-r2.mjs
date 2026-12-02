import fs from 'node:fs';
import path from 'node:path';

/**
 * Uploads all image files from public/images/ into Cloudflare R2 bucket (menu/<filename>)
 * using R2_ACCOUNT_ID, R2_BUCKET_NAME, and R2_API_TOKEN from .env.local or process.env.
 */
function loadEnvLocal(filePath) {
  if (!fs.existsSync(filePath)) return;
  for (const line of fs.readFileSync(filePath, 'utf8').split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eq = trimmed.indexOf('=');
    if (eq === -1) continue;
    const key = trimmed.slice(0, eq).trim();
    const val = trimmed.slice(eq + 1).trim();
    if (!process.env[key]) process.env[key] = val;
  }
}

loadEnvLocal(path.resolve('.env.local'));

const accountId = process.env.R2_ACCOUNT_ID;
const bucket = process.env.R2_BUCKET_NAME;
const token = process.env.R2_API_TOKEN;
const publicBase = (process.env.VITE_R2_PUBLIC_URL || '').replace(/\/+$/, '');

if (!accountId || !bucket || !token) {
  console.error('Missing R2_ACCOUNT_ID, R2_BUCKET_NAME, or R2_API_TOKEN in .env.local');
  process.exit(1);
}

const MIME_MAP = {
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.avif': 'image/avif',
};

const imagesDir = path.resolve('public/images');
const files = fs.readdirSync(imagesDir).filter((f) => MIME_MAP[path.extname(f).toLowerCase()]);

for (const file of files) {
  const fullPath = path.join(imagesDir, file);
  const ext = path.extname(file).toLowerCase();
  const key = `menu/${file}`;
  const body = fs.readFileSync(fullPath);

  const res = await fetch(
    `https://api.cloudflare.com/client/v4/accounts/${accountId}/r2/buckets/${bucket}/objects/${key}`,
    {
      method: 'PUT',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': MIME_MAP[ext],
      },
      body,
    }
  );

  const data = await res.json();
  if (!res.ok || !data.success) {
    console.error(`Failed ${key}:`, data.errors || res.statusText);
    process.exit(1);
  }
  console.log(`Uploaded ${key} (${data.result.size} bytes) -> ${publicBase}/${key}`);
}
