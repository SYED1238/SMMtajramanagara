import test, { describe } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

process.env.NODE_ENV = 'test';
const TEST_SECRET = 'stage1_audit_test_session_secret_minimum_32_chars!';
process.env.SESSION_SECRET = TEST_SECRET;

import * as nodeAuth from '../api/_auth.js';
import * as cfAuth from '../functions/api/_auth.js';
import nodeAdminAuth from '../api/admin-auth.js';
import { onRequest as cfAdminAuth } from '../functions/api/admin-auth.js';
import nodeAdminStore, { invalidateAdminStoreSettingsCache } from '../api/admin-store.js';
import { onRequest as cfAdminStore, invalidateAdminStoreSettingsCache as invalidateCfAdminSettingsCache } from '../functions/api/admin-store.js';
import nodeOrderAction, { invalidateOrderActionMemoryCache, invalidateKitchenStoreSettingsCache } from '../api/order-action.js';
import { onRequest as cfOrderAction, invalidateOrderActionMemoryCache as invalidateCfOrderCache, invalidateKitchenStoreSettingsCache as invalidateCfKitchenSettingsCache } from '../functions/api/order-action.js';
import { verifyStaffPin } from '../securityUtils.js';
import { initIosPasscodeLock } from '../passcodeLockService.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');

function makeNodeRes() {
  const headers = {};
  let statusCode = 200;
  let body = null;
  return {
    setHeader(k, v) { headers[String(k).toLowerCase()] = v; },
    status(c) { statusCode = c; return this; },
    json(d) { body = d; return this; },
    end(s) {
      if (s && body === null) {
        try { body = JSON.parse(s); } catch { body = s; }
      }
      return this;
    },
    get statusCode() { return statusCode; },
    get body() { return body; },
    get headers() { return headers; }
  };
}

async function callNode(handler, { method = 'POST', url = '/api/test', query = {}, headers = {}, body = null, env = null, sb = null } = {}) {
  const req = {
    method,
    url,
    query,
    headers: { origin: 'https://smmtaj-ramanagara.foodbliz.in', ...headers },
    body,
    ...(env ? { __testEnv: env } : {}),
    ...(sb ? { sb } : {})
  };
  const res = makeNodeRes();
  await handler(req, res);
  return { status: res.statusCode, headers: res.headers, body: res.body };
}

async function callCf(fn, { method = 'POST', url = 'https://smmtaj-ramanagara.foodbliz.in/api/test', headers = {}, body = null, env = {}, sb = null } = {}) {
  const reqHeaders = new Headers({ origin: 'https://smmtaj-ramanagara.foodbliz.in', ...headers });
  const init = { method, headers: reqHeaders };
  if (method !== 'GET' && method !== 'HEAD' && body !== null) {
    if (!reqHeaders.has('Content-Type')) reqHeaders.set('Content-Type', 'application/json');
    init.body = typeof body === 'string' ? body : JSON.stringify(body);
  }
  const resp = await fn({
    request: new Request(url, init),
    env: { SESSION_SECRET: TEST_SECRET, NODE_ENV: 'test', ...env },
    ...(sb ? { sb } : {}),
    waitUntil() {}
  });
  const text = await resp.text();
  let parsed = null;
  try { parsed = JSON.parse(text); } catch { parsed = text; }
  return { status: resp.status, headers: Object.fromEntries(resp.headers.entries()), body: parsed };
}

describe('STAGE 1 SECURITY AUDIT REGRESSION SUITE (FIXES #1–#12)', () => {
  test('CRIT #1: create_order validates tokenTime (missing/0/>15m), binds user_id to verified JWT, forces tracking_token/status, and strips reserved address_details keys', async () => {
    const prevEnv = { ...process.env };
    try {
      process.env.SESSION_SECRET = TEST_SECRET;
      process.env.NODE_ENV = 'test';

      // 1a. Missing/0 tokenTime & expired (>15m) tokenTime rejected (Dual-API)
      const noTimeNodeTok = nodeAuth.signPayload({ numericTotal: 250, items: [{ id: 'd1', price: 250, quantity: 1 }] });
      const zeroTimeCfTok = cfAuth.signPayload({ numericTotal: 250, items: [{ id: 'd1', price: 250, quantity: 1 }], verifiedAt: 0 }, { SESSION_SECRET: TEST_SECRET });
      const expiredNodeTok = nodeAuth.signPayload({ numericTotal: 250, items: [{ id: 'd1', price: 250, quantity: 1 }], verifiedAt: Date.now() - (16 * 60 * 1000) });

      for (const tok of [noTimeNodeTok, zeroTimeCfTok, expiredNodeTok]) {
        const nRes = await callNode(nodeOrderAction, { body: { action: 'create_order', checkoutToken: tok, order: { customerPhone: '9876543210' } } });
        const cRes = await callCf(cfOrderAction, { body: { action: 'create_order', checkoutToken: tok, order: { customerPhone: '9876543210' } } });
        assert.equal(nRes.status, 400);
        assert.equal(cRes.status, 400);
      }

      // 1b. Non-staff order strips forged user_id/status/tracking_token/address_details reserved keys & binds verified JWT uid
      const validNodeTok = nodeAuth.signPayload({
        numericTotal: 250,
        total: '₹250',
        items: [{ id: 'd1', name: 'Biryani', price: 250, quantity: 1 }],
        codEnabled: true,
        verifiedAt: Date.now()
      });
      const validCfTok = cfAuth.signPayload({
        numericTotal: 250,
        total: '₹250',
        items: [{ id: 'd1', name: 'Biryani', price: 250, quantity: 1 }],
        codEnabled: true,
        verifiedAt: Date.now()
      }, { SESSION_SECRET: TEST_SECRET });

      const baseForgedOrder = {
        id: '#TAJ-CRIT1',
        customerName: 'Attacker',
        customerPhone: '9876543210',
        user_id: 'forged-victim-uid',
        tracking_token: 'attacker-chosen-token-1234',
        status: 'delivered',
        address_details: {
          flatNo: '42A',
          landmark: 'Near Clock Tower',
          lat: 12.721,
          lng: 77.283,
          paidMidDelivery: true,
          midpayCfOrderId: 'cf_forged',
          refundAmount: 999,
          payoutSettled: true
        }
      };

      // Guest (no customer JWT) -> user_id forced null
      const guestN = await callNode(nodeOrderAction, { body: { action: 'create_order', checkoutToken: validNodeTok, order: baseForgedOrder } });
      const guestC = await callCf(cfOrderAction, { body: { action: 'create_order', checkoutToken: validCfTok, order: baseForgedOrder } });
      for (const res of [guestN, guestC]) {
        assert.equal(res.status, 200);
        assert.equal(res.body.order.user_id, null);
        assert.equal(res.body.order.status, 'accepted');
        assert.notEqual(res.body.trackingToken, 'attacker-chosen-token-1234');
        assert.equal(res.body.order.address_details.flatNo, '42A');
        assert.equal(res.body.order.address_details.landmark, 'Near Clock Tower');
        assert.equal(res.body.order.address_details.paidMidDelivery, undefined);
        assert.equal(res.body.order.address_details.midpayCfOrderId, undefined);
        assert.equal(res.body.order.address_details.refundAmount, undefined);
        assert.equal(res.body.order.address_details.payoutSettled, undefined);
      }

      // Signed-in customer JWT -> user_id bound from verified JWT, ignoring forged body.order.user_id
      const fakeJwt = 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJ2ZXJpZmllZC11aWQifQ.sig1234567890abcdef';
      const authN = await callNode(nodeOrderAction, {
        headers: { authorization: `Bearer ${fakeJwt}` },
        env: { SESSION_SECRET: TEST_SECRET, NODE_ENV: 'test', __testSupabaseUser: { id: 'verified-uid-123', email: 'v@example.com' } },
        body: { action: 'create_order', checkoutToken: validNodeTok, order: baseForgedOrder }
      });
      const authC = await callCf(cfOrderAction, {
        headers: { authorization: `Bearer ${fakeJwt}` },
        env: { __testSupabaseUser: { id: 'verified-uid-123', email: 'v@example.com' } },
        body: { action: 'create_order', checkoutToken: validCfTok, order: baseForgedOrder }
      });
      assert.equal(authN.body.order.user_id, 'verified-uid-123');
      assert.equal(authC.body.order.user_id, 'verified-uid-123');
    } finally {
      process.env = prevEnv;
    }
  });

  test('CRIT #2: get_settings allowlists public fields (never ownerPinHash/payoutConfig), get_payout_settings restricts to owner/rider, and Migration 32 locks RLS', async () => {
    const prevSbUrl = process.env.SUPABASE_URL;
    const prevSbKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
    const prevFetch = globalThis.fetch;
    const mockCfDbEnv = {
      SESSION_SECRET: TEST_SECRET,
      SUPABASE_URL: 'https://mock-settings.local',
      SUPABASE_SERVICE_ROLE_KEY: 'mock-service-key'
    };
    try {
      process.env.SESSION_SECRET = TEST_SECRET;
      process.env.SUPABASE_URL = mockCfDbEnv.SUPABASE_URL;
      process.env.SUPABASE_SERVICE_ROLE_KEY = mockCfDbEnv.SUPABASE_SERVICE_ROLE_KEY;
      invalidateAdminStoreSettingsCache();
      invalidateCfAdminSettingsCache();

      globalThis.fetch = async (url) => {
        const u = String(url);
        if (u.includes('/rest/v1/store_settings')) {
          if (u.includes('owner_private_settings')) {
            return new Response(JSON.stringify([
              { id: 'owner_private_settings', settings: { payoutConfig: { activeMethod: 'per_km', flatLinear: { ratePerKm: 18 } }, kmPayoutRate: 18 } }
            ]), { status: 200, headers: { 'Content-Type': 'application/json' } });
          }
          const pub = {
            id: 'restaurant_config',
            settings: {
              storeOpen: true,
              openTime: '11:00 AM',
              closeTime: '11:30 PM',
              codEnabled: true,
              ownerPin: '9999',
              ownerPinHash: 'deadbeefhash',
              payoutConfig: { activeMethod: 'per_km' },
              kmPayoutRate: 18,
              internalSecretNote: 'do-not-leak'
            }
          };
          return new Response(JSON.stringify(u.includes('eq.') ? pub : [pub]), { status: 200, headers: { 'Content-Type': 'application/json' } });
        }
        return new Response(JSON.stringify([]), { status: 200, headers: { 'Content-Type': 'application/json' } });
      };

      const nGet = await callNode(nodeAdminStore, { method: 'GET', url: '/api/admin-store?action=get_settings&fresh=1', query: { action: 'get_settings', fresh: '1' } });
      const cGet = await callCf(cfAdminStore, { method: 'GET', url: 'https://smmtaj-ramanagara.foodbliz.in/api/admin-store?action=get_settings&fresh=1', env: mockCfDbEnv });
      for (const r of [nGet, cGet]) {
        assert.equal(r.status, 200);
        assert.equal(r.body.settings.storeOpen, true);
        assert.equal(r.body.settings.ownerPin, undefined);
        assert.equal(r.body.settings.ownerPinHash, undefined);
        assert.equal(r.body.settings.payoutConfig, undefined);
        assert.equal(r.body.settings.kmPayoutRate, undefined);
        assert.equal(r.body.settings.internalSecretNote, undefined);
      }

      // get_payout_settings allows owner & rider, rejects admin & corner with 403
      const adminTok = nodeAuth.createAdminToken(undefined, 'admin');
      const ownerTok = nodeAuth.createAdminToken(undefined, 'owner');
      const riderTok = nodeAuth.createAdminToken(undefined, 'rider', { riderPin: '3141' });
      const cornerTok = nodeAuth.createAdminToken(undefined, 'corner', { cornerId: 'c1' });
      const cfOwnerTok = cfAuth.createAdminToken(undefined, 'owner', { SESSION_SECRET: TEST_SECRET });
      const cfAdminTok = cfAuth.createAdminToken(undefined, 'admin', { SESSION_SECRET: TEST_SECRET });

      assert.equal((await callNode(nodeAdminStore, { headers: { authorization: `Bearer ${adminTok}` }, body: { action: 'get_payout_settings' } })).status, 403);
      assert.equal((await callNode(nodeAdminStore, { headers: { authorization: `Bearer ${cornerTok}` }, body: { action: 'get_payout_settings' } })).status, 403);
      assert.equal((await callCf(cfAdminStore, { env: mockCfDbEnv, headers: { authorization: `Bearer ${cfAdminTok}` }, body: { action: 'get_payout_settings' } })).status, 403);

      const nOwnerPayout = await callNode(nodeAdminStore, { headers: { authorization: `Bearer ${ownerTok}` }, body: { action: 'get_payout_settings' } });
      const nRiderPayout = await callNode(nodeAdminStore, { headers: { authorization: `Bearer ${riderTok}` }, body: { action: 'get_payout_settings' } });
      const cOwnerPayout = await callCf(cfAdminStore, { env: mockCfDbEnv, headers: { authorization: `Bearer ${cfOwnerTok}` }, body: { action: 'get_payout_settings' } });
      assert.equal(nOwnerPayout.status, 200);
      assert.equal(nRiderPayout.status, 200);
      assert.equal(cOwnerPayout.status, 200);
      assert.equal(nOwnerPayout.body.kmPayoutRate, 18);
      assert.equal(cOwnerPayout.body.payoutConfig?.flatLinear?.ratePerKm, 18);

      // Client static code & SQL migration assertions
      const ownerJs = fs.readFileSync(path.join(ROOT_DIR, 'owner.js'), 'utf8');
      const secJs = fs.readFileSync(path.join(ROOT_DIR, 'securityUtils.js'), 'utf8');
      const mig32 = fs.readFileSync(path.join(ROOT_DIR, 'supabase_migration_32_store_settings_lockdown.sql'), 'utf8');
      assert.doesNotMatch(ownerJs, /ownerPinHash/);
      assert.doesNotMatch(ownerJs, /DEFAULT_OWNER_PIN_HASH/);
      assert.doesNotMatch(secJs, /DEFAULT_OWNER_PIN_HASH|DEFAULT_ADMIN_PIN_HASH|DEFAULT_RIDER_PIN_HASH/);
      assert.match(mig32, /owner_private_settings/);
      assert.match(mig32, /USING\s*\(\s*id\s*NOT\s+IN\s*\(\s*'riders_roster'\s*,\s*'owner_private_settings'\s*\)\s*\)/i);
    } finally {
      globalThis.fetch = prevFetch;
      if (prevSbUrl === undefined) delete process.env.SUPABASE_URL; else process.env.SUPABASE_URL = prevSbUrl;
      if (prevSbKey === undefined) delete process.env.SUPABASE_SERVICE_ROLE_KEY; else process.env.SUPABASE_SERVICE_ROLE_KEY = prevSbKey;
    }
  });

  test('HIGH #3: admin blocked from save_corner, delete_corner, corner_price/owner_markup, and owner-only settings fields', async () => {
    const adminN = nodeAuth.createAdminToken(undefined, 'admin');
    const adminC = cfAuth.createAdminToken(undefined, 'admin', { SESSION_SECRET: TEST_SECRET });
    const cfTestEnv = { SESSION_SECRET: TEST_SECRET, SUPABASE_URL: '', SUPABASE_SERVICE_ROLE_KEY: '' };

    for (const act of ['save_corner', 'delete_corner']) {
      assert.equal((await callNode(nodeAdminStore, { headers: { authorization: `Bearer ${adminN}` }, body: { action: act, corner: { id: 'c1', name: 'C', corner_type: 'outside' }, cornerId: 'c1' } })).status, 403);
      assert.equal((await callCf(cfAdminStore, { env: cfTestEnv, headers: { authorization: `Bearer ${adminC}` }, body: { action: act, corner: { id: 'c1', name: 'C', corner_type: 'outside' }, cornerId: 'c1' } })).status, 403);
    }

    const restrictedSettingsPatches = [
      { codEnabled: false },
      { offerDiscountPercent: 50 },
      { deliveryRadiusKm: 15 },
      { freeDeliveryThreshold: 100 },
      { ownerPinHash: 'abc' },
      { payoutConfig: { activeMethod: 'percentage' } }
    ];
    for (const patch of restrictedSettingsPatches) {
      assert.equal((await callNode(nodeAdminStore, { headers: { authorization: `Bearer ${adminN}` }, body: { action: 'save_settings', patch } })).status, 403);
      assert.equal((await callCf(cfAdminStore, { env: cfTestEnv, headers: { authorization: `Bearer ${adminC}` }, body: { action: 'save_settings', patch } })).status, 403);
    }

    // Operational kitchen toggles remain allowed for admin
    const okAdminPatch = { storeOpen: false, kitchenPrepMinMins: 25 };
    assert.equal((await callNode(nodeAdminStore, { headers: { authorization: `Bearer ${adminN}` }, body: { action: 'save_settings', patch: okAdminPatch } })).status, 200);
    assert.equal((await callCf(cfAdminStore, { env: cfTestEnv, headers: { authorization: `Bearer ${adminC}` }, body: { action: 'save_settings', patch: okAdminPatch } })).status, 200);
  });

  test('HIGH #4: request_cash_handover rejects admin & empty/mismatched tokenPin and omits pin/UPI/bank columns', async () => {
    const adminTok = nodeAuth.createAdminToken(undefined, 'admin');
    const riderNoPinTok = nodeAuth.createAdminToken(undefined, 'rider');
    const riderOtherPinTok = nodeAuth.createAdminToken(undefined, 'rider', { riderPin: '5262' });
    const riderOkTok = nodeAuth.createAdminToken(undefined, 'rider', { riderPin: '3141' });

    const cfAdminTok = cfAuth.createAdminToken(undefined, 'admin', { SESSION_SECRET: TEST_SECRET });
    const cfRiderNoPinTok = cfAuth.createAdminToken(undefined, 'rider', { SESSION_SECRET: TEST_SECRET });
    const cfRiderOkTok = cfAuth.createAdminToken(undefined, 'rider', { SESSION_SECRET: TEST_SECRET }, { riderPin: '3141' });

    assert.equal((await callNode(nodeOrderAction, { headers: { authorization: `Bearer ${adminTok}` }, body: { action: 'request_cash_handover', pin: '3141' } })).status, 403);
    assert.equal((await callNode(nodeOrderAction, { headers: { authorization: `Bearer ${riderNoPinTok}` }, body: { action: 'request_cash_handover', pin: '3141' } })).status, 401);
    assert.equal((await callNode(nodeOrderAction, { headers: { authorization: `Bearer ${riderOtherPinTok}` }, body: { action: 'request_cash_handover', pin: '3141' } })).status, 403);
    assert.equal((await callCf(cfOrderAction, { headers: { authorization: `Bearer ${cfAdminTok}` }, body: { action: 'request_cash_handover', pin: '3141' } })).status, 403);
    assert.equal((await callCf(cfOrderAction, { headers: { authorization: `Bearer ${cfRiderNoPinTok}` }, body: { action: 'request_cash_handover', pin: '3141' } })).status, 401);

    const nHandover = await callNode(nodeOrderAction, { headers: { authorization: `Bearer ${riderOkTok}` }, body: { action: 'request_cash_handover', pin: '3141', status: 'requested', amount: 420 } });
    const cHandover = await callCf(cfOrderAction, { headers: { authorization: `Bearer ${cfRiderOkTok}` }, body: { action: 'request_cash_handover', pin: '3141', status: 'requested', amount: 420 } });
    for (const r of [nHandover, cHandover]) {
      assert.equal(r.status, 200);
      assert.equal(r.body.rider.pin, undefined);
      assert.equal(r.body.rider.upi_vpa, undefined);
      assert.equal(r.body.rider.bank_account_no, undefined);
      assert.equal(r.body.rider.bank_ifsc, undefined);
    }
  });

  test('HIGH #5: firstIat 7-day hard cap, refresh fail-closed 503 on DB error, disabled corner rejection, and inactive rider 403', async () => {
    // 5a. Immutable firstIat > 7 days rejected
    const expiredOriginTs = Date.now() - (nodeAuth.MAX_SESSION_LIFETIME_MS + 5000);
    const agedNodeTok = nodeAuth.createAdminToken(60 * 60 * 1000, 'owner', { firstIat: expiredOriginTs });
    const agedCfTok = cfAuth.createAdminToken(60 * 60 * 1000, 'owner', { SESSION_SECRET: TEST_SECRET }, { firstIat: expiredOriginTs });
    assert.equal(nodeAuth.verifyAdminToken({ headers: { authorization: `Bearer ${agedNodeTok}` } }).valid, false);
    assert.equal(cfAuth.verifyAdminToken({ headers: { get: (k) => k === 'authorization' ? `Bearer ${agedCfTok}` : null } }, { SESSION_SECRET: TEST_SECRET }).valid, false);
    assert.equal((await callNode(nodeAdminAuth, { headers: { authorization: `Bearer ${agedNodeTok}`, 'x-forwarded-for': '198.51.100.1' }, body: { action: 'refresh' } })).status, 401);
    assert.equal((await callCf(cfAdminAuth, { headers: { authorization: `Bearer ${agedCfTok}`, 'cf-connecting-ip': '198.51.100.2' }, body: { action: 'refresh' } })).status, 401);

    // 5b. DB failure during refresh returns 503 (never mints a fresh token)
    const prevFetch = globalThis.fetch;
    const prevSbUrl = process.env.SUPABASE_URL;
    const prevSbKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
    try {
      process.env.SUPABASE_URL = 'https://mock-refresh-err.local';
      process.env.SUPABASE_SERVICE_ROLE_KEY = 'mock-service-key';
      globalThis.fetch = async () => new Response('down', { status: 503 });
      const freshRiderN = nodeAuth.createAdminToken(undefined, 'rider', { riderPin: '3141' });
      const freshRiderC = cfAuth.createAdminToken(undefined, 'rider', { SESSION_SECRET: TEST_SECRET }, { riderPin: '3141' });
      const nDbFail = await callNode(nodeAdminAuth, { headers: { authorization: `Bearer ${freshRiderN}`, 'x-forwarded-for': '198.51.100.3' }, body: { action: 'refresh' } });
      const cDbFail = await callCf(cfAdminAuth, {
        env: { SUPABASE_URL: 'https://mock-refresh-err.local', SUPABASE_SERVICE_ROLE_KEY: 'mock-service-key' },
        headers: { authorization: `Bearer ${freshRiderC}`, 'cf-connecting-ip': '198.51.100.4' },
        body: { action: 'refresh' }
      });
      assert.equal(nDbFail.status, 503);
      assert.equal(cDbFail.status, 503);
    } finally {
      globalThis.fetch = prevFetch;
      if (prevSbUrl === undefined) delete process.env.SUPABASE_URL; else process.env.SUPABASE_URL = prevSbUrl;
      if (prevSbKey === undefined) delete process.env.SUPABASE_SERVICE_ROLE_KEY; else process.env.SUPABASE_SERVICE_ROLE_KEY = prevSbKey;
    }

    // 5c. Inactive rider rejected (403) on operational mutations & disabled corner rejected on corner_order_action
    const riderTok = nodeAuth.createAdminToken(undefined, 'rider', { riderPin: '3141' });
    const cornerTok = nodeAuth.createAdminToken(undefined, 'corner', { cornerId: 'fast-food' });
    assert.equal((await callNode(nodeOrderAction, {
      headers: { authorization: `Bearer ${riderTok}` },
      body: { action: 'set_rider_duty', pin: '3141', status: 'online', simulateRiderStatus: 'inactive' }
    })).status, 403);
    assert.equal((await callNode(nodeOrderAction, {
      headers: { authorization: `Bearer ${cornerTok}` },
      body: {
        action: 'corner_order_action',
        orderId: '#TAJ-C1',
        cornerId: 'fast-food',
        decision: 'accept',
        simulateCorners: [{ id: 'fast-food', is_enabled_by_kitchen: false }]
      }
    })).status, 403);
  });

  test('HIGH #6: client bypasses removed (owner ?preview, securityUtils quickbite_riders fallback, passcodeLockService defaultCode)', async () => {
    const ownerJs = fs.readFileSync(path.join(ROOT_DIR, 'owner.js'), 'utf8');
    assert.doesNotMatch(ownerJs, /searchParams\)\.has\(['"]preview['"]\)/);

    const origFetch = globalThis.fetch;
    const origLs = globalThis.localStorage;
    try {
      globalThis.localStorage = { getItem: (k) => k === 'quickbite_riders' ? JSON.stringify([{ pin: '3141', name: 'Offline' }]) : null, setItem() {}, removeItem() {} };
      globalThis.fetch = async () => { throw new Error('network unreachable'); };
      const riderOk = await verifyStaffPin('rider', '3141');
      assert.equal(riderOk, false, 'Rider auth must fail closed without localStorage fallback');
    } finally {
      globalThis.fetch = origFetch;
      if (origLs === undefined) delete globalThis.localStorage; else globalThis.localStorage = origLs;
    }

    // passcodeLockService must not grant access without onVerify
    let successCalled = false;
    const origWin = globalThis.window;
    globalThis.window = { addEventListener() {}, removeEventListener() {} };
    try {
      const overlayEl = { classList: { add() {}, remove() {} }, style: { display: '' }, querySelectorAll: () => [] };
      const dotsEl = { classList: { add() {}, remove() {} }, querySelectorAll: () => [] };
      const handlers = {};
      const keypadEl = { addEventListener(ev, fn) { handlers[ev] = fn; } };
      initIosPasscodeLock({ overlayEl, dotsEl, keypadEl, defaultCode: '1234', onSuccess: () => { successCalled = true; } });
      for (const d of ['1', '2', '3', '4']) {
        await handlers.click?.({ target: { closest: () => ({ getAttribute: (k) => (k === 'data-key' ? d : null), dataset: { key: d }, classList: { add() {}, remove() {} } }) } });
      }
      await new Promise((r) => setTimeout(r, 40));
      assert.equal(successCalled, false);
    } finally {
      if (origWin === undefined) delete globalThis.window; else globalThis.window = origWin;
    }
  });

  test('HIGH #7: getSigningSecret refuses fallback to R2_SECRET_ACCESS_KEY or unset dev/test env, and wrangler.jsonc sets ENVIRONMENT=production', () => {
    const wranglerCfg = JSON.parse(fs.readFileSync(path.join(ROOT_DIR, 'wrangler.jsonc'), 'utf8'));
    assert.equal(wranglerCfg?.vars?.ENVIRONMENT, 'production');

    const prevNode = process.env.NODE_ENV;
    const prevEnv = process.env.ENVIRONMENT;
    const prevSecret = process.env.SESSION_SECRET;
    const prevR2 = process.env.R2_SECRET_ACCESS_KEY;
    try {
      delete process.env.SESSION_SECRET;
      process.env.R2_SECRET_ACCESS_KEY = 'very_long_r2_secret_access_key_that_must_not_sign_tokens';
      process.env.NODE_ENV = 'production';
      assert.throws(() => nodeAuth.getSigningSecret(), /SESSION_SECRET/);
      assert.throws(() => cfAuth.getSigningSecret({ R2_SECRET_ACCESS_KEY: process.env.R2_SECRET_ACCESS_KEY, ENVIRONMENT: 'production' }), /SESSION_SECRET/);

      delete process.env.NODE_ENV;
      delete process.env.ENVIRONMENT;
      assert.throws(() => nodeAuth.getSigningSecret({}), /SESSION_SECRET/);
    } finally {
      if (prevNode === undefined) delete process.env.NODE_ENV; else process.env.NODE_ENV = prevNode;
      if (prevEnv === undefined) delete process.env.ENVIRONMENT; else process.env.ENVIRONMENT = prevEnv;
      if (prevSecret === undefined) delete process.env.SESSION_SECRET; else process.env.SESSION_SECRET = prevSecret;
      if (prevR2 === undefined) delete process.env.R2_SECRET_ACCESS_KEY; else process.env.R2_SECRET_ACCESS_KEY = prevR2;
    }
  });

  test('MED/LOW #8-#12: server delivered_at, sync_orders tracking_token/PII redaction, readiness in claim_order, rate limits, poll secret, middleware & prod CORS', async () => {
    const ownerTok = nodeAuth.createAdminToken(undefined, 'owner');
    const riderTok = nodeAuth.createAdminToken(undefined, 'rider', { riderPin: '3141' });
    const cfOwnerTok = cfAuth.createAdminToken(undefined, 'owner', { SESSION_SECRET: TEST_SECRET });
    const cfRiderTok = cfAuth.createAdminToken(undefined, 'rider', { SESSION_SECRET: TEST_SECRET }, { riderPin: '3141' });

    // #8: update_status forces server delivered_at (ignores client spoofed deliveredAt)
    const beforeMs = Date.now();
    const updN = await callNode(nodeOrderAction, {
      headers: { authorization: `Bearer ${ownerTok}` },
      body: {
        action: 'update_status',
        orderId: '#TAJ-D1',
        status: 'delivered',
        deliveredAt: 1000,
        simulateOrders: [{ id: '#TAJ-D1', status: 'on_the_way', payment_method: 'Online', is_paid_online: true, payment_status: 'Paid', numeric_total: 250 }]
      }
    });
    const updC = await callCf(cfOrderAction, {
      headers: { authorization: `Bearer ${cfOwnerTok}` },
      body: {
        action: 'update_status',
        orderId: '#TAJ-D2',
        status: 'delivered',
        deliveredAt: 1000,
        simulateOrders: [{ id: '#TAJ-D2', status: 'on_the_way', payment_method: 'Online', is_paid_online: true, payment_status: 'Paid', numeric_total: 250 }]
      }
    });
    assert.equal(updN.status, 200);
    assert.equal(updC.status, 200);
    assert.ok(updN.body.order.delivered_at >= beforeMs);
    assert.ok(updC.body.order.delivered_at >= beforeMs);

    // #9a: sync_orders omits tracking_token and redacts unassigned pre-pickup customer PII for rider
    const syncRows = [
      { id: '#UNASSIGNED', status: 'cooking', created_at: Date.now(), assigned_rider_pin: '', tracking_token: 'secret-tok-1', customer_phone: '9876500001', customer_email: 'u@example.com', delivery_address: 'Secret St 1', items: [] },
      { id: '#ASSIGNED', status: 'on_the_way', created_at: Date.now(), assigned_rider_pin: '3141', tracking_token: 'secret-tok-2', customer_phone: '9876500002', customer_email: 'a@example.com', delivery_address: 'Real St 2', items: [] }
    ];
    const rSyncN = await callNode(nodeOrderAction, { headers: { authorization: `Bearer ${riderTok}` }, body: { action: 'sync_orders', simulateOrders: syncRows } });
    const rSyncC = await callCf(cfOrderAction, { headers: { authorization: `Bearer ${cfRiderTok}` }, body: { action: 'sync_orders', simulateOrders: syncRows } });
    for (const r of [rSyncN, rSyncC]) {
      const unassigned = r.body.orders.find(o => o.id === '#UNASSIGNED');
      const assigned = r.body.orders.find(o => o.id === '#ASSIGNED');
      assert.equal(unassigned.tracking_token, undefined);
      assert.equal(unassigned.customer_phone, undefined);
      assert.equal(unassigned.customer_email, undefined);
      assert.equal(unassigned.delivery_address, undefined);
      assert.equal(assigned.tracking_token, undefined);
      assert.equal(assigned.customer_phone, '9876500002');
      assert.equal(assigned.delivery_address, 'Real St 2');
    }

    // #9b: claim_order enforces readiness even for owner
    const mockClaimSb = {
      from(table) {
        if (table === 'orders') {
          const q = {
            eq: () => q,
            or: () => q,
            maybeSingle: async () => ({ data: { id: '#COOK', status: 'cooking', assigned_rider_pin: '', order_scope: 'main_only', items: [] }, error: null })
          };
          return { select: () => q };
        }
        return { select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: { pin: '3141', status: 'online' }, error: null }) }) }) };
      }
    };
    const claimN = await callNode(nodeOrderAction, { sb: mockClaimSb, headers: { authorization: `Bearer ${ownerTok}` }, body: { action: 'claim_order', orderId: '#COOK', riderPin: '3141', riderName: 'Imran' } });
    const claimC = await callCf(cfOrderAction, { sb: mockClaimSb, headers: { authorization: `Bearer ${cfOwnerTok}` }, body: { action: 'claim_order', orderId: '#COOK', riderPin: '3141', riderName: 'Imran' } });
    assert.equal(claimN.status, 400);
    assert.equal(claimC.status, 400);

    // #10: failed refreshes increment rate-limit counter and trigger 429
    const agedTok = nodeAuth.createAdminToken(60 * 60 * 1000, 'owner', { firstIat: Date.now() - (nodeAuth.MAX_SESSION_LIFETIME_MS + 1000) });
    for (let i = 0; i < 8; i++) {
      await callNode(nodeAdminAuth, { headers: { authorization: `Bearer ${agedTok}`, 'x-forwarded-for': '203.0.113.77' }, body: { action: 'refresh' } });
    }
    const throttled = await callNode(nodeAdminAuth, { headers: { authorization: `Bearer ${agedTok}`, 'x-forwarded-for': '203.0.113.77' }, body: { action: 'refresh' } });
    assert.equal(throttled.status, 429);

    // #11: kitchen_poll ignores ?key= query param and corner_poll rejects KITCHEN_POLL_SECRET in production
    const prevProd = process.env.NODE_ENV;
    const prevPollSecret = process.env.KITCHEN_POLL_SECRET;
    try {
      process.env.NODE_ENV = 'production';
      process.env.KITCHEN_POLL_SECRET = 'kitchen-poll-secret-123456';
      const kpQuery = await callNode(nodeOrderAction, { method: 'GET', url: '/api/order-action?action=kitchen_poll&key=kitchen-poll-secret-123456', query: { action: 'kitchen_poll', key: 'kitchen-poll-secret-123456' } });
      assert.equal(kpQuery.status, 401);
      const cpKey = await callNode(nodeOrderAction, { method: 'GET', url: '/api/order-action?action=corner_poll', query: { action: 'corner_poll' }, headers: { 'x-kitchen-poll-key': 'kitchen-poll-secret-123456' } });
      assert.equal(cpKey.status, 401);

      // #12: non-string PIN rejected, x-admin-token CORS header present, strict prod CORS, middleware includes /api/customer-email
      const badTypePin = await callNode(nodeAdminAuth, { headers: { 'x-forwarded-for': '203.0.113.88' }, body: { pin: 8899 } });
      assert.equal(badTypePin.status, 400);
      assert.match(String(badTypePin.headers['access-control-allow-headers'] || ''), /x-admin-token/i);
      assert.equal(badTypePin.headers['access-control-allow-origin'], 'https://smmtaj-ramanagara.foodbliz.in');

      assert.equal(nodeAuth.isOriginAllowed('http://localhost:5173', { ENVIRONMENT: 'production' }), false);
      assert.equal(nodeAuth.isOriginAllowed('https://evil.smmtaj-ramanagara.pages.dev', { ENVIRONMENT: 'production' }), false);
      assert.equal(nodeAuth.isOriginAllowed('https://smmtaj-ramanagara.foodbliz.in', { ENVIRONMENT: 'production' }), true);
    } finally {
      if (prevProd === undefined) delete process.env.NODE_ENV; else process.env.NODE_ENV = prevProd;
      if (prevPollSecret === undefined) delete process.env.KITCHEN_POLL_SECRET; else process.env.KITCHEN_POLL_SECRET = prevPollSecret;
    }

    const mw = fs.readFileSync(path.join(ROOT_DIR, 'functions/_middleware.js'), 'utf8');
    assert.match(mw, /'\/api\/customer-email'/);
  });
});
