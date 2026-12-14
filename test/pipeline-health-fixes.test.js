import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';

process.env.SESSION_SECRET = process.env.SESSION_SECRET || 'test_session_secret_32_characters_long_secure_key!';
process.env.ADMIN_PIN = process.env.ADMIN_PIN || '8899';
process.env.OWNER_PIN = process.env.OWNER_PIN || '9900';

import nodeOrderActionHandler from '../api/order-action.js';
import { onRequest as cfOrderActionHandler } from '../functions/api/order-action.js';
import { createAdminToken as createNodeAdminToken } from '../api/_auth.js';
import { createAdminToken as createCfAdminToken } from '../functions/api/_auth.js';

const CF_TEST_ENV = {
  NODE_ENV: 'test',
  SESSION_SECRET: process.env.SESSION_SECRET,
  ADMIN_PIN: process.env.ADMIN_PIN,
  OWNER_PIN: process.env.OWNER_PIN
};

function createStorageMock(prefix = '') {
  const map = new Map();
  return {
    getItem: (k) => (map.has(prefix + String(k)) ? map.get(prefix + String(k)) : null),
    setItem: (k, v) => map.set(prefix + String(k), String(v)),
    removeItem: (k) => map.delete(prefix + String(k)),
    clear: () => map.clear(),
    key: (i) => Array.from(map.keys())[i]?.slice(prefix.length) ?? null,
    get length() { return map.size; }
  };
}

function createNodeCaller() {
  return async (handler, token, payload) => {
    const resState = { statusCode: 200, body: null };
    const req = {
      method: 'POST',
      headers: {
        origin: 'https://smmtaj-ramanagara.foodbliz.in',
        ...(token ? { authorization: `Bearer ${token}` } : {})
      },
      body: payload
    };
    const res = {
      setHeader: () => {},
      status: (c) => { resState.statusCode = c; return res; },
      json: (b) => { resState.body = b; return res; },
      end: () => res
    };
    await handler(req, res);
    return resState;
  };
}

function createCfCaller(env = CF_TEST_ENV) {
  return async (handler, url, token, payload) => {
    const req = new Request(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Origin: 'https://smmtaj-ramanagara.foodbliz.in',
        ...(token ? { Authorization: `Bearer ${token}` } : {})
      },
      body: JSON.stringify(payload)
    });
    const resp = await handler({ request: req, env });
    return { statusCode: resp.status, body: await resp.json() };
  };
}

test('PIPELINE HEALTH REGRESSION FIXES', async (t) => {
  await t.test('1. dataService.updateOrderStatus keeps mixed orders in cooking, suppresses premature ready broadcast, and returns server order', async () => {
    const origLocal = globalThis.localStorage;
    const origSess = globalThis.sessionStorage;
    const origWindow = globalThis.window;
    const origFetch = globalThis.fetch;

    const storage = createStorageMock();
    const statusSyncLog = [];
    const trackedLocal = {
      ...storage,
      setItem: (k, v) => {
        if (k === 'quickbite_order_status_sync') {
          try { statusSyncLog.push(JSON.parse(v)); } catch {}
        }
        return storage.setItem(k, v);
      }
    };

    globalThis.localStorage = trackedLocal;
    globalThis.sessionStorage = createStorageMock('sess_');

    const { dataService } = await import('../dataService.js');
    const { supabase } = await import('../supabaseClient.js');
    globalThis.window = new EventTarget();
    const prevBroadcastChannel = dataService.syncBroadcastChannel;
    try {
      const broadcastSent = [];
      const capturedRequests = [];
      dataService.portalType = 'admin';
      dataService.syncBroadcastChannel = {
        postMessage: (msg) => {
          if (msg?.action === 'status_updated') broadcastSent.push(msg.order?.status);
        }
      };

      globalThis.fetch = async (url, init = {}) => {
        const parsedBody = init.body ? JSON.parse(init.body) : {};
        capturedRequests.push({ url: String(url), body: parsedBody });
        if (parsedBody.action === 'update_status') {
          if (parsedBody.orderId === '#MIX-501' && parsedBody._step !== 2) {
            return new Response(JSON.stringify({
              success: true,
              order: {
                id: '#MIX-501',
                status: 'cooking',
                step_index: 1,
                status_label: 'Waiting for Fast Food',
                order_scope: 'mixed',
                corner_statuses: {
                  main: { status: 'ready' },
                  'fast-food': { cornerId: 'fast-food', status: 'cooking' }
                }
              }
            }), { status: 200, headers: { 'Content-Type': 'application/json' } });
          }
        }
        return new Response(JSON.stringify({ success: true }), { status: 200, headers: { 'Content-Type': 'application/json' } });
      };

      dataService.saveOrders([{
        id: '#MIX-501',
        status: 'cooking',
        stepIndex: 1,
        statusLabel: 'Preparing',
        orderScope: 'mixed',
        cornerStatuses: {
          main: { status: 'cooking' },
          'fast-food': { cornerId: 'fast-food', status: 'cooking' }
        }
      }]);

      const updated = dataService.updateOrderStatus('#MIX-501', 'ready_for_pickup', 'kitchen');
      assert.equal(updated.status, 'cooking');
      assert.equal(statusSyncLog.length, 0);
      assert.deepEqual(broadcastSent, []);

      const resolved = await updated.serverPromise;
      assert.equal(resolved.status, 'cooking');
      assert.equal(resolved.status_label, 'Waiting for Fast Food');
      assert.equal(dataService.getOrderById('#MIX-501').status, 'cooking');
      assert.equal(dataService.getOrderById('#MIX-501').statusLabel, 'Waiting for Fast Food');
      assert.equal(capturedRequests[0].body.status, 'ready_for_pickup');
      assert.equal(statusSyncLog.at(-1)?.status, 'cooking');

      // Once all outside corners are ready, ready_for_pickup proceeds normally
      const orderRef = dataService.getOrderById('#MIX-501');
      orderRef.cornerStatuses['fast-food'].status = 'ready';
      globalThis.fetch = async (_url, init = {}) => {
        const parsedBody = init.body ? JSON.parse(init.body) : {};
        return new Response(JSON.stringify({
          success: true,
          order: {
            id: '#MIX-501',
            status: parsedBody.status,
            step_index: 2,
            status_label: 'Ready to Dispatch',
            corner_statuses: { main: { status: 'ready' }, 'fast-food': { cornerId: 'fast-food', status: 'ready' } }
          }
        }), { status: 200, headers: { 'Content-Type': 'application/json' } });
      };
      const doneUpdate = dataService.updateOrderStatus('#MIX-501', 'ready_for_pickup', 'kitchen');
      assert.equal(doneUpdate.status, 'ready_for_pickup');
      const doneResolved = await doneUpdate.serverPromise;
      assert.equal(doneResolved.status, 'ready_for_pickup');

      // Also verify dataService clears [DOORSTEP_WAIT] cancellationReason when marking delivered
      dataService.saveOrders([{
        id: '#DW-DS',
        status: 'on_the_way',
        assignedRiderPin: '3141',
        numericTotal: 250,
        cancellationReason: '[DOORSTEP_WAIT] Waiting at gate',
        cancellation_reason: '[DOORSTEP_WAIT] Waiting at gate'
      }]);
      const deliveredPayloadLog = [];
      globalThis.fetch = async (_url, init = {}) => {
        const parsedBody = init.body ? JSON.parse(init.body) : {};
        deliveredPayloadLog.push(parsedBody);
        return new Response(JSON.stringify({
          success: true,
          order: { id: '#DW-DS', status: 'delivered', step_index: 4, status_label: 'Delivered', cancellation_reason: null, cash_collected: 250 }
        }), { status: 200, headers: { 'Content-Type': 'application/json' } });
      };
      const deliveredUpdate = dataService.updateOrderStatus('#DW-DS', 'delivered', 'rider', { cashCollected: 250 });
      assert.equal(deliveredUpdate.cancellationReason, null);
      assert.equal(deliveredUpdate.cancellation_reason, null);
      await deliveredUpdate.serverPromise;
      assert.equal(deliveredPayloadLog[0].cancellationReason, null);
    } finally {
      if (dataService.heartbeatTimer) {
        clearInterval(dataService.heartbeatTimer);
        dataService.heartbeatTimer = null;
      }
      dataService.teardownRealtime?.();
      try { await supabase.removeAllChannels(); } catch {}
      try { supabase.realtime?.disconnect?.(); } catch {}
      try { prevBroadcastChannel?.close?.(); } catch {}
      dataService.syncBroadcastChannel = null;
      dataService.sharedBroadcastChannel = null;
      dataService.realtimeChannel = null;
      globalThis.fetch = origFetch;
      if (origLocal === undefined) delete globalThis.localStorage;
      else globalThis.localStorage = origLocal;
      if (origSess === undefined) delete globalThis.sessionStorage;
      else globalThis.sessionStorage = origSess;
      if (origWindow === undefined) delete globalThis.window;
      else globalThis.window = origWindow;
    }
  });

  await t.test('2. Dual-API update_status clears [DOORSTEP_WAIT] cancellation_reason upon delivery', async () => {
    const callNode = createNodeCaller();
    const callCf = createCfCaller();
    const nodeRiderTok = createNodeAdminToken(undefined, 'rider', { riderPin: '3141' });
    const cfRiderTok = createCfAdminToken(undefined, 'rider', CF_TEST_ENV, { riderPin: '3141' });

    const baseWaitingOrder = {
      id: '#DW-101',
      status: 'on_the_way',
      assigned_rider_pin: '3141',
      numeric_total: 240,
      total: '₹240',
      cancellation_reason: '[DOORSTEP_WAIT] Customer not answering phone',
      address_details: { waitingStartedAt: 1700000000000, riderWaitingAtDoorstep: true }
    };

    // Omitted cancellationReason (e.g. client cleared or partial payload)
    const nodeRes1 = await callNode(nodeOrderActionHandler, nodeRiderTok, {
      action: 'update_status',
      orderId: '#DW-101',
      status: 'delivered',
      cashCollected: 240,
      simulateOrders: [{ ...baseWaitingOrder, address_details: { ...baseWaitingOrder.address_details } }]
    });
    assert.equal(nodeRes1.statusCode, 200);
    assert.equal(nodeRes1.body.order.cancellation_reason, null);
    assert.equal(nodeRes1.body.order.address_details.riderWaitingAtDoorstep, false);
    assert.equal(nodeRes1.body.order.address_details.waitingStartedAt, undefined);

    // Even if client passes stale [DOORSTEP_WAIT] reason, server wipes it on delivered
    const cfRes = await callCf(cfOrderActionHandler, 'https://smmtaj-ramanagara.foodbliz.in/api/order-action', cfRiderTok, {
      action: 'update_status',
      orderId: '#DW-101',
      status: 'delivered',
      cashCollected: 240,
      cancellationReason: '[DOORSTEP_WAIT] Stale note',
      simulateOrders: [{ ...baseWaitingOrder, address_details: { ...baseWaitingOrder.address_details } }]
    });
    assert.equal(cfRes.statusCode, 200);
    assert.equal(cfRes.body.order.cancellation_reason, null);
    assert.equal(cfRes.body.order.address_details.riderWaitingAtDoorstep, false);
    assert.equal(cfRes.body.order.address_details.waitingStartedAt, undefined);
  });

  await t.test('3. Non-test kitchen_poll polls active orders at 01:15 AM IST before 01:30 AM closeTime & short-circuits only after 03:00 AM', () => {
    const script = `
      import nodeOrderActionHandler from './api/order-action.js';
      import { onRequest as cfOrderActionHandler } from './functions/api/order-action.js';
      import { createAdminToken as createNodeToken } from './api/_auth.js';
      import { createAdminToken as createCfToken } from './functions/api/_auth.js';

      let mockNow = new Date('2026-12-05T19:29:00.000Z').getTime(); // 00:59 AM IST
      let dbOrders = [];
      let ordersQueryCount = 0;

      const RealDate = Date;
      class MockDate extends RealDate {
        constructor(...args) { super(...(args.length ? args : [mockNow])); }
        static now() { return mockNow; }
      }
      globalThis.Date = MockDate;

      const sbUrl = 'https://mock-sb.supabase.co';
      const env = {
        NODE_ENV: 'production',
        SUPABASE_URL: sbUrl,
        SUPABASE_SERVICE_ROLE_KEY: 'mock-service-key',
        SESSION_SECRET: 'test_session_secret_32_characters_long_secure_key!',
        ADMIN_PIN: '8899'
      };
      process.env.SESSION_SECRET = env.SESSION_SECRET;
      process.env.ADMIN_PIN = env.ADMIN_PIN;
      process.env.SUPABASE_URL = sbUrl;
      process.env.SUPABASE_SERVICE_ROLE_KEY = env.SUPABASE_SERVICE_ROLE_KEY;

      globalThis.fetch = async (url) => {
        const u = String(url);
        if (u.includes('/rest/v1/store_settings')) {
          return new Response(JSON.stringify({
            id: 'restaurant_config',
            settings: { storeOpen: true, openTime: '11:00 AM', closeTime: '1:30 AM' }
          }), { status: 200, headers: { 'Content-Type': 'application/json' } });
        }
        if (u.includes('/rest/v1/orders')) {
          ordersQueryCount++;
          return new Response(JSON.stringify(dbOrders), { status: 200, headers: { 'Content-Type': 'application/json' } });
        }
        return new Response(JSON.stringify([]), { status: 200, headers: { 'Content-Type': 'application/json' } });
      };

      const cfToken = createCfToken(12 * 60 * 60 * 1000, 'admin', env);
      const nodeToken = createNodeToken(12 * 60 * 60 * 1000, 'admin');

      async function callCf() {
        const r = await cfOrderActionHandler({
          request: new Request('https://smmtaj-ramanagara.foodbliz.in/api/order-action?action=kitchen_poll', {
            method: 'GET',
            headers: { Authorization: 'Bearer ' + cfToken }
          }),
          env
        });
        return r.json();
      }
      async function callNode() {
        const resState = { body: null };
        await nodeOrderActionHandler(
          { method: 'GET', url: '/api/order-action?action=kitchen_poll', query: { action: 'kitchen_poll' }, headers: { authorization: 'Bearer ' + nodeToken } },
          { setHeader() {}, status() { return this; }, json(b) { resState.body = b; return this; }, end() { return this; } }
        );
        return resState.body;
      }

      // 1) Warm empty cache at 00:59 AM IST
      const cfWarm = await callCf();
      const nodeWarm = await callNode();
      if (cfWarm.length !== 0 || nodeWarm.length !== 0) throw new Error('Expected empty warm cache');

      // 2) Advance 16 mins -> 01:15 AM IST (>30s cache TTL, still open before 1:30 AM closeTime)
      mockNow = new Date('2026-12-05T19:45:00.000Z').getTime(); // 01:15 AM IST
      dbOrders = [{ id: '#LATE-1', status: 'pending', customer_name: 'Night Owl', total: '₹300', created_at: mockNow, order_scope: 'main_only' }];
      const cfAt115 = await callCf();
      const nodeAt115 = await callNode();
      if (cfAt115.length !== 1 || cfAt115[0].id !== '#LATE-1') {
        throw new Error('CF kitchen_poll dropped active 1:15 AM order: ' + JSON.stringify(cfAt115));
      }
      if (nodeAt115.length !== 1 || nodeAt115[0].id !== '#LATE-1') {
        throw new Error('Node kitchen_poll dropped active 1:15 AM order: ' + JSON.stringify(nodeAt115));
      }

      // 3) Advance to 03:15 AM IST with empty cache & no recent orders -> short-circuit cleanly with 0 extra DB queries
      dbOrders = [];
      mockNow = new Date('2026-12-05T21:15:00.000Z').getTime(); // 02:45 AM IST (closed, re-warm empty)
      await callCf();
      await callNode();
      const queriesBeforeSleep = ordersQueryCount;
      mockNow = new Date('2026-12-05T21:45:00.000Z').getTime(); // 03:15 AM IST
      const cfAt315 = await callCf();
      const nodeAt315 = await callNode();
      if (cfAt315.length !== 0 || nodeAt315.length !== 0 || ordersQueryCount !== queriesBeforeSleep) {
        throw new Error('Expected 03:15 AM quiet hours 0 DB queries; delta=' + (ordersQueryCount - queriesBeforeSleep));
      }
      console.log('KITCHEN_POLL_QUIET_HOURS_VERIFIED');
    `;

    const cleanEnv = { ...process.env, NODE_ENV: 'production' };
    delete cleanEnv.npm_lifecycle_event;
    delete cleanEnv.NODE_TEST_CONTEXT;

    const out = execFileSync(process.execPath, ['--input-type=module', '-e', script], {
      cwd: process.cwd(),
      env: cleanEnv,
      encoding: 'utf8'
    });
    assert.match(out, /KITCHEN_POLL_QUIET_HOURS_VERIFIED/);
  });
});
