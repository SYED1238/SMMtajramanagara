import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  handleAccountDeletionRequest,
  resetDeleteAccountRateLimit,
  createDeletionVerifyToken,
  verifyDeletionVerifyToken,
  scrubOrderAddressDetails
} from '../api/_accountDeletion.js';
import { resetDeleteAccountRateLimit as resetCfDeleteAccountRateLimit } from '../functions/api/_accountDeletion.js';
import nodeHandler from '../api/delete-account.js';
import { onRequest as cfOnRequest } from '../functions/api/delete-account.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, '..');

function createMockRes() {
  const res = {
    statusCode: 200,
    headers: {},
    body: undefined,
    ended: false,
    setHeader(name, value) {
      this.headers[String(name).toLowerCase()] = value;
      return this;
    },
    getHeader(name) {
      return this.headers[String(name).toLowerCase()];
    },
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(payload) {
      this.body = payload;
      this.ended = true;
      return this;
    },
    end(payload) {
      if (payload !== undefined) this.body = payload;
      this.ended = true;
      return this;
    }
  };
  return res;
}

/**
 * Stateful in-memory Supabase PostgREST + Auth Admin simulator wired through globalThis.fetch.
 * Uses valid UUID v4 IDs because @supabase/auth-js validates UUIDs in auth.admin.deleteUser().
 */
function installMockSupabaseFetch(initialState = {}) {
  const origFetch = globalThis.fetch;
  const state = {
    authUsers: initialState.authUsers ? structuredClone(initialState.authUsers) : [],
    userAddresses: initialState.userAddresses ? structuredClone(initialState.userAddresses) : [],
    orders: initialState.orders ? structuredClone(initialState.orders) : [],
    codBlockedCustomers: initialState.codBlockedCustomers ? structuredClone(initialState.codBlockedCustomers) : [],
    accountDeletionRequests: initialState.accountDeletionRequests ? structuredClone(initialState.accountDeletionRequests) : [],
    missingDeletionRequestsTable: Boolean(initialState.missingDeletionRequestsTable),
    tokenToUserId: initialState.tokenToUserId ? { ...initialState.tokenToUserId } : {},
    authDeleteCalls: [],
    authSignOutCalls: [],
    ordersUpdateCalls: []
  };

  function parseFilters(urlObj) {
    const filters = [];
    for (const [key, val] of urlObj.searchParams.entries()) {
      if (key === 'select' || key === 'limit' || key === 'order') continue;
      const dotIdx = val.indexOf('.');
      if (dotIdx === -1) continue;
      const op = val.slice(0, dotIdx);
      const rawVal = val.slice(dotIdx + 1);
      filters.push({ col: key, op, val: rawVal });
    }
    return filters;
  }

  function matchesFilters(row, filters) {
    return filters.every(({ col, op, val }) => {
      const actual = row[col];
      if (op === 'eq') {
        return String(actual ?? '') === String(val);
      }
      if (op === 'ilike') {
        const cleanVal = String(val).replace(/%/g, '').toLowerCase();
        return String(actual ?? '').toLowerCase() === cleanVal;
      }
      if (op === 'in') {
        const inner = val.replace(/^\(/, '').replace(/\)$/, '').split(',').map((s) => s.trim().replace(/^"|"$/g, ''));
        return inner.includes(String(actual ?? ''));
      }
      return true;
    });
  }

  function jsonHttpResponse(payload, status = 200) {
    return new Response(JSON.stringify(payload), {
      status,
      headers: { 'Content-Type': 'application/json' }
    });
  }

  globalThis.fetch = async (input, init = {}) => {
    const rawUrl = typeof input === 'string' ? input : input.url;
    const urlObj = new URL(rawUrl);
    const pathname = urlObj.pathname;
    const method = String(init.method || (typeof input === 'object' && input.method) || 'GET').toUpperCase();
    const headersObj = new Headers(init.headers || (typeof input === 'object' ? input.headers : undefined));
    const bodyText = init.body ? (typeof init.body === 'string' ? init.body : '') : '';
    const parsedBody = bodyText ? (() => { try { return JSON.parse(bodyText); } catch { return {}; } })() : {};

    // 1. Auth: GET /auth/v1/user (sb.auth.getUser(jwt))
    if (pathname === '/auth/v1/user' && method === 'GET') {
      const authHeader = headersObj.get('authorization') || '';
      const token = authHeader.replace(/^Bearer\s+/i, '').trim();
      const matchedId = state.tokenToUserId[token];
      const user = matchedId ? state.authUsers.find((u) => u.id === matchedId) : null;
      if (!user) {
        return jsonHttpResponse({ message: 'invalid JWT', error: 'invalid_token' }, 401);
      }
      return jsonHttpResponse(user, 200);
    }

    // 2. Auth Admin: GET /auth/v1/admin/users
    if (pathname === '/auth/v1/admin/users' && method === 'GET') {
      const page = Number(urlObj.searchParams.get('page') || 1);
      const perPage = Number(urlObj.searchParams.get('per_page') || 200);
      const start = (page - 1) * perPage;
      const slice = state.authUsers.slice(start, start + perPage);
      return jsonHttpResponse({
        users: slice,
        aud: 'authenticated',
        total: state.authUsers.length,
        lastPage: Math.max(1, Math.ceil(state.authUsers.length / perPage))
      }, 200);
    }

    // 3. Auth Admin: GET / DELETE /auth/v1/admin/users/:id
    if (pathname.startsWith('/auth/v1/admin/users/') && method === 'GET') {
      const uid = decodeURIComponent(pathname.slice('/auth/v1/admin/users/'.length));
      const user = state.authUsers.find((u) => u.id === uid);
      if (!user) {
        return jsonHttpResponse({ message: 'User not found' }, 404);
      }
      return jsonHttpResponse({ user }, 200);
    }

    if (pathname.startsWith('/auth/v1/admin/users/') && method === 'DELETE') {
      const uid = decodeURIComponent(pathname.slice('/auth/v1/admin/users/'.length));
      state.authDeleteCalls.push({ uid, body: parsedBody });
      const idx = state.authUsers.findIndex((u) => u.id === uid);
      if (idx === -1) {
        return jsonHttpResponse({ message: 'User not found' }, 404);
      }
      state.authUsers.splice(idx, 1);
      return jsonHttpResponse({}, 200);
    }

    // 4. Auth Admin SignOut
    if (pathname === '/auth/v1/logout' && method === 'POST') {
      state.authSignOutCalls.push({ scope: urlObj.searchParams.get('scope') || 'global' });
      return new Response(null, { status: 204 });
    }

    // 5. PostgREST: /rest/v1/<table>
    if (pathname.startsWith('/rest/v1/')) {
      const table = pathname.slice('/rest/v1/'.length);
      const acceptHeader = headersObj.get('accept') || '';
      const isSingleObject = acceptHeader.includes('application/vnd.pgrst.object+json');
      const filters = parseFilters(urlObj);

      if (table === 'account_deletion_requests' && state.missingDeletionRequestsTable) {
        return jsonHttpResponse({
          code: 'PGRST205',
          details: null,
          hint: null,
          message: "Could not find the table 'public.account_deletion_requests' in the schema cache"
        }, 404);
      }

      const tableMap = {
        user_addresses: 'userAddresses',
        orders: 'orders',
        cod_blocked_customers: 'codBlockedCustomers',
        account_deletion_requests: 'accountDeletionRequests'
      };
      const storeKey = tableMap[table];
      if (!storeKey) {
        return jsonHttpResponse({ message: `Unknown mock table ${table}` }, 404);
      }

      const rows = state[storeKey];

      if (method === 'GET') {
        const matched = rows.filter((r) => matchesFilters(r, filters));
        if (isSingleObject) {
          if (matched.length === 0) {
            return new Response(null, { status: 200, headers: { 'Content-Type': 'application/vnd.pgrst.object+json' } });
          }
          return jsonHttpResponse(matched[0], 200);
        }
        return jsonHttpResponse(matched, 200);
      }

      if (method === 'POST') {
        const toInsert = Array.isArray(parsedBody) ? parsedBody : [parsedBody];
        const inserted = toInsert.map((item) => {
          const clone = structuredClone(item);
          rows.push(clone);
          return clone;
        });
        return jsonHttpResponse(isSingleObject ? inserted[0] : inserted, 201);
      }

      if (method === 'PATCH') {
        const matched = rows.filter((r) => matchesFilters(r, filters));
        const updated = [];
        for (const r of matched) {
          Object.assign(r, structuredClone(parsedBody));
          if (table === 'orders') {
            state.ordersUpdateCalls.push({ id: r.id, patch: structuredClone(parsedBody) });
          }
          updated.push(structuredClone(r));
        }
        return jsonHttpResponse(isSingleObject ? (updated[0] || null) : updated, 200);
      }

      if (method === 'DELETE') {
        const kept = [];
        const removed = [];
        for (const r of rows) {
          if (matchesFilters(r, filters)) removed.push(structuredClone(r));
          else kept.push(r);
        }
        state[storeKey] = kept;
        return jsonHttpResponse(removed, 200);
      }
    }

    throw new Error(`Unexpected fetch URL in mock: ${method} ${rawUrl}`);
  };

  return {
    state,
    restore() {
      globalThis.fetch = origFetch;
    }
  };
}

describe('Google Play Customer Account Deletion Suite', () => {
  const savedEnv = { ...process.env };

  beforeEach(() => {
    resetDeleteAccountRateLimit();
    resetCfDeleteAccountRateLimit();
    globalThis.__TEST_ACCOUNT_DELETION_EMAIL_SENDER__ = null;
    process.env.SUPABASE_URL = 'https://mockproject.supabase.co';
    process.env.VITE_SUPABASE_URL = 'https://mockproject.supabase.co';
    process.env.SUPABASE_SERVICE_ROLE_KEY = 'mock-service-role-key';
    process.env.SESSION_SECRET = 'unit-test-hmac-secret-for-smm-taj-deletion-32chars';
  });

  afterEach(() => {
    resetDeleteAccountRateLimit();
    resetCfDeleteAccountRateLimit();
    globalThis.__TEST_ACCOUNT_DELETION_EMAIL_SENDER__ = null;
    for (const k of Object.keys(process.env)) {
      if (!(k in savedEnv)) delete process.env[k];
      else process.env[k] = savedEnv[k];
    }
  });

  it('maintains byte-for-byte parity between api/_accountDeletion.js and functions/api/_accountDeletion.js and registers all routes', () => {
    const apiShared = fs.readFileSync(path.join(ROOT, 'api', '_accountDeletion.js'), 'utf8');
    const cfShared = fs.readFileSync(path.join(ROOT, 'functions', 'api', '_accountDeletion.js'), 'utf8');
    assert.equal(apiShared, cfShared, 'Dual-API shared deletion engine must stay byte-for-byte identical');

    assert.equal(fs.existsSync(path.join(ROOT, 'api', 'delete-account.js')), true);
    assert.equal(fs.existsSync(path.join(ROOT, 'functions', 'api', 'delete-account.js')), true);

    const viteCfg = fs.readFileSync(path.join(ROOT, 'vite.config.js'), 'utf8');
    assert.match(viteCfg, /'\/api\/delete-account':\s*'delete-account\.js'/);
    assert.match(viteCfg, /'\/delete-account':\s*'\/delete-account\.html'/);
    assert.match(viteCfg, /deleteAccount:\s*path\.resolve\(rootDir,\s*'delete-account\.html'\)/);

    const workerSrc = fs.readFileSync(path.join(ROOT, 'worker.js'), 'utf8');
    assert.match(workerSrc, /functions\/api\/delete-account\.js/);
    assert.match(workerSrc, /'\/api\/delete-account':\s*deleteAccount/);
    assert.match(workerSrc, /'\/delete-account':\s*'\/delete-account\.html'/);

    const mwSrc = fs.readFileSync(path.join(ROOT, 'functions', '_middleware.js'), 'utf8');
    assert.match(mwSrc, /'\/api\/delete-account'/);

    const headersSrc = fs.readFileSync(path.join(ROOT, 'public', '_headers'), 'utf8');
    assert.match(headersSrc, /\/delete-account\s+Cache-Control:\s*no-cache, no-store, must-revalidate/s);
    assert.match(headersSrc, /\/delete-account\.html\s+Cache-Control:\s*no-cache, no-store, must-revalidate/s);

    const swSrc = fs.readFileSync(path.join(ROOT, 'public', 'sw.js'), 'utf8');
    assert.match(swSrc, /startsWith\('\/delete-account'\)/);
    assert.match(swSrc, /searchParams\.has\('verify_token'\)/);
  });

  it('SQL migration and setup include strict service_role-only RLS on account_deletion_requests plus rollback', () => {
    const mig = fs.readFileSync(path.join(ROOT, 'supabase_migration_25_account_deletion_requests.sql'), 'utf8');
    const rb = fs.readFileSync(path.join(ROOT, 'supabase_rollback_25_account_deletion_requests.sql'), 'utf8');
    const setup = fs.readFileSync(path.join(ROOT, 'supabase_setup_smm.sql'), 'utf8');

    for (const sql of [mig, setup]) {
      assert.match(sql, /CREATE TABLE IF NOT EXISTS public\.account_deletion_requests/i);
      assert.match(sql, /ALTER TABLE public\.account_deletion_requests ENABLE ROW LEVEL SECURITY/i);
      assert.match(sql, /REVOKE ALL ON TABLE public\.account_deletion_requests FROM anon, authenticated, public/i);
      assert.match(sql, /GRANT ALL ON TABLE public\.account_deletion_requests TO service_role/i);
      assert.match(sql, /TO service_role\s+USING \(true\)\s+WITH CHECK \(true\)/i);
    }

    assert.match(rb, /DROP TABLE IF EXISTS public\.account_deletion_requests/i);
  });

  it('scrubOrderAddressDetails removes all customer PII keys while keeping cornerAccounting and financial keys intact', () => {
    const raw = {
      houseNo: '42 MG Road',
      floor: '2nd',
      landmark: 'Near Bus Stand',
      fullAddress: '42 MG Road, Ramanagara',
      recipientName: 'Aarav',
      phone: '9876543210',
      customerEmail: 'aarav@example.com',
      lat: 12.721,
      lng: 77.281,
      deliveryFee: 35,
      packagingFee: 10,
      cashfreeOrderId: 'cf_order_999',
      cornerAccounting: { cornerId: 'corner-1', netPayout: 410 }
    };

    const scrubbed = scrubOrderAddressDetails(raw);
    assert.equal(scrubbed.accountDeleted, true);
    assert.ok(typeof scrubbed.anonymizedAt === 'string' && scrubbed.anonymizedAt.length > 0);
    assert.equal(scrubbed.houseNo, undefined);
    assert.equal(scrubbed.landmark, undefined);
    assert.equal(scrubbed.recipientName, undefined);
    assert.equal(scrubbed.phone, undefined);
    assert.equal(scrubbed.customerEmail, undefined);
    assert.equal(scrubbed.lat, undefined);
    assert.equal(scrubbed.lng, undefined);
    assert.equal(scrubbed.deliveryFee, 35);
    assert.equal(scrubbed.packagingFee, 10);
    assert.equal(scrubbed.cashfreeOrderId, 'cf_order_999');
    assert.deepEqual(scrubbed.cornerAccounting, { cornerId: 'corner-1', netPayout: 410 });
  });

  it('enforces method, auth, credential, and confirm guards on Node and Cloudflare authenticated deletion endpoints', async () => {
    const mock = installMockSupabaseFetch({
      authUsers: [{
        id: '11111111-1111-4111-8111-111111111111',
        email: 'customer@example.com',
        phone: '919876543210',
        phone_confirmed_at: '2026-01-01T00:00:00Z'
      }],
      tokenToUserId: {
        'valid-jwt-token': '11111111-1111-4111-8111-111111111111'
      }
    });

    try {
      // GET -> 405
      const resGet = createMockRes();
      await nodeHandler({ method: 'GET', headers: {} }, resGet);
      assert.equal(resGet.statusCode, 405);
      assert.match(resGet.getHeader('allow'), /POST/);

      // Missing Authorization -> 401
      const resNoAuth = createMockRes();
      await nodeHandler({ method: 'POST', headers: {}, body: { confirm: true } }, resNoAuth);
      assert.equal(resNoAuth.statusCode, 401);

      // Invalid JWT -> 401
      const resBadJwt = createMockRes();
      await nodeHandler({
        method: 'POST',
        headers: { authorization: 'Bearer invalid-token' },
        body: { confirm: true }
      }, resBadJwt);
      assert.equal(resBadJwt.statusCode, 401);

      // Valid JWT without confirm: true -> 400
      const resNoConfirm = createMockRes();
      await nodeHandler({
        method: 'POST',
        headers: { authorization: 'Bearer valid-jwt-token' },
        body: { confirm: false }
      }, resNoConfirm);
      assert.equal(resNoConfirm.statusCode, 400);
      assert.equal(mock.state.authUsers.length, 1);

      // Missing service role key -> 503
      const prevKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
      process.env.SUPABASE_SERVICE_ROLE_KEY = '';
      const cfResp503 = await cfOnRequest({
        request: new Request('https://smmtaj-ramanagara.foodbliz.in/api/delete-account', {
          method: 'POST',
          headers: { Authorization: 'Bearer valid-jwt-token', 'Content-Type': 'application/json' },
          body: JSON.stringify({ confirm: true })
        }),
        env: {}
      });
      assert.equal(cfResp503.status, 503);
      process.env.SUPABASE_SERVICE_ROLE_KEY = prevKey;
    } finally {
      mock.restore();
    }
  });

  it('completes authenticated deletion on Node handler: purges PII & auth user while preserving financial orders and unrelated users', async () => {
    const userA = '11111111-1111-4111-8111-111111111111';
    const userB = '22222222-2222-4222-8222-222222222222';

    const mock = installMockSupabaseFetch({
      authUsers: [
        { id: userA, email: 'aarav@example.com', phone: '919900112233', phone_confirmed_at: '2026-01-01T00:00:00Z' },
        { id: userB, email: 'other@example.com', phone: '918800112233', phone_confirmed_at: '2026-01-01T00:00:00Z' }
      ],
      tokenToUserId: { 'token-user-a': userA },
      userAddresses: [
        { id: 'addr-a1', user_id: userA, user_email: 'aarav@example.com', address_line: '10 Main Rd' },
        { id: 'addr-a2', user_id: userA, user_email: 'aarav@example.com', address_line: '20 Cross' },
        { id: 'addr-b1', user_id: userB, user_email: 'other@example.com', address_line: 'Other Street' }
      ],
      orders: [
        {
          id: 'ORD-A1',
          user_id: userA,
          customer_name: 'Aarav Rao',
          customer_email: 'aarav@example.com',
          customer_phone: '9900112233',
          delivery_address: '10 Main Rd, Ramanagara',
          lat: 12.72,
          lng: 77.28,
          tracking_token: 'tok-secret-1',
          total: 540,
          payment_method: 'Online',
          cf_payment_id: 'cf_pay_123',
          items: [{ name: 'Chicken Dum Biryani', qty: 2, price: 270 }],
          address_details: {
            houseNo: '#10',
            landmark: 'Clock Tower',
            phone: '9900112233',
            cornerAccounting: { cornerId: 'c1', netAmount: 486 }
          }
        },
        {
          id: 'ORD-B1',
          user_id: userB,
          customer_name: 'Other User',
          customer_email: 'other@example.com',
          customer_phone: '8800112233',
          delivery_address: 'Other Street',
          lat: 12.73,
          lng: 77.29,
          tracking_token: 'tok-secret-b',
          total: 310,
          payment_method: 'COD',
          items: [{ name: 'Paneer Tikka', qty: 1, price: 310 }],
          address_details: { houseNo: '#5' }
        }
      ],
      codBlockedCustomers: [
        { block_key: `uid:${userA}`, user_id: userA, customer_name: 'Aarav Rao', active: true },
        { block_key: 'phone:9900112233', user_id: userA, customer_name: 'Aarav Rao', active: true }
      ],
      accountDeletionRequests: [
        {
          id: 'req-pre-1',
          reference_id: 'DEL-PRE1',
          request_type: 'email_verification',
          status: 'pending_verification',
          user_id: userA,
          email: 'aarav@example.com',
          email_hash: '6891ef02f81131aa9be2fd8f718566253ff2020fc5d4e21a6021e9ca217c4200',
          phone: '9900112233',
          reason: 'privacy_concern',
          verification_token_hash: 'hash-old',
          ip_hash: 'iphash-old'
        }
      ]
    });

    try {
      const res = createMockRes();
      await nodeHandler({
        method: 'POST',
        headers: { authorization: 'Bearer token-user-a' },
        body: { action: 'delete_authenticated', confirm: true, reason: 'privacy_concern' }
      }, res);

      assert.equal(res.statusCode, 200);
      assert.equal(res.body.success, true);
      assert.equal(res.body.deleted, true);
      assert.equal(res.body.anonymizedOrdersCount, 1);
      assert.equal(res.body.deletedAddressesCount, 2);

      // Auth user A deleted; user B untouched
      assert.equal(mock.state.authUsers.length, 1);
      assert.equal(mock.state.authUsers[0].id, userB);
      assert.equal(mock.state.authDeleteCalls.length, 1);
      assert.equal(mock.state.authDeleteCalls[0].uid, userA);

      // Addresses for user A deleted; user B untouched
      assert.equal(mock.state.userAddresses.length, 1);
      assert.equal(mock.state.userAddresses[0].user_id, userB);

      // Orders preserved financially, PII stripped from ORD-A1, ORD-B1 untouched
      assert.equal(mock.state.orders.length, 2);
      const ordA = mock.state.orders.find((o) => o.id === 'ORD-A1');
      assert.equal(ordA.user_id, null);
      assert.equal(ordA.customer_name, 'Deleted Customer');
      assert.equal(ordA.customer_email, null);
      assert.equal(ordA.customer_phone, null);
      assert.equal(ordA.delivery_address, 'Removed (Account Deleted)');
      assert.equal(ordA.lat, null);
      assert.equal(ordA.lng, null);
      assert.equal(ordA.tracking_token, null);
      assert.equal(ordA.total, 540);
      assert.equal(ordA.cf_payment_id, 'cf_pay_123');
      assert.equal(ordA.address_details.houseNo, undefined);
      assert.deepEqual(ordA.address_details.cornerAccounting, { cornerId: 'c1', netAmount: 486 });

      const ordB = mock.state.orders.find((o) => o.id === 'ORD-B1');
      assert.equal(ordB.customer_name, 'Other User');
      assert.equal(ordB.customer_email, 'other@example.com');
      assert.equal(ordB.user_id, userB);

      // COD blocks: UID block removed, phone block anonymized
      assert.equal(mock.state.codBlockedCustomers.length, 1);
      assert.equal(mock.state.codBlockedCustomers[0].block_key, 'phone:9900112233');
      assert.equal(mock.state.codBlockedCustomers[0].user_id, null);
      assert.equal(mock.state.codBlockedCustomers[0].customer_name, 'Deleted Customer');
    } finally {
      mock.restore();
    }
  });

  it('rate-limits public web requests per IP (429 Retry-After) and runs full email verification link completion via Cloudflare handler', async () => {
    const userWebId = '33333333-3333-4333-8333-333333333333';
    const mock = installMockSupabaseFetch({
      authUsers: [{ id: userWebId, email: 'webdel@example.com' }],
      userAddresses: [{ id: 'addr-w1', user_id: userWebId, user_email: 'webdel@example.com' }],
      orders: [
        {
          id: 'ORD-W1',
          user_id: userWebId,
          customer_name: 'Web User',
          customer_email: 'webdel@example.com',
          customer_phone: '9123456789',
          delivery_address: 'Web Street',
          lat: 12.71,
          lng: 77.27,
          tracking_token: 'tok-w',
          total: 250,
          payment_method: 'UPI',
          address_details: { houseNo: '88' }
        }
      ]
    });

    const sentEmails = [];
    globalThis.__TEST_ACCOUNT_DELETION_EMAIL_SENDER__ = async (msg) => {
      sentEmails.push(msg);
    };

    try {
      // Validation checks
      const rNoConfirm = await handleAccountDeletionRequest({
        method: 'POST',
        headers: { 'cf-connecting-ip': '203.0.113.10' },
        body: { action: 'request_web_deletion', email: 'webdel@example.com', confirm: false }
      });
      assert.equal(rNoConfirm.status, 400);

      // Phone-only / account ID manual review path (consumes limit count #2 from IP .10)
      const rManual = await handleAccountDeletionRequest({
        method: 'POST',
        headers: { 'cf-connecting-ip': '203.0.113.10' },
        body: { action: 'request_web_deletion', accountId: 'ORD-W1', confirm: true }
      });
      assert.equal(rManual.status, 200);
      assert.equal(rManual.body.status, 'pending_support_review');
      assert.equal(mock.state.authUsers.length, 1, 'Manual phone/ID request must NOT auto-delete account');
      assert.equal(sentEmails.at(-1).to, 'support@smmtajimperia.foodbliz.in');

      // Exhaust remaining requests for IP 203.0.113.10 (3, 4, 5 succeed; 6th returns 429)
      for (let i = 0; i < 3; i += 1) {
        const r = await handleAccountDeletionRequest({
          method: 'POST',
          headers: { 'cf-connecting-ip': '203.0.113.10' },
          body: { action: 'request_web_deletion', email: 'webdel@example.com', confirm: true }
        });
        assert.equal(r.status, 200);
        assert.equal(r.body.status, 'verification_sent');
        // Strictly non-enumerating & never leaks token
        assert.equal(r.body.verifyToken, undefined);
        assert.equal(r.body.verifyUrl, undefined);
      }

      const r429 = await handleAccountDeletionRequest({
        method: 'POST',
        headers: { 'cf-connecting-ip': '203.0.113.10' },
        body: { action: 'request_web_deletion', email: 'webdel@example.com', confirm: true }
      });
      assert.equal(r429.status, 429);
      assert.ok(Number(r429.headers['Retry-After']) > 0);

      // Extract signed verify_token from the verification email
      const emailMsg = sentEmails.find((m) => m.to === 'webdel@example.com');
      assert.ok(emailMsg, 'Verification email must have been dispatched');
      const tokenMatch = emailMsg.text.match(/verify_token=([^\s]+)/);
      assert.ok(tokenMatch && tokenMatch[1], 'Email must include signed ?verify_token=');
      const verifyToken = decodeURIComponent(tokenMatch[1]);

      // Inspect token via Cloudflare onRequest wrapper
      const cfInspectResp = await cfOnRequest({
        request: new Request('https://smmtaj-ramanagara.foodbliz.in/api/delete-account', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ action: 'inspect_verify_token', verifyToken })
        }),
        env: {}
      });
      assert.equal(cfInspectResp.status, 200);
      const inspectData = await cfInspectResp.json();
      assert.equal(inspectData.valid, true);
      assert.match(inspectData.maskedEmail, /^we\*+@example\.com$/);
      assert.equal(mock.state.authUsers.length, 1, 'Inspecting token must NOT delete yet');

      // Tampered token -> 401
      const directVerified = verifyDeletionVerifyToken(verifyToken);
      assert.equal(directVerified.valid, true);
      const directTampered = verifyDeletionVerifyToken(`${verifyToken}tamper`);
      assert.equal(directTampered.valid, false);

      const cfTamperResp = await cfOnRequest({
        request: new Request('https://smmtaj-ramanagara.foodbliz.in/api/delete-account', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ action: 'inspect_verify_token', verifyToken: `${verifyToken}tamper` })
        }),
        env: {}
      });
      assert.equal(cfTamperResp.status, 401);

      // Expired token -> 401
      const expiredToken = createDeletionVerifyToken({
        requestId: 'req-exp',
        email: 'webdel@example.com',
        expiresInMs: -1000
      });
      const rExpired = await handleAccountDeletionRequest({
        method: 'POST',
        body: { action: 'confirm_web_deletion', verifyToken: expiredToken, confirm: true }
      });
      assert.equal(rExpired.status, 401);

      // Confirm web deletion missing confirm -> 400
      const rMissingConfirm = await handleAccountDeletionRequest({
        method: 'POST',
        body: { action: 'confirm_web_deletion', verifyToken, confirm: false }
      });
      assert.equal(rMissingConfirm.status, 400);

      // Confirm web deletion via Cloudflare handler -> 200 & scrubs PII
      const cfConfirmResp = await cfOnRequest({
        request: new Request('https://smmtaj-ramanagara.foodbliz.in/api/delete-account', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ action: 'confirm_web_deletion', verifyToken, confirm: true })
        }),
        env: {}
      });
      assert.equal(cfConfirmResp.status, 200);
      const confirmData = await cfConfirmResp.json();
      assert.equal(confirmData.success, true);
      assert.equal(confirmData.deleted, true);
      assert.equal(mock.state.authUsers.length, 0);
      assert.equal(mock.state.userAddresses.length, 0);
      assert.equal(mock.state.orders[0].customer_name, 'Deleted Customer');
      assert.equal(mock.state.orders[0].total, 250);

      // Check deletion request row had its PII scrubbed
      const completedReq = mock.state.accountDeletionRequests.find((r) => r.status === 'completed');
      assert.ok(completedReq);
      assert.equal(completedReq.email, null);
      assert.equal(completedReq.verification_token_hash, null);
      assert.equal(completedReq.ip_hash, null);

      // Reusing same single-use verifyToken -> 401
      const rReplay = await handleAccountDeletionRequest({
        method: 'POST',
        body: { action: 'confirm_web_deletion', verifyToken, confirm: true }
      });
      assert.equal(rReplay.status, 401);
    } finally {
      mock.restore();
    }
  });

  it('degrades gracefully when account_deletion_requests table is missing (PGRST205)', async () => {
    const uid = '44444444-4444-4444-8444-444444444444';
    const mock = installMockSupabaseFetch({
      authUsers: [{ id: uid, email: 'graceful@example.com' }],
      tokenToUserId: { 'graceful-jwt': uid },
      missingDeletionRequestsTable: true
    });

    try {
      const rWeb = await handleAccountDeletionRequest({
        method: 'POST',
        headers: { 'cf-connecting-ip': '203.0.113.55' },
        body: { action: 'request_web_deletion', email: 'graceful@example.com', confirm: true }
      });
      assert.equal(rWeb.status, 200);

      const res = createMockRes();
      await nodeHandler({
        method: 'POST',
        headers: { authorization: 'Bearer graceful-jwt' },
        body: { action: 'delete_authenticated', confirm: true }
      }, res);
      assert.equal(res.statusCode, 200);
      assert.equal(res.body.deleted, true);
      assert.equal(mock.state.authUsers.length, 0);
    } finally {
      mock.restore();
    }
  });

  it('verifies /delete-account.html compliance copy, support email, zero hardcoded phone numbers, and UI wiring', () => {
    const html = fs.readFileSync(path.join(ROOT, 'delete-account.html'), 'utf8');
    const js = fs.readFileSync(path.join(ROOT, 'delete-account.js'), 'utf8');

    assert.match(html, /SMM Taj Imperia/);
    assert.match(html, /Profile \/ Account[\s\S]*Delete Account/);
    assert.match(html, /Permanently Deleted Immediately/);
    assert.match(html, /Retained Strictly in Anonymized Compliance Form/);
    assert.match(html, /support@smmtajimperia\.foodbliz\.in/);
    assert.match(js, /verify_token/);
    assert.match(js, /request_web_deletion/);
    assert.match(js, /inspect_verify_token/);
    assert.match(js, /confirm_web_deletion/);

    // Must never hardcode any personal phone numbers anywhere on delete-account.html or delete-account.js
    for (const content of [html, js]) {
      assert.equal(/\+91[\s-]?\d/.test(content), false, 'Must not contain +91 phone number');
      assert.equal(/tel:/i.test(content), false, 'Must not contain tel: link');
      assert.equal(/78297/.test(content), false, 'Must not contain personal phone digits');
      assert.equal(/\b[6-9]\d{9}\b/.test(content), false, 'Must not contain 10-digit Indian mobile numbers');
    }

    const privacy = fs.readFileSync(path.join(ROOT, 'privacy.html'), 'utf8');
    assert.match(privacy, /href="\/delete-account\.html"/);

    const footer = fs.readFileSync(path.join(ROOT, 'src', 'components', 'StoreFooter.jsx'), 'utf8');
    assert.match(footer, /path:\s*'\/delete-account'/);

    const profile = fs.readFileSync(path.join(ROOT, 'src', 'components', 'ProfilePage.jsx'), 'utf8');
    assert.match(profile, /Delete Account/);
    assert.match(profile, /onOpenDeleteAccount/);

    const modal = fs.readFileSync(path.join(ROOT, 'src', 'components', 'DeleteAccountModal.jsx'), 'utf8');
    assert.match(modal, /var\(--taj-bg\)/);
    assert.match(modal, /role="alert"/);
    assert.match(modal, /Escape/);
    assert.match(modal, /popstate/);
    assert.match(modal, /type="checkbox"/);

    const appSrc = fs.readFileSync(path.join(ROOT, 'src', 'App.jsx'), 'utf8');
    assert.match(appSrc, /deleteCustomerAccount/);
    assert.match(appSrc, /signOutCustomer\(\{\s*scope:\s*'local'\s*\}\)/);
    assert.match(appSrc, /clearCustomerLocalState/);
    assert.match(appSrc, /<DeleteAccountModal/);
  });
});
