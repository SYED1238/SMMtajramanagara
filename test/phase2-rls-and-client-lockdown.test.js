import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const prevViteSbUrl = process.env.VITE_SUPABASE_URL;
const prevViteSbKey = process.env.VITE_SUPABASE_ANON_KEY;
delete process.env.VITE_SUPABASE_URL;
delete process.env.VITE_SUPABASE_ANON_KEY;
const unconfiguredClient = await import('../supabaseClient.js?unconfigured=1');
assert.equal(unconfiguredClient.supabase, null);
assert.equal(unconfiguredClient.SUPABASE_URL, '');
assert.equal(unconfiguredClient.SUPABASE_ANON_KEY, '');

process.env.VITE_SUPABASE_URL = prevViteSbUrl || 'https://example.supabase.co';
process.env.VITE_SUPABASE_ANON_KEY = prevViteSbKey || 'test-anon-key-placeholder-for-unit-tests';
const { dataService } = await import('../dataService.js');
const { supabase } = await import('../supabaseClient.js');
if (prevViteSbUrl === undefined) delete process.env.VITE_SUPABASE_URL; else process.env.VITE_SUPABASE_URL = prevViteSbUrl;
if (prevViteSbKey === undefined) delete process.env.VITE_SUPABASE_ANON_KEY; else process.env.VITE_SUPABASE_ANON_KEY = prevViteSbKey;

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');

function makeOrderActionMockSb({ orders = [], riders = [] } = {}) {
  return {
    from(table) {
      let rows = table === 'orders' ? [...orders] : (table === 'riders' ? [...riders] : []);
      let selectedCols = '*';
      let orderCol = null;
      let orderAsc = true;
      let maxRows = null;

      const builder = {
        select(cols) {
          selectedCols = cols || '*';
          return builder;
        },
        in(col, vals) {
          const set = new Set(Array.isArray(vals) ? vals : []);
          rows = rows.filter((r) => set.has(r[col]));
          return builder;
        },
        or(expr) {
          const parts = String(expr || '').split(',').map((p) => p.trim()).filter(Boolean);
          rows = rows.filter((r) => parts.some((part) => {
            const match = part.match(/^([a-zA-Z0-9_]+)\.eq\.(.+)$/);
            if (!match) return false;
            const [, field, expected] = match;
            return String(r[field] ?? '') === expected;
          }));
          return builder;
        },
        order(col, opts = {}) {
          orderCol = col;
          orderAsc = opts.ascending !== false;
          return builder;
        },
        limit(n) {
          maxRows = Number(n);
          return builder;
        },
        maybeSingle: async () => ({ data: rows[0] || null, error: null }),
        then(resolve, reject) {
          try {
            let out = [...rows];
            if (orderCol) {
              out.sort((a, b) => {
                const av = Number(a?.[orderCol] || 0);
                const bv = Number(b?.[orderCol] || 0);
                return orderAsc ? av - bv : bv - av;
              });
            }
            if (Number.isFinite(maxRows)) {
              out = out.slice(0, maxRows);
            }
            if (selectedCols && selectedCols !== '*') {
              const cols = selectedCols.split(',').map((c) => c.trim()).filter(Boolean);
              out = out.map((r) => {
                const picked = {};
                cols.forEach((c) => {
                  picked[c] = r[c];
                });
                return picked;
              });
            }
            resolve({ data: out, error: null });
          } catch (err) {
            if (reject) reject(err);
          }
        }
      };
      return builder;
    }
  };
}

function makeCfOrderActionContext({ body, authHeader = '', env = {}, sb }) {
  const headers = new Headers({
    'Content-Type': 'application/json',
    Origin: 'https://smmtaj-ramanagara.foodbliz.in'
  });
  if (authHeader) headers.set('Authorization', authHeader);
  const request = new Request('https://smmtaj-ramanagara.foodbliz.in/api/order-action', {
    method: 'POST',
    headers,
    body: JSON.stringify(body)
  });
  return {
    request,
    sb,
    env: {
      SUPABASE_URL: 'https://example.supabase.co',
      SUPABASE_SERVICE_ROLE_KEY: 'test-service-role-key-0123456789abcdef',
      SESSION_SECRET: 'test-session-secret-0123456789abcdef012345',
      ...env
    },
    waitUntil() {}
  };
}

function makeNodeRes() {
  const res = {
    statusCode: 200,
    headers: {},
    body: null,
    setHeader(k, v) {
      this.headers[String(k).toLowerCase()] = v;
    },
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(data) {
      this.body = data;
      return this;
    },
    end() {
      return this;
    }
  };
  return res;
}

describe('PHASE 2 SECURITY LOCKDOWN: CLIENT ANON REMOVAL & RLS MIGRATION 29 SUITE', () => {
  test('1. dataService.js, src/services/dataService.js, and portals contain zero direct supabase.from("orders"|"riders") or riders_roster calls', () => {
    for (const rel of ['dataService.js', path.join('src', 'services', 'dataService.js')]) {
      const src = fs.readFileSync(path.join(ROOT_DIR, rel), 'utf8');
      assert.doesNotMatch(src, /supabase\s*\.from\(\s*['"]orders['"]\s*\)/, `${rel} must never call supabase.from("orders") directly`);
      assert.doesNotMatch(src, /supabase\s*\.from\(\s*['"]riders['"]\s*\)/, `${rel} must never call supabase.from("riders") directly`);
      assert.doesNotMatch(src, /from\(\s*['"]store_settings['"]\s*\)[\s\S]{0,120}riders_roster/, `${rel} must never query store_settings riders_roster`);
    }

    for (const portal of ['admin.js', 'owner.js', 'delivery.js', 'corner.js']) {
      const portalSrc = fs.readFileSync(path.join(ROOT_DIR, portal), 'utf8');
      assert.doesNotMatch(portalSrc, /supabase\s*\.from\(/, `${portal} must never call supabase.from(...) directly`);
    }
  });

  test('2. dataService user_addresses cloud calls strictly skip anon users and run only for authenticated sessions', async () => {
    const storage = new Map();
    const origLocal = globalThis.localStorage;
    const origWindow = globalThis.window;
    globalThis.localStorage = {
      getItem: (k) => storage.get(String(k)) ?? null,
      setItem: (k, v) => storage.set(String(k), String(v)),
      removeItem: (k) => storage.delete(String(k)),
      clear: () => storage.clear()
    };
    globalThis.window = new EventTarget();

    const origFrom = supabase.from;
    const origGetSession = supabase.auth?.getSession;

    let fromCalls = [];
    supabase.from = (table) => {
      fromCalls.push(table);
      return {
        select: () => ({ or: () => Promise.resolve({ data: [], error: null }), eq: () => Promise.resolve({ data: [], error: null }) }),
        upsert: async () => ({ error: null }),
        delete: () => ({ eq: () => ({ eq: () => Promise.resolve({ error: null }) }) }),
        update: () => ({
          eq: () => ({ eq: () => Promise.resolve({ error: null }) }),
          or: () => Promise.resolve({ error: null })
        })
      };
    };

    try {
      supabase.auth.getSession = async () => ({ data: { session: null }, error: null });
      await dataService.syncSingleAddressToSupabase({ id: 'addr_anon_1', details: '123 Main St', userId: 'forged-uid' });
      dataService.deleteUserAddress('addr_anon_1', 'forged-uid', 'attacker@example.com');
      dataService.setDefaultAddress('addr_anon_1', 'forged-uid', 'attacker@example.com');
      await new Promise((r) => setTimeout(r, 20));
      dataService._lastUserAddressesSyncTime = 0;
      await dataService.syncUserAddressesFromSupabase('forged-uid', 'attacker@example.com');

      assert.equal(fromCalls.filter((t) => t === 'user_addresses').length, 0, 'Anon session must never issue any supabase.from("user_addresses") calls');

      supabase.auth.getSession = async () => ({
        data: {
          session: {
            access_token: 'header.payload.signature',
            user: { id: 'auth-user-42', email: 'customer@example.com' }
          }
        },
        error: null
      });
      dataService._lastUserAddressesSyncTime = 0;
      await dataService.syncSingleAddressToSupabase({ id: 'addr_auth_1', details: '123 Main St' });
      await dataService.syncUserAddressesFromSupabase('auth-user-42', 'customer@example.com');
      assert.ok(fromCalls.filter((t) => t === 'user_addresses').length >= 2, 'Authenticated session must sync user_addresses cleanly');
    } finally {
      if (typeof dataService.teardownRealtime === 'function') {
        dataService.teardownRealtime();
      }
      try { await supabase.removeAllChannels?.(); } catch {}
      try { supabase.realtime?.disconnect?.(); } catch {}
      supabase.from = origFrom;
      if (origGetSession) supabase.auth.getSession = origGetSession;
      if (origLocal === undefined) delete globalThis.localStorage;
      else globalThis.localStorage = origLocal;
      if (origWindow === undefined) delete globalThis.window;
      else globalThis.window = origWindow;
    }
  });

  test('3. Dual-API track_orders supports verified Supabase customer JWTs and blocks cross-customer leaks', async () => {
    const cfOrderAction = (await import('../functions/api/order-action.js')).onRequest;
    const nodeOrderAction = (await import('../api/order-action.js')).default;

    const sampleOrders = [
      {
        id: 'TAJ-OWN-1',
        created_at: 2000,
        user_id: 'uid-alice',
        customer_email: 'alice@example.com',
        customer_phone: '+919876543210',
        tracking_token: 'tok-alice-1',
        status: 'cooking'
      },
      {
        id: 'TAJ-OTHER-2',
        created_at: 3000,
        user_id: 'uid-bob',
        customer_email: 'bob@example.com',
        customer_phone: '+919999999999',
        tracking_token: 'tok-bob-2',
        status: 'delivered'
      },
      {
        id: 'TAJ-GUEST-3',
        created_at: 1000,
        user_id: null,
        customer_email: '',
        customer_phone: '+919123456789',
        tracking_token: 'tok-guest-3',
        status: 'accepted'
      }
    ];
    const sb = makeOrderActionMockSb({ orders: sampleOrders });
    const fakeJwt = 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJ1aWQtYWxpY2UifQ.sig1234567890abcdef';
    const savedEnv = { ...process.env };

    try {
      const cfRes = await cfOrderAction(makeCfOrderActionContext({
        body: { action: 'track_orders', orderIds: [], trackingTokens: {} },
        authHeader: `Bearer ${fakeJwt}`,
        env: { __testSupabaseUser: { id: 'uid-alice', email: 'alice@example.com', email_confirmed_at: '2026-01-01T00:00:00Z' } },
        sb
      }));
      assert.equal(cfRes.status, 200);
      const cfJson = await cfRes.json();
      assert.deepEqual(cfJson.orders.map((o) => o.id), ['TAJ-OWN-1']);

      process.env.SUPABASE_URL = 'https://example.supabase.co';
      process.env.SUPABASE_SERVICE_ROLE_KEY = 'test-service-role-key-0123456789abcdef';
      process.env.SESSION_SECRET = 'test-session-secret-0123456789abcdef012345';

      const nodeRes = makeNodeRes();
      await nodeOrderAction({
        method: 'POST',
        sb,
        __testEnv: {
          ...process.env,
          __testSupabaseUser: { id: 'uid-alice', email: 'alice@example.com', email_confirmed_at: '2026-01-01T00:00:00Z' }
        },
        headers: {
          origin: 'https://smmtaj-ramanagara.foodbliz.in',
          authorization: `Bearer ${fakeJwt}`
        },
        body: {
          action: 'track_orders',
          orderIds: ['TAJ-GUEST-3', 'TAJ-OTHER-2'],
          trackingTokens: { 'TAJ-GUEST-3': 'tok-guest-3', 'TAJ-OTHER-2': 'wrong-token' }
        }
      }, nodeRes);
      assert.equal(nodeRes.statusCode, 200);
      assert.deepEqual(nodeRes.body.orders.map((o) => o.id), ['TAJ-OWN-1', 'TAJ-GUEST-3']);

      // Unconfirmed email (email_confirmed_at omitted/undefined or empty) must never match customer_email
      for (const unconfirmedUser of [
        { id: 'uid-attacker', email: 'bob@example.com' },
        { id: 'uid-attacker', email: 'bob@example.com', email_confirmed_at: '' },
        { id: 'uid-attacker', email: 'bob@example.com', email_confirmed_at: null }
      ]) {
        const cfUnconfirmed = await cfOrderAction(makeCfOrderActionContext({
          body: { action: 'track_orders', orderIds: [], trackingTokens: {} },
          authHeader: `Bearer ${fakeJwt}`,
          env: { __testSupabaseUser: unconfirmedUser },
          sb
        }));
        assert.equal(cfUnconfirmed.status, 200);
        const cfUnconfJson = await cfUnconfirmed.json();
        assert.deepEqual(cfUnconfJson.orders, [], 'CF track_orders must not match customer_email without confirmed email_confirmed_at');

        const nodeUnconfRes = makeNodeRes();
        await nodeOrderAction({
          method: 'POST',
          sb,
          __testEnv: { ...process.env, __testSupabaseUser: unconfirmedUser },
          headers: {
            origin: 'https://smmtaj-ramanagara.foodbliz.in',
            authorization: `Bearer ${fakeJwt}`
          },
          body: { action: 'track_orders', orderIds: [], trackingTokens: {} }
        }, nodeUnconfRes);
        assert.equal(nodeUnconfRes.statusCode, 200);
        assert.deepEqual(nodeUnconfRes.body.orders, [], 'Node track_orders must not match customer_email without confirmed email_confirmed_at');
      }

      delete process.env.__testSupabaseUser;
      const unauthRes = await cfOrderAction(makeCfOrderActionContext({
        body: { action: 'track_orders', orderIds: [] },
        authHeader: 'Bearer invalid.jwt.tokenvalue',
        env: {
          __testSupabaseUser: null,
          SUPABASE_ANON_KEY: '',
          VITE_SUPABASE_ANON_KEY: '',
          SUPABASE_URL: ''
        },
        sb
      }));
      assert.equal(unauthRes.status, 401);
    } finally {
      process.env = savedEnv;
    }
  });

  test('4. Migration 29, Rollback 29, and setup SQL enforce full table RLS, grant revocation, and Security Advisor fixes', () => {
    const migSql = fs.readFileSync(path.join(ROOT_DIR, 'supabase_migration_29_production_rls_lockdown.sql'), 'utf8');
    const rbSql = fs.readFileSync(path.join(ROOT_DIR, 'supabase_rollback_29_production_rls_lockdown.sql'), 'utf8');
    const setupSql = fs.readFileSync(path.join(ROOT_DIR, 'supabase_setup_smm.sql'), 'utf8');

    assert.match(migSql, /REVOKE ALL ON TABLE public\.orders FROM PUBLIC[\s\S]*REVOKE ALL ON TABLE public\.orders FROM anon[\s\S]*REVOKE ALL ON TABLE public\.orders FROM authenticated/i);
    assert.match(migSql, /CREATE POLICY "service_role_manage_orders" ON public\.orders[\s\S]*FOR ALL TO service_role/i);
    assert.match(setupSql, /REVOKE ALL ON TABLE public\.orders FROM PUBLIC, anon, authenticated;/i);
    assert.doesNotMatch(setupSql, /GRANT SELECT ON TABLE public\.orders TO authenticated/i);
    assert.match(migSql, /REVOKE ALL ON TABLE public\.riders FROM anon[\s\S]*REVOKE ALL ON TABLE public\.riders FROM authenticated/i);
    assert.match(migSql, /CREATE POLICY "authenticated_manage_own_addresses" ON public\.user_addresses[\s\S]*FOR ALL TO authenticated[\s\S]*auth\.uid\(\)::text = user_id/i);
    assert.match(migSql, /CREATE POLICY "public_read_store_settings" ON public\.store_settings[\s\S]*USING\s*\(\s*id\s*<>\s*'riders_roster'\s*\)/i);
    assert.match(setupSql, /CREATE POLICY "public_read_store_settings" ON public\.store_settings[\s\S]*USING\s*\(\s*id\s*<>\s*'riders_roster'\s*\)/i);
    assert.match(migSql, /REVOKE EXECUTE ON FUNCTION public\.verify_rider_pin\(text\) FROM anon[\s\S]*REVOKE EXECUTE ON FUNCTION public\.verify_rider_pin\(text\) FROM authenticated[\s\S]*GRANT EXECUTE ON FUNCTION public\.verify_rider_pin\(text\) TO service_role/i);
    assert.match(migSql, /FUNCTION public\.prevent_order_deletion\(\)[\s\S]*SET search_path = public, pg_temp/i);
    assert.match(migSql, /FUNCTION public\.prevent_order_status_reversal\(\)[\s\S]*SET search_path = public, pg_temp/i);
    assert.match(migSql, /CREATE TRIGGER trg_prevent_order_financial_tampering[\s\S]*ON public\.orders/i);

    assert.match(rbSql, /DROP POLICY IF EXISTS "service_role_manage_orders" ON public\.orders/i);
    assert.match(rbSql, /DROP POLICY IF EXISTS "authenticated_manage_own_addresses" ON public\.user_addresses/i);
    assert.match(rbSql, /ALTER FUNCTION public\.prevent_order_deletion\(\) RESET search_path/i);
    assert.match(rbSql, /ALTER FUNCTION public\.prevent_order_status_reversal\(\) RESET search_path/i);
  });
});
