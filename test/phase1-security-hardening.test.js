/**
 * Phase 1 Security Hardening & Dual-API Regression Suite (SMM Taj Imperia)
 * Covers:
 * 1. Fail-closed production gate on kitchen_poll & corner_poll + constant-time key comparison
 * 2. Removal of unconditional ₹50 / ₹0-min FIRSTORDER & WELCOME50 fallback coupons
 * 3. cashfree-generate-qr.js rider-assignment ownership check (403) + single DB lookup
 * 4. Cashfree webhook strict Unix epoch timestamp validation against replay bypass
 * 5. XSS escaping (c.promoCode), removal of client PIN leaks, CSP cleanup, & Worker/Pages /api/* security headers
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');

process.env.NODE_ENV = 'test';
process.env.ADMIN_TOKEN_SECRET = process.env.ADMIN_TOKEN_SECRET || 'phase1_hardening_test_secret_32chars';
process.env.SESSION_SECRET = process.env.SESSION_SECRET || 'phase1_session_secret_32characters!';

import nodeOrderActionHandler from '../api/order-action.js';
import { onRequest as cfOrderActionHandler } from '../functions/api/order-action.js';
import nodeCheckoutHandler from '../api/checkout.js';
import { onRequest as cfCheckoutHandler } from '../functions/api/checkout.js';
import nodeCashfreeQrHandler from '../api/cashfree-generate-qr.js';
import { onRequest as cfCashfreeQrHandler } from '../functions/api/cashfree-generate-qr.js';
import { verifyCashfreeWebhookSignature as apiVerifyWebhook } from '../api/_cashfree.js';
import { verifyCashfreeWebhookSignature as cfVerifyWebhook } from '../functions/api/_cashfree.js';
import { evaluateCornerAwareCheckout as apiComputePricing } from '../api/_corners.js';
import { evaluateCornerAwareCheckout as cfComputePricing } from '../functions/api/_corners.js';
import { createAdminToken } from '../api/_auth.js';
import { createAdminToken as createCfAdminToken } from '../functions/api/_auth.js';
import workerEntry from '../worker.js';
import { onRequest as pagesMiddleware } from '../functions/_middleware.js';

function createNodeMockRes() {
  const state = {
    statusCode: 200,
    headers: {},
    jsonBody: null,
    ended: false
  };
  const res = {
    status(code) { state.statusCode = code; return this; },
    setHeader(k, v) { state.headers[k] = v; return this; },
    json(data) { state.jsonBody = data; return this; },
    end() { state.ended = true; return this; }
  };
  return { res, state };
}

function createOrderQrMockSb(orderRow) {
  let selectCalls = 0;
  const sb = {
    getSelectCalls: () => selectCalls,
    from(table) {
      if (table !== 'orders') {
        return {
          select() { return this; },
          or() { return this; },
          maybeSingle: async () => ({ data: null, error: null })
        };
      }
      return {
        select() { selectCalls += 1; return this; },
        or() { return this; },
        eq() { return this; },
        update() {
          return {
            or() { return Promise.resolve({ data: [orderRow], error: null }); },
            eq() { return Promise.resolve({ data: [orderRow], error: null }); }
          };
        },
        maybeSingle: async () => ({ data: orderRow, error: null })
      };
    }
  };
  return sb;
}

test('PHASE 1 HARDENING: Dual-API, Payments, Auth, XSS, PIN Leaks & Security Headers', async (t) => {
  await t.test('1. kitchen_poll fails closed (401) in production even when KITCHEN_POLL_SECRET is unset, while accepting staff/rider tokens or valid key', async () => {
    const origNodeEnv = process.env.NODE_ENV;
    const origEnv = process.env.ENVIRONMENT;
    const origPollSecret = process.env.KITCHEN_POLL_SECRET;
    try {
      const cfProdEnvUnset = {
        NODE_ENV: 'production',
        ENVIRONMENT: 'production',
        ADMIN_TOKEN_SECRET: process.env.ADMIN_TOKEN_SECRET
      };
      const cfUnauthRes = await cfOrderActionHandler({
        request: new Request('https://smmtaj-ramanagara.foodbliz.in/api/order-action?action=kitchen_poll', { method: 'GET' }),
        env: cfProdEnvUnset
      });
      assert.equal(cfUnauthRes.status, 401, 'CF kitchen_poll must return 401 in production even when KITCHEN_POLL_SECRET is unset');

      const cfCornerToken = createCfAdminToken(3600000, 'corner', cfProdEnvUnset, { cornerId: 'c1' });
      const cfCornerRes = await cfOrderActionHandler({
        request: new Request('https://smmtaj-ramanagara.foodbliz.in/api/order-action?action=kitchen_poll', {
          method: 'GET',
          headers: { Authorization: `Bearer ${cfCornerToken}` }
        }),
        env: cfProdEnvUnset
      });
      assert.equal(cfCornerRes.status, 401, 'CF kitchen_poll must reject corner tokens');

      const cfProdEnvWithSecret = { ...cfProdEnvUnset, KITCHEN_POLL_SECRET: 'super_poll_secret_123' };
      const cfBadKeyRes = await cfOrderActionHandler({
        request: new Request('https://smmtaj-ramanagara.foodbliz.in/api/order-action?action=kitchen_poll', {
          method: 'GET',
          headers: { 'x-kitchen-poll-key': 'wrong_key' }
        }),
        env: cfProdEnvWithSecret
      });
      assert.equal(cfBadKeyRes.status, 401, 'CF kitchen_poll must reject wrong x-kitchen-poll-key');

      const cfGoodKeyRes = await cfOrderActionHandler({
        request: new Request('https://smmtaj-ramanagara.foodbliz.in/api/order-action?action=kitchen_poll', {
          method: 'GET',
          headers: { 'x-kitchen-poll-key': 'super_poll_secret_123' }
        }),
        env: cfProdEnvWithSecret
      });
      assert.notEqual(cfGoodKeyRes.status, 401, 'CF kitchen_poll with valid KITCHEN_POLL_SECRET header must pass auth gate');

      const cfAdminToken = createCfAdminToken(3600000, 'admin', cfProdEnvUnset);
      const cfAdminRes = await cfOrderActionHandler({
        request: new Request('https://smmtaj-ramanagara.foodbliz.in/api/order-action?action=kitchen_poll', {
          method: 'GET',
          headers: { Authorization: `Bearer ${cfAdminToken}` }
        }),
        env: cfProdEnvUnset
      });
      assert.notEqual(cfAdminRes.status, 401, 'CF kitchen_poll with valid admin token must pass auth gate when secret unset');

      process.env.NODE_ENV = 'production';
      process.env.ENVIRONMENT = 'production';
      delete process.env.KITCHEN_POLL_SECRET;

      const { res: nodeUnauthRes, state: nodeUnauthState } = createNodeMockRes();
      await nodeOrderActionHandler(
        { method: 'GET', headers: {}, query: { action: 'kitchen_poll' }, body: {} },
        nodeUnauthRes
      );
      assert.equal(nodeUnauthState.statusCode, 401, 'Node kitchen_poll must return 401 in production even when KITCHEN_POLL_SECRET is unset');

      const nodeCornerToken = createAdminToken(3600000, 'corner', { cornerId: 'c1' });
      const { res: nodeCornerRes, state: nodeCornerState } = createNodeMockRes();
      await nodeOrderActionHandler(
        { method: 'GET', headers: { authorization: `Bearer ${nodeCornerToken}` }, query: { action: 'kitchen_poll' }, body: {} },
        nodeCornerRes
      );
      assert.equal(nodeCornerState.statusCode, 401, 'Node kitchen_poll must reject corner tokens');

      const nodeAdminToken = createAdminToken(3600000, 'admin');
      const { res: nodeAdminRes, state: nodeAdminState } = createNodeMockRes();
      await nodeOrderActionHandler(
        {
          method: 'GET',
          headers: { authorization: `Bearer ${nodeAdminToken}` },
          query: { action: 'kitchen_poll' },
          body: {}
        },
        nodeAdminRes
      );
      assert.notEqual(nodeAdminState.statusCode, 401, 'Node kitchen_poll with admin token must pass auth gate in production');

      process.env.KITCHEN_POLL_SECRET = 'node_poll_secret_123';
      const { res: nodeGoodKeyRes, state: nodeGoodKeyState } = createNodeMockRes();
      await nodeOrderActionHandler(
        {
          method: 'GET',
          headers: { 'x-kitchen-poll-key': 'node_poll_secret_123' },
          query: { action: 'kitchen_poll' },
          body: {}
        },
        nodeGoodKeyRes
      );
      assert.notEqual(nodeGoodKeyState.statusCode, 401, 'Node kitchen_poll with valid key must pass auth gate');
    } finally {
      process.env.NODE_ENV = origNodeEnv;
      if (origEnv === undefined) delete process.env.ENVIRONMENT;
      else process.env.ENVIRONMENT = origEnv;
      if (origPollSecret === undefined) delete process.env.KITCHEN_POLL_SECRET;
      else process.env.KITCHEN_POLL_SECRET = origPollSecret;
    }
  });

  await t.test('2. Unconditional FIRSTORDER & WELCOME50 fallback coupons are removed across Dual-API', async () => {
    const sampleItems = [{ id: '1', name: 'Biryani', price: 240, quantity: 1 }];
    const sampleCatalog = [{ id: '1', name: 'Biryani', price: 240 }];

    for (const promoCode of ['FIRSTORDER', 'WELCOME50', 'firstorder', 'welcome50']) {
      const verifiedItems = [{ id: '1', name: 'Biryani', price: 240, quantity: 1, total: 240 }];
      const apiRes = apiComputePricing({ verifiedItems, activePromo: promoCode });
      const cfRes = cfComputePricing({ verifiedItems, activePromo: promoCode });
      assert.equal(apiRes.promoDiscount, 0, `api/_corners must give 0 promoDiscount for unconfigured ${promoCode}`);
      assert.equal(cfRes.promoDiscount, 0, `functions/api/_corners must give 0 promoDiscount for unconfigured ${promoCode}`);

      const { res, state } = createNodeMockRes();
      await nodeCheckoutHandler(
        { method: 'POST', headers: {}, body: { items: sampleItems, catalogDishes: sampleCatalog, promoCode } },
        res
      );
      assert.equal(state.statusCode, 200);
      assert.equal(state.jsonBody.discount, 0, `Node /api/checkout must reject fallback ${promoCode}`);

      const cfCheckoutRes = await cfCheckoutHandler({
        request: new Request('https://smmtaj-ramanagara.foodbliz.in/api/checkout', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ items: sampleItems, catalogDishes: sampleCatalog, promoCode })
        }),
        env: { SESSION_SECRET: process.env.SESSION_SECRET }
      });
      assert.equal(cfCheckoutRes.status, 200);
      const cfData = await cfCheckoutRes.json();
      assert.equal(cfData.discount, 0, `CF /api/checkout must reject fallback ${promoCode}`);
    }
  });

  await t.test('3. cashfree-generate-qr enforces rider ownership (403 on wrong rider) and eliminates duplicate orders query', async () => {
    const orderRow = {
      id: '#TAJ-7001',
      total: '₹340',
      customer_name: 'Riya',
      payment_status: 'Unpaid',
      is_paid_online: false,
      cf_payment_status: null,
      status: 'on_the_way',
      assigned_rider_pin: '3141',
      cf_order_id: null,
      doorstep_upi: false,
      address_details: { numericTotal: 340 }
    };

    const assignedRiderTok = createAdminToken(3600000, 'rider', { riderPin: '3141' });
    const otherRiderTok = createAdminToken(3600000, 'rider', { riderPin: '5262' });
    const adminTok = createAdminToken(3600000, 'admin');
    const cfOtherRiderTok = createCfAdminToken(3600000, 'rider', { ADMIN_TOKEN_SECRET: process.env.ADMIN_TOKEN_SECRET }, { riderPin: '5262' });
    const cfAssignedRiderTok = createCfAdminToken(3600000, 'rider', { ADMIN_TOKEN_SECRET: process.env.ADMIN_TOKEN_SECRET }, { riderPin: '3141' });

    const sbNodeWrong = createOrderQrMockSb(orderRow);
    const { res: rWrong, state: sWrong } = createNodeMockRes();
    await nodeCashfreeQrHandler(
      {
        method: 'POST',
        headers: { authorization: `Bearer ${otherRiderTok}` },
        body: { orderId: '#TAJ-7001', amount: 340 },
        sb: sbNodeWrong
      },
      rWrong
    );
    assert.equal(sWrong.statusCode, 403);
    assert.equal(sbNodeWrong.getSelectCalls(), 1, 'Node cashfree-generate-qr must make only 1 SELECT query');

    const sbCfWrong = createOrderQrMockSb(orderRow);
    const cfResWrong = await cfCashfreeQrHandler({
      request: new Request('https://smmtaj-ramanagara.foodbliz.in/api/cashfree-generate-qr', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${cfOtherRiderTok}` },
        body: JSON.stringify({ orderId: '#TAJ-7001', amount: 340 })
      }),
      env: { ADMIN_TOKEN_SECRET: process.env.ADMIN_TOKEN_SECRET },
      sb: sbCfWrong
    });
    assert.equal(cfResWrong.status, 403);
    assert.equal(sbCfWrong.getSelectCalls(), 1, 'CF cashfree-generate-qr must make only 1 SELECT query');

    const sbNodeRight = createOrderQrMockSb(orderRow);
    const { res: rRight, state: sRight } = createNodeMockRes();
    await nodeCashfreeQrHandler(
      {
        method: 'POST',
        headers: { authorization: `Bearer ${assignedRiderTok}` },
        body: { orderId: '#TAJ-7001', amount: 340 },
        sb: sbNodeRight
      },
      rRight
    );
    assert.equal(sRight.statusCode, 200);
    assert.equal(sbNodeRight.getSelectCalls(), 1);

    const sbCfRight = createOrderQrMockSb(orderRow);
    const cfResRight = await cfCashfreeQrHandler({
      request: new Request('https://smmtaj-ramanagara.foodbliz.in/api/cashfree-generate-qr', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${cfAssignedRiderTok}` },
        body: JSON.stringify({ orderId: '#TAJ-7001', amount: 340 })
      }),
      env: { ADMIN_TOKEN_SECRET: process.env.ADMIN_TOKEN_SECRET },
      sb: sbCfRight
    });
    assert.equal(cfResRight.status, 200);
    assert.equal(sbCfRight.getSelectCalls(), 1);

    const sbAdmin = createOrderQrMockSb(orderRow);
    const { res: rAdmin, state: sAdmin } = createNodeMockRes();
    await nodeCashfreeQrHandler(
      {
        method: 'POST',
        headers: { authorization: `Bearer ${adminTok}` },
        body: { orderId: '#TAJ-7001', amount: 340 },
        sb: sbAdmin
      },
      rAdmin
    );
    assert.equal(sAdmin.statusCode, 200);
  });

  await t.test('4. Cashfree webhook verification rejects missing, non-numeric, and <=1000000000 timestamps even with valid HMAC', () => {
    const secret = 'live_webhook_hmac_secret_2026';
    const rawBody = JSON.stringify({ type: 'PAYMENT_SUCCESS_WEBHOOK', data: { order: { order_id: 'order_1' } } });
    const prevSecret = process.env.CASHFREE_WEBHOOK_SECRET;
    try {
      process.env.CASHFREE_WEBHOOK_SECRET = secret;
      const cfEnv = { CASHFREE_WEBHOOK_SECRET: secret };

      for (const badTs of ['', null, undefined, 'not-numeric', '1700000000ms', '0', '999', '1000000000', '-1700000000']) {
        const sig = badTs
          ? crypto.createHmac('sha256', secret).update(`${badTs}${rawBody}`).digest('base64')
          : 'invalid_or_empty';
        assert.equal(apiVerifyWebhook(sig, rawBody, badTs), false, `api/_cashfree must reject bad timestamp: ${String(badTs)}`);
        assert.equal(cfVerifyWebhook(sig, rawBody, badTs, cfEnv), false, `functions/api/_cashfree must reject bad timestamp: ${String(badTs)}`);
      }

      const freshTs = String(Math.floor(Date.now() / 1000));
      const validSig = crypto.createHmac('sha256', secret).update(`${freshTs}${rawBody}`).digest('base64');
      assert.equal(apiVerifyWebhook(validSig, rawBody, freshTs), true);
      assert.equal(cfVerifyWebhook(validSig, rawBody, freshTs, cfEnv), true);
    } finally {
      if (prevSecret === undefined) delete process.env.CASHFREE_WEBHOOK_SECRET;
      else process.env.CASHFREE_WEBHOOK_SECRET = prevSecret;
    }
  });

  await t.test('5. XSS escaping, client PIN removal, CSP header cleanup & Worker/Pages /api/* security headers', async () => {
    const adminJs = fs.readFileSync(path.join(ROOT_DIR, 'admin.js'), 'utf8');
    assert.equal(adminJs.includes('PIN: 9900'), false, 'admin.js must not expose hardcoded owner PIN 9900 in toast');
    assert.match(adminJs, /escapeHtml\(c\.promoCode\)/, 'admin.js must escape c.promoCode in corner chips');

    const deliveryJs = fs.readFileSync(path.join(ROOT_DIR, 'delivery.js'), 'utf8');
    const bagScanSlice = deliveryJs.slice(
      deliveryJs.indexOf('Prevent confusing rider login PIN'),
      deliveryJs.indexOf('Prevent confusing rider login PIN') + 300
    );
    assert.doesNotMatch(bagScanSlice, /['"]3141['"]|['"]5262['"]/, 'delivery.js handleBagCodeScan must not hardcode rider PIN list');

    const headersFile = fs.readFileSync(path.join(ROOT_DIR, 'public', '_headers'), 'utf8');
    assert.equal(headersFile.includes('api.qrserver.com'), false, 'public/_headers CSP must not include unused api.qrserver.com');

    for (const [label, req] of [
      ['GET /api/push-subscribe', new Request('https://smmtaj-ramanagara.foodbliz.in/api/push-subscribe', { method: 'GET' })],
      ['OPTIONS /api/push-subscribe', new Request('https://smmtaj-ramanagara.foodbliz.in/api/push-subscribe', {
        method: 'OPTIONS',
        headers: { Origin: 'https://smmtaj-ramanagara.foodbliz.in' }
      })],
      ['GET /api/nonexistent-route', new Request('https://smmtaj-ramanagara.foodbliz.in/api/nonexistent-route', { method: 'GET' })]
    ]) {
      const resp = await workerEntry.fetch(req, {}, {});
      assert.equal(resp.headers.get('Strict-Transport-Security'), 'max-age=31536000; includeSubDomains; preload', `${label}: missing HSTS`);
      assert.equal(resp.headers.get('X-Content-Type-Options'), 'nosniff', `${label}: missing nosniff`);
      assert.equal(resp.headers.get('X-Robots-Tag'), 'noindex, nofollow', `${label}: missing noindex`);
      assert.equal(resp.headers.get('X-Frame-Options'), 'DENY', `${label}: missing X-Frame-Options`);
      assert.equal(resp.headers.get('Referrer-Policy'), 'strict-origin-when-cross-origin', `${label}: missing Referrer-Policy`);
    }

    const pages404 = await pagesMiddleware({
      request: new Request('https://smmtaj-ramanagara.foodbliz.in/api/nonexistent-route', { method: 'GET' }),
      env: {},
      next: async () => new Response('Not Found', { status: 404 })
    });
    assert.equal(pages404.status, 404);
    assert.equal(pages404.headers.get('X-Content-Type-Options'), 'nosniff');
    assert.equal(pages404.headers.get('X-Frame-Options'), 'DENY');
  });
});
