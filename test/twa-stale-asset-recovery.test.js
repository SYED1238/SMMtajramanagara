import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';

const ROOT_DIR = process.cwd();

function readProjectFile(relPath) {
  return fs.readFileSync(path.join(ROOT_DIR, relPath), 'utf8');
}

describe('Play Store TWA & Browser Stale-Asset Brick Prevention', () => {
  it('1. worker.js and functions/_middleware.js convert SPA text/html fallbacks on /assets/* into HTTP 404 while passing valid JS/CSS chunks', async () => {
    const workerModule = (await import('../worker.js')).default;
    const { onRequest: pagesMiddleware } = await import('../functions/_middleware.js');

    // Worker Case A: Stale /assets/main-OLDHASH.js hits SPA fallback (200 text/html) -> must become 404
    const staleAssetReq = new Request('https://smm-taj-imperia.pages.dev/assets/main-OLDHASH123.js', { method: 'GET' });
    const staleRes = await workerModule.fetch(staleAssetReq, {
      ASSETS: {
        fetch: async () => new Response('<!DOCTYPE html><html></html>', {
          status: 200,
          headers: { 'Content-Type': 'text/html; charset=utf-8' }
        })
      }
    });
    assert.equal(staleRes.status, 404);
    assert.equal(staleRes.headers.get('content-type'), 'text/plain; charset=utf-8');
    assert.equal(staleRes.headers.get('cache-control'), 'no-store');

    // Worker Case B: Valid /assets/main-CURRENT.js -> passes through with 200 text/javascript
    const validAssetReq = new Request('https://smm-taj-imperia.pages.dev/assets/main-CURRENT.js', { method: 'GET' });
    const validRes = await workerModule.fetch(validAssetReq, {
      ASSETS: {
        fetch: async () => new Response('export const booted = true;', {
          status: 200,
          headers: { 'Content-Type': 'text/javascript; charset=utf-8' }
        })
      }
    });
    assert.equal(validRes.status, 200);
    assert.equal(await validRes.text(), 'export const booted = true;');

    // Pages Middleware Case C: Stale /assets/app-OLDHASH.js returns 404 instead of text/html fallback
    const pagesStaleRes = await pagesMiddleware({
      request: new Request('https://smm-taj-imperia.pages.dev/assets/app-OLDHASH.js', { method: 'GET' }),
      env: {},
      next: async () => new Response('<!DOCTYPE html><html></html>', {
        status: 200,
        headers: { 'Content-Type': 'text/html; charset=utf-8' }
      })
    });
    assert.equal(pagesStaleRes.status, 404);
    assert.equal(pagesStaleRes.headers.get('cache-control'), 'no-store');

    const pagesValidRes = await pagesMiddleware({
      request: new Request('https://smm-taj-imperia.pages.dev/assets/app-CUR.js', { method: 'GET' }),
      env: {},
      next: async () => new Response('export const ok = true;', {
        status: 200,
        headers: { 'Content-Type': 'text/javascript; charset=utf-8' }
      })
    });
    assert.equal(pagesValidRes.status, 200);
    assert.equal(await pagesValidRes.text(), 'export const ok = true;');
  });

  it('2. public/sw.js bumps cache past v34, rejects text/html for /assets/*.js, and purges stale HTML shells', async () => {
    const swCode = readProjectFile('public/sw.js');
    const cacheMatch = swCode.match(/const CACHE_NAME\s*=\s*['"]crispy-pwa-v(\d+)['"]/);
    assert.ok(cacheMatch && Number(cacheMatch[1]) >= 35, 'CACHE_NAME must be >= crispy-pwa-v35 to evict stale SW caches');

    const listeners = {};
    const deletedKeys = [];
    const putKeys = [];
    const cacheStore = new Map([['/index.html', new Response('<html>stale</html>', { status: 200, headers: { 'Content-Type': 'text/html' } })]]);

    const mockCache = {
      async put(req, res) {
        const key = typeof req === 'string' ? req : req.url;
        putKeys.push(key);
        cacheStore.set(key, res);
      },
      async match(req) {
        const key = typeof req === 'string' ? req : req.url;
        return cacheStore.get(key) || null;
      },
      async delete(req) {
        const key = typeof req === 'string' ? req : req.url;
        deletedKeys.push(key);
        return cacheStore.delete(key);
      },
      async addAll() {}
    };

    const sandbox = {
      URL,
      Request,
      Response,
      Headers,
      console,
      Promise,
      Set,
      Map,
      clients: { matchAll: async () => [], openWindow: async () => {} },
      caches: {
        open: async () => mockCache,
        match: async (req) => mockCache.match(req),
        keys: async () => ['crispy-pwa-v35'],
        delete: async () => true
      },
      fetch: async () => new Response('<!DOCTYPE html><html>fallback</html>', {
        status: 200,
        headers: { 'Content-Type': 'text/html; charset=utf-8' }
      }),
      self: null
    };
    sandbox.self = {
      location: { origin: 'https://smm-taj-imperia.pages.dev', hostname: 'smm-taj-imperia.pages.dev' },
      registration: { showNotification: async () => {} },
      skipWaiting: () => {},
      clients: { claim: async () => {} },
      addEventListener(type, fn) {
        listeners[type] = fn;
      }
    };

    vm.runInNewContext(swCode, sandbox);
    assert.equal(typeof listeners.fetch, 'function');

    let respondedPromise = null;
    listeners.fetch({
      request: new Request('https://smm-taj-imperia.pages.dev/assets/main-STALE123.js', { method: 'GET' }),
      respondWith(p) {
        respondedPromise = p;
      }
    });

    assert.ok(respondedPromise, 'SW fetch listener must respond to /assets/*.js');
    const swRes = await respondedPromise;
    await new Promise((r) => setTimeout(r, 20));

    assert.equal(swRes.status, 404, 'SW must convert HTML fallback on /assets/*.js into 404');
    assert.equal(putKeys.some(k => k.includes('main-STALE123.js')), false, 'SW must NEVER cache text/html under /assets/*.js');
    assert.ok(deletedKeys.includes('/index.html'), 'SW must purge cached /index.html when /assets/*.js mismatches');
  });

  it('3. index.html inline boot watchdog detects module failure and src/main.jsx signals __smmAppBooted safely', () => {
    const indexHtml = readProjectFile('index.html');
    const srcMainJsx = readProjectFile('src/main.jsx');

    assert.match(indexHtml, /smm_boot_recovery_state/);
    assert.match(indexHtml, /window\.__smmAppBooted/);
    assert.match(indexHtml, /smm-boot-fallback/);
    assert.match(indexHtml, /asset-load-error/);
    assert.match(indexHtml, /module-mime-error/);

    assert.match(srcMainJsx, /window\.__smmAppBooted\s*=\s*true/);
    assert.match(srcMainJsx, /cleanParams\.has\('_fresh'\)/);
  });

  it('4. Production SEO, CSP, Performance HUD guard, CI keystore guard, and OXC build configuration are properly hardened', () => {
    const perfJs = readProjectFile('performanceGovernor.js');
    const adminHtml = readProjectFile('admin.html');
    const ownerHtml = readProjectFile('owner.html');
    const deliveryHtml = readProjectFile('delivery.html');
    const cornerHtml = readProjectFile('corner.html');
    const twaWorkflow = readProjectFile('.github/workflows/build-customer-twa.yml');
    const headersFile = readProjectFile('public/_headers');
    const viteConfig = readProjectFile('vite.config.js');

    assert.match(perfJs, /if\s*\(import\.meta\.env\?\.PROD/);
    for (const html of [adminHtml, ownerHtml, deliveryHtml, cornerHtml]) {
      assert.match(html, /<meta\s+name="robots"\s+content="noindex,\s*nofollow">/i);
    }
    assert.match(twaWorkflow, /GITHUB_REF:-\}\"\s*=\s*"refs\/heads\/main"/);
    assert.match(twaWorkflow, /GITHUB_EVENT_NAME:-\}\"\s*=\s*"workflow_dispatch"/);
    assert.match(twaWorkflow, /Refusing to fall back to an ephemeral keystore/);
    assert.match(headersFile, /https:\/\/routing\.openstreetmap\.de/);
    assert.match(headersFile, /\/api\/\*[\s\S]*X-Robots-Tag:\s*noindex,\s*nofollow/);
    assert.match(viteConfig, /minify:\s*['"]oxc['"]/);
    assert.match(viteConfig, /sourcemap:\s*false/);
    assert.match(viteConfig, /dropConsole:\s*true/);
  });

  it('5. vite.config.js sets ES2019/Chrome70 compatibility target and all portal HTML/JS pairs wire inline boot recovery', async () => {
    const viteConfig = readProjectFile('vite.config.js');
    assert.match(viteConfig, /target:\s*\[\s*['"]es2019['"]\s*,\s*['"]chrome70['"]\s*\]/);
    assert.match(viteConfig, /cssTarget:\s*['"]chrome70['"]/);

    const { markPortalAppBooted } = await import('../securityUtils.js');
    assert.equal(typeof markPortalAppBooted, 'function');

    for (const [htmlFile, jsFile] of [
      ['admin.html', 'admin.js'],
      ['delivery.html', 'delivery.js'],
      ['owner.html', 'owner.js'],
      ['corner.html', 'corner.js']
    ]) {
      const html = readProjectFile(htmlFile);
      const js = readProjectFile(jsFile);
      assert.match(html, /smm_boot_recovery_state/, `${htmlFile} must track boot recovery state`);
      assert.match(html, /window\.__smmAppBooted/, `${htmlFile} must check __smmAppBooted`);
      assert.match(html, /smm-boot-fallback-banner/, `${htmlFile} must provide visible Retry fallback banner`);
      assert.match(html, /asset-load-error/, `${htmlFile} must detect asset load failures`);
      assert.match(html, /module-mime-error/, `${htmlFile} must detect module MIME/syntax failures`);
      assert.match(js, /markPortalAppBooted\(\)/, `${jsFile} must call markPortalAppBooted() on boot`);
    }
  });

  it('6. All 5 HTML portals load external CDN stylesheets non-blocking, polyfill ES2019 runtime globals, and wait 22s before boot timeout', () => {
    const swCode = readProjectFile('public/sw.js');
    const cacheMatch = swCode.match(/const CACHE_NAME\s*=\s*['"]crispy-pwa-v(\d+)['"]/);
    assert.ok(cacheMatch && Number(cacheMatch[1]) >= 37, 'sw.js CACHE_NAME must be bumped to >= v37');

    for (const htmlFile of ['index.html', 'admin.html', 'delivery.html', 'owner.html', 'corner.html']) {
      const html = readProjectFile(htmlFile);
      assert.match(
        html,
        /<link[^>]+fonts\.googleapis\.com\/css2[^>]+media="print"[^>]+onload="this\.media='all'"/,
        `${htmlFile} must load Google Fonts CSS non-blocking`
      );
      if (htmlFile !== 'index.html') {
        assert.match(
          html,
          /<link[^>]+cdnjs\.cloudflare\.com\/ajax\/libs\/font-awesome\/6\.5\.1\/css\/all\.min\.css[^>]+media="print"[^>]+onload="this\.media='all'"/,
          `${htmlFile} must load FontAwesome CSS non-blocking`
        );
      }
      assert.match(html, /window\.globalThis\s*=\s*window/, `${htmlFile} must polyfill globalThis for Chrome <71 WebViews`);
      assert.match(html, /Object\.fromEntries\s*=\s*function/, `${htmlFile} must polyfill Object.fromEntries for Chrome <73 WebViews`);
      assert.match(html, /Promise\.allSettled\s*=\s*function/, `${htmlFile} must polyfill Promise.allSettled for Chrome <76 WebViews`);
      assert.match(html, /boot-timeout[\s\S]{0,80}22000/, `${htmlFile} must give slow kitchen networks 22s before boot-timeout`);
      assert.doesNotMatch(html, /Promise\.all\(jobs\)\.finally\(/, `${htmlFile} inline recovery must avoid .finally() for older WebViews`);
    }
  });
});
