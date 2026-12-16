import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');

process.env.NODE_ENV = 'test';
process.env.SESSION_SECRET = process.env.SESSION_SECRET || 'phase7_audit_session_secret_32_characters_ok!';
process.env.ADMIN_TOKEN_SECRET = process.env.ADMIN_TOKEN_SECRET || 'phase7_audit_admin_secret_32_characters_ok!';

import { createAdminToken as createNodeAdminToken } from '../api/_auth.js';
import { createAdminToken as createCfAdminToken } from '../functions/api/_auth.js';
import nodeOrderActionHandler from '../api/order-action.js';
import { onRequest as cfOrderActionHandler } from '../functions/api/order-action.js';
import {
  evaluateCornerAwareCheckout as evalNodeCorners,
  resolveOrderDistanceAndRules as resolveNodeDist,
  sanitizeCornerPortalPortionVariants as sanitizeNodeCornerPortions
} from '../api/_corners.js';
import {
  evaluateCornerAwareCheckout as evalCfCorners,
  resolveOrderDistanceAndRules as resolveCfDist,
  sanitizeCornerPortalPortionVariants as sanitizeCfCornerPortions
} from '../functions/api/_corners.js';
import {
  normalizePortionEntry as normNodePortion,
  buildMergedHalfFullDish as mergeNodeHalfFull
} from '../api/_portions.js';
import {
  normalizePortionEntry as normCfPortion,
  buildMergedHalfFullDish as mergeCfHalfFull
} from '../functions/api/_portions.js';
import nodeCheckoutHandler from '../api/checkout.js';
import { onRequest as cfCheckoutHandler } from '../functions/api/checkout.js';
import {
  verifyCashfreeWebhookSignature as verifyNodeWebhookSig,
  recordVerifiedCashfreeRefund as recordNodeRefund,
  recordVerifiedCashfreePayoutWebhook as recordNodePayoutWebhook,
  savePayoutRollbackSnapshot as saveNodeRollbackSnap
} from '../api/_cashfree.js';
import {
  verifyCashfreeWebhookSignature as verifyCfWebhookSig,
  recordVerifiedCashfreeRefund as recordCfRefund,
  recordVerifiedCashfreePayoutWebhook as recordCfPayoutWebhook,
  savePayoutRollbackSnapshot as saveCfRollbackSnap
} from '../functions/api/_cashfree.js';
import nodeCreateOrderHandler from '../api/cashfree-create-order.js';
import { onRequest as cfCreateOrderHandler } from '../functions/api/cashfree-create-order.js';
import nodeWebhookHandler from '../api/cashfree-webhook.js';
import { onRequest as cfWebhookHandler } from '../functions/api/cashfree-webhook.js';
import nodeGenerateQrHandler from '../api/cashfree-generate-qr.js';
import { onRequest as cfGenerateQrHandler } from '../functions/api/cashfree-generate-qr.js';

function createNodeRes() {
  const headers = {};
  let statusCode = 200;
  let data = null;
  return {
    setHeader(k, v) { headers[String(k).toLowerCase()] = v; },
    status(code) { statusCode = code; return this; },
    json(payload) { data = payload; return this; },
    end(payload) {
      if (payload && data === null) {
        try { data = JSON.parse(payload); } catch { data = payload; }
      }
      return this;
    },
    get statusCode() { return statusCode; },
    get data() { return data; },
    get headers() { return headers; }
  };
}

async function callNode(handler, { method = 'POST', url = '/api/test', headers = {}, body = null, rawBody = undefined, env = null, sb = null } = {}) {
  const lowerHeaders = {};
  for (const [k, v] of Object.entries(headers || {})) {
    lowerHeaders[String(k).toLowerCase()] = v;
  }
  const req = {
    method,
    url,
    headers: { origin: 'https://smmtaj-ramanagara.foodbliz.in', 'x-forwarded-for': '127.0.0.1', ...lowerHeaders },
    body,
    ...(rawBody !== undefined ? { rawBody } : {}),
    ...(env ? { __testEnv: env } : {}),
    ...(sb ? { sb } : {}),
    socket: { remoteAddress: '127.0.0.1' }
  };
  const res = createNodeRes();
  await handler(req, res);
  return { status: res.statusCode, data: res.data, headers: res.headers };
}

async function callCf(fn, { method = 'POST', url = 'https://smmtaj-ramanagara.foodbliz.in/api/test', headers = {}, body = null, env = {}, sb = null } = {}) {
  const fullUrl = String(url || '').startsWith('/')
    ? `https://smmtaj-ramanagara.foodbliz.in${url}`
    : url;
  const hdrs = new Headers({ origin: 'https://smmtaj-ramanagara.foodbliz.in', 'cf-connecting-ip': '127.0.0.1', ...headers });
  const init = { method, headers: hdrs };
  if (method !== 'GET' && method !== 'HEAD' && body !== null) {
    if (!hdrs.has('Content-Type')) hdrs.set('Content-Type', 'application/json');
    init.body = typeof body === 'string' ? body : JSON.stringify(body);
  }
  const resp = await fn({
    request: new Request(fullUrl, init),
    env: {
      NODE_ENV: 'test',
      SESSION_SECRET: process.env.SESSION_SECRET,
      ADMIN_TOKEN_SECRET: process.env.ADMIN_TOKEN_SECRET,
      ...env
    },
    ...(sb ? { sb } : {}),
    waitUntil() {}
  });
  const txt = await resp.text();
  let parsed = null;
  try { parsed = JSON.parse(txt); } catch { parsed = txt; }
  return { status: resp.status, data: parsed, headers: Object.fromEntries(resp.headers.entries()) };
}

function makeCashfreeOrdersSb(initialOrders = [], initialSettings = [], initialRiders = []) {
  const orders = initialOrders.map((o) => structuredClone(o));
  const settings = initialSettings.map((s) => structuredClone(s));
  const riders = initialRiders.map((r) => structuredClone(r));
  const updates = [];

  function findMatching(list, filters, orExpr) {
    return list.filter((row) => {
      const filtersOk = filters.every((f) => {
        if (f.op === 'eq') return String(row[f.k] ?? '') === String(f.v ?? '');
        if (f.op === 'neq') return String(row[f.k] ?? '') !== String(f.v ?? '');
        if (f.op === 'in') return f.v.includes(row[f.k]);
        return true;
      });
      if (!filtersOk) return false;
      if (!orExpr) return true;
      return orExpr.split(',').some((clause) => {
        const m = clause.trim().match(/^([^.]+)\.eq\.(.+)$/);
        return m ? String(row[m[1]] ?? '') === m[2] : false;
      });
    });
  }

  return {
    orders,
    settings,
    riders,
    updates,
    from(table) {
      const state = { filters: [], orExpr: '', mode: 'select', updatePayload: null, upsertRow: null };
      const listRef = table === 'store_settings' ? settings : (table === 'riders' ? riders : orders);
      const builder = {
        select() { return builder; },
        update(patch) { state.mode = 'update'; state.updatePayload = patch; return builder; },
        upsert(row) {
          state.mode = 'upsert';
          state.upsertRow = row;
          const idx = listRef.findIndex((r) => r.id === row.id);
          if (idx >= 0) listRef[idx] = { ...listRef[idx], ...structuredClone(row) };
          else listRef.push(structuredClone(row));
          return builder;
        },
        eq(k, v) { state.filters.push({ op: 'eq', k, v }); return builder; },
        neq(k, v) { state.filters.push({ op: 'neq', k, v }); return builder; },
        in(k, v) { state.filters.push({ op: 'in', k, v }); return builder; },
        or(expr) { state.orExpr = expr; return builder; },
        order() { return builder; },
        limit() { return builder; },
        async single() {
          return builder.maybeSingle();
        },
        async maybeSingle() {
          if (state.mode === 'update') {
            const matches = findMatching(listRef, state.filters, state.orExpr);
            const target = matches[0] || null;
            if (target) {
              Object.assign(target, structuredClone(state.updatePayload));
              updates.push({ table, id: target.id, patch: structuredClone(state.updatePayload) });
            }
            return { data: target ? structuredClone(target) : null, error: null };
          }
          const matches = findMatching(listRef, state.filters, state.orExpr);
          return { data: matches[0] ? structuredClone(matches[0]) : null, error: null };
        },
        then(resolve, reject) {
          try {
            if (state.mode === 'update') {
              const matches = findMatching(listRef, state.filters, state.orExpr);
              for (const row of matches) {
                Object.assign(row, structuredClone(state.updatePayload));
                updates.push({ table, id: row.id, patch: structuredClone(state.updatePayload) });
              }
              return resolve({ data: matches.map((r) => structuredClone(r)), error: null });
            }
            if (state.mode === 'upsert') {
              return resolve({ data: [structuredClone(state.upsertRow)], error: null });
            }
            const matches = findMatching(listRef, state.filters, state.orExpr);
            return resolve({ data: matches.map((r) => structuredClone(r)), error: null });
          } catch (err) {
            return reject ? reject(err) : Promise.reject(err);
          }
        }
      };
      return builder;
    }
  };
}

function signCashfreeWebhook(secret, timestamp, rawBody) {
  return crypto
    .createHmac('sha256', secret)
    .update(`${timestamp}${rawBody}`)
    .digest('base64');
}

test('PHASE 7 DEEP AUDIT HARDENING SUITE (ALL 18 P1/P2 FIXES & DUAL-API PARITY)', async (t) => {
  await t.test('0. Shared api/_*.js and functions/api/_*.js helpers maintain 0 line diff', () => {
    const helperFiles = fs.readdirSync(path.join(ROOT_DIR, 'api')).filter((f) => f.startsWith('_') && f.endsWith('.js'));
    assert.ok(helperFiles.length >= 11);
    for (const file of helperFiles) {
      const a = fs.readFileSync(path.join(ROOT_DIR, 'api', file), 'utf8');
      const b = fs.readFileSync(path.join(ROOT_DIR, 'functions', 'api', file), 'utf8');
      assert.strictEqual(a, b, `${file} diverged between api/ and functions/api/`);
    }
  });

  await t.test('1. order-action: redacts PII for unassigned on_the_way orders across Node & CF', async () => {
    const riderTokenNode = createNodeAdminToken(3600000, 'rider', null, { riderPin: '3141' });
    const riderTokenCf = createCfAdminToken(3600000, 'rider', null, { riderPin: '3141' });
    const simulateOrders = [
      {
        id: '#TAJ-UNASSIGNED-OTW',
        status: 'on_the_way',
        assigned_rider_pin: null,
        customer_name: 'Private Victim',
        customer_phone: '9876543210',
        customer_email: 'victim@example.com',
        delivery_address: '42 Secret Lane, Ramanagara',
        lat: 12.715,
        lng: 77.285,
        user_id: 'uid-victim',
        pickup_code: '9988',
        total: '₹320',
        tracking_token: 'secret-unassigned-tok',
        address_details: {
          apartment: 'Flat 4B',
          deliveryInstructions: 'Ring bell twice',
          area: 'Ramanagara',
          orderScope: 'main_only'
        }
      },
      {
        id: '#TAJ-MY-OTW',
        status: 'on_the_way',
        assigned_rider_pin: '3141',
        customer_name: 'My Customer',
        customer_phone: '9988776655',
        delivery_address: '10 Main Road',
        lat: 12.721,
        lng: 77.291,
        total: '₹420',
        tracking_token: 'secret-my-tok',
        address_details: {
          apartment: 'Floor 2',
          deliveryInstructions: 'Call at gate'
        }
      }
    ];

    for (const [label, runner, tok] of [
      ['Node', (p) => callNode(nodeOrderActionHandler, p), riderTokenNode],
      ['CF', (p) => callCf(cfOrderActionHandler, p), riderTokenCf]
    ]) {
      const res = await runner({
        url: '/api/order-action',
        headers: { Authorization: `Bearer ${tok}` },
        body: { action: 'sync_orders', simulateOrders }
      });
      assert.strictEqual(res.status, 200, `${label} sync_orders failed`);
      const unassigned = res.data.orders.find((o) => o.id === '#TAJ-UNASSIGNED-OTW');
      const assigned = res.data.orders.find((o) => o.id === '#TAJ-MY-OTW');
      assert.ok(unassigned, `${label} missing unassigned order`);
      assert.strictEqual(unassigned.customer_phone, undefined, `${label} leaked customer_phone`);
      assert.strictEqual(unassigned.customer_email, undefined, `${label} leaked customer_email`);
      assert.strictEqual(unassigned.delivery_address, undefined, `${label} leaked delivery_address`);
      assert.strictEqual(unassigned.lat, undefined, `${label} leaked lat`);
      assert.strictEqual(unassigned.lng, undefined, `${label} leaked lng`);
      assert.strictEqual(unassigned.tracking_token, undefined, `${label} leaked tracking_token`);
      assert.strictEqual(unassigned.user_id, undefined, `${label} leaked user_id`);
      assert.strictEqual(unassigned.pickup_code, undefined, `${label} leaked pickup_code`);
      assert.strictEqual(unassigned.address_details?.apartment, undefined, `${label} leaked apartment`);
      assert.strictEqual(unassigned.address_details?.deliveryInstructions, undefined, `${label} leaked deliveryInstructions`);
      assert.strictEqual(unassigned.address_details?.area, 'Ramanagara', `${label} stripped safe area`);

      assert.strictEqual(assigned.customer_name, 'My Customer', `${label} hid assigned customer_name`);
      assert.strictEqual(assigned.customer_phone, '9988776655', `${label} hid assigned phone`);
      assert.strictEqual(assigned.address_details?.apartment, 'Floor 2', `${label} hid assigned apartment`);
    }
  });

  await t.test('2. order-action: paid cancelled order without cf_order_id/midpayCfOrderId gets PENDING_REVIEW + REFUND_PENDING_REVIEW (never INITIATED)', async () => {
    const adminNode = createNodeAdminToken(3600000, 'admin');
    const adminCf = createCfAdminToken(3600000, 'admin');

    const makeOrder = () => ({
      id: '#TAJ-NOPGID-1',
      status: 'cooking',
      payment_method: 'Online',
      payment_status: 'Paid',
      is_paid_online: true,
      cf_payment_status: 'SUCCESS',
      cf_order_id: null,
      total: '₹380',
      address_details: { orderScope: 'main_only' }
    });

    for (const [label, runner, tok] of [
      ['Node', (p) => callNode(nodeOrderActionHandler, p), adminNode],
      ['CF', (p) => callCf(cfOrderActionHandler, p), adminCf]
    ]) {
      const cancelRes = await runner({
        url: '/api/order-action',
        headers: { Authorization: `Bearer ${tok}` },
        body: {
          action: 'cancel_order',
          orderId: '#TAJ-NOPGID-1',
          reason: 'Out of stock',
          simulateOrders: [makeOrder()]
        }
      });
      assert.strictEqual(cancelRes.status, 200, `${label} cancel_order failed`);
      assert.strictEqual(cancelRes.data.order.address_details.refund_status, 'PENDING_REVIEW');
      assert.strictEqual(cancelRes.data.order.cf_payment_status, 'REFUND_PENDING_REVIEW');
      assert.notStrictEqual(cancelRes.data.order.address_details.refund_status, 'INITIATED');
      assert.notStrictEqual(cancelRes.data.order.cf_payment_status, 'REFUND_INITIATED');

      const rejectRes = await runner({
        url: '/api/order-action',
        headers: { Authorization: `Bearer ${tok}` },
        body: {
          action: 'corner_order_action',
          cornerId: 'fast-food',
          orderId: '#TAJ-CORNER-NOPGID',
          cornerStatus: 'rejected',
          reason: 'Sold out',
          simulateOrders: [{
            id: '#TAJ-CORNER-NOPGID',
            status: 'accepted',
            payment_method: 'Online',
            payment_status: 'Paid',
            is_paid_online: true,
            cf_order_id: null,
            total: '₹240',
            items: [{ id: 'ff-momos', name: 'Momos', cornerId: 'fast-food', qty: 1 }],
            corner_statuses: { 'fast-food': { status: 'pending' } },
            address_details: {
              orderScope: 'outside_only',
              cornerIds: ['fast-food'],
              cornerStatuses: { 'fast-food': { status: 'pending' } }
            }
          }]
        }
      });
      assert.strictEqual(rejectRes.status, 200, `${label} corner_order_action reject failed`);
      assert.strictEqual(rejectRes.data.rawOrder.address_details.refund_status, 'PENDING_REVIEW');
      assert.strictEqual(rejectRes.data.rawOrder.cf_payment_status, 'REFUND_PENDING_REVIEW');
    }

    // Verify triggerAutomaticRefundForCancelledOrder (DB helper) source maps PENDING_REVIEW -> REFUND_PENDING_REVIEW
    for (const filePath of [
      path.join(ROOT_DIR, 'api', 'order-action.js'),
      path.join(ROOT_DIR, 'functions', 'api', 'order-action.js')
    ]) {
      const code = fs.readFileSync(filePath, 'utf8');
      assert.match(code, /refundInfo\.refund_status === 'PENDING_REVIEW'[\s\S]{0,120}REFUND_PENDING_REVIEW/);
    }
  });

  await t.test('3. order-action: enforces cash_collected cap on ₹0 orders across Node & CF', async () => {
    const riderNode = createNodeAdminToken(3600000, 'rider', null, { riderPin: '3141' });
    const riderCf = createCfAdminToken(3600000, 'rider', null, { riderPin: '3141' });
    const zeroOrder = {
      id: '#TAJ-ZERO-1',
      status: 'on_the_way',
      assigned_rider_pin: '3141',
      total: '₹0',
      payment_method: 'COD',
      payment_status: 'Unpaid',
      is_paid_online: false,
      address_details: { waitingStartedAt: null }
    };

    for (const [label, runner, tok] of [
      ['Node', (p) => callNode(nodeOrderActionHandler, p), riderNode],
      ['CF', (p) => callCf(cfOrderActionHandler, p), riderCf]
    ]) {
      const badRes = await runner({
        url: '/api/order-action',
        headers: { Authorization: `Bearer ${tok}` },
        body: {
          action: 'update_status',
          orderId: '#TAJ-ZERO-1',
          status: 'delivered',
          cashCollected: 50,
          simulateOrders: [structuredClone(zeroOrder)]
        }
      });
      assert.strictEqual(badRes.status, 400, `${label} allowed cashCollected > 0 on ₹0 order`);

      const okRes = await runner({
        url: '/api/order-action',
        headers: { Authorization: `Bearer ${tok}` },
        body: {
          action: 'update_status',
          orderId: '#TAJ-ZERO-1',
          status: 'delivered',
          cashCollected: 0,
          simulateOrders: [structuredClone(zeroOrder)]
        }
      });
      assert.strictEqual(okRes.status, 200, `${label} rejected cashCollected=0 on ₹0 order`);
      assert.strictEqual(okRes.data.order.cash_collected, 0);
    }
  });

  await t.test('4. _corners + checkout: discount accounting reconciles against effectiveDiscount and keeps netOwnerMarkup non-negative', async () => {
    const cornerMeta = {
      id: 'sweet-corner',
      name: 'Sweet Corner',
      corner_type: 'outside',
      offers_enabled: true,
      coupon_bearer_mode: 'corner',
      promo_code: 'SWEET50',
      promo_discount_percent: 50,
      promo_min_order: 50,
      commission_percent: 0
    };
    const verifiedItems = [
      { id: 'sw-1', name: 'Jalebi', price: 100, qty: 1, cornerId: 'sweet-corner', cornerPrice: 80, ownerMarkup: 20 }
    ];
    const storeSettings = {
      unlockedDealsEnabled: true,
      unlockedDealsMinOrder: 50,
      unlockedDealsDiscountPct: 70,
      offerActive: false,
      cornersCouponsMasterEnabled: true,
      cornersDynamicPricingMasterEnabled: true
    };
    const cornersMap = new Map([['sweet-corner', cornerMeta]]);

    for (const [label, evalFn] of [
      ['Node', evalNodeCorners],
      ['CF', evalCfCorners]
    ]) {
      const res = evalFn({ verifiedItems, cornersMap, promoCode: 'SWEET50', storeSettings });
      const acc = res.cornerAccounting['sweet-corner'];
      const totalDeductions = (acc.cornerDeduction || 0) + (acc.ownerDeduction || 0);
      assert.ok(totalDeductions <= res.discount, `${label} deductions (${totalDeductions}) exceeded effective discount (${res.discount})`);
      assert.ok(acc.netOwnerMarkup >= 0, `${label} netOwnerMarkup went negative: ${acc.netOwnerMarkup}`);
      assert.ok(acc.netCornerShare <= acc.cornerBaseTotal, `${label} netCornerShare exceeded cornerBaseTotal`);
    }

    const body = {
      items: [{ id: 'sw-1', qty: 1 }],
      promoCode: 'SWEET50',
      catalogDishes: [{ id: 'sw-1', name: 'Jalebi', price: 100, corner_id: 'sweet-corner', corner_price: 80, owner_markup: 20, in_stock: true }],
      simulateCorners: [cornerMeta],
      simulateCornerPricing: [{ dish_id: 'sw-1', corner_id: 'sweet-corner', corner_price: 80, owner_markup: 20 }],
      storeSettings
    };
    for (const [label, fn, arg] of [
      ['Node', (b) => callNode(nodeCheckoutHandler, { url: '/api/checkout', body: b }), body],
      ['CF', (b) => callCf(cfCheckoutHandler, { url: 'https://smmtaj-ramanagara.foodbliz.in/api/checkout', body: b }), body]
    ]) {
      const out = await fn(arg);
      assert.strictEqual(out.status, 200, `${label} checkout failed`);
      const acc = out.data.cornerAccounting['sweet-corner'];
      assert.ok((acc.cornerDeduction + acc.ownerDeduction) <= out.data.discount);
      assert.ok(acc.netOwnerMarkup >= 0);
    }
  });

  await t.test('5. _corners + checkout: enforces geographic lat/lng bounds ([-90,90], [-180,180]) across Node & CF', async () => {
    for (const [fnName, fn] of [['Node', resolveNodeDist], ['CF', resolveCfDist]]) {
      const invalidLat = fn({ rawLat: 91, rawLng: 77.28 });
      assert.strictEqual(invalidLat.distanceKm, null, `${fnName} computed distance for invalid lat=91`);
      const invalidLng = fn({ rawLat: 12.71, rawLng: -181 });
      assert.strictEqual(invalidLng.distanceKm, null, `${fnName} computed distance for invalid lng=-181`);
    }

    const baseBody = {
      items: [{ id: 'd1', qty: 1 }],
      catalogDishes: [{ id: 'd1', name: 'Biryani', price: 220, in_stock: true }]
    };
    for (const badCoords of [
      { lat: 90.5, lng: 77.28 },
      { lat: -91, lng: 77.28 },
      { lat: 12.71, lng: 180.1 },
      { lat: 12.71, lng: -181 }
    ]) {
      const body = { ...baseBody, ...badCoords };
      const nodeRes = await callNode(nodeCheckoutHandler, { url: '/api/checkout', body });
      const cfRes = await callCf(cfCheckoutHandler, { url: 'https://smmtaj-ramanagara.foodbliz.in/api/checkout', body });
      assert.strictEqual(nodeRes.status, 400, `Node checkout accepted ${JSON.stringify(badCoords)}`);
      assert.strictEqual(cfRes.status, 400, `CF checkout accepted ${JSON.stringify(badCoords)}`);
    }
  });

  await t.test('6. _portions + checkout: treats cornerPrice <= 0 as unset override and charges ₹120 instead of ₹1', async () => {
    for (const [label, normFn, mergeFn, sanCornerFn] of [
      ['Node', normNodePortion, mergeNodeHalfFull, sanitizeNodeCornerPortions],
      ['CF', normCfPortion, mergeCfHalfFull, sanitizeCfCornerPortions]
    ]) {
      const normed = normFn('half', { label: 'Half', price: 120, cornerPrice: 0, ownerMarkup: 0 });
      assert.strictEqual(normed.cornerPrice, undefined, `${label} kept zero cornerPrice on portion`);
      const merged = mergeFn(
        { id: 'd-h', name: 'Gobi (Half)', price: 120, corner_price: 0, owner_markup: 0, in_stock: true },
        { id: 'd-f', name: 'Gobi (Full)', price: 220, corner_price: 0, owner_markup: 0, in_stock: true }
      );
      const halfPortion = merged.mergedDish.portionVariants.portions.find((p) => p.key === 'half');
      assert.strictEqual(halfPortion.cornerPrice, undefined, `${label} kept zero cornerPrice on half`);
      assert.strictEqual(merged.mergedDish.portionVariants.legacyPairBackup.halfDish.corner_price, undefined, `${label} kept zero cornerPrice on legacy backup`);
      const portalMap = sanCornerFn({
        price: 220,
        portion_variants: {
          half: { label: 'Half', price: 120, cornerPrice: 0, ownerMarkup: 0, inStock: true },
          full: { label: 'Full', price: 220, cornerPrice: 0, ownerMarkup: 0, inStock: true }
        }
      });
      const portalHalf = portalMap.portions.find((p) => p.key === 'half');
      assert.strictEqual(portalHalf.price, 120, `${label} overwrote price with 0 in corner portal projection`);
    }

    const body = {
      items: [{ id: 'c-1', portionId: 'half', qty: 1 }],
      catalogDishes: [{
        id: 'c-1',
        name: 'Gobi',
        price: 120,
        corner_id: 'fast-food',
        corner_price: 0,
        in_stock: true,
        portion_variants: {
          half: { key: 'half', label: 'Half', price: 120, cornerPrice: 0, ownerMarkup: 0, inStock: true }
        }
      }],
      simulateCorners: [{ id: 'fast-food', name: 'Fast Food', corner_type: 'outside', commission_percent: 0 }],
      simulateCornerPricing: [{ dish_id: 'c-1', corner_id: 'fast-food', corner_price: 0, owner_markup: 0 }]
    };

    const nodeRes = await callNode(nodeCheckoutHandler, { url: '/api/checkout', body });
    const cfRes = await callCf(cfCheckoutHandler, { url: 'https://smmtaj-ramanagara.foodbliz.in/api/checkout', body });
    assert.strictEqual(nodeRes.status, 200);
    assert.strictEqual(nodeRes.data.subtotal, 120);
    assert.strictEqual(cfRes.status, 200);
    assert.strictEqual(cfRes.data.subtotal, 120);
  });

  await t.test('7. checkout: fails closed in production when a dish corner_id has no matching cornersMap row', async () => {
    const origFetch = globalThis.fetch;
    const prevNodeEnv = process.env.NODE_ENV;
    const prevEnvironment = process.env.ENVIRONMENT;
    const prevSbUrl = process.env.SUPABASE_URL;
    const prevSbKey = process.env.SUPABASE_SERVICE_ROLE_KEY;

    globalThis.fetch = async (url) => {
      const u = String(url);
      if (u.includes('/rest/v1/store_settings')) {
        return new Response(JSON.stringify([{ settings: { openTime: '00:00', closeTime: '23:59', storeOpen: true, maxDeliveryKm: 10 } }]), {
          status: 200,
          headers: { 'content-type': 'application/json' }
        });
      }
      if (u.includes('/rest/v1/dishes')) {
        return new Response(JSON.stringify([{ id: 'ghost-dish', name: 'Ghost Wrap', price: 140, corner_id: 'missing-corner', in_stock: true }]), {
          status: 200,
          headers: { 'content-type': 'application/json' }
        });
      }
      if (u.includes('/rest/v1/corners')) {
        return new Response(JSON.stringify([]), {
          status: 200,
          headers: { 'content-type': 'application/json' }
        });
      }
      if (u.includes('/rest/v1/corner_dish_pricing')) {
        return new Response(JSON.stringify([]), {
          status: 200,
          headers: { 'content-type': 'application/json' }
        });
      }
      return new Response('[]', { status: 200, headers: { 'content-type': 'application/json' } });
    };

    try {
      process.env.NODE_ENV = 'production';
      process.env.SUPABASE_URL = 'https://phase7-mock-sb.supabase.co';
      process.env.SUPABASE_SERVICE_ROLE_KEY = 'phase7-mock-service-role-key';

      const body = { items: [{ id: 'ghost-dish', qty: 1 }], lat: 12.715, lng: 77.285 };
      const nodeRes = await callNode(nodeCheckoutHandler, { url: '/api/checkout', body });
      const cfRes = await callCf(cfCheckoutHandler, {
        url: 'https://smmtaj-ramanagara.foodbliz.in/api/checkout',
        body,
        env: {
          NODE_ENV: 'production',
          ENVIRONMENT: 'production',
          SUPABASE_URL: 'https://phase7-mock-sb.supabase.co',
          SUPABASE_SERVICE_ROLE_KEY: 'phase7-mock-service-role-key'
        }
      });
      assert.strictEqual(nodeRes.status, 400);
      assert.strictEqual(nodeRes.data.cornerClosed, true);
      assert.strictEqual(nodeRes.data.cornerId, 'missing-corner');

      assert.strictEqual(cfRes.status, 400);
      assert.strictEqual(cfRes.data.cornerClosed, true);
      assert.strictEqual(cfRes.data.cornerId, 'missing-corner');
    } finally {
      globalThis.fetch = origFetch;
      if (prevNodeEnv === undefined) delete process.env.NODE_ENV; else process.env.NODE_ENV = prevNodeEnv;
      if (prevEnvironment === undefined) delete process.env.ENVIRONMENT; else process.env.ENVIRONMENT = prevEnvironment;
      if (prevSbUrl === undefined) delete process.env.SUPABASE_URL; else process.env.SUPABASE_URL = prevSbUrl;
      if (prevSbKey === undefined) delete process.env.SUPABASE_SERVICE_ROLE_KEY; else process.env.SUPABASE_SERVICE_ROLE_KEY = prevSbKey;
    }
  });

  await t.test('8. cashfree-create-order: enforces rider assignment on create_mid_delivery_pg and hides trackingToken', async () => {
    const riderANode = createNodeAdminToken(3600000, 'rider', null, { riderPin: '1111' });
    const riderBNode = createNodeAdminToken(3600000, 'rider', null, { riderPin: '2222' });
    const ownerNode = createNodeAdminToken(3600000, 'owner');
    const riderACf = createCfAdminToken(3600000, 'rider', null, { riderPin: '1111' });
    const riderBCf = createCfAdminToken(3600000, 'rider', null, { riderPin: '2222' });
    const ownerCf = createCfAdminToken(3600000, 'owner');

    const sbFactory = () => makeCashfreeOrdersSb(
      [
        {
          id: '#TAJ-MID-1',
          status: 'on_the_way',
          assigned_rider_pin: '2222',
          payment_method: 'COD',
          payment_status: 'Unpaid',
          is_paid_online: false,
          total: '₹350',
          tracking_token: 'super-secret-cust-tok',
          customer_name: 'Ayaan',
          customer_phone: '9876543210',
          address_details: {}
        },
        {
          id: '#TAJ-MID-UNASSIGNED',
          status: 'cooking',
          assigned_rider_pin: null,
          payment_method: 'COD',
          payment_status: 'Unpaid',
          is_paid_online: false,
          total: '₹280',
          tracking_token: 'secret-unassigned-mid-tok',
          customer_name: 'Sara',
          customer_phone: '9876543211',
          address_details: {}
        }
      ]
    );
    const cfEnv8 = {
      NODE_ENV: 'test',
      SESSION_SECRET: process.env.SESSION_SECRET,
      ADMIN_TOKEN_SECRET: process.env.ADMIN_TOKEN_SECRET,
      CASHFREE_APP_ID: 'cf_test_app_id',
      CASHFREE_SECRET_KEY: 'cf_test_secret_key',
      CASHFREE_ENV: 'sandbox'
    };
    const origFetch8 = globalThis.fetch;
    globalThis.fetch = async (url) => {
      if (String(url).includes('/pg/orders')) {
        return new Response(JSON.stringify({ order_id: 'midpay_mock_1', payment_session_id: 'session_mock_1', order_status: 'ACTIVE' }), {
          status: 200,
          headers: { 'content-type': 'application/json' }
        });
      }
      return new Response('{}', { status: 404 });
    };

    try {
      for (const [label, runner, rA, rB, own] of [
        ['Node', (p) => callNode(nodeCreateOrderHandler, p), riderANode, riderBNode, ownerNode],
        ['CF', (p) => callCf(cfCreateOrderHandler, p), riderACf, riderBCf, ownerCf]
      ]) {
        const sb = sbFactory();
        // Unrelated rider denied on assigned order & unassigned order, and trackingToken never exposed
        const resWrongRider = await runner({
          url: '/api/cashfree-create-order',
          headers: { Authorization: `Bearer ${rA}` },
          body: { action: 'create_mid_delivery_pg', orderId: '#TAJ-MID-1' },
          env: cfEnv8,
          sb
        });
        assert.strictEqual(resWrongRider.status, 403, `${label} allowed wrong rider: ${JSON.stringify(resWrongRider.data)}`);
        assert.strictEqual(resWrongRider.data.trackingToken, undefined);

        const resUnassigned = await runner({
          url: '/api/cashfree-create-order',
          headers: { Authorization: `Bearer ${rA}` },
          body: { action: 'create_mid_delivery_pg', orderId: '#TAJ-MID-UNASSIGNED' },
          env: cfEnv8,
          sb
        });
        assert.strictEqual(resUnassigned.status, 403, `${label} allowed rider on unassigned order: ${JSON.stringify(resUnassigned.data)}`);
        assert.strictEqual(resUnassigned.data.trackingToken, undefined);

        // Assigned rider succeeds, still does not expose trackingToken
        const resAssignedRider = await runner({
          url: '/api/cashfree-create-order',
          headers: { Authorization: `Bearer ${rB}` },
          body: { action: 'create_mid_delivery_pg', orderId: '#TAJ-MID-1' },
          env: cfEnv8,
          sb
        });
        assert.strictEqual(resAssignedRider.status, 200, `${label} rejected assigned rider: ${JSON.stringify(resAssignedRider.data)}`);
        assert.strictEqual(resAssignedRider.data.trackingToken, null);

        // Order lacking tracking_token still rejects unauthenticated caller (no safeEqual('', '') bypass)
        sb.orders.push({
          id: '#TAJ-MID-EMPTYTOK',
          status: 'cooking',
          assigned_rider_pin: null,
          payment_method: 'COD',
          payment_status: 'Unpaid',
          is_paid_online: false,
          total: '₹190',
          tracking_token: '',
          address_details: {}
        });
        const resEmptyTok = await runner({
          url: '/api/cashfree-create-order',
          body: { action: 'create_mid_delivery_pg', orderId: '#TAJ-MID-EMPTYTOK' },
          env: cfEnv8,
          sb
        });
        assert.strictEqual(resEmptyTok.status, 403, `${label} bypassed empty tracking_token check`);

        // Owner succeeds on unassigned order too
        const resOwner = await runner({
          url: '/api/cashfree-create-order',
          headers: { Authorization: `Bearer ${own}` },
          body: { action: 'create_mid_delivery_pg', orderId: '#TAJ-MID-UNASSIGNED' },
          env: cfEnv8,
          sb
        });
        assert.strictEqual(resOwner.status, 200, `${label} rejected owner: ${JSON.stringify(resOwner.data)}`);
        assert.strictEqual(resOwner.data.trackingToken, 'secret-unassigned-mid-tok');
      }
    } finally {
      globalThis.fetch = origFetch8;
    }
  });

  await t.test('9. cashfree-create-order verify_payment: rejects unauthorized fallback orderId BEFORE mutating DB (Dual-API)', async () => {
    const origFetch = globalThis.fetch;
    globalThis.fetch = async (url) => {
      const u = String(url);
      if (u.includes('/pg/orders/cf_unmatched_probe/payments')) {
        return new Response(JSON.stringify([{ cf_payment_id: 'pay_probe_1', payment_status: 'SUCCESS', payment_amount: 450, payment_currency: 'INR' }]), {
          status: 200,
          headers: { 'content-type': 'application/json' }
        });
      }
      if (u.includes('/pg/orders/cf_unmatched_probe')) {
        return new Response(JSON.stringify({ order_id: 'cf_unmatched_probe', order_status: 'PAID', order_amount: 450, order_currency: 'INR' }), {
          status: 200,
          headers: { 'content-type': 'application/json' }
        });
      }
      return new Response('{}', { status: 404 });
    };

    const cfEnv = {
      NODE_ENV: 'test',
      CASHFREE_APP_ID: 'cf_test_app_id',
      CASHFREE_SECRET_KEY: 'cf_test_secret_key',
      CASHFREE_ENV: 'sandbox'
    };

    try {
      for (const [label, runner] of [
        ['Node', (p) => callNode(nodeCreateOrderHandler, p)],
        ['CF', (p) => callCf(cfCreateOrderHandler, p)]
      ]) {
        const sb = makeCashfreeOrdersSb([
          {
            id: '#TAJ-VICTIM-9',
            status: 'on_the_way',
            assigned_rider_pin: '8888',
            payment_method: 'COD',
            payment_status: 'Unpaid',
            is_paid_online: false,
            cf_order_id: 'different_cf_order',
            tracking_token: 'real-victim-secret-tok',
            total: '₹450',
            address_details: {}
          }
        ]);

        // Unauthenticated caller attempts fallback mutation via body.orderId
        const blocked = await runner({
          url: '/api/cashfree-create-order',
          body: { action: 'verify_payment', cfOrderId: 'cf_unmatched_probe', orderId: '#TAJ-VICTIM-9' },
          env: cfEnv,
          sb
        });
        assert.strictEqual(blocked.status, 403, `${label} allowed unauthenticated verify_payment fallback mutation`);
        assert.strictEqual(sb.updates.length, 0, `${label} mutated order BEFORE authorization check`);
        assert.strictEqual(sb.orders[0].payment_status, 'Unpaid');

        // Wrong rider also blocked before mutation
        const wrongRiderTok = (label === 'Node' ? createNodeAdminToken : createCfAdminToken)(3600000, 'rider', null, { riderPin: '1111' });
        const blockedRider = await runner({
          url: '/api/cashfree-create-order',
          headers: { Authorization: `Bearer ${wrongRiderTok}` },
          body: { action: 'verify_payment', cfOrderId: 'cf_unmatched_probe', orderId: '#TAJ-VICTIM-9' },
          env: cfEnv,
          sb
        });
        assert.strictEqual(blockedRider.status, 403, `${label} allowed wrong rider verify_payment fallback`);
        assert.strictEqual(sb.updates.length, 0);

        // Authorized caller with matching trackingToken succeeds and hides nothing improper
        const okRes = await runner({
          url: '/api/cashfree-create-order',
          body: {
            action: 'verify_payment',
            cfOrderId: 'cf_unmatched_probe',
            orderId: '#TAJ-VICTIM-9',
            trackingToken: 'real-victim-secret-tok'
          },
          env: cfEnv,
          sb
        });
        assert.strictEqual(okRes.status, 200, `${label} blocked valid trackingToken fallback`);
        assert.strictEqual(okRes.data.paid, true);
        assert.strictEqual(sb.orders[0].payment_status, 'Paid');
      }
    } finally {
      globalThis.fetch = origFetch;
    }
  });

  await t.test('10. _cashfree + cashfree-webhook: enforces monotonic refund & payout webhook state transitions', async () => {
    for (const [label, refundFn, payoutFn, saveSnapFn, webhookRunner] of [
      ['Node', recordNodeRefund, recordNodePayoutWebhook, saveNodeRollbackSnap, (p) => callNode(nodeWebhookHandler, p)],
      ['CF', recordCfRefund, recordCfPayoutWebhook, saveCfRollbackSnap, (p) => callCf(cfWebhookHandler, p)]
    ]) {
      // A. Refund monotonicity: already REFUNDED / SUCCESS must NOT downgrade on stale PENDING/INITIATED
      const sb = makeCashfreeOrdersSb(
        [
          {
            id: '#TAJ-REF-MONO',
            status: 'cancelled',
            cf_order_id: 'cf_ord_mono_1',
            cf_payment_status: 'REFUNDED',
            is_paid_online: true,
            total: '₹300',
            address_details: {
              refund_status: 'SUCCESS',
              refund_id: 'rf_done_1'
            }
          }
        ],
        [
          {
            id: 'riders_roster',
            settings: { payoutRollbackSnapshots: {} }
          }
        ],
        [
          { pin: '7777', name: 'Mono Rider', payout_paid_at: 2000, payout_amount_paid: 250 }
        ]
      );

      const staleHelper = await refundFn({
        cfOrderId: 'cf_ord_mono_1',
        refundStatus: 'PENDING',
        refundId: 'rf_stale_pending',
        refundAmount: 300,
        sb
      });
      assert.strictEqual(staleHelper.updated, false, `${label} helper downgraded REFUNDED -> PENDING`);
      assert.strictEqual(staleHelper.staleIgnored, true);
      assert.strictEqual(sb.orders[0].cf_payment_status, 'REFUNDED');
      assert.strictEqual(sb.orders[0].address_details.refund_status, 'SUCCESS');

      const pgSecret = 'pg_secret_mono_32chars';
      const ts = String(Math.floor(Date.now() / 1000));
      const staleWebhookPayload = JSON.stringify({
        type: 'REFUND_STATUS_WEBHOOK',
        data: {
          refund: {
            cf_order_id: 'cf_ord_mono_1',
            order_id: 'cf_ord_mono_1',
            refund_id: 'rf_stale_init',
            refund_status: 'INITIATED',
            refund_amount: 300
          }
        }
      });
      const sig = signCashfreeWebhook(pgSecret, ts, staleWebhookPayload);
      const whRes = await webhookRunner({
        url: '/api/cashfree-webhook',
        headers: { 'x-webhook-signature': sig, 'x-webhook-timestamp': ts, 'content-type': 'application/json' },
        rawBody: staleWebhookPayload,
        body: staleWebhookPayload,
        env: { NODE_ENV: 'test', CASHFREE_WEBHOOK_SECRET: pgSecret },
        sb
      });
      assert.strictEqual(whRes.status, 200, `${label} stale refund webhook did not ACK 200`);
      assert.strictEqual(whRes.data.idempotent, true);
      assert.strictEqual(sb.orders[0].cf_payment_status, 'REFUNDED');
      assert.strictEqual(sb.orders[0].address_details.refund_status, 'SUCCESS');

      // B. Payout monotonicity: reverted rollback snapshot blocks delayed TRANSFER_SUCCESS
      const transferId = `payout_7777_mono_${label}`;
      await saveSnapFn({
        transferId,
        riderPin: '7777',
        prevPaidAt: 1000,
        prevAmountPaid: 50,
        prevMethodPref: 'cash',
        amount: 200,
        newPaidAt: 2000,
        sb
      });
      // First trigger failure/reversal so snapshot.reverted = true
      await payoutFn({ transferId, transferStatus: 'FAILED', amount: 200, sb });
      // Now arrive delayed TRANSFER_SUCCESS
      const delayedSuccess = await payoutFn({ transferId, transferStatus: 'SUCCESS', amount: 200, sb });
      assert.strictEqual(delayedSuccess.updated, false, `${label} allowed delayed TRANSFER_SUCCESS over reverted rollback`);
      assert.strictEqual(delayedSuccess.staleIgnored, true);
      assert.strictEqual(sb.riders[0].payout_paid_at, 1000);
    }
  });

  await t.test('11. _cashfree + cashfree-webhook: strictly isolates PG vs Payout webhook secrets (Dual-API)', async () => {
    const pgSecret = 'strict_pg_secret_only_12345';
    const payoutSecret = 'strict_payout_secret_only_67890';
    const envCfg = {
      NODE_ENV: 'production',
      ENVIRONMENT: 'production',
      CASHFREE_WEBHOOK_SECRET: pgSecret,
      CASHFREE_SECRET_KEY: pgSecret,
      CASHFREE_PAYOUT_WEBHOOK_SECRET: payoutSecret,
      CASHFREE_PAYOUT_SECRET_KEY: payoutSecret
    };
    const ts = String(Math.floor(Date.now() / 1000));
    const pgBody = JSON.stringify({
      type: 'PAYMENT_SUCCESS_WEBHOOK',
      data: { order: { order_id: 'cf_1', order_amount: 100, order_currency: 'INR' }, payment: { payment_status: 'SUCCESS', payment_amount: 100, payment_currency: 'INR' } }
    });
    const payoutBody = JSON.stringify({
      event: 'TRANSFER_SUCCESS',
      data: { transfer_id: 'tx_1', status: 'SUCCESS', transfer_amount: 100 }
    });

    const sigUsingPg = signCashfreeWebhook(pgSecret, ts, payoutBody);
    const sigUsingPayout = signCashfreeWebhook(payoutSecret, ts, pgBody);
    const validPgSig = signCashfreeWebhook(pgSecret, ts, pgBody);
    const validPayoutSig = signCashfreeWebhook(payoutSecret, ts, payoutBody);

    const prevNodeEnv11 = process.env.NODE_ENV;
    const prevEnvironment11 = process.env.ENVIRONMENT;
    const prevEnvVars11 = {};
    for (const k of ['CASHFREE_WEBHOOK_SECRET', 'CASHFREE_SECRET_KEY', 'CASHFREE_PAYOUT_WEBHOOK_SECRET', 'CASHFREE_PAYOUT_SECRET_KEY']) {
      prevEnvVars11[k] = process.env[k];
    }
    try {
      for (const [label, verifyFn, webhookRunner] of [
        ['Node', verifyNodeWebhookSig, (p) => callNode(nodeWebhookHandler, p)],
        ['CF', verifyCfWebhookSig, (p) => callCf(cfWebhookHandler, p)]
      ]) {
        assert.strictEqual(verifyFn(sigUsingPg, payoutBody, ts, envCfg, 'payout'), false, `${label} accepted PG secret on payout scope`);
        assert.strictEqual(verifyFn(sigUsingPayout, pgBody, ts, envCfg, 'pg'), false, `${label} accepted Payout secret on pg scope`);
        assert.strictEqual(verifyFn(validPgSig, pgBody, ts, envCfg, 'pg'), true);
        assert.strictEqual(verifyFn(validPayoutSig, payoutBody, ts, envCfg, 'payout'), true);

        // Handler rejects cross-scope signature with 401
        const badPayoutWh = await webhookRunner({
          url: '/api/cashfree-webhook',
          headers: { 'x-webhook-signature': sigUsingPg, 'x-webhook-timestamp': ts, 'content-type': 'application/json' },
          rawBody: payoutBody,
          body: payoutBody,
          env: envCfg
        });
        assert.strictEqual(badPayoutWh.status, 401, `${label} accepted PG-signed TRANSFER_SUCCESS webhook`);

        const badPgWh = await webhookRunner({
          url: '/api/cashfree-webhook',
          headers: { 'x-webhook-signature': sigUsingPayout, 'x-webhook-timestamp': ts, 'content-type': 'application/json' },
          rawBody: pgBody,
          body: pgBody,
          env: envCfg
        });
        assert.strictEqual(badPgWh.status, 401, `${label} accepted Payout-signed PAYMENT_SUCCESS webhook`);
      }
    } finally {
      if (prevNodeEnv11 === undefined) delete process.env.NODE_ENV; else process.env.NODE_ENV = prevNodeEnv11;
      if (prevEnvironment11 === undefined) delete process.env.ENVIRONMENT; else process.env.ENVIRONMENT = prevEnvironment11;
      for (const [k, v] of Object.entries(prevEnvVars11)) {
        if (v === undefined) delete process.env[k]; else process.env[k] = v;
      }
    }
  });

  await t.test('12. cashfree-generate-qr: fails closed (503) in production when Supabase creds are missing (Dual-API)', async () => {
    const prodEnv = {
      NODE_ENV: 'production',
      ENVIRONMENT: 'production',
      CASHFREE_APP_ID: 'cf_prod_app',
      CASHFREE_SECRET_KEY: 'cf_prod_sec',
      SESSION_SECRET: process.env.SESSION_SECRET,
      ADMIN_TOKEN_SECRET: process.env.ADMIN_TOKEN_SECRET,
      SUPABASE_URL: '',
      VITE_SUPABASE_URL: '',
      SUPABASE_SERVICE_ROLE_KEY: '',
      VITE_SUPABASE_ANON_KEY: ''
    };
    const adminNode = createNodeAdminToken(3600000, 'admin');
    const adminCf = createCfAdminToken(3600000, 'admin');

    const prevNodeEnv12 = process.env.NODE_ENV;
    const prevEnvironment12 = process.env.ENVIRONMENT;
    try {
      const nodeRes = await callNode(nodeGenerateQrHandler, {
        url: '/api/cashfree-generate-qr',
        headers: { Authorization: `Bearer ${adminNode}` },
        body: { orderId: '#TAJ-1', amount: 1 },
        env: prodEnv
      });
      const cfRes = await callCf(cfGenerateQrHandler, {
        url: 'https://smmtaj-ramanagara.foodbliz.in/api/cashfree-generate-qr',
        headers: { Authorization: `Bearer ${adminCf}` },
        body: { orderId: '#TAJ-1', amount: 1 },
        env: prodEnv
      });
      assert.strictEqual(nodeRes.status, 503);
      assert.strictEqual(cfRes.status, 503);
    } finally {
      if (prevNodeEnv12 === undefined) delete process.env.NODE_ENV; else process.env.NODE_ENV = prevNodeEnv12;
      if (prevEnvironment12 === undefined) delete process.env.ENVIRONMENT; else process.env.ENVIRONMENT = prevEnvironment12;
    }
  });

  await t.test('13. delivery.js: aborts slow verifyDoorstepPaymentStatus / QR result if confirm modal order/session changed', async () => {
    const src = fs.readFileSync(path.join(ROOT_DIR, 'delivery.js'), 'utf8');
    // Verify key symbols & structure AND execute extracted session + verifyDoorstepPaymentStatus logic in a sandbox
    assert.match(src, /let confirmModalSessionGen = 0;/);
    assert.match(src, /function resetDoorstepModalState\(\) \{\s*confirmModalSessionGen \+= 1;/);

    const match = src.match(
      /function normalizeConfirmOrderId[\s\S]*?function openCashfreeDoorstepScanner\(/
    );
    assert.ok(match, 'Could not extract verifyDoorstepPaymentStatus from delivery.js');
    const fnBlock = match[0].replace(/\s*let isOpeningDoorstepScanner[\s\S]*$/, '');

    let submitCount = 0;
    let pollStops = 0;
    let resolveFetch;
    const orderB = { id: '#TAJ-B', paymentStatus: 'Unpaid', payment_status: 'Unpaid', is_paid_online: false };
    const sandbox = {
      activeConfirmOrder: { id: '#TAJ-A', paymentStatus: 'Unpaid' },
      confirmModalSessionGen: 1,
      currentDoorstepPaymentMode: 'upi',
      currentDoorstepCashfreeSession: { cfOrderId: 'cf_A' },
      isSubmittingDelivery: false,
      checkUpiVerified: { checked: false },
      doorstepUpiLiveStatus: { innerHTML: '', style: {} },
      doorstepUpiAmountBadge: { textContent: '', style: {} },
      btnOpenCashfreeCheckout: { style: {} },
      formConfirmDelivered: {
        requestSubmit() { submitCount += 1; },
        dispatchEvent() { submitCount += 1; }
      },
      document: { getElementById: () => null },
      sessionStorage: { getItem: () => 'rider-tok' },
      ensureAdminToken: async () => 'rider-tok',
      stopDoorstepPaymentPolling: () => { pollStops += 1; },
      showToast: () => {},
      setTimeout: (fn) => fn(),
      setInterval: () => 1,
      fetch: () => new Promise((r) => { resolveFetch = r; })
    };

    vm.runInNewContext(fnBlock, sandbox);

    // Start verification while Order A (gen=1) is active
    const verifyPromise = sandbox.verifyDoorstepPaymentStatus('cf_A', '#TAJ-A', true);
    await new Promise((r) => setTimeout(r, 10));

    // User closes Order A modal and opens Order B modal while fetch is in flight!
    sandbox.confirmModalSessionGen += 1;
    sandbox.activeConfirmOrder = orderB;

    resolveFetch({
      ok: true,
      json: async () => ({ success: true, paid: true, order: { id: '#TAJ-A', payment_status: 'Paid', cf_payment_status: 'SUCCESS' } })
    });
    await verifyPromise;

    assert.strictEqual(orderB.paymentStatus, 'Unpaid', 'Order A verification mutated Order B modal state!');
    assert.strictEqual(orderB.is_paid_online, false);
    assert.strictEqual(submitCount, 0, 'Order A verification submitted Order B delivered!');
    assert.ok(pollStops >= 1);
  });

  await t.test('14. corner.js: per-order inFlightOrderActionLocks disables all sibling buttons across renders & clears in finally', () => {
    const src = fs.readFileSync(path.join(ROOT_DIR, 'corner.js'), 'utf8');
    assert.match(src, /const inFlightOrderActionLocks = new Set\(\);/);
    assert.match(src, /function getCornerOrderLockKey\(orderId, cornerId = currentCornerId\)/);
    assert.match(src, /const isOrderActionLocked = Boolean\(orderLockKey && inFlightOrderActionLocks\.has\(orderLockKey\)\);/);
    assert.match(src, /grid\.querySelectorAll\('\.corner-confirm-reject-btn\[data-order-id\]'\)[\s\S]*finally \{\s*if \(lockKey\) inFlightOrderActionLocks\.delete\(lockKey\);\s*setCornerOrderCardButtonsDisabled\(btn, orderId, false, grid\);\s*\}/);
    assert.match(src, /grid\.querySelectorAll\('\.corner-action-btn\[data-order-id\]'\)[\s\S]*finally \{\s*if \(lockKey\) inFlightOrderActionLocks\.delete\(lockKey\);\s*setCornerOrderCardButtonsDisabled\(btn, orderId, false, grid\);\s*\}/);

    // Execute lock helper logic against mock card DOM elements
    const buttons = [
      { cls: 'corner-action-btn', orderId: 'TAJ-5', disabled: false, attrs: {}, setAttribute(k, v) { this.attrs[k] = v; }, removeAttribute(k) { delete this.attrs[k]; } },
      { cls: 'corner-open-reject-btn', orderId: 'TAJ-5', disabled: false, attrs: {}, setAttribute(k, v) { this.attrs[k] = v; }, removeAttribute(k) { delete this.attrs[k]; } },
      { cls: 'corner-confirm-reject-btn', orderId: 'TAJ-5', disabled: false, attrs: {}, setAttribute(k, v) { this.attrs[k] = v; }, removeAttribute(k) { delete this.attrs[k]; } },
      { cls: 'corner-cancel-reject-btn', orderId: 'TAJ-5', disabled: false, attrs: {}, setAttribute(k, v) { this.attrs[k] = v; }, removeAttribute(k) { delete this.attrs[k]; } }
    ];
    const fnExtract = src.match(/const inFlightOrderActionLocks = new Set\(\);[\s\S]*?function setCornerOrderCardButtonsDisabled[\s\S]*?\n\}/)[0];
    const sandbox = {
      currentCornerId: 'fast-food',
      normOrderKey: (id) => String(id || '').trim().replace(/^#+/, ''),
      CSS: { escape: (s) => s }
    };
    vm.runInNewContext(fnExtract, sandbox);
    const mockGrid = {
      querySelectorAll(sel) {
        assert.ok(sel.includes('.corner-action-btn'));
        assert.ok(sel.includes('.corner-open-reject-btn'));
        assert.ok(sel.includes('.corner-confirm-reject-btn'));
        assert.ok(sel.includes('.corner-cancel-reject-btn'));
        return buttons;
      }
    };
    assert.strictEqual(sandbox.getCornerOrderLockKey('#TAJ-5'), 'fast-food::TAJ-5');
    sandbox.setCornerOrderCardButtonsDisabled(buttons[0], 'TAJ-5', true, mockGrid);
    assert.ok(buttons.every((b) => b.disabled === true && b.attrs['aria-busy'] === 'true'));
    sandbox.setCornerOrderCardButtonsDisabled(null, 'TAJ-5', false, mockGrid);
    assert.ok(buttons.every((b) => b.disabled === false && !b.attrs['aria-busy']));
  });

  await t.test('15. owner.js: maintains inFlightCornerPayoutIds Set checked on render and cleared in finally', () => {
    const src = fs.readFileSync(path.join(ROOT_DIR, 'owner.js'), 'utf8');
    assert.match(src, /const inFlightCornerPayoutIds = new Set\(\);/);
    assert.match(src, /class="btn-mark-payout-paid btn-mark-corner-paid" data-cid="\$\{escapeHtml\(cid\)\}" \$\{inFlightCornerPayoutIds\.has\(cid\) \|\| \(unsettledOrders <= 0 && netShare <= 0\) \? 'disabled style="opacity:0\.55;"' : ''\}/);
    assert.match(src, /settleListEl\.querySelectorAll\('\.btn-mark-corner-paid'\)\.forEach[\s\S]*?if \(!cid \|\| inFlightCornerPayoutIds\.has\(cid\)\) return;[\s\S]*?inFlightCornerPayoutIds\.add\(cid\);[\s\S]*?finally \{\s*inFlightCornerPayoutIds\.delete\(cid\);\s*\}/);
  });

  await t.test('16. src/App.jsx: canonicalizes ingredientQuantities in cartKey & clears smm_pending_mid_pay only on definitive terminal statuses', () => {
    const src = fs.readFileSync(path.join(ROOT_DIR, 'src', 'App.jsx'), 'utf8');

    // Execute the exact cartKey computation logic from addToCart
    const cartKeyMatch = src.match(/const portionId = portion\?\.key[\s\S]*?const cartKey = `[^`]+`;/);
    assert.ok(cartKeyMatch, 'Could not locate cartKey logic in src/App.jsx');

    const computeCartKey = (dish, portion, spiceLevel, sauce, addOns, ingredientQuantities) => {
      const fn = new Function(
        'dish', 'portion', 'spiceLevel', 'sauce', 'addOns', 'ingredientQuantities',
        `${cartKeyMatch[0]}\nreturn cartKey;`
      );
      return fn(dish, portion, spiceLevel, sauce, addOns, ingredientQuantities);
    };

    const dish = { id: 'burger-1' };
    const keyQtyA = computeCartKey(dish, { key: 'regular' }, '', '', [], { patty: 1, cheese: 2 });
    const keyQtySameReordered = computeCartKey(dish, { key: 'regular' }, '', '', [], { cheese: 2, patty: 1 });
    const keyQtyDiff = computeCartKey(dish, { key: 'regular' }, '', '', [], { patty: 2, cheese: 2 });
    const keyQtyZero = computeCartKey(dish, { key: 'regular' }, '', '', [], { patty: 0, cheese: 2 });
    assert.strictEqual(keyQtyA, keyQtySameReordered, 'Identical ingredient quantities in different key order must match');
    assert.notStrictEqual(keyQtyA, keyQtyDiff, 'Different ingredient quantities must NOT share cartKey');
    assert.notStrictEqual(keyQtyA, keyQtyZero, 'Zero ingredient quantity must NOT collide');

    // Verify no blanket clearPendingMidPayMeta() in ?payment_return=1 else or catch blocks, and USER_DROPPED is not treated as terminal for smm_pending_mid_pay
    const returnBlock = src.match(/if \(isMidRedirectMatch\) \{[\s\S]*?catch \(err\) \{[\s\S]*?\}/);
    assert.ok(returnBlock);
    assert.match(returnBlock[0], /\['FAILED', 'CANCELLED', 'TERMINATED', 'EXPIRED'\]\.includes\(txStatus\)\)\s*\{\s*clearPendingMidPayMeta\(\);/);
    const catchBlock = src.match(/\} catch \(err\) \{\s*if \(!cancelled\) \{[\s\S]*?\}\s*\}/);
    assert.ok(catchBlock);
    assert.strictEqual(catchBlock[0].includes('clearPendingMidPayMeta'), false, '?payment_return=1 catch must never clear smm_pending_mid_pay on temporary error');
  });

  await t.test('17. CartPage.jsx: fails closed on verifyCashfreePayment() error when pending draft exists', () => {
    const src = fs.readFileSync(path.join(ROOT_DIR, 'src', 'components', 'CartPage.jsx'), 'utf8');
    const preGuardMatch = src.match(/if \(isRecoveryTimerActive \|\| \(existingPendingMeta\?\.draft && existingPendingMeta\.ageMs < 90000\)\) \{[\s\S]*?\n      \}/);
    assert.ok(preGuardMatch, 'Pre-verify guard block not found in CartPage.jsx');
    const catchMatch = preGuardMatch[0].match(/\} catch \{[\s\S]*?\n          \}/);
    assert.ok(catchMatch, 'catch block inside pre-verify guard not found');
    assert.strictEqual(catchMatch[0].includes('if (isRecoveryTimerActive) {'), false, 'catch block still gated return behind isRecoveryTimerActive');
    assert.match(catchMatch[0], /onStartOnlinePaymentPoller\?\.\(/);
    assert.match(catchMatch[0], /return;/);
  });

  await t.test('18. TrackOrderModal.jsx: clears selection instead of falling back to activeOrders[0] when preferredOrderId is missing', () => {
    const src = fs.readFileSync(path.join(ROOT_DIR, 'src', 'components', 'TrackOrderModal.jsx'), 'utf8');
    assert.match(src, /if \(hit\) \{\s*setSelectedId\(hit\.id\);\s*\} else \{\s*setSelectedId\(null\);\s*\}/);
    assert.match(src, /const currentOrder = cleanPreferredOrderId[\s\S]*?:\s*null\)[\s\S]*?:\s*\(activeOrders\.find/);
    assert.match(src, /cleanPreferredOrderId \? `Order #\$\{cleanPreferredOrderId\} Not Found` : 'No Active Orders Right Now'/);

    // Evaluate selection logic directly
    const selFn = new Function(
      'activeOrders', 'selectedId', 'preferredOrderId',
      `const cleanPreferredOrderId = String(preferredOrderId || '').replace(/^#+/, '').trim();
       const preferredOrderMatch = cleanPreferredOrderId
         ? activeOrders.find((o) => String(o.id || '').replace(/^#+/, '') === cleanPreferredOrderId || String(o.rawId || '').replace(/^#+/, '') === cleanPreferredOrderId) || null
         : null;
       return cleanPreferredOrderId
         ? (preferredOrderMatch ? (activeOrders.find((o) => o.id === selectedId) || preferredOrderMatch) : null)
         : (activeOrders.find((o) => o.id === selectedId) || activeOrders[0] || null);`
    );
    const orders = [{ id: '#TAJ-OTHER-1', rawId: 'TAJ-OTHER-1' }];
    assert.strictEqual(selFn(orders, '#TAJ-OTHER-1', 'TAJ-MISSING-999'), null);
    assert.strictEqual(selFn(orders, null, ''), orders[0]);
    assert.strictEqual(selFn(orders, null, '#TAJ-OTHER-1').id, '#TAJ-OTHER-1');
  });

  await t.test('19. public/sw.js: normalizes null push JSON, validates same-origin click URL & client origin, and awaits SHOW_NOTIFICATION via waitUntil', async () => {
    const swCode = fs.readFileSync(path.join(ROOT_DIR, 'public', 'sw.js'), 'utf8');
    const listeners = {};
    const shownNotifications = [];
    const openedUrls = [];
    const focusedUrls = [];
    const postedMessages = [];

    const sandbox = {
      self: {
        location: { origin: 'https://smmtaj-ramanagara.foodbliz.in' },
        skipWaiting: () => {},
        registration: {
          showNotification: async (title, options) => {
            shownNotifications.push({ title, options });
            return { shown: title };
          }
        },
        addEventListener: (evt, fn) => { listeners[evt] = fn; }
      },
      clients: {
        claim: () => {},
        matchAll: async () => sandbox.__clients || [],
        openWindow: async (url) => { openedUrls.push(url); return {}; }
      },
      caches: {
        open: async () => ({ addAll: async () => {} }),
        keys: async () => [],
        delete: async () => true,
        match: async () => undefined
      },
      fetch: async () => ({ ok: false }),
      URL,
      Response,
      Headers,
      Promise,
      Object,
      Array,
      String,
      Number,
      Boolean
    };
    vm.runInNewContext(swCode, sandbox);

    // 1. Null JSON payload in push does not throw
    let pushWait = null;
    listeners.push({
      data: { json: () => null, text: () => 'null' },
      waitUntil(p) { pushWait = p; }
    });
    await pushWait;
    assert.strictEqual(shownNotifications.length, 1);
    assert.strictEqual(shownNotifications[0].title, '🔔 SMM Taj Imperia Order Update');

    // 2. External click URL falls back to safe same-origin tracking URL
    sandbox.__clients = [];
    let clickWait = null;
    listeners.notificationclick({
      action: 'open_app',
      notification: { data: { url: 'https://evil.example/phish', orderId: '#TAJ-77' }, close() {} },
      waitUntil(p) { clickWait = p; }
    });
    await clickWait;
    assert.strictEqual(openedUrls[0], 'https://smmtaj-ramanagara.foodbliz.in/?trackOrder=TAJ-77');

    // 3. Cross-origin client with matching path is NOT focused; same-origin client IS focused
    sandbox.__clients = [
      {
        url: 'https://evil.example/',
        focus: async () => { focusedUrls.push('https://evil.example/'); },
        postMessage: (m) => postedMessages.push(m)
      },
      {
        url: 'https://smmtaj-ramanagara.foodbliz.in/',
        focus: async () => { focusedUrls.push('https://smmtaj-ramanagara.foodbliz.in/'); },
        postMessage: (m) => postedMessages.push(m)
      }
    ];
    listeners.notificationclick({
      action: 'open_app',
      notification: { data: { url: 'https://evil.example/evil', orderId: 'TAJ-77' }, close() {} },
      waitUntil(p) { clickWait = p; }
    });
    await clickWait;
    assert.deepStrictEqual(focusedUrls, ['https://smmtaj-ramanagara.foodbliz.in/']);
    assert.strictEqual(postedMessages[0].url, '/?trackOrder=TAJ-77');

    // 4. SHOW_NOTIFICATION message handler passes promise to event.waitUntil
    let msgWait = null;
    listeners.message({
      data: { type: 'SHOW_NOTIFICATION', title: 'Local Ping', options: { tag: 't1' } },
      waitUntil(p) { msgWait = p; }
    });
    assert.ok(msgWait && typeof msgWait.then === 'function', 'SHOW_NOTIFICATION did not call event.waitUntil');
    await msgWait;
    assert.strictEqual(shownNotifications[1].title, 'Local Ping');
  });
});
