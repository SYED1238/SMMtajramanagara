/**
 * Cloudflare Pages Function: Menu Asset Proxy (/menu/*)
 * Proxies /menu/* requests to the R2 public bucket and falls back to bundled /images/* assets.
 */

export async function onRequest(context) {
  const { request, env, next } = context;
  const url = new URL(request.url);
  const r2Base = String(
    env?.VITE_R2_PUBLIC_URL ||
    env?.R2_PUBLIC_URL ||
    'https://pub-b0b0f422540f4cb688789661718a9dd5.r2.dev'
  ).replace(/\/+$/, '');

  const r2Res = await fetch(`${r2Base}${url.pathname}${url.search}`, {
    headers: { 'User-Agent': 'SMMTajPages/1.0' }
  }).catch(() => null);

  if (r2Res && r2Res.ok) {
    return new Response(r2Res.body, r2Res);
  }

  if (env?.ASSETS && url.pathname.startsWith('/menu/')) {
    const relativePath = url.pathname.slice('/menu/'.length);
    const assetUrl = new URL(url.toString());
    assetUrl.pathname = `/images/${relativePath}`;
    const localAssetRes = await env.ASSETS.fetch(new Request(assetUrl.toString(), request));
    if (localAssetRes.ok) {
      return localAssetRes;
    }
  }

  return next();
}
