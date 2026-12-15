/**
 * Cloudflare Pages Function: Menu Asset Proxy (/menu/*)
 * Proxies /menu/* requests to the R2 public bucket and falls back to bundled /images/* assets.
 */

function sanitizeMenuAssetRelativePath(rawPathname) {
  if (typeof rawPathname !== 'string' || !rawPathname.startsWith('/menu/')) return null;
  let decoded;
  try {
    decoded = decodeURIComponent(rawPathname);
  } catch {
    return null;
  }
  const rel = decoded.slice('/menu/'.length);
  if (!rel || rel.length > 256) return null;
  if (
    rawPathname.includes('\0') || decoded.includes('\0') ||
    rawPathname.includes('\\') || decoded.includes('\\') ||
    rawPathname.includes('..') || decoded.includes('..') ||
    decoded.includes('%') || decoded.includes('//') || decoded.includes('/./')
  ) {
    return null;
  }
  if (!/^[a-zA-Z0-9_\-./() ]+$/.test(rel) || rel.startsWith('/') || rel.endsWith('/')) return null;
  if (/\.(svg|html?|xhtml|xml|js|mjs)$/i.test(rel)) return null;
  return rel;
}

function isBlockedActiveMimeType(rawContentType) {
  const mime = String(rawContentType || '').split(';')[0].trim().toLowerCase();
  return !mime ? false : /(?:html|svg|xml|javascript|ecmascript)/.test(mime);
}

export async function onRequest(context) {
  const { request, env, next } = context;
  const url = new URL(request.url);
  const relativePath = sanitizeMenuAssetRelativePath(url.pathname);
  if (!relativePath) {
    return new Response(JSON.stringify({ error: 'Invalid menu asset path' }), {
      status: 400,
      headers: {
        'Content-Type': 'application/json',
        'X-Content-Type-Options': 'nosniff',
        'Cache-Control': 'no-store'
      }
    });
  }

  const r2Base = String(
    env?.VITE_R2_PUBLIC_URL ||
    env?.R2_PUBLIC_URL ||
    'https://pub-b0b0f422540f4cb688789661718a9dd5.r2.dev'
  ).replace(/\/+$/, '');

  const encodedRel = relativePath.split('/').map(encodeURIComponent).join('/');
  const r2Res = await fetch(`${r2Base}/menu/${encodedRel}`, {
    headers: { 'User-Agent': 'SMMTajPages/1.0' }
  }).catch(() => null);

  if (r2Res && r2Res.ok) {
    if (isBlockedActiveMimeType(r2Res.headers.get('content-type'))) {
      return new Response(JSON.stringify({ error: 'Unsupported asset content type' }), {
        status: 415,
        headers: {
          'Content-Type': 'application/json',
          'X-Content-Type-Options': 'nosniff',
          'Cache-Control': 'no-store'
        }
      });
    }
    const headers = new Headers(r2Res.headers);
    headers.set('X-Content-Type-Options', 'nosniff');
    headers.set('Content-Security-Policy', "default-src 'none'; sandbox");
    return new Response(r2Res.body, { status: r2Res.status, headers });
  }

  if (env?.ASSETS) {
    const assetUrl = new URL(url.origin);
    assetUrl.pathname = `/images/${relativePath}`;
    const localAssetRes = await env.ASSETS.fetch(new Request(assetUrl.toString(), { method: request.method }));
    if (localAssetRes.ok) {
      return localAssetRes;
    }
  }

  return next();
}
