import path from 'node:path';
import fs from 'node:fs';
import crypto from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { defineConfig, loadEnv } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

const API_FILES = {
  '/api/admin-auth': 'admin-auth.js',
  '/api/admin-store': 'admin-store.js',
  '/api/cashfree-create-order': 'cashfree-create-order.js',
  '/api/cashfree-generate-qr': 'cashfree-generate-qr.js',
  '/api/cashfree-payout': 'cashfree-payout.js',
  '/api/cashfree-webhook': 'cashfree-webhook.js',
  '/api/checkout': 'checkout.js',
  '/api/customer-email': 'customer-email.js',
  '/api/delete-account': 'delete-account.js',
  '/api/dine-in': 'dine-in.js',
  '/api/inventory': 'inventory.js',
  '/api/ola-maps': 'ola-maps.js',
  '/api/order-action': 'order-action.js',
  '/api/parcel': 'parcel.js',
  '/api/push-subscribe': 'push-subscribe.js',
  '/api/r2-audio': 'r2-audio.js',
  '/api/r2-delete': 'r2-delete.js',
  '/api/r2-image': 'r2-image.js',
  '/api/r2-list': 'r2-list.js',
  '/api/r2-upload': 'r2-upload.js',
  '/api/r2-video': 'r2-video.js'
};

const CLEAN_HTML_ROUTES = {
  '/admin': '/admin.html',
  '/waiter': '/waiter.html',
  '/kitchen-in': '/kitchen-in.html',
  '/owner': '/owner.html',
  '/delivery': '/delivery.html',
  '/corner': '/corner.html',
  '/about': '/about.html',
  '/contact': '/contact.html',
  '/pricing': '/pricing.html',
  '/terms': '/terms.html',
  '/privacy': '/privacy.html',
  '/refund': '/refund.html',
  '/shipping': '/shipping.html',
  '/delete-account': '/delete-account.html',
  '/poster': '/qr-standee.html',
  '/rider-qr': '/rider-qr-standee.html',
  '/rider-apk': '/rider-qr-standee.html'
};

function readRawBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    req.on('data', (chunk) => chunks.push(chunk));
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

function localApiAndMpaDevPlugin(envVars) {
  const moduleCache = new Map();
  return {
    name: 'smm-local-api-and-mpa-dev',
    configureServer(server) {
      server.middlewares.use(async (req, res, next) => {
        const reqUrl = String(req.url || '/');
        const pathname = reqUrl.split('?')[0];
        const cleanPath = pathname.replace(/\/+$/, '') || '/';

        // Clean URL mapping for MPA portal & compliance pages
        if (CLEAN_HTML_ROUTES[cleanPath]) {
          const qs = reqUrl.includes('?') ? '?' + reqUrl.split('?')[1] : '';
          req.url = CLEAN_HTML_ROUTES[cleanPath] + qs;
          return next();
        }

        // Serve <link rel="stylesheet" href="/admin.css"> etc. directly in dev mode without Vite JS-wrapping
        if (pathname.endsWith('.css') && !reqUrl.includes('import') && req.headers['sec-fetch-dest'] === 'style') {
          const cleanCss = pathname.replace(/^\/+/, '');
          const rootCss = path.resolve(process.cwd(), cleanCss);
          const pubCss = path.resolve(process.cwd(), 'public', cleanCss);
          const target = fs.existsSync(rootCss) ? rootCss : (fs.existsSync(pubCss) ? pubCss : null);
          if (target) {
            res.statusCode = 200;
            res.setHeader('Content-Type', 'text/css; charset=utf-8');
            res.setHeader('Cache-Control', 'no-cache');
            return res.end(fs.readFileSync(target));
          }
        }

        const fileName = API_FILES[cleanPath];
        if (!fileName) return next();

        try {
          const modPath = path.resolve(process.cwd(), 'functions/api', fileName);
          let mod = null;
          if (typeof server?.ssrLoadModule === 'function') {
            mod = await server.ssrLoadModule(modPath);
          } else {
            if (!moduleCache.has(fileName)) {
              moduleCache.set(fileName, await import(pathToFileURL(modPath).href));
            }
            mod = moduleCache.get(fileName);
          }
          const origin = `http://${req.headers.host || 'localhost:5174'}`;
          const method = (req.method || 'GET').toUpperCase();
          const hasBody = !['GET', 'HEAD'].includes(method);
          const rawBody = hasBody ? await readRawBody(req) : undefined;

          const headers = new Headers();
          for (const [k, v] of Object.entries(req.headers || {})) {
            if (Array.isArray(v)) {
              v.forEach(item => headers.append(k, item));
            } else if (v !== undefined) {
              headers.set(k, String(v));
            }
          }

          const webRequest = new Request(`${origin}${reqUrl}`, {
            method,
            headers,
            body: hasBody && rawBody && rawBody.length > 0 ? rawBody : undefined
          });

          const response = await mod.onRequest({
            request: webRequest,
            env: { ...process.env, ...envVars },
            waitUntil: () => {}
          });

          res.statusCode = response.status;
          response.headers.forEach((value, key) => {
            if (key.toLowerCase() !== 'content-encoding') {
              res.setHeader(key, value);
            }
          });
          const buf = Buffer.from(await response.arrayBuffer());
          res.end(buf);
        } catch (err) {
          res.statusCode = 500;
          res.setHeader('Content-Type', 'application/json');
          res.end(JSON.stringify({ error: err?.message || 'Local API handler failed' }));
        }
      });
    }
  };
}

function appVersionManifestPlugin() {
  const buildId = `${Date.now().toString(36)}-${crypto.randomBytes(4).toString('hex')}`;
  const builtAt = new Date().toISOString();
  return {
    name: 'app-version-manifest',
    config(_cfg, { command }) {
      if (command === 'build') {
        return {
          define: {
            __APP_BUILD_ID__: JSON.stringify(buildId)
          }
        };
      }
      return {
        define: {
          __APP_BUILD_ID__: JSON.stringify('dev')
        }
      };
    },
    configureServer(server) {
      server.middlewares.use('/version.json', (_req, res) => {
        res.statusCode = 200;
        res.setHeader('Content-Type', 'application/json');
        res.setHeader('Cache-Control', 'no-store');
        res.end(JSON.stringify({ buildId: 'dev', builtAt }));
      });
    },
    generateBundle() {
      this.emitFile({
        type: 'asset',
        fileName: 'version.json',
        source: JSON.stringify({ buildId, builtAt })
      });
    }
  };
}

export default defineConfig(({ mode }) => {
  const envVars = loadEnv(mode, process.cwd(), '');
  Object.assign(process.env, envVars);
  const rootDir = process.cwd();
  return {
    plugins: [react(), tailwindcss(), localApiAndMpaDevPlugin(envVars), appVersionManifestPlugin()],
    envPrefix: ['VITE_'],
    build: {
      target: ['es2019', 'chrome70'],
      cssTarget: 'chrome70',
      sourcemap: false,
      minify: 'oxc',
      rolldownOptions: {
        input: {
          main: path.resolve(rootDir, 'index.html'),
          admin: path.resolve(rootDir, 'admin.html'),
          waiter: path.resolve(rootDir, 'waiter.html'),
          kitchenIn: path.resolve(rootDir, 'kitchen-in.html'),
          delivery: path.resolve(rootDir, 'delivery.html'),
          owner: path.resolve(rootDir, 'owner.html'),
          corner: path.resolve(rootDir, 'corner.html'),
          about: path.resolve(rootDir, 'about.html'),
          contact: path.resolve(rootDir, 'contact.html'),
          pricing: path.resolve(rootDir, 'pricing.html'),
          terms: path.resolve(rootDir, 'terms.html'),
          privacy: path.resolve(rootDir, 'privacy.html'),
          refund: path.resolve(rootDir, 'refund.html'),
          shipping: path.resolve(rootDir, 'shipping.html'),
          deleteAccount: path.resolve(rootDir, 'delete-account.html')
        },
        output: {
          minify: {
            compress: {
              dropConsole: true,
              dropDebugger: true
            },
            mangle: true
          },
          comments: false
        }
      }
    }
  };
});
