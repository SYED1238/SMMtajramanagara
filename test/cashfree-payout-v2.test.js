import { test, describe, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import {
  getCashfreeConfig,
  verifyCashfreeWebhookSignature,
  generateCashfreePayoutSignature,
  initiateRiderPayout,
  recordVerifiedCashfreePayoutWebhook
} from '../api/_cashfree.js';
import {
  getCashfreeConfig as getCfFuncConfig,
  generateCashfreePayoutSignature as generateCfFuncPayoutSignature,
  initiateRiderPayout as initiateCfFuncRiderPayout,
  recordVerifiedCashfreePayoutWebhook as recordCfFuncPayoutWebhook
} from '../functions/api/_cashfree.js';
import { createAdminToken } from '../api/_auth.js';
import { createAdminToken as createCfAdminToken } from '../functions/api/_auth.js';
import cashfreePayoutHandler from '../api/cashfree-payout.js';
import { onRequest as cfPayoutOnRequest } from '../functions/api/cashfree-payout.js';
import cashfreeWebhookHandler from '../api/cashfree-webhook.js';
import { onRequest as cfWebhookOnRequest } from '../functions/api/cashfree-webhook.js';
import adminStoreHandler from '../api/admin-store.js';
import { onRequest as cfAdminStoreOnRequest } from '../functions/api/admin-store.js';

describe('CASHFREE PAYOUTS V2 & DIRECT UPI DUAL-API TEST SUITE', () => {
  beforeEach(() => {
    delete process.env.CASHFREE_APP_ID;
    delete process.env.CASHFREE_SECRET_KEY;
    delete process.env.CASHFREE_ENV;
    delete process.env.CASHFREE_WEBHOOK_SECRET;
    delete process.env.CASHFREE_PAYOUT_APP_ID;
    delete process.env.CASHFREE_PAYOUT_SECRET_KEY;
    delete process.env.CASHFREE_PAYOUT_WEBHOOK_SECRET;
    delete process.env.CASHFREE_PAYOUT_PUBLIC_KEY;
    delete process.env.CASHFREE_PAYOUT_ENABLED;
    delete process.env.RESTAURANT_UPI_VPA;
  });

  function createMockReqRes({ method = 'POST', headers = {}, body = null } = {}) {
    let statusCode = 200;
    let responseData = null;
    const responseHeaders = {};

    const req = { method, headers: { ...headers }, body };
    const res = {
      status(code) { statusCode = code; return this; },
      setHeader(key, val) { responseHeaders[key] = val; return this; },
      json(data) { responseData = data; return this; },
      end() { return this; },
      get statusCode() { return statusCode; },
      get data() { return responseData; }
    };
    return { req, res };
  }

  test('executes simulated instant transfer when credentials are in mock mode', async () => {
    const res = await initiateRiderPayout({
      transferId: 'tr_rd_2233_1',
      amount: 281.00,
      riderPin: '2233',
      upiVpa: 'rider.ramesh@okaxis',
      phone: '9876543210',
      name: 'Rider Ramesh'
    });

    assert.strictEqual(res.success, true);
    assert.strictEqual(res.isMock, true);
    assert.strictEqual(res.amount, 281.00);
    assert.strictEqual(res.riderPin, '2233');
    assert.strictEqual(res.status, 'SUCCESS');
    assert.ok(res.utr.startsWith('UTR_MOCK_'));
    assert.ok(res.message.includes('rider.ramesh@okaxis'));
  });

  test('executes Cashfree Payouts V2 beneficiary + transfer flow with dedicated keys and x-cf-signature', async () => {
    const { publicKey, privateKey } = crypto.generateKeyPairSync('rsa', {
      modulusLength: 2048,
      publicKeyEncoding: { type: 'spki', format: 'pem' },
      privateKeyEncoding: { type: 'pkcs8', format: 'pem' }
    });

    const env = {
      CASHFREE_APP_ID: 'pg_app_id',
      CASHFREE_SECRET_KEY: 'pg_secret',
      CASHFREE_PAYOUT_APP_ID: 'payout_client_123',
      CASHFREE_PAYOUT_SECRET_KEY: 'payout_secret_456',
      CASHFREE_PAYOUT_PUBLIC_KEY: publicKey.replace(/\n/g, '\\n'),
      CASHFREE_ENV: 'PROD'
    };

    const cfg = getCashfreeConfig(env);
    const cfCfg = getCfFuncConfig(env);
    assert.strictEqual(cfg.payoutAppId, 'payout_client_123');
    assert.strictEqual(cfg.payoutSecretKey, 'payout_secret_456');
    assert.strictEqual(cfg.payoutV2BaseUrl, 'https://api.cashfree.com/payout');
    assert.strictEqual(cfCfg.payoutV2BaseUrl, 'https://api.cashfree.com/payout');
    assert.strictEqual(cfg.isPayoutConfigured, true);

    const calls = [];
    const mockFetch = async (url, init) => {
      calls.push({ url, init, body: JSON.parse(init.body) });
      if (url.endsWith('/beneficiary')) {
        return {
          ok: false,
          status: 409,
          json: async () => ({ subcode: 'beneficiary_id_already_exists', message: 'Beneficiary already exists' })
        };
      }
      return {
        ok: true,
        status: 200,
        json: async () => ({
          transfer_id: 'payout_2233_20261208_1',
          cf_transfer_id: '98765432',
          status: 'SUCCESS',
          transfer_utr: '434210099881'
        })
      };
    };

    for (const fn of [initiateRiderPayout, initiateCfFuncRiderPayout]) {
      calls.length = 0;
      const res = await fn({
        transferId: 'payout_2233_20261208_1',
        amount: 550,
        riderPin: '2233',
        upiVpa: '9876543210@ybl',
        phone: '+91 98765 43210',
        name: 'Rider Ramesh #1',
        env,
        fetchFn: mockFetch
      });

      assert.strictEqual(res.success, true);
      assert.strictEqual(res.status, 'SUCCESS');
      assert.strictEqual(res.utr, '434210099881');
      assert.strictEqual(res.cfTransferId, '98765432');
      assert.strictEqual(calls.length, 2, 'Must call /beneficiary then /transfers');

      assert.strictEqual(calls[0].url, 'https://api.cashfree.com/payout/beneficiary');
      assert.strictEqual(calls[0].init.headers['x-client-id'], 'payout_client_123');
      assert.strictEqual(calls[0].init.headers['x-client-secret'], 'payout_secret_456');
      assert.strictEqual(calls[0].init.headers['x-api-version'], '2024-01-01');
      assert.ok(calls[0].init.headers['x-cf-signature'], 'Must attach x-cf-signature when public key is configured');
      assert.strictEqual(calls[0].body.beneficiary_name, 'Rider Ramesh');
      assert.deepStrictEqual(calls[0].body.beneficiary_instrument_details, { vpa: '9876543210@ybl' });

      const decrypted = crypto.privateDecrypt(
        { key: privateKey, padding: crypto.constants.RSA_PKCS1_OAEP_PADDING, oaepHash: 'sha1' },
        Buffer.from(calls[0].init.headers['x-cf-signature'], 'base64')
      ).toString('utf8');
      assert.match(decrypted, /^payout_client_123\.\d{10}$/);

      assert.strictEqual(calls[1].url, 'https://api.cashfree.com/payout/transfers');
      assert.strictEqual(calls[1].body.transfer_mode, 'upi');
      assert.strictEqual(calls[1].body.transfer_amount, 550);
      assert.strictEqual(calls[1].body.beneficiary_details.beneficiary_id, calls[0].body.beneficiary_id);
      assert.ok(calls[1].body.transfer_remarks.includes('SMM Taj Imperia Rider Payout 2233'));
    }

    const directSig = await generateCashfreePayoutSignature('payout_client_123', publicKey);
    const funcSig = await generateCfFuncPayoutSignature('payout_client_123', publicKey);
    assert.ok(directSig && funcSig);
  });

  test('validates payout webhook signature using CASHFREE_PAYOUT_SECRET_KEY separately from PG secret', () => {
    process.env.CASHFREE_APP_ID = 'pg_app';
    process.env.CASHFREE_SECRET_KEY = 'pg_secret_only';
    process.env.CASHFREE_PAYOUT_APP_ID = 'payout_app';
    process.env.CASHFREE_PAYOUT_SECRET_KEY = 'payout_secret_only';

    const timestamp = String(Date.now());
    const rawBody = JSON.stringify({
      type: 'TRANSFER_SUCCESS',
      data: { transfer_id: 'payout_2233_20261208_1', status: 'SUCCESS', transfer_utr: '434210099881', transfer_amount: 550 }
    });
    const payoutSig = crypto.createHmac('sha256', 'payout_secret_only').update(`${timestamp}${rawBody}`).digest('base64');
    assert.strictEqual(verifyCashfreeWebhookSignature(payoutSig, rawBody, timestamp), true);
    assert.strictEqual(verifyCashfreeWebhookSignature('invalid_sig', rawBody, timestamp), false);
  });

  test('Audit 1: changing rider UPI VPA or bank account generates a distinct hashed beneficiary_id', async () => {
    const env = {
      CASHFREE_PAYOUT_APP_ID: 'payout_client_123',
      CASHFREE_PAYOUT_SECRET_KEY: 'payout_secret_456',
      CASHFREE_ENV: 'PROD'
    };
    const seenBenIds = [];
    const mockFetch = async (url, init) => {
      const body = JSON.parse(init.body);
      if (url.endsWith('/beneficiary')) {
        seenBenIds.push(body.beneficiary_id);
        return { ok: true, status: 201, json: async () => ({ beneficiary_id: body.beneficiary_id }) };
      }
      return {
        ok: true,
        status: 200,
        json: async () => ({ transfer_id: body.transfer_id, status: 'SUCCESS', transfer_utr: 'UTR123' })
      };
    };

    for (const fn of [initiateRiderPayout, initiateCfFuncRiderPayout]) {
      seenBenIds.length = 0;
      await fn({ transferId: 'payout_2233_1', amount: 500, riderPin: '2233', upiVpa: 'OldRider@YBL', phone: '9876543210', name: 'Ramesh', env, fetchFn: mockFetch });
      await fn({ transferId: 'payout_2233_2', amount: 500, riderPin: '2233', upiVpa: 'oldrider@ybl', phone: '9876543210', name: 'Ramesh', env, fetchFn: mockFetch });
      await fn({ transferId: 'payout_2233_3', amount: 500, riderPin: '2233', upiVpa: 'newrider@okhdfcbank', phone: '9876543210', name: 'Ramesh', env, fetchFn: mockFetch });
      await fn({ transferId: 'payout_2233_4', amount: 500, riderPin: '2233', bankAccountNo: '1234567890', bankIfsc: 'HDFC0000001', phone: '9876543210', name: 'Ramesh', env, fetchFn: mockFetch });

      assert.strictEqual(seenBenIds[0], seenBenIds[1]);
      assert.notStrictEqual(seenBenIds[0], seenBenIds[2]);
      assert.notStrictEqual(seenBenIds[2], seenBenIds[3]);
      assert.ok(seenBenIds.every(id => id.length <= 50 && /^rider_[a-zA-Z0-9_-]+_[a-f0-9]{12}$/.test(id)));
    }
  });

  test('Audit 3: generateCashfreePayoutSignature handles both multiline PEM and literal \\n escaped PEMs', async () => {
    const { publicKey, privateKey } = crypto.generateKeyPairSync('rsa', {
      modulusLength: 2048,
      publicKeyEncoding: { type: 'spki', format: 'pem' },
      privateKeyEncoding: { type: 'pkcs8', format: 'pem' }
    });
    const escapedPem = `"${publicKey.replace(/\n/g, '\\n')}"`;
    const crlfPem = publicKey.replace(/\n/g, '\r\n');

    for (const fn of [generateCashfreePayoutSignature, generateCfFuncPayoutSignature]) {
      for (const pemVariant of [publicKey, escapedPem, crlfPem]) {
        const sig = await fn('CF_PAYOUT_99', pemVariant);
        assert.ok(sig);
        const decrypted = crypto.privateDecrypt(
          { key: privateKey, padding: crypto.constants.RSA_PKCS1_OAEP_PADDING, oaepHash: 'sha1' },
          Buffer.from(sig, 'base64')
        ).toString('utf8');
        assert.match(decrypted, /^CF_PAYOUT_99\.\d{10}$/);
      }
    }
  });

  test('Audit 2 & 4: cashfree-payout rejects non-owner auth, bad amounts, below-min, concurrent clicks, and caches idempotent live transfers', async () => {
    const prevSessionSecret = process.env.SESSION_SECRET;
    const cfAuthEnv = { SESSION_SECRET: 'test_payout_audit_session_secret_32chars' };
    process.env.SESSION_SECRET = cfAuthEnv.SESSION_SECRET;
    try {
      const ownerToken = createAdminToken(3600000, 'owner');
      const riderToken = createAdminToken(3600000, 'rider', { riderPin: '2233' });
      const cfOwnerToken = createCfAdminToken(3600000, 'owner', cfAuthEnv);
      const cfRiderToken = createCfAdminToken(3600000, 'rider', cfAuthEnv, { riderPin: '2233' });
      const cfAdminToken = createCfAdminToken(3600000, 'admin', cfAuthEnv);

      {
        const { req, res } = createMockReqRes({
          headers: { authorization: `Bearer ${riderToken}` },
          body: { riderPin: '2233', amount: 600, upiVpa: 'rider@ybl' }
        });
        await cashfreePayoutHandler(req, res);
        assert.strictEqual(res.statusCode, 401);

        const cfRes = await cfPayoutOnRequest({
          request: new Request('https://smmtaj-ramanagara.foodbliz.in/api/cashfree-payout', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', authorization: `Bearer ${cfRiderToken}` },
            body: JSON.stringify({ riderPin: '2233', amount: 600, upiVpa: 'rider@ybl' })
          }),
          env: cfAuthEnv
        });
        assert.strictEqual(cfRes.status, 401);

        const cfAdminRes = await cfPayoutOnRequest({
          request: new Request('https://smmtaj-ramanagara.foodbliz.in/api/cashfree-payout', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', authorization: `Bearer ${cfAdminToken}` },
            body: JSON.stringify({ riderPin: '2233', amount: 600, upiVpa: 'rider@ybl' })
          }),
          env: cfAuthEnv
        });
        assert.strictEqual(cfAdminRes.status, 403);
      }

      for (const badBody of [
        { riderPin: '   ', amount: 600 },
        { riderPin: '2233', amount: 'abc' },
        { riderPin: '2233', amount: -50 },
        { riderPin: '2233', amount: 0 },
        { riderPin: '2233', amount: 150000 }
      ]) {
        const { req, res } = createMockReqRes({
          headers: { authorization: `Bearer ${ownerToken}` },
          body: badBody
        });
        await cashfreePayoutHandler(req, res);
        assert.strictEqual(res.statusCode, 400);

        const cfRes = await cfPayoutOnRequest({
          request: new Request('https://smmtaj-ramanagara.foodbliz.in/api/cashfree-payout', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', authorization: `Bearer ${cfOwnerToken}` },
            body: JSON.stringify(badBody)
          }),
          env: cfAuthEnv
        });
        assert.strictEqual(cfRes.status, 400);
      }

      const makeMockSb = ({ riderRow, minThreshold = 500, updates = [] }) => ({
        from(table) {
          return {
            select() { return this; },
            eq() { return this; },
            in() {
              return Promise.resolve({
                data: [{ id: 'restaurant_config', settings: { payoutConfig: { minCashfreeUpiPayout: minThreshold } } }],
                error: null
              });
            },
            maybeSingle() {
              return Promise.resolve({ data: riderRow, error: null });
            },
            update(patch) {
              updates.push({ table, patch });
              return {
                eq() { return Promise.resolve({ data: [{ ...riderRow, ...patch }], error: null }); }
              };
            }
          };
        }
      });

      const belowMinSb = makeMockSb({
        riderRow: { pin: '2233', name: 'Ramesh', upi_vpa: 'ramesh@ybl', payout_paid_at: null, payout_amount_paid: 0 },
        minThreshold: 500
      });
      {
        const { req, res } = createMockReqRes({
          headers: { authorization: `Bearer ${ownerToken}` },
          body: { riderPin: '2233', amount: 450, transferId: 'payout_2233_mincheck' }
        });
        req.sb = belowMinSb;
        await cashfreePayoutHandler(req, res);
        assert.strictEqual(res.statusCode, 400);
        assert.strictEqual(res.data.error, 'Below Minimum Payout');

        const cfRes = await cfPayoutOnRequest({
          request: new Request('https://smmtaj-ramanagara.foodbliz.in/api/cashfree-payout', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', authorization: `Bearer ${cfOwnerToken}` },
            body: JSON.stringify({ riderPin: '2233', amount: 450, transferId: 'payout_2233_mincheck' })
          }),
          env: cfAuthEnv,
          sb: belowMinSb
        });
        assert.strictEqual(cfRes.status, 400);
        const cfData = await cfRes.json();
        assert.strictEqual(cfData.error, 'Below Minimum Payout');
      }

      const alreadyUpdatedSb = makeMockSb({
        riderRow: { pin: '2233', name: 'Ramesh', upi_vpa: 'ramesh@ybl', payout_paid_at: 1750000005000, payout_amount_paid: 600 },
        minThreshold: 500
      });
      {
        const { req, res } = createMockReqRes({
          headers: { authorization: `Bearer ${ownerToken}` },
          body: { riderPin: '2233', amount: 600, transferId: 'payout_2233_tab2', expectedLastPaidAt: 0 }
        });
        req.sb = alreadyUpdatedSb;
        await cashfreePayoutHandler(req, res);
        assert.strictEqual(res.statusCode, 409);
        assert.strictEqual(res.data.error, 'Duplicate Payout Prevented');
      }

      process.env.CASHFREE_PAYOUT_APP_ID = 'payout_client_live';
      process.env.CASHFREE_PAYOUT_SECRET_KEY = 'payout_secret_live';
      process.env.CASHFREE_ENV = 'PROD';

      let releaseSlowFetch;
      let transferCalls = 0;
      const slowFetch = (url, init) => {
        if (url.endsWith('/beneficiary')) {
          return Promise.resolve({ ok: true, status: 201, json: async () => ({}) });
        }
        transferCalls += 1;
        return new Promise((resolve) => {
          releaseSlowFetch = () => resolve({
            ok: true,
            status: 200,
            json: async () => ({ transfer_id: JSON.parse(init.body).transfer_id, status: 'SUCCESS', transfer_utr: 'UTR_LOCK_1' })
          });
        });
      };

      const cleanSb = makeMockSb({
        riderRow: { pin: '7788', name: 'Zabi', upi_vpa: 'zabi@ybl', payout_paid_at: null, payout_amount_paid: 0 },
        minThreshold: 500
      });
      const { req: req1, res: res1 } = createMockReqRes({
        headers: { authorization: `Bearer ${ownerToken}` },
        body: { riderPin: '7788', amount: 650, transferId: 'payout_7788_20261208_batch1' }
      });
      req1.sb = cleanSb;
      req1._fetchFn = slowFetch;
      const p1 = cashfreePayoutHandler(req1, res1);

      await new Promise(r => setTimeout(r, 15));
      const { req: req2, res: res2 } = createMockReqRes({
        headers: { authorization: `Bearer ${ownerToken}` },
        body: { riderPin: '7788', amount: 650, transferId: 'payout_7788_20261208_batch2' }
      });
      req2.sb = cleanSb;
      req2._fetchFn = slowFetch;
      await cashfreePayoutHandler(req2, res2);
      assert.strictEqual(res2.statusCode, 409);

      releaseSlowFetch();
      await p1;
      assert.strictEqual(res1.statusCode, 200);
      assert.strictEqual(transferCalls, 1);

      const { req: reqRetry, res: resRetry } = createMockReqRes({
        headers: { authorization: `Bearer ${ownerToken}` },
        body: { riderPin: '7788', amount: 650, transferId: 'payout_7788_20261208_batch1' }
      });
      reqRetry.sb = cleanSb;
      reqRetry._fetchFn = slowFetch;
      await cashfreePayoutHandler(reqRetry, resRetry);
      assert.strictEqual(resRetry.statusCode, 200);
      assert.strictEqual(resRetry.data.idempotent, true);
      assert.strictEqual(transferCalls, 1);
    } finally {
      if (prevSessionSecret === undefined) delete process.env.SESSION_SECRET;
      else process.env.SESSION_SECRET = prevSessionSecret;
    }
  });

  test('Audit 2: TRANSFER_FAILED and TRANSFER_REVERSED webhooks cleanly revert payout_paid_at so owner can retry', async () => {
    for (const status of ['FAILED', 'REVERSED']) {
      const updates = [];
      const mockSb = {
        from(table) {
          return {
            update(patch) {
              updates.push({ table, patch });
              return {
                eq(col, val) {
                  updates[updates.length - 1].where = { col, val };
                  return Promise.resolve({ data: [], error: null });
                }
              };
            }
          };
        }
      };

      const r1 = await recordVerifiedCashfreePayoutWebhook({
        transferId: 'payout_2233_20261208_a1b2c3d4',
        transferStatus: status,
        amount: 550,
        sb: mockSb
      });
      const r2 = await recordCfFuncPayoutWebhook({
        transferId: 'payout_2233_20261208_a1b2c3d4',
        transferStatus: status,
        amount: 550,
        sb: mockSb
      });

      assert.strictEqual(r1.updated, true);
      assert.strictEqual(r2.updated, true);
      assert.strictEqual(updates.length, 2);
      assert.deepStrictEqual(updates[0].patch, { payout_paid_at: null, payout_amount_paid: 0 });
      assert.deepStrictEqual(updates[0].where, { col: 'pin', val: '2233' });
      assert.deepStrictEqual(updates[1].patch, { payout_paid_at: null, payout_amount_paid: 0 });
    }

    const secret = 'webhook_pg_secret_123';
    process.env.CASHFREE_APP_ID = 'pg_app';
    process.env.CASHFREE_SECRET_KEY = secret;
    process.env.CASHFREE_WEBHOOK_SECRET = secret;
    const ts = String(Date.now());
    const transferBody = JSON.stringify({
      type: 'TRANSFER_REVERSED',
      data: { transfer_id: 'payout_2233_20261208_a1b2c3d4', status: 'REVERSED', transfer_amount: 550 }
    });
    const sig = crypto.createHmac('sha256', secret).update(`${ts}${transferBody}`).digest('base64');
    const { req, res } = createMockReqRes({
      headers: { 'x-webhook-signature': sig, 'x-webhook-timestamp': ts },
      body: transferBody
    });
    req.rawBody = transferBody;
    await cashfreeWebhookHandler(req, res);
    assert.strictEqual(res.statusCode, 200);
    assert.strictEqual(res.data.status, 'REVERSED');

    const cfWebhookRes = await cfWebhookOnRequest({
      request: new Request('https://smmtaj-ramanagara.foodbliz.in/api/cashfree-webhook', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-webhook-signature': sig, 'x-webhook-timestamp': ts },
        body: transferBody
      }),
      env: { CASHFREE_APP_ID: 'pg_app', CASHFREE_SECRET_KEY: secret, CASHFREE_WEBHOOK_SECRET: secret }
    });
    assert.strictEqual(cfWebhookRes.status, 200);
  });

  test('Audit 5: Cashfree Payouts V2 stays inactive when only PG keys exist, and Dual-API record_rider_payout enforces 409 & persists payoutMethod', async () => {
    const pgOnlyProdEnv = {
      CASHFREE_APP_ID: 'pg_app_only',
      CASHFREE_SECRET_KEY: 'pg_secret_only',
      CASHFREE_ENV: 'PROD'
    };
    const nodeCfg = getCashfreeConfig(pgOnlyProdEnv);
    const cfCfg = getCfFuncConfig(pgOnlyProdEnv);
    assert.strictEqual(nodeCfg.isConfigured, true);
    assert.strictEqual(cfCfg.isConfigured, true);
    assert.strictEqual(nodeCfg.isPayoutConfigured, false);
    assert.strictEqual(cfCfg.isPayoutConfigured, false);

    const resBlocked = await initiateRiderPayout({
      transferId: 'payout_2233_blocked',
      amount: 200,
      riderPin: '2233',
      upiVpa: 'zabi@ybl',
      env: pgOnlyProdEnv
    });
    assert.strictEqual(resBlocked.success, false);
    assert.strictEqual(resBlocked.unconfigured, true);
    assert.ok(resBlocked.error.includes('not configured'));

    const disabledCfg = getCfFuncConfig({
      ...pgOnlyProdEnv,
      CASHFREE_PAYOUT_APP_ID: 'payout_id',
      CASHFREE_PAYOUT_SECRET_KEY: 'payout_sec',
      CASHFREE_PAYOUT_ENABLED: 'false'
    });
    assert.strictEqual(disabledCfg.isPayoutConfigured, false);

    const prevSessionSecret = process.env.SESSION_SECRET;
    const testSecret = 'test_payout_audit5_session_secret_32!';
    process.env.SESSION_SECRET = testSecret;
    try {
      const ownerToken = createAdminToken(3600000, 'owner');
      const cfOwnerToken = createCfAdminToken(3600000, 'owner', { SESSION_SECRET: testSecret });

      const { req, res } = createMockReqRes({
        headers: { authorization: `Bearer ${ownerToken}` },
        body: { action: 'record_rider_payout', riderPin: '2233', paidAt: Date.now(), amount: 140, payoutMethod: 'upi_direct' }
      });
      await adminStoreHandler(req, res);
      assert.strictEqual(res.statusCode, 200);
      assert.strictEqual(res.data.payoutMethod, 'upi_direct');

      const cfRes = await cfAdminStoreOnRequest({
        request: new Request('https://smmtaj-ramanagara.foodbliz.in/api/admin-store', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', authorization: `Bearer ${cfOwnerToken}` },
          body: JSON.stringify({ action: 'record_rider_payout', riderPin: '2233', paidAt: Date.now(), amount: 140, payoutMethod: 'upi_direct' })
        }),
        env: { SESSION_SECRET: testSecret }
      });
      assert.strictEqual(cfRes.status, 200);
      const cfData = await cfRes.json();
      assert.strictEqual(cfData.payoutMethod, 'upi_direct');

      const prevUrl = process.env.SUPABASE_URL;
      const prevServiceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
      const prevFetch = globalThis.fetch;
      process.env.SUPABASE_URL = 'https://mock-project.supabase.co';
      process.env.SUPABASE_SERVICE_ROLE_KEY = 'mock_service_role_key';
      globalThis.fetch = async (url) => {
        const u = String(url || '');
        if (u.includes('/rest/v1/riders')) {
          return new Response(JSON.stringify({ pin: '2233', payout_paid_at: 1795000009000 }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' }
          });
        }
        return new Response('[]', { status: 200, headers: { 'Content-Type': 'application/json' } });
      };
      try {
        const { req: staleReq, res: staleRes } = createMockReqRes({
          headers: { authorization: `Bearer ${ownerToken}` },
          body: { action: 'record_rider_payout', riderPin: '2233', paidAt: Date.now(), amount: 140, payoutMethod: 'upi_direct', expectedLastPaidAt: 0 }
        });
        await adminStoreHandler(staleReq, staleRes);
        assert.strictEqual(staleRes.statusCode, 409);

        const cfStaleRes = await cfAdminStoreOnRequest({
          request: new Request('https://smmtaj-ramanagara.foodbliz.in/api/admin-store', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', authorization: `Bearer ${cfOwnerToken}` },
            body: JSON.stringify({ action: 'record_rider_payout', riderPin: '2233', paidAt: Date.now(), amount: 140, payoutMethod: 'upi_direct', expectedLastPaidAt: 0 })
          }),
          env: {
            SESSION_SECRET: testSecret,
            SUPABASE_URL: 'https://mock-project.supabase.co',
            SUPABASE_SERVICE_ROLE_KEY: 'mock_service_role_key'
          }
        });
        assert.strictEqual(cfStaleRes.status, 409);
      } finally {
        globalThis.fetch = prevFetch;
        if (prevUrl === undefined) delete process.env.SUPABASE_URL;
        else process.env.SUPABASE_URL = prevUrl;
        if (prevServiceKey === undefined) delete process.env.SUPABASE_SERVICE_ROLE_KEY;
        else process.env.SUPABASE_SERVICE_ROLE_KEY = prevServiceKey;
      }
    } finally {
      if (prevSessionSecret === undefined) delete process.env.SESSION_SECRET;
      else process.env.SESSION_SECRET = prevSessionSecret;
    }
  });
});
