import test, { describe } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import vercelOrderActionHandler, {
  invalidateOrderActionMemoryCache as invalidateVercelCache,
  invalidateKitchenStoreSettingsCache as invalidateVercelSettingsCache
} from '../api/order-action.js';
import {
  onRequest as cfOrderActionOnRequest,
  invalidateOrderActionMemoryCache as invalidateCfCache,
  invalidateKitchenStoreSettingsCache as invalidateCfSettingsCache
} from '../functions/api/order-action.js';
import { createAdminToken as createVercelToken } from '../api/_auth.js';
import { createAdminToken as createCfToken } from '../functions/api/_auth.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, '..');

function installSupabaseFetchMock({ orders = [], storeSettings = null, riders = [] } = {}) {
  const queryLog = [];
  globalThis.fetch = async (input, init = {}) => {
    const rawUrl = typeof input === 'string' ? input : (input?.url || String(input));
    const u = new URL(rawUrl);
    const pathname = u.pathname;
    const method = String(init?.method || input?.method || 'GET').toUpperCase();
    const hdrs = init?.headers || input?.headers || {};
    const acceptHeader = typeof hdrs.get === 'function'
      ? (hdrs.get('accept') || '')
      : (hdrs.Accept || hdrs.accept || '');

    let table = 'unknown';
    if (pathname.endsWith('/orders')) table = 'orders';
    else if (pathname.endsWith('/riders')) table = 'riders';
    else if (pathname.endsWith('/store_settings')) table = 'store_settings';

    queryLog.push({ table, pathname, search: u.search, method });

    if (table === 'store_settings') {
      const row = storeSettings ? { id: 'restaurant_config', settings: structuredClone(storeSettings) } : null;
      const payload = acceptHeader.includes('vnd.pgrst.object+json')
        ? row
        : (row ? [row] : []);
      return new Response(JSON.stringify(payload), {
        status: 200,
        headers: { 'content-type': 'application/json' }
      });
    }

    if (table === 'riders') {
      let rows = riders.map((r) => structuredClone(r));
      const pinEq = u.searchParams.get('pin');
      if (pinEq && pinEq.startsWith('eq.')) {
        const targetPin = pinEq.slice(3);
        rows = rows.filter((r) => String(r.pin || '') === targetPin);
      }
      const payload = acceptHeader.includes('vnd.pgrst.object+json')
        ? (rows[0] || null)
        : rows;
      return new Response(JSON.stringify(payload), {
        status: 200,
        headers: { 'content-type': 'application/json' }
      });
    }

    if (table === 'orders') {
      if ((u.searchParams.get('status') || '') === 'eq.pending_payment') {
        return new Response(JSON.stringify([]), {
          status: 200,
          headers: { 'content-type': 'application/json' }
        });
      }
      let rows = orders.map((o) => structuredClone(o));
      const statusParam = u.searchParams.get('status') || '';
      if (statusParam.startsWith('in.(') && statusParam.endsWith(')')) {
        const allowed = statusParam.slice(4, -1).split(',').map((s) => s.trim());
        rows = rows.filter((r) => allowed.includes(r.status));
      }
      const neqStatus = u.searchParams.get('status') || '';
      if (neqStatus.startsWith('neq.')) {
        rows = rows.filter((r) => r.status !== neqStatus.slice(4));
      }
      return new Response(JSON.stringify(rows), {
        status: 200,
        headers: { 'content-type': 'application/json' }
      });
    }

    return new Response(JSON.stringify([]), {
      status: 200,
      headers: { 'content-type': 'application/json' }
    });
  };
  return { queryLog };
}

async function pollVercel({ headers = {}, env = {} } = {}) {
  const resState = { statusCode: 200, headers: {}, body: null };
  const req = {
    method: 'GET',
    url: '/api/order-action?action=kitchen_poll',
    query: { action: 'kitchen_poll' },
    headers: { ...headers },
    __testEnv: env
  };
  const res = {
    setHeader(k, v) { resState.headers[String(k).toLowerCase()] = v; },
    status(c) { resState.statusCode = c; return res; },
    json(b) { resState.body = b; return res; },
    end() { return res; }
  };
  await vercelOrderActionHandler(req, res);
  return resState;
}

async function pollCf({ headers = {}, env = {} } = {}) {
  const req = new Request('https://smm.foodbliz.in/api/order-action?action=kitchen_poll', {
    method: 'GET',
    headers
  });
  const resp = await cfOrderActionOnRequest({
    request: req,
    env: { ...env }
  });
  return {
    statusCode: resp.status,
    headers: Object.fromEntries(resp.headers.entries()),
    body: await resp.json().catch(() => null)
  };
}

describe('SMM Taj Imperia Rider Live Notification, Instant Accept GPS & Progress Bar Suite', () => {
  test('1. Dual-API kitchen_poll computes delivery_distance_km & estimated_rider_payout across payout models with zero extra queries', async () => {
    const prevNodeEnv = process.env.NODE_ENV;
    const prevEnv = process.env.ENVIRONMENT;
    const prevSecret = process.env.SESSION_SECRET;
    const prevSbUrl = process.env.SUPABASE_URL;
    const prevViteUrl = process.env.VITE_SUPABASE_URL;
    const prevSbKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
    const prevFetch = globalThis.fetch;
    const prevCaches = globalThis.caches;

    try {
      const secret = 'test-session-secret-32-chars-minimum-len';
      process.env.SESSION_SECRET = secret;
      process.env.NODE_ENV = 'production';
      process.env.ENVIRONMENT = 'production';
      process.env.SUPABASE_URL = 'https://mock-rider-notif-sb.local';
      process.env.VITE_SUPABASE_URL = 'https://mock-rider-notif-sb.local';
      process.env.SUPABASE_SERVICE_ROLE_KEY = 'service-role-key-mock';

      const prodEnv = {
        NODE_ENV: 'production',
        ENVIRONMENT: 'production',
        SESSION_SECRET: secret,
        SUPABASE_URL: 'https://mock-rider-notif-sb.local',
        VITE_SUPABASE_URL: 'https://mock-rider-notif-sb.local',
        SUPABASE_SERVICE_ROLE_KEY: 'service-role-key-mock'
      };

      const vercelRiderToken = createVercelToken(undefined, 'rider', prodEnv, { riderPin: '4422' });
      const cfRiderToken = createCfToken(undefined, 'rider', prodEnv, { riderPin: '4422' });

      const nowIso = new Date().toISOString();
      const baseOrders = [
        {
          id: '#TAJ-501',
          status: 'ready_for_pickup',
          customer_name: 'Aarav',
          total: '₹320',
          pickup_code: '4821',
          created_at: nowIso,
          assigned_rider_pin: '',
          payment_status: 'Pending',
          is_paid_online: false,
          payment_method: 'COD',
          doorstep_upi: false,
          address_details: { distanceKm: 2.44 },
          order_scope: 'main_only'
        },
        {
          id: '#TAJ-502',
          status: 'ready_for_pickup',
          customer_name: 'Neha',
          total: '₹450',
          pickup_code: '9102',
          created_at: nowIso,
          assigned_rider_pin: '',
          payment_status: 'Paid',
          is_paid_online: true,
          payment_method: 'Online',
          doorstep_upi: false,
          address_details: {},
          order_scope: 'main_only'
        }
      ];

      const scenarios = [
        {
          name: 'tiered_standard',
          settings: {
            storeOpen: true,
            payoutConfig: {
              activeMethod: 'tiered_standard',
              tieredStandard: { basePay: 25, baseKm: 1.0, extraKmRate: 10 }
            }
          },
          expectedDist1: 2.4,
          expectedPayout1: 39,
          expectedDist2: null,
          expectedPayout2: null
        },
        {
          name: 'tiered_milestone',
          settings: {
            storeOpen: true,
            payoutConfig: {
              activeMethod: 'tiered_milestone',
              tieredMilestone: { basePay: 30, baseKm: 1.4, extraKmRate: 15, milestoneOrders: 10, surgeExtraKmRate: 20 }
            }
          },
          expectedDist1: 2.4,
          expectedPayout1: 45,
          expectedDist2: null,
          expectedPayout2: null
        },
        {
          name: 'flat_linear / per_km',
          settings: {
            storeOpen: true,
            payoutConfig: {
              activeMethod: 'per_km',
              flatLinear: { ratePerKm: 20 }
            }
          },
          expectedDist1: 2.4,
          expectedPayout1: 48,
          expectedDist2: null,
          expectedPayout2: null
        },
        {
          name: 'fixed',
          settings: {
            storeOpen: true,
            payoutConfig: {
              activeMethod: 'fixed',
              fixedAmount: 42
            }
          },
          expectedDist1: 2.4,
          expectedPayout1: 42,
          expectedDist2: null,
          expectedPayout2: 42
        },
        {
          name: 'percentage',
          settings: {
            storeOpen: true,
            payoutConfig: {
              activeMethod: 'percentage',
              percentage: 10
            }
          },
          expectedDist1: 2.4,
          expectedPayout1: 32,
          expectedDist2: null,
          expectedPayout2: 45
        }
      ];

      for (const sc of scenarios) {
        const edgeCacheStore = new Map();
        globalThis.caches = {
          default: {
            async match(req) {
              const key = typeof req === 'string' ? req : req.url;
              const val = edgeCacheStore.get(key);
              return val ? val.clone() : undefined;
            },
            async put(req, res) {
              const key = typeof req === 'string' ? req : req.url;
              edgeCacheStore.set(key, res.clone());
            },
            async delete(req) {
              const key = typeof req === 'string' ? req : req.url;
              edgeCacheStore.delete(key);
              return true;
            }
          }
        };

        invalidateVercelCache({ invalidateSettings: true });
        invalidateVercelSettingsCache();
        invalidateCfCache({ invalidateSettings: true });
        invalidateCfSettingsCache();

        const vercelMock = installSupabaseFetchMock({
          orders: baseOrders,
          storeSettings: sc.settings,
          riders: [{ pin: '4422', status: 'online' }]
        });
        const vRes = await pollVercel({ headers: { authorization: `Bearer ${vercelRiderToken}` }, env: prodEnv });

        assert.equal(vRes.statusCode, 200, `Vercel ${sc.name} failed`);
        assert.equal(vRes.body[0].delivery_distance_km, sc.expectedDist1, `${sc.name} order 1 distance`);
        assert.equal(vRes.body[0].estimated_rider_payout, sc.expectedPayout1, `${sc.name} order 1 payout`);
        assert.equal(vRes.body[1].delivery_distance_km, sc.expectedDist2, `${sc.name} order 2 distance`);
        assert.equal(vRes.body[1].estimated_rider_payout, sc.expectedPayout2, `${sc.name} order 2 payout`);

        // Confirm zero extra store_settings queries on subsequent warm poll
        const preSettingsCount = vercelMock.queryLog.filter((q) => q.table === 'store_settings').length;
        const preOrdersCount = vercelMock.queryLog.filter((q) => q.table === 'orders').length;
        assert.equal(preSettingsCount, 1, 'store_settings should only be queried once');

        const vCached = await pollVercel({ headers: { authorization: `Bearer ${vercelRiderToken}` }, env: prodEnv });
        assert.equal(vCached.statusCode, 200);
        assert.equal(vCached.body[0].estimated_rider_payout, sc.expectedPayout1);
        assert.equal(vercelMock.queryLog.filter((q) => q.table === 'store_settings').length, 1, 'Memory cache hit must not re-query store_settings');
        assert.equal(vercelMock.queryLog.filter((q) => q.table === 'orders').length, preOrdersCount, 'Memory cache hit must not re-query orders');

        // Confirm CF handler produces identical output and isolates public edge cache
        installSupabaseFetchMock({
          orders: baseOrders,
          storeSettings: sc.settings,
          riders: [{ pin: '4422', status: 'online' }]
        });
        const cfRes = await pollCf({ headers: { Authorization: `Bearer ${cfRiderToken}` }, env: prodEnv });
        assert.equal(cfRes.statusCode, 200, `CF ${sc.name} failed`);
        assert.deepStrictEqual(vRes.body, cfRes.body, `Dual-API parity mismatch for ${sc.name}`);

        const publicCachedRes = edgeCacheStore.get('https://smm.foodbliz.in/api/order-action?action=kitchen_poll');
        assert.ok(publicCachedRes, 'CF must store public edge cache entry');
        const publicCachedBody = await publicCachedRes.clone().json();
        assert.equal(publicCachedBody[0].delivery_distance_km, undefined, 'Public cache must never expose delivery_distance_km');
        assert.equal(publicCachedBody[0].estimated_rider_payout, undefined, 'Public cache must never expose estimated_rider_payout');
        assert.equal(publicCachedBody[0].pickup_code, '', 'Public cache must mask pickup_code');

        // Confirm unauthenticated production call is rejected with 401
        const [vUnauth, cfUnauth] = await Promise.all([
          pollVercel({ headers: {}, env: prodEnv }),
          pollCf({ headers: {}, env: prodEnv })
        ]);
        assert.equal(vUnauth.statusCode, 401);
        assert.equal(cfUnauth.statusCode, 401);
      }
    } finally {
      if (prevNodeEnv === undefined) delete process.env.NODE_ENV;
      else process.env.NODE_ENV = prevNodeEnv;
      if (prevEnv === undefined) delete process.env.ENVIRONMENT;
      else process.env.ENVIRONMENT = prevEnv;
      if (prevSecret === undefined) delete process.env.SESSION_SECRET;
      else process.env.SESSION_SECRET = prevSecret;
      if (prevSbUrl === undefined) delete process.env.SUPABASE_URL;
      else process.env.SUPABASE_URL = prevSbUrl;
      if (prevViteUrl === undefined) delete process.env.VITE_SUPABASE_URL;
      else process.env.VITE_SUPABASE_URL = prevViteUrl;
      if (prevSbKey === undefined) delete process.env.SUPABASE_SERVICE_ROLE_KEY;
      else process.env.SUPABASE_SERVICE_ROLE_KEY = prevSbKey;
      globalThis.fetch = prevFetch;
      if (prevCaches === undefined) delete globalThis.caches;
      else globalThis.caches = prevCaches;
      invalidateVercelCache({ invalidateSettings: true });
      invalidateVercelSettingsCache();
      invalidateCfCache({ invalidateSettings: true });
      invalidateCfSettingsCache();
    }
  });

  test('2. Dual-API kitchen_poll hides delivery_distance_km and estimated_rider_payout when unauthenticated in non-prod projection', () => {
    const apiSrc = fs.readFileSync(path.join(ROOT, 'api/order-action.js'), 'utf8');
    const cfSrc = fs.readFileSync(path.join(ROOT, 'functions/api/order-action.js'), 'utf8');
    for (const [label, src] of [['api/order-action.js', apiSrc], ['functions/api/order-action.js', cfSrc]]) {
      const match = src.match(/const\s+projectPollRows\s*=\s*\(rows\)\s*=>\s*\(rows\s*\|\|\s*\[\]\)\.map\(row\s*=>\s*\(\{[\s\S]*?\}\)\);/);
      assert.ok(match, `${label} must define projectPollRows`);
      const body = match[0];
      const hasAuthIdx = body.indexOf('...(hasAuth ? {');
      assert.ok(hasAuthIdx !== -1, `${label} projectPollRows must gate fields behind hasAuth`);
      const beforeAuth = body.slice(0, hasAuthIdx);
      const insideAuth = body.slice(hasAuthIdx);
      assert.equal(beforeAuth.includes('delivery_distance_km'), false, `${label} must not expose delivery_distance_km outside hasAuth`);
      assert.equal(beforeAuth.includes('estimated_rider_payout'), false, `${label} must not expose estimated_rider_payout outside hasAuth`);
      assert.ok(insideAuth.includes('delivery_distance_km'), `${label} must include delivery_distance_km inside hasAuth`);
      assert.ok(insideAuth.includes('estimated_rider_payout'), `${label} must include estimated_rider_payout inside hasAuth`);
    }
  });

  test('3. delivery.js exposes __handleNativeAcceptOrder and deduped syncNativeRiderTripNotification across portal lifecycle', () => {
    const deliveryJs = fs.readFileSync(path.join(ROOT, 'delivery.js'), 'utf8');

    // TDZ check for lastNativeTripPayloadJson
    const tripCacheDecl = deliveryJs.indexOf('let lastNativeTripPayloadJson = null;');
    const firstApplyDuty = deliveryJs.indexOf('applyRiderDutyUI(isDutyOn);');
    assert.ok(tripCacheDecl !== -1 && tripCacheDecl < firstApplyDuty, 'lastNativeTripPayloadJson must be declared before applyRiderDutyUI(isDutyOn)');

    // __handleNativeAcceptOrder hydrates GPS, syncs missing order, calls handleStartDelivery
    assert.match(
      deliveryJs,
      /window\.__handleNativeAcceptOrder\s*=\s*async function\s*\(orderId,\s*nativeGps\s*=\s*null,\s*acceptSeq\s*=\s*null\)[\s\S]*processedNativeAcceptSeqs[\s\S]*stopRiderAlarm\(\{\s*acknowledge:\s*true\s*\}\)[\s\S]*isRiderGpsSyncedAndFresh\(\)[\s\S]*acceptPositionFix\([\s\S]*initialSessionBootPromise[\s\S]*handleStartDelivery\(/
    );

    // syncNativeRiderTripNotification builds deduped payload and calls AndroidNative bridge
    assert.match(deliveryJs, /function syncNativeRiderTripNotification\(\)/);
    assert.match(deliveryJs, /function clearNativeRiderTripNotification\(\)/);
    assert.match(deliveryJs, /if \(payloadJson === lastNativeTripPayloadJson\) return;/);
    assert.match(deliveryJs, /window\.AndroidNative\.updateRiderTripNotification\(payloadJson\)/);
    assert.match(deliveryJs, /window\.AndroidNative\.clearRiderTripNotification\(\)/);
    assert.match(deliveryJs, /getOrderPickupTarget\(primaryOrder,\s*riderLiveLocation\)/);
    assert.match(deliveryJs, /stage === 'on_the_way' \? 75 : \(stage === 'ready_for_pickup' \? 50 : 30\)/);
    assert.match(deliveryJs, /function renderPortal\(\)[\s\S]*syncNativeRiderTripNotification\(\)/);
    assert.match(deliveryJs, /function lockRiderPortalState[\s\S]*clearNativeRiderTripNotification\(\)/);
    assert.match(deliveryJs, /function pauseRiderBreakActivity[\s\S]*clearNativeRiderTripNotification\(\)/);
  });

  test('4. Dual-API kitchen_poll handles malformed totals, 0 km, NaN/empty configs & null storeSettings without NaN/Infinity or crash', async () => {
    const prevNodeEnv = process.env.NODE_ENV;
    const prevEnv = process.env.ENVIRONMENT;
    const prevSecret = process.env.SESSION_SECRET;
    const prevSbUrl = process.env.SUPABASE_URL;
    const prevViteUrl = process.env.VITE_SUPABASE_URL;
    const prevSbKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
    const prevFetch = globalThis.fetch;
    const prevCaches = globalThis.caches;

    try {
      const secret = 'test-session-secret-32-chars-minimum-len';
      process.env.SESSION_SECRET = secret;
      process.env.NODE_ENV = 'production';
      process.env.ENVIRONMENT = 'production';
      process.env.SUPABASE_URL = 'https://mock-rider-notif-sb.local';
      process.env.VITE_SUPABASE_URL = 'https://mock-rider-notif-sb.local';
      process.env.SUPABASE_SERVICE_ROLE_KEY = 'service-role-key-mock';

      const prodEnv = {
        NODE_ENV: 'production',
        ENVIRONMENT: 'production',
        SESSION_SECRET: secret,
        SUPABASE_URL: 'https://mock-rider-notif-sb.local',
        VITE_SUPABASE_URL: 'https://mock-rider-notif-sb.local',
        SUPABASE_SERVICE_ROLE_KEY: 'service-role-key-mock'
      };

      const vercelRiderToken = createVercelToken(undefined, 'rider', prodEnv, { riderPin: '4422' });
      const cfRiderToken = createCfToken(undefined, 'rider', prodEnv, { riderPin: '4422' });
      const nowIso = new Date().toISOString();

      const edgeOrders = [
        {
          id: '#TAJ-EDGE-1',
          status: 'ready_for_pickup',
          customer_name: 'Edge1',
          total: '₹450',
          pickup_code: '1111',
          created_at: nowIso,
          assigned_rider_pin: '',
          address_details: { distanceKm: 0 }
        },
        {
          id: '#TAJ-EDGE-2',
          status: 'ready_for_pickup',
          customer_name: 'Edge2',
          total: 'free',
          pickup_code: '2222',
          created_at: nowIso,
          assigned_rider_pin: '',
          address_details: { distanceKm: 'not-a-num' }
        },
        {
          id: '#TAJ-EDGE-3',
          status: 'ready_for_pickup',
          customer_name: 'Edge3',
          total: '₹1,250.50',
          pickup_code: '3333',
          created_at: nowIso,
          assigned_rider_pin: '',
          address_details: null
        },
        {
          id: '#TAJ-EDGE-4',
          status: 'ready_for_pickup',
          customer_name: 'Edge4',
          total: '₹450',
          pickup_code: '4444',
          created_at: nowIso,
          assigned_rider_pin: '',
          address_details: { distanceKm: 2.5 }
        }
      ];

      const configs = [
        { name: 'null settings', settings: null, exp4: 40 },
        {
          name: 'empty-string overrides fallback cleanly',
          settings: {
            storeOpen: true,
            payoutConfig: {
              activeMethod: 'tiered_standard',
              tieredStandard: { basePay: '', baseKm: '', extraKmRate: '' }
            }
          },
          exp4: 40
        },
        {
          name: 'NaN percentage rejects safely',
          settings: {
            storeOpen: true,
            payoutConfig: {
              activeMethod: 'percentage',
              percentage: 'NaN'
            }
          },
          exp4: null
        },
        {
          name: 'valid percentage with comma total',
          settings: {
            storeOpen: true,
            payoutConfig: {
              activeMethod: 'percentage',
              percentage: 10
            }
          },
          exp3: 125.05,
          exp4: 45
        }
      ];

      for (const cfg of configs) {
        const edgeCacheStore = new Map();
        globalThis.caches = {
          default: {
            async match(req) {
              const hit = edgeCacheStore.get(typeof req === 'string' ? req : req.url);
              return hit ? hit.clone() : undefined;
            },
            async put(req, res) {
              edgeCacheStore.set(typeof req === 'string' ? req : req.url, res.clone());
            },
            async delete(req) {
              return edgeCacheStore.delete(typeof req === 'string' ? req : req.url);
            }
          }
        };

        invalidateVercelCache({ invalidateSettings: true });
        invalidateVercelSettingsCache();
        invalidateCfCache({ invalidateSettings: true });
        invalidateCfSettingsCache();

        installSupabaseFetchMock({
          orders: edgeOrders,
          storeSettings: cfg.settings,
          riders: [{ pin: '4422', status: 'online' }]
        });
        const vRes = await pollVercel({ headers: { authorization: `Bearer ${vercelRiderToken}` }, env: prodEnv });

        installSupabaseFetchMock({
          orders: edgeOrders,
          storeSettings: cfg.settings,
          riders: [{ pin: '4422', status: 'online' }]
        });
        const cfRes = await pollCf({ headers: { Authorization: `Bearer ${cfRiderToken}` }, env: prodEnv });

        assert.equal(vRes.statusCode, 200, `${cfg.name} vercel status`);
        assert.equal(cfRes.statusCode, 200, `${cfg.name} cf status`);
        assert.deepStrictEqual(vRes.body, cfRes.body, `${cfg.name} dual-API parity`);
        for (const item of vRes.body) {
          assert.ok(
            item.delivery_distance_km === null || Number.isFinite(item.delivery_distance_km),
            `${cfg.name} distance must never be NaN/Infinity`
          );
          assert.ok(
            item.estimated_rider_payout === null || Number.isFinite(item.estimated_rider_payout),
            `${cfg.name} payout must never be NaN/Infinity`
          );
        }
        assert.equal(vRes.body[0].delivery_distance_km, null, `${cfg.name} 0 km returns null`);
        assert.equal(vRes.body[1].delivery_distance_km, null, `${cfg.name} NaN km returns null`);
        assert.equal(vRes.body[1].estimated_rider_payout, null, `${cfg.name} non-numeric total returns null`);
        if (cfg.exp3 !== undefined) {
          assert.equal(vRes.body[2].estimated_rider_payout, cfg.exp3);
        }
        assert.equal(vRes.body[3].estimated_rider_payout, cfg.exp4);
      }
    } finally {
      if (prevNodeEnv === undefined) delete process.env.NODE_ENV;
      else process.env.NODE_ENV = prevNodeEnv;
      if (prevEnv === undefined) delete process.env.ENVIRONMENT;
      else process.env.ENVIRONMENT = prevEnv;
      if (prevSecret === undefined) delete process.env.SESSION_SECRET;
      else process.env.SESSION_SECRET = prevSecret;
      if (prevSbUrl === undefined) delete process.env.SUPABASE_URL;
      else process.env.SUPABASE_URL = prevSbUrl;
      if (prevViteUrl === undefined) delete process.env.VITE_SUPABASE_URL;
      else process.env.VITE_SUPABASE_URL = prevViteUrl;
      if (prevSbKey === undefined) delete process.env.SUPABASE_SERVICE_ROLE_KEY;
      else process.env.SUPABASE_SERVICE_ROLE_KEY = prevSbKey;
      globalThis.fetch = prevFetch;
      if (prevCaches === undefined) delete globalThis.caches;
      else globalThis.caches = prevCaches;
      invalidateVercelCache({ invalidateSettings: true });
      invalidateVercelSettingsCache();
      invalidateCfCache({ invalidateSettings: true });
      invalidateCfSettingsCache();
    }
  });

  test('5. Audit Hardening: delivery.js cold-start drain, break-silence & coordinate bounds guards, and white-label alert copy', () => {
    const deliveryJs = fs.readFileSync(path.join(ROOT, 'delivery.js'), 'utf8');

    assert.match(deliveryJs, /if \(!isStaffSessionActive\('rider'\) \|\| !isDutyOn \|\| isRiderBreakSilenceActive\(\)\)/);
    assert.match(deliveryJs, /initialSessionBootPromise = checkRiderSession\(\);[\s\S]*window\.__pendingNativeAccept/);
    assert.match(deliveryJs, /rawDropLat >= -90 && rawDropLat <= 90/);
    assert.match(deliveryJs, /rawPickupLng >= -180 && rawPickupLng <= 180/);
    assert.match(deliveryJs, /function formatRiderIncomingAlertCopy\(order\)/);
    assert.match(deliveryJs, /🛵 New Delivery/);
    assert.match(deliveryJs, /Pickup ready • \$\{payText\} — Tap Accept to take this order/);
    assert.match(deliveryJs, /Pickup Point/);
  });
});
