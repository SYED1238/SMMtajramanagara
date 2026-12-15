import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

if (typeof globalThis.localStorage === 'undefined') {
  const bootstrapStorage = new Map();
  globalThis.localStorage = {
    getItem: (k) => (bootstrapStorage.has(String(k)) ? bootstrapStorage.get(String(k)) : null),
    setItem: (k, v) => bootstrapStorage.set(String(k), String(v)),
    removeItem: (k) => bootstrapStorage.delete(String(k)),
    clear: () => bootstrapStorage.clear(),
    key: (i) => Array.from(bootstrapStorage.keys())[i] ?? null,
    get length() { return bootstrapStorage.size; }
  };
}

import { DEFAULT_SETTINGS, dataService } from '../dataService.js';
import { isCodEnabled as isStorefrontCodEnabled } from '../src/services/dataService.js';
import { createAdminToken, signPayload } from '../api/_auth.js';
import {
  createAdminToken as createCfAdminToken,
  signPayload as signCfPayload
} from '../functions/api/_auth.js';
import nodeAdminStoreHandler from '../api/admin-store.js';
import { onRequest as cfAdminStoreHandler } from '../functions/api/admin-store.js';
import nodeCheckoutHandler, { invalidateCheckoutSettingsCache } from '../api/checkout.js';
import {
  onRequest as cfCheckoutHandler,
  invalidateCheckoutSettingsCache as invalidateCfCheckoutSettingsCache
} from '../functions/api/checkout.js';
import nodeOrderActionHandler, { invalidateKitchenStoreSettingsCache } from '../api/order-action.js';
import {
  onRequest as cfOrderActionHandler,
  invalidateKitchenStoreSettingsCache as invalidateCfKitchenStoreSettingsCache
} from '../functions/api/order-action.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const rootDir = path.resolve(__dirname, '..');

function createMockReqRes({ method = 'POST', headers = {}, body = null, url = '/api/order-action' } = {}) {
  let statusCode = 200;
  let responseData = null;
  const responseHeaders = {};
  const req = {
    method,
    url,
    query: {},
    headers: { 'x-forwarded-for': '127.0.0.1', ...headers },
    body,
    socket: { remoteAddress: '127.0.0.1' }
  };
  const res = {
    status(code) { statusCode = code; return this; },
    setHeader(k, v) { responseHeaders[k] = v; return this; },
    json(d) { responseData = d; return this; },
    end(payload) {
      if (payload && responseData === null) {
        try { responseData = JSON.parse(payload); } catch { responseData = payload; }
      }
      return this;
    },
    get statusCode() { return statusCode; },
    get responseData() { return responseData; },
    get responseHeaders() { return responseHeaders; }
  };
  return { req, res };
}

test('KITCHEN GLOBAL COD ON/OFF TOGGLE — FULL E2E PARITY SUITE (SMM)', async (t) => {
  const storage = new Map();
  const mockLocalStorage = {
    getItem: (k) => (storage.has(String(k)) ? storage.get(String(k)) : null),
    setItem: (k, v) => storage.set(String(k), String(v)),
    removeItem: (k) => storage.delete(String(k)),
    clear: () => storage.clear(),
    key: (i) => Array.from(storage.keys())[i] ?? null,
    get length() { return storage.size; }
  };

  t.beforeEach(() => {
    globalThis.localStorage = mockLocalStorage;
    mockLocalStorage.clear();
    delete globalThis.__TEST_COD_ENABLED__;
    invalidateCheckoutSettingsCache();
    invalidateCfCheckoutSettingsCache();
    invalidateKitchenStoreSettingsCache();
    invalidateCfKitchenStoreSettingsCache();
  });

  t.afterEach(() => {
    delete globalThis.__TEST_COD_ENABLED__;
    invalidateCheckoutSettingsCache();
    invalidateCfCheckoutSettingsCache();
    invalidateKitchenStoreSettingsCache();
    invalidateCfKitchenStoreSettingsCache();
  });

  await t.test('1. dataService & React storefront helper default codEnabled to true, toggle via setCodEnabled(), and block customer COD orders when OFF', async () => {
    assert.strictEqual(DEFAULT_SETTINGS.codEnabled, true);
    assert.strictEqual(typeof dataService.isCodEnabled, 'function');
    assert.strictEqual(typeof dataService.setCodEnabled, 'function');
    assert.strictEqual(dataService.isCodEnabled(), true);
    assert.strictEqual(isStorefrontCodEnabled(undefined), true);
    assert.strictEqual(isStorefrontCodEnabled({}), true);
    assert.strictEqual(isStorefrontCodEnabled({ codEnabled: false }), false);
    assert.strictEqual(isStorefrontCodEnabled({ codEnabled: true }), true);

    const origPortal = dataService.portalType;
    try {
      dataService.portalType = 'customer';
      dataService.setCodEnabled(false);
      assert.strictEqual(dataService.isCodEnabled(), false);
      assert.strictEqual(dataService.getSettings().codEnabled, false);

      const codAttempt = await dataService.addOrder({
        id: '#TAJ-COD-OFF-1',
        customerName: 'Guest Buyer',
        customerPhone: '9876543210',
        paymentMethod: 'Cash on Delivery (COD)',
        isPaidOnline: false,
        items: [{ id: '1', name: 'Chicken Dum Biryani', price: 220, quantity: 1 }],
        total: '₹220'
      });
      assert.strictEqual(codAttempt.success, false);
      assert.strictEqual(codAttempt.code, 'COD_DISABLED_GLOBAL');
      assert.strictEqual(codAttempt.codDisabledGlobal, true);

      // Online payment orders remain permitted even when COD is turned off
      const onlineAttempt = await dataService.addOrder({
        id: 'TAJ-TEST-COD-OFF-ONLINE-1',
        customerName: 'Guest Buyer',
        customerPhone: '9876543210',
        paymentMethod: 'online',
        isPaidOnline: true,
        items: [{ id: '1', name: 'Chicken Dum Biryani', price: 220, quantity: 1 }],
        total: '₹220'
      });
      assert.strictEqual(onlineAttempt.success, true);

      dataService.setCodEnabled(true);
      assert.strictEqual(dataService.isCodEnabled(), true);
    } finally {
      dataService.portalType = origPortal;
    }
  });

  await t.test('2. Kitchen UI (admin.html/admin.js/admin.css) & React Storefront (CartPage/CheckoutModal/App) wire global COD toggle controls and live sync', () => {
    const adminHtml = fs.readFileSync(path.join(rootDir, 'admin.html'), 'utf8');
    const adminJs = fs.readFileSync(path.join(rootDir, 'admin.js'), 'utf8');
    const adminCss = fs.readFileSync(path.join(rootDir, 'admin.css'), 'utf8');
    const adminVibeCss = fs.readFileSync(path.join(rootDir, 'admin-vibe.css'), 'utf8');
    const cartPageJsx = fs.readFileSync(path.join(rootDir, 'src', 'components', 'CartPage.jsx'), 'utf8');
    const checkoutModalJsx = fs.readFileSync(path.join(rootDir, 'src', 'components', 'CheckoutModal.jsx'), 'utf8');
    const appJsx = fs.readFileSync(path.join(rootDir, 'src', 'App.jsx'), 'utf8');

    // Kitchen quick actions menu, Orders disabled banner, and Store Controls accordion card
    assert.match(adminHtml, /id="btn-admin-cod-toggle"/);
    assert.match(adminHtml, /id="admin-cod-disabled-banner"/);
    assert.match(adminHtml, /id="btn-banner-enable-cod"/);
    assert.match(adminHtml, /id="hours-card-cod"/);
    assert.match(adminHtml, /id="toggle-cod-enabled"/);
    assert.match(adminHtml, /id="btn-save-cod-mode"/);
    assert.match(adminCss, /\.admin-cod-disabled-banner/);
    assert.match(adminCss, /#admin-cod-disabled-banner/);
    assert.match(adminVibeCss, /\.admin-cod-disabled-banner/);

    assert.match(adminJs, /function\s+updateCodControlUI\s*\(/);
    assert.match(adminJs, /async\s+function\s+toggleGlobalCodMode\s*\(/);
    assert.match(adminJs, /id:\s*'hours-card-cod'/);
    assert.match(adminJs, /\.btn-close-hours-panel\[data-target="hours-card-cod"\]/);

    // React Customer Storefront handles global COD disable distinctly from per-customer block and syncs live settings
    assert.match(appJsx, /onRefreshSettings=\{refreshLiveSettings\}/);
    assert.match(cartPageJsx, /isCodEnabled\(storeSettings\)/);
    assert.match(cartPageJsx, /COD_DISABLED_GLOBAL/);
    assert.match(cartPageJsx, /Cash on Delivery is currently turned off by the kitchen/);
    assert.match(checkoutModalJsx, /isCodDisabledGlobally/);
    assert.match(checkoutModalJsx, /Turned Off/);
    assert.match(checkoutModalJsx, /Cash on Delivery is currently turned off by the kitchen/);
  });

  await t.test('3. Dual-API checkout.js embeds codEnabled & codDisabledGlobal in signed checkoutToken and response (Node & CF)', async () => {
    const mockCfEnv = { SESSION_SECRET: 'test_session_secret_32_characters_long_secure_key!' };
    if (!process.env.SESSION_SECRET) {
      process.env.SESSION_SECRET = mockCfEnv.SESSION_SECRET;
    }

    // Node API with COD turned OFF
    const { req: nReq, res: nRes } = createMockReqRes({
      url: '/api/checkout',
      body: {
        items: [{ id: '1', name: 'Special Chicken Biryani', price: 260, quantity: 1 }],
        catalogDishes: [{ id: '1', name: 'Special Chicken Biryani', price: 260, inStock: true }],
        customerPhone: '9876543210',
        deliveryFee: 0,
        storeSettings: { codEnabled: false }
      }
    });
    await nodeCheckoutHandler(nReq, nRes);
    assert.strictEqual(nRes.statusCode, 200);
    assert.strictEqual(nRes.responseData?.codEnabled, false);
    assert.strictEqual(nRes.responseData?.codDisabledGlobal, true);
    assert.strictEqual(nRes.responseData?.codBlocked, false);

    // CF API with COD turned OFF
    const cfReq = new Request('https://smmtaj-ramanagara.foodbliz.in/api/checkout', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-forwarded-for': '127.0.0.1' },
      body: JSON.stringify({
        items: [{ id: '1', name: 'Special Chicken Biryani', price: 260, quantity: 1 }],
        catalogDishes: [{ id: '1', name: 'Special Chicken Biryani', price: 260, inStock: true }],
        customerPhone: '9876543210',
        deliveryFee: 0,
        storeSettings: { codEnabled: false }
      })
    });
    const cfRes = await cfCheckoutHandler({ request: cfReq, env: mockCfEnv });
    assert.strictEqual(cfRes.status, 200);
    const cfJson = await cfRes.json();
    assert.strictEqual(cfJson.codEnabled, false);
    assert.strictEqual(cfJson.codDisabledGlobal, true);
    assert.strictEqual(cfJson.codBlocked, false);

    // Verify signed tokens cause 403 COD_DISABLED_GLOBAL in order-action create_order
    const { req: nOrdReq, res: nOrdRes } = createMockReqRes({
      body: {
        action: 'create_order',
        checkoutToken: nRes.responseData.checkoutToken,
        order: { id: '#TAJ-GLOBAL-OFF-1', customerPhone: '9876543210' }
      }
    });
    await nodeOrderActionHandler(nOrdReq, nOrdRes);
    assert.strictEqual(nOrdRes.statusCode, 403);
    assert.strictEqual(nOrdRes.responseData?.code, 'COD_DISABLED_GLOBAL');
    assert.strictEqual(nOrdRes.responseData?.codDisabledGlobal, true);

    const cfOrdReq = new Request('https://smmtaj-ramanagara.foodbliz.in/api/order-action', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        action: 'create_order',
        checkoutToken: cfJson.checkoutToken,
        order: { id: '#TAJ-GLOBAL-OFF-2', customerPhone: '9876543210' }
      })
    });
    const cfOrdRes = await cfOrderActionHandler({ request: cfOrdReq, env: mockCfEnv });
    assert.strictEqual(cfOrdRes.status, 403);
    const cfOrdJson = await cfOrdRes.json();
    assert.strictEqual(cfOrdJson.code, 'COD_DISABLED_GLOBAL');
    assert.strictEqual(cfOrdJson.codDisabledGlobal, true);
  });

  await t.test('4. Dual-API store_settings DB mode: Kitchen toggles COD off -> eligibility/create_order enforce 403 even for stale tokens; partial save preserves codEnabled; toggling back ON restores COD', async () => {
    const prevEnv = {
      SESSION_SECRET: process.env.SESSION_SECRET,
      NODE_ENV: process.env.NODE_ENV,
      ENVIRONMENT: process.env.ENVIRONMENT,
      SUPABASE_URL: process.env.SUPABASE_URL,
      VITE_SUPABASE_URL: process.env.VITE_SUPABASE_URL,
      SUPABASE_SERVICE_ROLE_KEY: process.env.SUPABASE_SERVICE_ROLE_KEY,
      SUPABASE_SERVICE_KEY: process.env.SUPABASE_SERVICE_KEY
    };
    const prevFetch = globalThis.fetch;

    process.env.SESSION_SECRET = 'test_session_secret_32_characters_long_key_1234';
    process.env.NODE_ENV = 'test';
    process.env.ENVIRONMENT = 'production';
    process.env.SUPABASE_URL = 'https://mock-sb-cod.local';
    process.env.VITE_SUPABASE_URL = 'https://mock-sb-cod.local';
    process.env.SUPABASE_SERVICE_ROLE_KEY = 'mock-service-role-key-for-cod-test';
    process.env.SUPABASE_SERVICE_KEY = 'mock-service-role-key-for-cod-test';

    let dbSettings = { storeOpen: true, codEnabled: true };
    globalThis.fetch = async (url, init = {}) => {
      const u = String(url);
      const method = String(init.method || 'GET').toUpperCase();
      if (u.includes('/rest/v1/store_settings')) {
        if (method === 'GET') {
          const isSingle = String(init.headers?.accept || init.headers?.Accept || '').includes('vnd.pgrst.object');
          const row = { id: 'restaurant_config', settings: dbSettings };
          return new Response(JSON.stringify(isSingle ? row : [row]), {
            status: 200,
            headers: { 'content-type': 'application/json' }
          });
        }
        if (method === 'POST' || method === 'PUT' || method === 'PATCH') {
          const parsed = JSON.parse(String(init.body || '[]'));
          const first = Array.isArray(parsed) ? parsed[0] : parsed;
          if (first?.settings) {
            dbSettings = { ...first.settings };
          }
          return new Response(JSON.stringify(parsed), {
            status: 200,
            headers: { 'content-type': 'application/json' }
          });
        }
      }
      if (u.includes('/rest/v1/cod_blocked_customers')) {
        return new Response(JSON.stringify([]), {
          status: 200,
          headers: { 'content-type': 'application/json' }
        });
      }
      if (u.includes('/rest/v1/orders') && method === 'POST') {
        const parsed = JSON.parse(String(init.body || '{}'));
        const row = Array.isArray(parsed) ? parsed[0] : parsed;
        return new Response(JSON.stringify({
          id: row?.id || '#TAJ-COD-RESTORED',
          tracking_token: row?.tracking_token || 'tok-restored',
          status: 'accepted',
          created_at: Date.now()
        }), {
          status: 201,
          headers: { 'content-type': 'application/json' }
        });
      }
      return new Response(JSON.stringify([]), {
        status: 200,
        headers: { 'content-type': 'application/json' }
      });
    };

    try {
      const adminToken = createAdminToken('admin');
      const ownerToken = createAdminToken('owner');
      const cfAdminToken = createCfAdminToken(3600000, 'admin', process.env);
      const cfOwnerToken = createCfAdminToken(3600000, 'owner', process.env);

      // Issue a valid checkout token BEFORE COD is turned off
      const stalePreToggleToken = signPayload({
        numericTotal: 250,
        total: '₹250',
        items: [{ id: 'dish-1', name: 'Chicken Biryani', price: 250, quantity: 1 }],
        codEnabled: true,
        codDisabledGlobal: false,
        verifiedAt: Date.now()
      });

      // 0. Non-owner kitchen admin MUST be blocked (403) from toggling codEnabled
      const { req: adminBlockedReq, res: adminBlockedRes } = createMockReqRes({
        url: '/api/admin-store',
        headers: { authorization: `Bearer ${adminToken}` },
        body: { action: 'save_settings', settings: { storeOpen: true, codEnabled: false } }
      });
      await nodeAdminStoreHandler(adminBlockedReq, adminBlockedRes);
      assert.strictEqual(adminBlockedRes.statusCode, 403);

      // 1. Executive Owner turns COD OFF via save_settings (Node)
      const { req: saveOffReq, res: saveOffRes } = createMockReqRes({
        url: '/api/admin-store',
        headers: { authorization: `Bearer ${ownerToken}` },
        body: { action: 'save_settings', settings: { storeOpen: true, codEnabled: false } }
      });
      await nodeAdminStoreHandler(saveOffReq, saveOffRes);
      assert.strictEqual(saveOffRes.statusCode, 200);
      assert.strictEqual(dbSettings.codEnabled, false);

      // 2. Partial save_settings without codEnabled must preserve codEnabled: false
      const cfPartialReq = new Request('https://smmtaj-ramanagara.foodbliz.in/api/admin-store', {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${cfAdminToken}` },
        body: JSON.stringify({ action: 'save_settings', settings: { storeOpen: true } })
      });
      const cfPartialRes = await cfAdminStoreHandler({ request: cfPartialReq, env: process.env });
      assert.strictEqual(cfPartialRes.status, 200);
      assert.strictEqual(dbSettings.codEnabled, false, 'Partial save_settings must preserve codEnabled: false');

      // 3. check_cod_eligibility reports codDisabledGlobal: true on both Node and CF
      const { req: eligReq, res: eligRes } = createMockReqRes({
        body: { action: 'check_cod_eligibility', phone: '9876543210' }
      });
      await nodeOrderActionHandler(eligReq, eligRes);
      assert.strictEqual(eligRes.statusCode, 200);
      assert.strictEqual(eligRes.responseData?.codEnabled, false);
      assert.strictEqual(eligRes.responseData?.codDisabledGlobal, true);
      assert.strictEqual(eligRes.responseData?.codBlocked, false);

      const cfEligRes = await cfOrderActionHandler({
        request: new Request('https://smmtaj-ramanagara.foodbliz.in/api/order-action', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ action: 'check_cod_eligibility', phone: '9876543210' })
        }),
        env: process.env
      });
      const cfEligJson = await cfEligRes.json();
      assert.strictEqual(cfEligRes.status, 200);
      assert.strictEqual(cfEligJson.codEnabled, false);
      assert.strictEqual(cfEligJson.codDisabledGlobal, true);

      // 4. Stale pre-toggle checkoutToken MUST still be rejected with 403 COD_DISABLED_GLOBAL when server has codEnabled: false
      const { req: staleNodeReq, res: staleNodeRes } = createMockReqRes({
        body: {
          action: 'create_order',
          checkoutToken: stalePreToggleToken,
          order: { id: '#TAJ-STALE-COD-1', customerPhone: '9876543210' }
        }
      });
      await nodeOrderActionHandler(staleNodeReq, staleNodeRes);
      assert.strictEqual(staleNodeRes.statusCode, 403);
      assert.strictEqual(staleNodeRes.responseData?.code, 'COD_DISABLED_GLOBAL');

      const cfStaleRes = await cfOrderActionHandler({
        request: new Request('https://smmtaj-ramanagara.foodbliz.in/api/order-action', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            action: 'create_order',
            checkoutToken: stalePreToggleToken,
            order: { id: '#TAJ-STALE-COD-2', customerPhone: '9876543210' }
          })
        }),
        env: process.env
      });
      const cfStaleJson = await cfStaleRes.json();
      assert.strictEqual(cfStaleRes.status, 403);
      assert.strictEqual(cfStaleJson.code, 'COD_DISABLED_GLOBAL');

      // 5. Executive Owner turns COD back ON -> eligibility & COD order creation succeed on both Node and CF
      const cfAdminBlockedOnRes = await cfAdminStoreHandler({
        request: new Request('https://smmtaj-ramanagara.foodbliz.in/api/admin-store', {
          method: 'POST',
          headers: { 'content-type': 'application/json', authorization: `Bearer ${cfAdminToken}` },
          body: JSON.stringify({ action: 'save_settings', settings: { storeOpen: true, codEnabled: true } })
        }),
        env: process.env
      });
      assert.strictEqual(cfAdminBlockedOnRes.status, 403);

      const cfOnRes = await cfAdminStoreHandler({
        request: new Request('https://smmtaj-ramanagara.foodbliz.in/api/admin-store', {
          method: 'POST',
          headers: { 'content-type': 'application/json', authorization: `Bearer ${cfOwnerToken}` },
          body: JSON.stringify({ action: 'save_settings', settings: { storeOpen: true, codEnabled: true } })
        }),
        env: process.env
      });
      assert.strictEqual(cfOnRes.status, 200);
      assert.strictEqual(dbSettings.codEnabled, true);
      invalidateKitchenStoreSettingsCache();

      const { req: okNodeReq, res: okNodeRes } = createMockReqRes({
        body: {
          action: 'create_order',
          checkoutToken: stalePreToggleToken,
          order: { id: '#TAJ-RESTORED-1', customerPhone: '9876543210' }
        }
      });
      await nodeOrderActionHandler(okNodeReq, okNodeRes);
      assert.strictEqual(okNodeRes.statusCode, 200);
      assert.strictEqual(okNodeRes.responseData?.success, true);

      const cfToken = signCfPayload({
        numericTotal: 250,
        total: '₹250',
        items: [{ id: 'dish-1', name: 'Chicken Biryani', price: 250, quantity: 1 }],
        codEnabled: true,
        codDisabledGlobal: false,
        verifiedAt: Date.now()
      }, process.env);
      const okCfRes = await cfOrderActionHandler({
        request: new Request('https://smmtaj-ramanagara.foodbliz.in/api/order-action', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            action: 'create_order',
            checkoutToken: cfToken,
            order: { id: '#TAJ-RESTORED-2', customerPhone: '9876543210' }
          })
        }),
        env: process.env
      });
      assert.strictEqual(okCfRes.status, 200);
      const okCfJson = await okCfRes.json();
      assert.strictEqual(okCfJson.success, true);
    } finally {
      globalThis.fetch = prevFetch;
      for (const [k, v] of Object.entries(prevEnv)) {
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
      }
    }
  });
});
