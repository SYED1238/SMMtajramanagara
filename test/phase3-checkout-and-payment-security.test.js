import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import * as nodeAuth from '../api/_auth.js';
import * as cfAuth from '../functions/api/_auth.js';
import {
  verifyCashfreeWebhookSignature as apiVerifyWebhook,
  verifyPgOrderPayment as apiVerifyPgOrderPayment,
  recordVerifiedCashfreePayment as apiRecordVerifiedPayment
} from '../api/_cashfree.js';
import {
  verifyCashfreeWebhookSignature as cfVerifyWebhook,
  verifyPgOrderPayment as cfVerifyPgOrderPayment,
  recordVerifiedCashfreePayment as cfRecordVerifiedPayment
} from '../functions/api/_cashfree.js';
import {
  normalizePhoneTenDigits as apiNormalizePhone,
  checkCustomerCodBlocked as apiCheckCodBlocked,
  blockCustomerCod as apiBlockCod,
  resetTestCodBlocks as apiResetCodBlocks
} from '../api/_codBlock.js';
import {
  normalizePhoneTenDigits as cfNormalizePhone,
  checkCustomerCodBlocked as cfCheckCodBlocked,
  blockCustomerCod as cfBlockCod,
  resetTestCodBlocks as cfResetCodBlocks
} from '../functions/api/_codBlock.js';
import {
  verifyTurnstileToken as apiVerifyTurnstile,
  CLOUDFLARE_TEST_SECRET_KEY_PASS
} from '../api/_turnstile.js';
import { verifyTurnstileToken as cfVerifyTurnstile } from '../functions/api/_turnstile.js';
import nodeCheckoutHandler from '../api/checkout.js';
import { onRequest as cfCheckoutHandler } from '../functions/api/checkout.js';
import nodeCreateOrderHandler from '../api/cashfree-create-order.js';
import { onRequest as cfCreateOrderHandler } from '../functions/api/cashfree-create-order.js';
import nodeWebhookHandler from '../api/cashfree-webhook.js';
import { onRequest as cfWebhookHandler } from '../functions/api/cashfree-webhook.js';
import nodeGenerateQrHandler from '../api/cashfree-generate-qr.js';
import { onRequest as cfGenerateQrHandler } from '../functions/api/cashfree-generate-qr.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');

const TEST_SECRET = 'phase3_audit_test_session_secret_32_characters_ok!';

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
  const req = {
    method,
    url,
    headers: { origin: 'https://smmtaj-ramanagara.foodbliz.in', 'x-forwarded-for': '127.0.0.1', ...headers },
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
  const hdrs = new Headers({ origin: 'https://smmtaj-ramanagara.foodbliz.in', 'cf-connecting-ip': '127.0.0.1', ...headers });
  const init = { method, headers: hdrs };
  if (method !== 'GET' && method !== 'HEAD' && body !== null) {
    if (!hdrs.has('Content-Type')) hdrs.set('Content-Type', 'application/json');
    init.body = typeof body === 'string' ? body : JSON.stringify(body);
  }
  const resp = await fn({
    request: new Request(url, init),
    env: { NODE_ENV: 'test', SESSION_SECRET: TEST_SECRET, ...env },
    ...(sb ? { sb } : {}),
    waitUntil() {}
  });
  const txt = await resp.text();
  let parsed = null;
  try { parsed = JSON.parse(txt); } catch { parsed = txt; }
  return { status: resp.status, data: parsed, headers: Object.fromEntries(resp.headers.entries()) };
}

function makeOrderInsertSb(initialOrders = []) {
  const orders = initialOrders.map(o => ({ ...o }));
  const inserts = [];
  const updates = [];
  return {
    orders,
    inserts,
    updates,
    from(table) {
      assert.equal(table, 'orders');
      let mode = 'select';
      let insertRows = null;
      let updatePatch = null;
      const filters = {};
      let orExpr = '';
      const exec = async () => {
        if (mode === 'insert') {
          for (const row of insertRows) {
            const clone = structuredClone(row);
            orders.push(clone);
            inserts.push(clone);
          }
          return { data: insertRows, error: null };
        }
        const match = orders.find(o => {
          const eqOk = Object.entries(filters).every(([k, v]) => o[k] === v);
          if (!eqOk) return false;
          if (!orExpr) return true;
          return orExpr.split(',').some(clause => {
            const m = clause.trim().match(/^([^.]+)\.eq\.(.+)$/);
            return m ? String(o[m[1]] ?? '') === m[2] : false;
          });
        }) || null;
        if (mode === 'update' && match) {
          Object.assign(match, structuredClone(updatePatch));
          updates.push({ id: match.id, patch: structuredClone(updatePatch) });
        }
        return { data: match ? structuredClone(match) : null, error: null };
      };
      return {
        select() { return this; },
        insert(rows) { mode = 'insert'; insertRows = Array.isArray(rows) ? rows : [rows]; return exec(); },
        update(patch) { mode = 'update'; updatePatch = patch; return this; },
        eq(col, val) { filters[col] = val; return this; },
        or(expr) { orExpr = String(expr || ''); return this; },
        limit() { return this; },
        order() { return this; },
        maybeSingle() { return exec(); },
        single() { return exec(); }
      };
    }
  };
}

describe('PHASE 3 SECURITY AUDIT: CHECKOUT, PRICING, TURNSTILE & CASHFREE REGRESSION SUITE', () => {
  it('P0-1: verifyCashfreeWebhookSignature & cashfree-webhook fail closed without secrets and reject non-INR currency (Dual-API)', async () => {
    const prevEnv = {
      CASHFREE_WEBHOOK_SECRET: process.env.CASHFREE_WEBHOOK_SECRET,
      CASHFREE_PAYOUT_WEBHOOK_SECRET: process.env.CASHFREE_PAYOUT_WEBHOOK_SECRET,
      CASHFREE_PAYOUT_SECRET_KEY: process.env.CASHFREE_PAYOUT_SECRET_KEY,
      CASHFREE_SECRET_KEY: process.env.CASHFREE_SECRET_KEY,
      CASHFREE_ENV: process.env.CASHFREE_ENV,
      NODE_ENV: process.env.NODE_ENV,
      ENVIRONMENT: process.env.ENVIRONMENT
    };

    try {
      delete process.env.CASHFREE_WEBHOOK_SECRET;
      delete process.env.CASHFREE_PAYOUT_WEBHOOK_SECRET;
      delete process.env.CASHFREE_PAYOUT_SECRET_KEY;
      delete process.env.CASHFREE_SECRET_KEY;

      const cfWorkerProdTestModeEnv = {
        ENVIRONMENT: 'production',
        CASHFREE_ENV: 'TEST',
        CASHFREE_WEBHOOK_SECRET: '',
        CASHFREE_SECRET_KEY: '',
        CASHFREE_PAYOUT_SECRET_KEY: ''
      };
      const rawBody = JSON.stringify({ type: 'PAYMENT_SUCCESS_WEBHOOK', data: { order: { order_id: 'taj_1' } } });
      const ts = String(Date.now());

      assert.equal(apiVerifyWebhook('forged', rawBody, ts, cfWorkerProdTestModeEnv), false);
      assert.equal(cfVerifyWebhook('forged', rawBody, ts, cfWorkerProdTestModeEnv), false);
      assert.equal(apiVerifyWebhook('', '', '', {}), false);
      assert.equal(cfVerifyWebhook('', '', '', {}), false);

      const nodeUnconfiguredWebhook = await callNode(nodeWebhookHandler, {
        headers: { 'x-webhook-signature': 'forged', 'x-webhook-timestamp': ts },
        body: rawBody,
        rawBody
      });
      assert.equal(nodeUnconfiguredWebhook.status, 401);

      const cfUnconfiguredWebhook = await callCf(cfWebhookHandler, {
        headers: { 'x-webhook-signature': 'forged', 'x-webhook-timestamp': ts },
        body: rawBody,
        env: cfWorkerProdTestModeEnv
      });
      assert.equal(cfUnconfiguredWebhook.status, 401);

      // Non-INR payment webhook rejected with 400
      const whSecret = 'whsec_currency_check_32_chars_ok';
      process.env.CASHFREE_WEBHOOK_SECRET = whSecret;
      const usdPayload = JSON.stringify({
        type: 'PAYMENT_SUCCESS_WEBHOOK',
        data: {
          order: { order_id: 'taj_1234', order_currency: 'USD', order_amount: 10 },
          payment: { cf_payment_id: 'pay_usd_1', payment_amount: 10, payment_currency: 'USD', payment_status: 'SUCCESS' }
        }
      });
      const usdSig = crypto.createHmac('sha256', whSecret).update(`${ts}${usdPayload}`).digest('base64');

      const nodeUsdRes = await callNode(nodeWebhookHandler, {
        headers: { 'x-webhook-signature': usdSig, 'x-webhook-timestamp': ts },
        body: usdPayload,
        rawBody: usdPayload
      });
      assert.equal(nodeUsdRes.status, 400);
      assert.equal(nodeUsdRes.data.error, 'Unsupported Currency');

      const cfUsdRes = await callCf(cfWebhookHandler, {
        headers: { 'x-webhook-signature': usdSig, 'x-webhook-timestamp': ts },
        body: usdPayload,
        env: { CASHFREE_WEBHOOK_SECRET: whSecret }
      });
      assert.equal(cfUsdRes.status, 400);
      assert.equal(cfUsdRes.data.error, 'Unsupported Currency');
    } finally {
      for (const [k, v] of Object.entries(prevEnv)) {
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
      }
    }
  });

  it('P0-2: cashfree-create-order blocks user_id IDOR, strips reserved address_details keys, rejects bad tokenTime/NaN/empty-items, and binds JWT uid (Dual-API)', async () => {
    const prevEnv = { ...process.env };
    try {
      process.env.NODE_ENV = 'test';
      process.env.SESSION_SECRET = TEST_SECRET;
      delete process.env.CASHFREE_APP_ID;
      delete process.env.CASHFREE_SECRET_KEY;

      // Reject NaN/Infinity numericTotal and missing/0 timestamp
      const badTokNode = nodeAuth.signPayload({ numericTotal: 350, items: [{ id: 'd1', name: 'Biryani', quantity: 1, price: 350 }] });
      const zeroTimeCf = cfAuth.signPayload({ numericTotal: 350, items: [{ id: 'd1', name: 'Biryani', quantity: 1, price: 350 }], verifiedAt: 0 }, { SESSION_SECRET: TEST_SECRET });
      const noItemsNode = nodeAuth.signPayload({ numericTotal: 350, items: [], verifiedAt: Date.now() });
      const noItemsCf = cfAuth.signPayload({ numericTotal: 350, items: [], verifiedAt: Date.now() }, { SESSION_SECRET: TEST_SECRET });

      for (const [handler, isCf, tok] of [
        [nodeCreateOrderHandler, false, badTokNode],
        [cfCreateOrderHandler, true, zeroTimeCf],
        [nodeCreateOrderHandler, false, noItemsNode],
        [cfCreateOrderHandler, true, noItemsCf]
      ]) {
        const payload = {
          action: 'create',
          orderId: 'TAJ-BAD-TOK',
          checkoutToken: tok,
          order: { customerName: 'Guest', customerPhone: '9876543210', items: [{ name: 'Hacked ₹1', price: 1, quantity: 1 }] }
        };
        const r = isCf
          ? await callCf(handler, { body: payload, env: { SESSION_SECRET: TEST_SECRET } })
          : await callNode(handler, { body: payload, env: { NODE_ENV: 'test', SESSION_SECRET: TEST_SECRET } });
        assert.equal(r.status, 400);
      }

      // Signed valid token + forged user_id + injected reserved address_details keys
      const validNodeTok = nodeAuth.signPayload({
        numericTotal: 420,
        subtotal: 400,
        deliveryFee: 20,
        discount: 0,
        items: [{ id: 'biryani', name: 'Dum Biryani', quantity: 1, price: 400 }],
        verifiedAt: Date.now()
      });
      const validCfTok = cfAuth.signPayload({
        numericTotal: 420,
        subtotal: 400,
        deliveryFee: 20,
        discount: 0,
        items: [{ id: 'biryani', name: 'Dum Biryani', quantity: 1, price: 400 }],
        verifiedAt: Date.now()
      }, { SESSION_SECRET: TEST_SECRET });

      const forgedDraft = {
        customer_name: 'Attacker',
        customer_phone: '9876543210',
        user_id: 'forged-victim-uuid',
        userId: 'forged-victim-uuid',
        items: [{ id: 'biryani', name: 'TAMPERED ITEM', quantity: 10, price: 1 }],
        address_details: {
          flatNo: '7B',
          landmark: 'Old BM Road',
          lat: 12.722,
          lng: 77.283,
          paidMidDelivery: true,
          midpayCfOrderId: 'midpay_forged',
          refund_status: 'SUCCESS',
          refundAmount: 9999,
          payoutSettled: true,
          settled_corners: { hacked: true },
          deliveryFee: 0,
          discount: 400
        }
      };

      // Guest call -> user_id forced null, reserved keys stripped, signed items & fees enforced
      const guestSbNode = makeOrderInsertSb();
      const guestNodeRes = await callNode(nodeCreateOrderHandler, {
        body: { action: 'create', orderId: 'TAJ-IDOR-G1', customerPhone: '9876543210', checkoutToken: validNodeTok, order: forgedDraft },
        env: { NODE_ENV: 'test', SESSION_SECRET: TEST_SECRET },
        sb: guestSbNode
      });
      assert.equal(guestNodeRes.status, 200);
      assert.equal(guestSbNode.inserts[0].user_id, null);
      assert.equal(guestSbNode.inserts[0].items[0].name, 'Dum Biryani');
      assert.equal(guestSbNode.inserts[0].address_details.flatNo, '7B');
      assert.equal(guestSbNode.inserts[0].address_details.deliveryFee, 20);
      assert.equal(guestSbNode.inserts[0].address_details.discount, 0);
      assert.equal(guestSbNode.inserts[0].address_details.paidMidDelivery, undefined);
      assert.equal(guestSbNode.inserts[0].address_details.midpayCfOrderId, undefined);
      assert.equal(guestSbNode.inserts[0].address_details.refund_status, undefined);
      assert.equal(guestSbNode.inserts[0].address_details.settled_corners, undefined);

      const guestSbCf = makeOrderInsertSb();
      const guestCfRes = await callCf(cfCreateOrderHandler, {
        body: { action: 'create', orderId: 'TAJ-IDOR-G2', customerPhone: '9876543210', checkoutToken: validCfTok, order: forgedDraft },
        env: { NODE_ENV: 'test', SESSION_SECRET: TEST_SECRET },
        sb: guestSbCf
      });
      assert.equal(guestCfRes.status, 200);
      assert.equal(guestSbCf.inserts[0].user_id, null);
      assert.equal(guestSbCf.inserts[0].address_details.paidMidDelivery, undefined);
      assert.equal(guestSbCf.inserts[0].address_details.settled_corners, undefined);

      // Authenticated customer JWT -> binds verified JWT user_id, ignoring forged order.user_id
      const fakeJwt = 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJ2ZXJpZmllZC1jdXN0b21lciJ9.sig1234567890abcdef';
      const authSbNode = makeOrderInsertSb();
      const authNodeRes = await callNode(nodeCreateOrderHandler, {
        headers: { authorization: `Bearer ${fakeJwt}` },
        body: { action: 'create', orderId: 'TAJ-IDOR-A1', customerPhone: '9876543210', checkoutToken: validNodeTok, order: forgedDraft },
        env: { NODE_ENV: 'test', SESSION_SECRET: TEST_SECRET, __testSupabaseUser: { id: 'verified-jwt-uid' } },
        sb: authSbNode
      });
      assert.equal(authNodeRes.status, 200);
      assert.equal(authSbNode.inserts[0].user_id, 'verified-jwt-uid');

      const authSbCf = makeOrderInsertSb();
      const authCfRes = await callCf(cfCreateOrderHandler, {
        headers: { authorization: `Bearer ${fakeJwt}` },
        body: { action: 'create', orderId: 'TAJ-IDOR-A2', customerPhone: '9876543210', checkoutToken: validCfTok, order: forgedDraft },
        env: { NODE_ENV: 'test', SESSION_SECRET: TEST_SECRET, __testSupabaseUser: { id: 'verified-jwt-uid' } },
        sb: authSbCf
      });
      assert.equal(authCfRes.status, 200);
      assert.equal(authSbCf.inserts[0].user_id, 'verified-jwt-uid');

      // Storefront createCashfreeOrder forwards customer auth headers
      const dsSrc = fs.readFileSync(path.join(ROOT_DIR, 'src/services/dataService.js'), 'utf8');
      assert.match(dsSrc, /export async function createCashfreeOrder[\s\S]*?getCustomerAuthHeaders\(\)/);
    } finally {
      process.env = prevEnv;
    }
  });

  it('P1-3: recordVerifiedCashfreePayment protects terminal/duplicate initial checkout orders and verifyPgOrderPayment rejects non-INR (Dual-API)', async () => {
    const origFetch = globalThis.fetch;
    try {
      for (const recordFn of [apiRecordVerifiedPayment, cfRecordVerifiedPayment]) {
        const cancelledOrder = {
          id: '#TAJ-CANCEL-1',
          status: 'cancelled',
          payment_status: 'Pending Payment',
          is_paid_online: false,
          doorstep_upi: false,
          cf_order_id: 'taj_TAJ-CANCEL-1_1234',
          total: '₹350'
        };
        const sbCancelled = makeOrderInsertSb([cancelledOrder]);
        const resCancelled = await recordFn({
          cfOrderId: 'taj_TAJ-CANCEL-1_1234',
          cfPaymentId: 'cf_pay_late_init',
          paymentAmount: 350,
          cleanOrderId: 'TAJ-CANCEL-1',
          sb: sbCancelled
        });
        assert.equal(resCancelled.conflictRefundInitiated, true);
        assert.equal(resCancelled.updated, false);
        assert.equal(sbCancelled.orders[0].status, 'cancelled');
        assert.equal(sbCancelled.orders[0].is_paid_online, false);

        const alreadyPaidInit = {
          id: '#TAJ-DUP-1',
          status: 'cooking',
          payment_status: 'Paid',
          is_paid_online: true,
          doorstep_upi: false,
          cf_order_id: 'taj_TAJ-DUP-1_1111',
          cf_payment_id: 'cf_pay_first',
          total: '₹350'
        };
        const sbDup = makeOrderInsertSb([alreadyPaidInit]);
        const resDup = await recordFn({
          cfOrderId: 'taj_TAJ-DUP-1_2222',
          cfPaymentId: 'cf_pay_second',
          paymentAmount: 350,
          cleanOrderId: 'TAJ-DUP-1',
          sb: sbDup
        });
        assert.equal(resDup.conflictRefundInitiated, true);
        assert.equal(resDup.updated, false);
        assert.equal(sbDup.orders[0].cf_payment_id, 'cf_pay_first');
      }

      globalThis.fetch = async () => ({
        ok: true,
        status: 200,
        json: async () => ([{ cf_payment_id: 'pay_eur', payment_status: 'SUCCESS', payment_amount: 350, payment_currency: 'EUR' }])
      });
      const liveCfgEnv = { CASHFREE_APP_ID: 'app_1', CASHFREE_SECRET_KEY: 'sec_1', CASHFREE_ENV: 'TEST' };
      const vNode = await apiVerifyPgOrderPayment({ cfOrderId: 'taj_cur_1', env: liveCfgEnv });
      const vCf = await cfVerifyPgOrderPayment({ cfOrderId: 'taj_cur_1', env: liveCfgEnv });
      assert.equal(vNode.paid, false);
      assert.equal(vCf.paid, false);
      assert.match(vNode.error, /Unsupported payment currency/);
      assert.match(vCf.error, /Unsupported payment currency/);
    } finally {
      globalThis.fetch = origFetch;
    }
  });

  it('P1-4: _codBlock & checkout reject malformed non-empty phone strings and normalize Unicode digits consistently (Dual-API)', async () => {
    apiResetCodBlocks();
    cfResetCodBlocks();
    const prevSecret = process.env.SESSION_SECRET;
    process.env.SESSION_SECRET = TEST_SECRET;

    try {
      assert.equal(apiNormalizePhone('９８７６５４３２１０'), '9876543210');
      assert.equal(cfNormalizePhone('＋９１ ９８７６５-４３２１０'), '9876543210');
      assert.equal(apiNormalizePhone('٠٩٨٧٦٥٤٣٢١٠'), '9876543210');

      await apiBlockCod(null, { phone: '9876543210', reason: 'Repeated refusal', isTestEnv: true });
      await cfBlockCod(null, { phone: '9876543210', reason: 'Repeated refusal', isTestEnv: true });

      assert.equal((await apiCheckCodBlocked(null, { phone: '９８７６５４３２１０', isTestEnv: true })).blocked, true);
      assert.equal((await cfCheckCodBlocked(null, { phone: '９８７６５４３２１０', isTestEnv: true })).blocked, true);

      const baseBody = {
        items: [{ id: 'd1', name: 'Biryani', price: 260, quantity: 1 }],
        catalogDishes: [{ id: 'd1', name: 'Biryani', price: 260, inStock: true }],
        storeSettings: { codEnabled: true, freeDeliveryThreshold: 500, deliveryFeeStandard: 20 }
      };

      // Blocked Unicode phone still detected as codBlocked=true in checkout
      const nodeUnicodeRes = await callNode(nodeCheckoutHandler, {
        body: { ...baseBody, userPhone: '９８７６５４３２１０' },
        env: { NODE_ENV: 'test', SESSION_SECRET: TEST_SECRET }
      });
      const cfUnicodeRes = await callCf(cfCheckoutHandler, {
        body: { ...baseBody, userPhone: '９８７６５４３２１０' },
        env: { NODE_ENV: 'test', SESSION_SECRET: TEST_SECRET }
      });
      assert.equal(nodeUnicodeRes.status, 200);
      assert.equal(cfUnicodeRes.status, 200);
      assert.equal(nodeUnicodeRes.data.codBlocked, true);
      assert.equal(cfUnicodeRes.data.codBlocked, true);

      // Malformed non-empty userPhone must return 400 rather than slipping through as null
      for (const badPhone of ['invalid-phone', '12345', '0123456789']) {
        const nBad = await callNode(nodeCheckoutHandler, {
          body: { ...baseBody, userPhone: badPhone },
          env: { NODE_ENV: 'test', SESSION_SECRET: TEST_SECRET }
        });
        const cBad = await callCf(cfCheckoutHandler, {
          body: { ...baseBody, userPhone: badPhone },
          env: { NODE_ENV: 'test', SESSION_SECRET: TEST_SECRET }
        });
        assert.equal(nBad.status, 400, `Node checkout must reject malformed phone ${badPhone}`);
        assert.equal(cBad.status, 400, `CF checkout must reject malformed phone ${badPhone}`);
      }
    } finally {
      apiResetCodBlocks();
      cfResetCodBlocks();
      if (prevSecret === undefined) delete process.env.SESSION_SECRET;
      else process.env.SESSION_SECRET = prevSecret;
    }
  });

  it('P1-5: verifyTurnstileToken fails closed when Cloudflare dummy test secret key is set in production (Dual-API)', async () => {
    const prodEnv = { ENVIRONMENT: 'production', NODE_ENV: 'production' };
    const rNodeProd = await apiVerifyTurnstile('any-token', '1.2.3.4', CLOUDFLARE_TEST_SECRET_KEY_PASS, prodEnv);
    const rCfProd = await cfVerifyTurnstile('any-token', '1.2.3.4', CLOUDFLARE_TEST_SECRET_KEY_PASS, prodEnv);
    assert.equal(rNodeProd.success, false);
    assert.equal(rCfProd.success, false);
    assert.equal(rNodeProd.unconfigured, true);
    assert.equal(rCfProd.unconfigured, true);

    const testEnv = { NODE_ENV: 'test' };
    const prevNodeEnv = process.env.NODE_ENV;
    const prevEnv = process.env.ENVIRONMENT;
    try {
      process.env.NODE_ENV = 'test';
      delete process.env.ENVIRONMENT;
      const rNodeTest = await apiVerifyTurnstile('ok-tok', '127.0.0.1', CLOUDFLARE_TEST_SECRET_KEY_PASS, testEnv);
      const rCfTest = await cfVerifyTurnstile('ok-tok', '127.0.0.1', CLOUDFLARE_TEST_SECRET_KEY_PASS, testEnv);
      assert.equal(rNodeTest.success, true);
      assert.equal(rCfTest.success, true);
    } finally {
      if (prevNodeEnv === undefined) delete process.env.NODE_ENV;
      else process.env.NODE_ENV = prevNodeEnv;
      if (prevEnv === undefined) delete process.env.ENVIRONMENT;
      else process.env.ENVIRONMENT = prevEnv;
    }
  });

  it('P1-6: cashfree-generate-qr rejects Infinity/pending_payment orders and invalid DB order totals instead of using client amount (Dual-API)', async () => {
    const prevSecret = process.env.SESSION_SECRET;
    process.env.SESSION_SECRET = TEST_SECRET;
    try {
      const staffNodeTok = nodeAuth.createAdminToken(undefined, 'admin');
      const staffCfTok = cfAuth.createAdminToken(undefined, 'admin', { SESSION_SECRET: TEST_SECRET });

      // Non-finite amount rejected
      const nInf = await callNode(nodeGenerateQrHandler, {
        headers: { authorization: `Bearer ${staffNodeTok}` },
        body: { orderId: '#TAJ-QR-1', amount: 'Infinity' },
        env: { NODE_ENV: 'test', SESSION_SECRET: TEST_SECRET }
      });
      const cInf = await callCf(cfGenerateQrHandler, {
        headers: { authorization: `Bearer ${staffCfTok}` },
        body: { orderId: '#TAJ-QR-1', amount: 'Infinity' },
        env: { NODE_ENV: 'test', SESSION_SECRET: TEST_SECRET }
      });
      assert.equal(nInf.status, 400);
      assert.equal(cInf.status, 400);

      // pending_payment rejected
      const sbPending = makeOrderInsertSb([{
        id: '#TAJ-QR-PEND',
        status: 'pending_payment',
        payment_status: 'Pending Payment',
        is_paid_online: false,
        total: '₹300'
      }]);
      const nPend = await callNode(nodeGenerateQrHandler, {
        headers: { authorization: `Bearer ${staffNodeTok}` },
        body: { orderId: '#TAJ-QR-PEND', amount: 300 },
        env: { NODE_ENV: 'test', SESSION_SECRET: TEST_SECRET },
        sb: sbPending
      });
      const cPend = await callCf(cfGenerateQrHandler, {
        headers: { authorization: `Bearer ${staffCfTok}` },
        body: { orderId: '#TAJ-QR-PEND', amount: 300 },
        env: { NODE_ENV: 'test', SESSION_SECRET: TEST_SECRET },
        sb: sbPending
      });
      assert.equal(nPend.status, 400);
      assert.equal(cPend.status, 400);

      // Invalid/zero DB total must fail closed (400), never trust client amount
      const sbZeroTotal = makeOrderInsertSb([{
        id: '#TAJ-QR-ZERO',
        status: 'on_the_way',
        payment_status: 'Unpaid (COD)',
        is_paid_online: false,
        total: '₹0',
        address_details: {}
      }]);
      const nZero = await callNode(nodeGenerateQrHandler, {
        headers: { authorization: `Bearer ${staffNodeTok}` },
        body: { orderId: '#TAJ-QR-ZERO', amount: 500 },
        env: { NODE_ENV: 'test', SESSION_SECRET: TEST_SECRET },
        sb: sbZeroTotal
      });
      const cZero = await callCf(cfGenerateQrHandler, {
        headers: { authorization: `Bearer ${staffCfTok}` },
        body: { orderId: '#TAJ-QR-ZERO', amount: 500 },
        env: { NODE_ENV: 'test', SESSION_SECRET: TEST_SECRET },
        sb: sbZeroTotal
      });
      assert.equal(nZero.status, 400);
      assert.equal(cZero.status, 400);
      assert.equal(nZero.data.error, 'Invalid Order Total');
      assert.equal(cZero.data.error, 'Invalid Order Total');
    } finally {
      if (prevSecret === undefined) delete process.env.SESSION_SECRET;
      else process.env.SESSION_SECRET = prevSecret;
    }
  });
});
