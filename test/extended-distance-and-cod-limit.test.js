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

import {
  RESTAURANT_ANCHOR,
  computeRoadDistanceKm,
  computeExtendedDistanceSurcharge,
  normalizeKitchenDistanceRules,
  resolveOrderDistanceAndRules,
  evaluateCornerAwareCheckout,
  normalizeCornerRecord,
  applyCornerDistanceConfigsMap
} from '../api/_corners.js';
import { DEFAULT_SETTINGS, dataService } from '../dataService.js';
import {
  resolveStoreBranch,
  checkCodEligibility
} from '../src/services/dataService.js';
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

function readProjectFile(relPath) {
  return fs.readFileSync(path.join(rootDir, relPath), 'utf8');
}

function createMockReqRes({ method = 'POST', headers = {}, body = null, url = '/api/checkout' } = {}) {
  let statusCode = 200;
  let responseData = null;
  const responseHeaders = {};
  const req = {
    method,
    url,
    query: {},
    headers: { 'x-forwarded-for': '127.0.0.1', origin: 'http://localhost:5173', ...headers },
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

test('DUAL-DOT EXTENDED DELIVERY DISTANCE & COD CUTOFF LIMITS — FULL STACK PARITY (SMM)', async (t) => {
  const storage = new Map();
  const mockLocalStorage = {
    getItem: (k) => (storage.has(String(k)) ? storage.get(String(k)) : null),
    setItem: (k, v) => storage.set(String(k), String(v)),
    removeItem: (k) => storage.delete(String(k)),
    clear: () => storage.clear(),
    key: (i) => Array.from(storage.keys())[i] ?? null,
    get length() { return storage.size; }
  };

  const ANCHOR = RESTAURANT_ANCHOR; // { lat: 12.7214574, lng: 77.2829333 }
  const CLOSE_PIN = { lat: 12.732, lng: ANCHOR.lng };     // ~1.8 km
  const EXT_PIN = { lat: 12.750, lng: ANCHOR.lng };       // ~4.9 km
  const FAR_PIN = { lat: 12.790, lng: ANCHOR.lng };       // ~11.8 km

  // Corner located ~4.9 km north of SMM anchor, customer close (~1.7 km) to Corner
  const CORNER_PIN = { lat: 12.750, lng: ANCHOR.lng };
  const CORNER_NEAR_CUST = { lat: 12.760, lng: ANCHOR.lng }; // ~1.7 km from CORNER_PIN, ~6.6 km from ANCHOR
  const CORNER_FAR_CUST = { lat: 12.795, lng: ANCHOR.lng };  // ~7.8 km from CORNER_PIN

  const closeDist = computeRoadDistanceKm(ANCHOR.lat, ANCHOR.lng, CLOSE_PIN.lat, CLOSE_PIN.lng);
  const extDist = computeRoadDistanceKm(ANCHOR.lat, ANCHOR.lng, EXT_PIN.lat, EXT_PIN.lng);
  const farDist = computeRoadDistanceKm(ANCHOR.lat, ANCHOR.lng, FAR_PIN.lat, FAR_PIN.lng);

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

  await t.test('1. Dual-API _corners.js parity & Dual-Dot surcharge math', () => {
    const apiCorners = readProjectFile('api/_corners.js');
    const cfCorners = readProjectFile('functions/api/_corners.js');
    assert.equal(apiCorners, cfCorners, 'api/_corners.js and functions/api/_corners.js must be identical');

    assert.equal(computeExtendedDistanceSurcharge(2.5, 3, 20), 0);
    assert.equal(computeExtendedDistanceSurcharge(3, 3, 20), 0);
    assert.equal(computeExtendedDistanceSurcharge(4.2, 3, 15), 18); // Math.round(1.2 * 15) = 18
    assert.equal(computeExtendedDistanceSurcharge(5.2, 3, 15), 33); // Math.round(2.2 * 15) = 33
    assert.equal(computeExtendedDistanceSurcharge(5.2, 3, 0), 0);

    const rules = normalizeKitchenDistanceRules({
      deliveryRadiusKm: 6,
      deliveryBaseRadiusKm: 10, // should clamp <= maxRadiusKm
      deliveryExtraPerKmFee: 12,
      codDistanceLimitEnabled: true,
      codMaxDistanceKm: 4
    });
    assert.equal(rules.maxRadiusKm, 6);
    assert.equal(rules.baseRadiusKm, 6);
    assert.equal(rules.extraPerKmFee, 12);
    assert.equal(rules.codDistanceLimitEnabled, true);
    assert.equal(rules.codMaxDistanceKm, 4);
  });

  await t.test('2. Corner-only Custom vs Inherited rules and Mixed cart Main Kitchen override', () => {
    const cornerCustom = normalizeCornerRecord({
      id: 'juice-hub',
      name: 'Juice Hub',
      corner_type: 'outside',
      lat: CORNER_PIN.lat,
      lng: CORNER_PIN.lng,
      corner_only_delivery_mode: 'fixed',
      corner_only_delivery_fee: 20,
      custom_delivery_rules_enabled: true,
      delivery_base_radius_km: 2,
      delivery_max_radius_km: 6,
      delivery_extra_per_km_fee: 10,
      cod_distance_limit_enabled: true,
      cod_max_distance_km: 3
    });
    const cornerInherit = normalizeCornerRecord({
      id: 'chaat-stall',
      name: 'Chaat Stall',
      corner_type: 'outside',
      lat: CORNER_PIN.lat,
      lng: CORNER_PIN.lng,
      corner_only_delivery_mode: 'free',
      custom_delivery_rules_enabled: false
    });
    const cornersMap = new Map([
      ['juice-hub', cornerCustom],
      ['chaat-stall', cornerInherit]
    ]);
    const kitchenSettings = {
      deliveryRadiusKm: 8,
      deliveryBaseRadiusKm: 3,
      deliveryExtraPerKmFee: 15,
      codDistanceLimitEnabled: true,
      codMaxDistanceKm: 4,
      deliveryFeeStandard: 40,
      freeDeliveryEnabled: true,
      freeDeliveryThreshold: 250
    };

    // Outside corner-only using Corner GPS + custom rules (customer ~1.7km from Corner, ~6.6km from Main)
    const custNearEval = resolveOrderDistanceAndRules({
      items: [{ id: 'j1', name: 'Mango Shake', cornerId: 'juice-hub', cornerType: 'outside', price: 120, quantity: 1 }],
      cornersMap,
      storeSettings: kitchenSettings,
      customerCoords: CORNER_NEAR_CUST
    });
    assert.equal(custNearEval.orderScope, 'outside_only');
    assert.equal(custNearEval.distanceOriginType, 'corner');
    assert.equal(custNearEval.distanceOriginName, 'Juice Hub');
    assert.equal(custNearEval.maxRadiusKm, 6);
    assert.equal(custNearEval.baseRadiusKm, 2);
    assert.equal(custNearEval.extraPerKmFee, 10);
    assert.equal(custNearEval.deliverable, true);
    assert.equal(custNearEval.codDisabledByDistance, false);

    // Outside corner-only exceeding corner's custom max radius (6 km)
    const custFarEval = resolveOrderDistanceAndRules({
      items: [{ id: 'j1', name: 'Mango Shake', cornerId: 'juice-hub', cornerType: 'outside', price: 120, quantity: 1 }],
      cornersMap,
      storeSettings: kitchenSettings,
      customerCoords: CORNER_FAR_CUST
    });
    assert.equal(custFarEval.deliverable, false);
    assert.equal(custFarEval.failingCornerName, 'Juice Hub');

    // Inherit mode: uses Main Kitchen 8 km max / 3 km base / 15 rate / 4 km COD measured from Corner GPS
    const inheritEval = resolveOrderDistanceAndRules({
      items: [{ id: 'c1', name: 'Pani Puri', cornerId: 'chaat-stall', cornerType: 'outside', price: 60, quantity: 1 }],
      cornersMap,
      storeSettings: kitchenSettings,
      customerCoords: CORNER_FAR_CUST
    });
    assert.equal(inheritEval.maxRadiusKm, 8);
    assert.equal(inheritEval.baseRadiusKm, 3);
    assert.equal(inheritEval.extraPerKmFee, 15);
    assert.equal(inheritEval.codMaxDistanceKm, 4);
    assert.equal(inheritEval.codDisabledByDistance, true);

    // Mixed cart ALWAYS measures from SMM Taj Main Kitchen & uses Main Kitchen rules
    const mixedEval = resolveOrderDistanceAndRules({
      items: [
        { id: 'm1', name: 'Biryani', price: 220, quantity: 1 },
        { id: 'j1', name: 'Mango Shake', cornerId: 'juice-hub', cornerType: 'outside', price: 120, quantity: 1 }
      ],
      cornersMap,
      storeSettings: kitchenSettings,
      customerCoords: CORNER_NEAR_CUST
    });
    assert.equal(mixedEval.orderScope, 'mixed');
    assert.equal(mixedEval.distanceOriginType, 'kitchen');
    assert.equal(mixedEval.distanceOriginName, 'SMM Taj Main Kitchen');
    assert.equal(mixedEval.extraPerKmFee, 15);
    assert.equal(mixedEval.codDisabledByDistance, true); // ~6.6 km > 4 km Main Kitchen COD cutoff
  });

  await t.test('3. evaluateCornerAwareCheckout splits baseDeliveryFee + proportional extendedDistanceFee', () => {
    const storeSettings = {
      deliveryRadiusKm: 8,
      deliveryBaseRadiusKm: 3,
      deliveryExtraPerKmFee: 10,
      deliveryFeeStandard: 40,
      freeDeliveryEnabled: true,
      freeDeliveryThreshold: 250
    };
    const withinBase = evaluateCornerAwareCheckout({
      verifiedItems: [{ id: 'm1', name: 'Biryani', price: 180, quantity: 1, total: 180 }],
      storeSettings,
      customerCoords: CLOSE_PIN
    });
    assert.equal(withinBase.baseDeliveryFee, 40);
    assert.equal(withinBase.extendedDistanceFee, 0);
    assert.equal(withinBase.deliveryFee, 40);

    const extWithBase = evaluateCornerAwareCheckout({
      verifiedItems: [{ id: 'm1', name: 'Biryani', price: 180, quantity: 1, total: 180 }],
      storeSettings,
      customerCoords: EXT_PIN
    });
    const expectedExt = computeExtendedDistanceSurcharge(extDist, 3, 10);
    assert.ok(expectedExt > 0, `Expected extended surcharge > 0 at ${extDist} km`);
    assert.equal(extWithBase.baseDeliveryFee, 40);
    assert.equal(extWithBase.extendedDistanceFee, expectedExt);
    assert.equal(extWithBase.deliveryFee, 40 + expectedExt);

    // Free delivery base threshold waives Card 1 base fee, while extended distance surcharge still applies beyond Dot 1
    const extFreeBase = evaluateCornerAwareCheckout({
      verifiedItems: [{ id: 'm1', name: 'Family Pack', price: 320, quantity: 1, total: 320 }],
      storeSettings,
      customerCoords: EXT_PIN
    });
    assert.equal(extFreeBase.baseDeliveryFee, 0);
    assert.equal(extFreeBase.extendedDistanceFee, expectedExt);
    assert.equal(extFreeBase.deliveryFee, expectedExt);
  });

  await t.test('4. Dual-API checkout.js (Node + CF) enforces Dot 1/Dot 2 surcharge, max limit & COD cutoff', async () => {
    const mockCfEnv = { SESSION_SECRET: 'test_session_secret_32_characters_long_secure_key!' };
    if (!process.env.SESSION_SECRET) {
      process.env.SESSION_SECRET = mockCfEnv.SESSION_SECRET;
    }
    const storeSettings = {
      storeOpen: true,
      deliveryRadiusKm: 8,
      deliveryBaseRadiusKm: 3,
      deliveryExtraPerKmFee: 10,
      deliveryFeeStandard: 40,
      freeDeliveryEnabled: true,
      freeDeliveryThreshold: 250,
      codEnabled: true,
      codDistanceLimitEnabled: true,
      codMaxDistanceKm: 4
    };
    const catalogDishes = [
      { id: 'd1', name: 'Chicken Biryani', price: 180, inStock: true }
    ];

    for (const [label, handler, isCf] of [
      ['Node', nodeCheckoutHandler, false],
      ['CF', cfCheckoutHandler, true]
    ]) {
      // Case A: Inside base & COD range
      const payloadA = {
        items: [{ id: 'd1', name: 'Chicken Biryani', price: 180, quantity: 1 }],
        lat: CLOSE_PIN.lat,
        lng: CLOSE_PIN.lng,
        catalogDishes,
        storeSettings
      };
      let resA;
      if (isCf) {
        const req = new Request('https://smmtaj-ramanagara.foodbliz.in/api/checkout', {
          method: 'POST',
          headers: { 'content-type': 'application/json', 'x-forwarded-for': '127.0.0.1' },
          body: JSON.stringify(payloadA)
        });
        const r = await handler({ request: req, env: mockCfEnv });
        resA = { status: r.status, body: await r.json() };
      } else {
        const { req, res } = createMockReqRes({ body: payloadA });
        await handler(req, res);
        resA = { status: res.statusCode, body: res.responseData };
      }
      assert.equal(resA.status, 200, `${label} close checkout failed`);
      assert.equal(resA.body.baseDeliveryFee, 40);
      assert.equal(resA.body.extendedDistanceFee, 0);
      assert.equal(resA.body.codDisabledByDistance, false);

      // Case B: Beyond Dot 1 & COD cutoff, inside Dot 2
      const payloadB = { ...payloadA, lat: EXT_PIN.lat, lng: EXT_PIN.lng };
      let resB;
      if (isCf) {
        const req = new Request('https://smmtaj-ramanagara.foodbliz.in/api/checkout', {
          method: 'POST',
          headers: { 'content-type': 'application/json', 'x-forwarded-for': '127.0.0.1' },
          body: JSON.stringify(payloadB)
        });
        const r = await handler({ request: req, env: mockCfEnv });
        resB = { status: r.status, body: await r.json() };
      } else {
        const { req, res } = createMockReqRes({ body: payloadB });
        await handler(req, res);
        resB = { status: res.statusCode, body: res.responseData };
      }
      assert.equal(resB.status, 200, `${label} extended checkout failed`);
      assert.ok(resB.body.extendedDistanceFee > 0);
      assert.equal(resB.body.deliveryFee, 40 + resB.body.extendedDistanceFee);
      assert.equal(resB.body.codDisabledByDistance, true);
      assert.equal(resB.body.codMaxDistanceKm, 4);
      assert.match(resB.body.codDistanceReason || '', /Cash on Delivery/i);

      // Case C: Beyond Dot 2 max radius -> 400
      const payloadC = { ...payloadA, lat: FAR_PIN.lat, lng: FAR_PIN.lng };
      let resC;
      if (isCf) {
        const req = new Request('https://smmtaj-ramanagara.foodbliz.in/api/checkout', {
          method: 'POST',
          headers: { 'content-type': 'application/json', 'x-forwarded-for': '127.0.0.1' },
          body: JSON.stringify(payloadC)
        });
        const r = await handler({ request: req, env: mockCfEnv });
        resC = { status: r.status, body: await r.json() };
      } else {
        const { req, res } = createMockReqRes({ body: payloadC });
        await handler(req, res);
        resC = { status: res.statusCode, body: res.responseData };
      }
      assert.equal(resC.status, 400, `${label} should reject distance ${farDist} > 8 km`);
    }
  });

  await t.test('5. Dual-API order-action.js enforces COD_DISABLED_DISTANCE on check_cod_eligibility & create_order', async () => {
    const mockCfEnv = { SESSION_SECRET: 'test_session_secret_32_characters_long_secure_key!' };
    if (!process.env.SESSION_SECRET) {
      process.env.SESSION_SECRET = mockCfEnv.SESSION_SECRET;
    }
    const storeSettings = {
      codEnabled: true,
      codDistanceLimitEnabled: true,
      codMaxDistanceKm: 3,
      deliveryRadiusKm: 8,
      deliveryBaseRadiusKm: 3
    };
    const catalogDishes = [{ id: 'd1', name: 'Chicken Biryani', price: 220, inStock: true }];

    // Get signed checkoutToken from EXT_PIN (~4.9 km > 3 km COD cutoff)
    const { req: ckReq, res: ckRes } = createMockReqRes({
      body: {
        items: [{ id: 'd1', name: 'Chicken Biryani', price: 220, quantity: 1 }],
        lat: EXT_PIN.lat,
        lng: EXT_PIN.lng,
        catalogDishes,
        storeSettings
      }
    });
    await nodeCheckoutHandler(ckReq, ckRes);
    assert.equal(ckRes.statusCode, 200);
    const checkoutToken = ckRes.responseData.checkoutToken;

    for (const [label, handler, isCf] of [
      ['Node', nodeOrderActionHandler, false],
      ['CF', cfOrderActionHandler, true]
    ]) {
      const eligBody = {
        action: 'check_cod_eligibility',
        phone: '9876543210',
        lat: EXT_PIN.lat,
        lng: EXT_PIN.lng,
        items: [{ id: 'd1', name: 'Chicken Biryani' }],
        storeSettings
      };
      let eligRes;
      if (isCf) {
        const req = new Request('https://smmtaj-ramanagara.foodbliz.in/api/order-action', {
          method: 'POST',
          headers: { 'content-type': 'application/json', 'x-forwarded-for': '127.0.0.1' },
          body: JSON.stringify(eligBody)
        });
        const r = await handler({ request: req, env: mockCfEnv });
        eligRes = { status: r.status, body: await r.json() };
      } else {
        const { req, res } = createMockReqRes({ url: '/api/order-action', body: eligBody });
        await handler(req, res);
        eligRes = { status: res.statusCode, body: res.responseData };
      }
      assert.equal(eligRes.status, 200, label);
      assert.equal(eligRes.body.codDisabledByDistance, true);
      assert.equal(eligRes.body.codMaxDistanceKm, 3);
      assert.ok(eligRes.body.codDistanceKm > 3);

      // Now try create_order with COD -> must return 403 COD_DISABLED_DISTANCE
      const createBody = {
        action: 'create_order',
        checkoutToken,
        storeSettings,
        order: {
          id: `#TAJ-DIST-${label}`,
          customerName: 'Test Buyer',
          customerPhone: '9876543210',
          deliveryAddress: 'Ext Rd, Ramanagara',
          lat: EXT_PIN.lat,
          lng: EXT_PIN.lng,
          items: [{ id: 'd1', name: 'Chicken Biryani', price: 220, quantity: 1 }]
        }
      };
      let createRes;
      if (isCf) {
        const req = new Request('https://smmtaj-ramanagara.foodbliz.in/api/order-action', {
          method: 'POST',
          headers: { 'content-type': 'application/json', 'x-forwarded-for': '127.0.0.1' },
          body: JSON.stringify(createBody)
        });
        const r = await handler({ request: req, env: mockCfEnv });
        createRes = { status: r.status, body: await r.json() };
      } else {
        const { req, res } = createMockReqRes({ url: '/api/order-action', body: createBody });
        await handler(req, res);
        createRes = { status: res.statusCode, body: res.responseData };
      }
      assert.equal(createRes.status, 403, `${label} create_order should reject COD beyond 3km`);
      assert.equal(createRes.body.code, 'COD_DISABLED_DISTANCE');
      assert.equal(createRes.body.codDisabledByDistance, true);
    }
  });

  await t.test('6. dataService.js, SQL migration 24, Admin UI, Corner Portal, and React Storefront wiring', () => {
    // 6a. DEFAULT_SETTINGS & setDeliveryRadius / checkDeliveryAvailability / addOrder
    assert.equal(DEFAULT_SETTINGS.deliveryBaseRadiusKm, 3);
    assert.equal(DEFAULT_SETTINGS.deliveryExtraPerKmFee, 0);
    assert.equal(DEFAULT_SETTINGS.codDistanceLimitEnabled, false);
    assert.equal(DEFAULT_SETTINGS.codMaxDistanceKm, 3);

    dataService.setDeliveryRadius({
      baseRadiusKm: 3,
      maxRadiusKm: 8,
      extraPerKmFee: 10,
      codDistanceLimitEnabled: true,
      codMaxDistanceKm: 4
    });
    const avail = dataService.checkDeliveryAvailability(EXT_PIN.lat, EXT_PIN.lng);
    assert.equal(avail.deliverable, true);
    assert.equal(avail.codDisabledByDistance, true);
    assert.ok(avail.extendedDistanceFee > 0);

    // 6b. React storefront service helpers
    const branch = resolveStoreBranch({
      deliveryRadiusKm: 10,
      deliveryBaseRadiusKm: 4,
      deliveryExtraPerKmFee: 18,
      codDistanceLimitEnabled: true,
      codMaxDistanceKm: 5
    });
    assert.equal(branch.deliveryRadiusKm, 10);
    assert.equal(branch.deliveryBaseRadiusKm, 4);
    assert.equal(branch.deliveryExtraPerKmFee, 18);
    assert.equal(branch.codDistanceLimitEnabled, true);
    assert.equal(branch.codMaxDistanceKm, 5);
    assert.equal(typeof checkCodEligibility, 'function');

    // 6c. applyCornerDistanceConfigsMap fallback hydration
    const hydrated = applyCornerDistanceConfigsMap(
      [{ id: 'c1', name: 'Juice', corner_type: 'outside' }],
      { c1: { customDeliveryRulesEnabled: true, deliveryBaseRadiusKm: 2, deliveryMaxRadiusKm: 6, deliveryExtraPerKmFee: 12, codDistanceLimitEnabled: true, codMaxDistanceKm: 3 } }
    );
    const normHydrated = normalizeCornerRecord(hydrated[0]);
    assert.equal(normHydrated.customDeliveryRulesEnabled, true);
    assert.equal(normHydrated.deliveryMaxRadiusKm, 6);
    assert.equal(normHydrated.deliveryExtraPerKmFee, 12);

    // 6d. SQL Migration 24, Rollback 24 & supabase_setup_smm.sql
    const migSql = readProjectFile('supabase_migration_24_extended_distance_and_cod_limits.sql');
    const rbSql = readProjectFile('supabase_rollback_24_extended_distance_and_cod_limits.sql');
    const setupSql = readProjectFile('supabase_setup_smm.sql');
    for (const col of [
      'custom_delivery_rules_enabled',
      'delivery_base_radius_km',
      'delivery_max_radius_km',
      'delivery_extra_per_km_fee',
      'cod_distance_limit_enabled',
      'cod_max_distance_km'
    ]) {
      assert.match(migSql, new RegExp(col));
      assert.match(rbSql, new RegExp(col));
      assert.match(setupSql, new RegExp(col));
    }

    // 6e. Kitchen Admin UI & Corner Portal
    const adminHtml = readProjectFile('admin.html');
    const adminJs = readProjectFile('admin.js');
    const adminCss = readProjectFile('admin.css');
    const cornerJs = readProjectFile('corner.js');
    assert.match(adminHtml, /id="delivery-base-radius-slider"/);
    assert.match(adminHtml, /id="input-delivery-extra-per-km"/);
    assert.match(adminHtml, /id="input-cod-distance-limit-enabled"/);
    assert.match(adminHtml, /id="corner-custom-delivery-rules"/);
    assert.match(adminHtml, /id="corner-cod-max-slider"/);
    assert.match(adminJs, /syncDualZoneSliderUI/);
    assert.match(adminJs, /syncCodDistanceSliderUI/);
    assert.match(adminJs, /custom_delivery_rules_enabled/);
    assert.match(adminCss, /\.dual-zone-header-grid/);
    assert.match(adminCss, /\.cod-distance-limit-box/);
    assert.match(cornerJs, /customDeliveryRulesEnabled/);

    // 6f. React Storefront CartPage & CheckoutModal wiring
    const cartJsx = readProjectFile('src/components/CartPage.jsx');
    const checkoutJsx = readProjectFile('src/components/CheckoutModal.jsx');
    const dsJs = readProjectFile('src/services/dataService.js');
    assert.match(dsJs, /resolveOrderDistanceAndRules/);
    assert.match(dsJs, /codDisabledByDistance/);
    assert.match(cartJsx, /resolveOrderDistanceAndRules/);
    assert.match(cartJsx, /extendedDistanceFee/);
    assert.match(cartJsx, /COD_DISABLED_DISTANCE/);
    assert.match(checkoutJsx, /distanceOriginName/);
    assert.match(checkoutJsx, /Online Only/);
  });

  await t.test('7. Audit regression checks: CF/Node fallback parity, corner hydration, AddressPicker zone & CartPage sync', () => {
    const nodeCheckoutSrc = readProjectFile('api/checkout.js');
    const cfCheckoutSrc = readProjectFile('functions/api/checkout.js');
    assert.match(nodeCheckoutSrc, /DEFAULT_SETTINGS_FALLBACK\s*=\s*\{[\s\S]*?codMaxDistanceKm:\s*3\b/);
    assert.match(cfCheckoutSrc, /DEFAULT_SETTINGS_FALLBACK\s*=\s*\{[\s\S]*?codMaxDistanceKm:\s*3\b/);

    const nodeCornersSrc = readProjectFile('api/_corners.js');
    const cfCornersSrc = readProjectFile('functions/api/_corners.js');
    assert.equal(nodeCornersSrc, cfCornersSrc);

    const appJsx = readProjectFile('src/App.jsx');
    const pickerJsx = readProjectFile('src/components/AddressPickerModal.jsx');
    const cartJsx = readProjectFile('src/components/CartPage.jsx');
    assert.match(appJsx, /hydratedCorners[\s\S]*?applyCornerDistanceConfigsMap/);
    assert.match(appJsx, /addressPickerZone[\s\S]*?resolveOrderDistanceAndRules/);
    assert.match(appJsx, /originLabel=\{addressPickerZone\.originLabel\}/);
    assert.match(pickerJsx, /originLabel\s*=\s*''/);
    assert.match(pickerJsx, /createStoreAnchorIcon\(anchorBadgeLabel\)/);
    assert.match(cartJsx, /distanceAuthoritativeKey/);
    assert.match(cartJsx, /hasFreshServerDistance/);
    assert.match(cartJsx, /prevLocalCodDistRef/);
    assert.match(cartJsx, /if\s*\(!validPhone\s*&&\s*!authUser\?\.id\s*&&\s*!checkoutOpen\)/);

    // 7b. Kitchen corner updates purge public settings cache so storefronts refresh distance rules immediately
    const cfAdminStoreSrc = readProjectFile('functions/api/admin-store.js');
    const nodeAdminStoreSrc = readProjectFile('api/admin-store.js');
    assert.match(cfAdminStoreSrc, /case 'save_corner':[\s\S]*?purgeKitchenStoreSettingsEdgeCache/);
    assert.match(cfAdminStoreSrc, /case 'delete_corner':[\s\S]*?purgeKitchenStoreSettingsEdgeCache/);
    assert.match(nodeAdminStoreSrc, /case 'save_corner':[\s\S]*?invalidateKitchenStoreSettingsCache/);
    assert.match(nodeAdminStoreSrc, /case 'delete_corner':[\s\S]*?invalidateKitchenStoreSettingsCache/);
  });
});
