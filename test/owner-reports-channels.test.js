import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

import { createAdminToken } from '../functions/api/_auth.js';
import { onRequest as cfDineInHandler } from '../functions/api/dine-in.js';
import nodeDineInHandler from '../api/dine-in.js';
import { onRequest as cfParcelHandler } from '../functions/api/parcel.js';
import nodeParcelHandler from '../api/parcel.js';

import {
  normalizeReportChannel,
  extractCashAndDigitalSplit,
  computeDeliveryChannelReport,
  computeDineInChannelReport,
  computeParcelChannelReport,
  computeAllChannelsCombinedReport
} from '../ownerReportCalculations.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, '..');

function readFile(rel) {
  return fs.readFileSync(path.join(ROOT, rel), 'utf8');
}

function sha256(content) {
  return crypto.createHash('sha256').update(content, 'utf8').digest('hex');
}

function createAuditMockSb({ missingDineIn = false, missingParcel = false, tables = {} } = {}) {
  const store = {
    dine_in_sessions: [],
    dine_in_kot_items: [],
    parcel_orders: [],
    parcel_order_items: [],
    ...tables
  };

  function buildChain(table) {
    const filters = [];
    const orderBys = [];
    let rowLimit = null;

    const execute = async () => {
      if (missingDineIn && table.startsWith('dine_in_')) {
        return { data: null, error: { code: '42P01', message: `relation "public.${table}" does not exist` } };
      }
      if (missingParcel && table.startsWith('parcel_')) {
        return { data: null, error: { code: 'PGRST205', message: `Could not find the table 'public.${table}'` } };
      }
      let rows = [...(store[table] || [])].filter(r => filters.every(fn => fn(r)));
      for (const { col, asc } of orderBys) {
        rows.sort((a, b) => {
          const av = a[col] ?? '';
          const bv = b[col] ?? '';
          return asc ? String(av).localeCompare(String(bv)) : String(bv).localeCompare(String(av));
        });
      }
      if (rowLimit !== null) rows = rows.slice(0, rowLimit);
      return { data: rows, error: null };
    };

    const q = {
      select() { return q; },
      eq(col, val) { filters.push(r => r[col] === val); return q; },
      gte(col, val) {
        const bound = new Date(val).getTime();
        filters.push(r => r[col] && new Date(r[col]).getTime() >= bound);
        return q;
      },
      lte(col, val) {
        const bound = new Date(val).getTime();
        filters.push(r => r[col] && new Date(r[col]).getTime() <= bound);
        return q;
      },
      in(col, vals) {
        const set = new Set((vals || []).map(String));
        filters.push(r => set.has(String(r[col])));
        return q;
      },
      order(col, opts = {}) {
        orderBys.push({ col, asc: opts.ascending !== false });
        return q;
      },
      limit(n) { rowLimit = n; return q; },
      then(resolve, reject) { return execute().then(resolve, reject); }
    };
    return q;
  }

  return {
    from(table) {
      return buildChain(table);
    }
  };
}

function makeCfRequest(url, token, method = 'GET', bodyObj = null) {
  const headers = new Headers();
  if (token) {
    headers.set('Authorization', `Bearer ${token}`);
    headers.set('x-admin-token', token);
  }
  const init = { method, headers };
  if (method === 'POST' && bodyObj) {
    headers.set('Content-Type', 'application/json');
    init.body = JSON.stringify(bodyObj);
  }
  return new Request(url, init);
}

function makeNodeReqRes(url, token, { method = 'GET', bodyObj = null, sb = null } = {}) {
  const req = {
    method,
    url,
    sb,
    headers: token
      ? { authorization: `Bearer ${token}`, 'x-admin-token': token }
      : {},
    body: bodyObj || undefined
  };
  let statusCode = 200;
  let jsonBody = null;
  const res = {
    setHeader() {},
    status(code) { statusCode = code; return res; },
    json(data) { jsonBody = data; return res; },
    end() { return res; }
  };
  return { req, res, getOut: () => ({ status: statusCode, body: jsonBody }) };
}

describe('Owner Reports — 4-Channel Bars & Read-Only Calculations', () => {
  const env = { SESSION_SECRET: 'test-owner-reports-session-secret-key-2026-min-32-chars' };

  it('keeps api/_dineInService.js and api/_parcelService.js byte-for-byte identical to functions/api/*', () => {
    assert.equal(
      sha256(readFile('functions/api/_dineInService.js')),
      sha256(readFile('api/_dineInService.js'))
    );
    assert.equal(
      sha256(readFile('functions/api/_parcelService.js')),
      sha256(readFile('api/_parcelService.js'))
    );
  });

  it('authorizes owner role for dine-in and parcel owner_report_audit and blocks unauthenticated/waiter tokens', async () => {
    const ownerToken = createAdminToken(undefined, 'owner', env);
    const waiterToken = createAdminToken(undefined, 'waiter', env);
    const sb = createAuditMockSb({
      tables: {
        dine_in_sessions: [
          { id: 'ses-1', status: 'settled', settled_at: '2026-12-18T10:00:00.000Z', grand_total: 850, payment_mode: 'upi', table_label: 'T1' },
          { id: 'ses-open', status: 'open', created_at: '2026-12-18T10:05:00.000Z', grand_total: 400, table_label: 'T2' }
        ],
        dine_in_kot_items: [
          { id: 'k1', session_id: 'ses-1', item_name: 'Chicken Biryani', unit_price: 350, qty: 2, is_voided: false, item_status: 'served' },
          { id: 'k2', session_id: 'ses-open', item_name: 'Paneer Tikka', unit_price: 280, qty: 1, is_voided: false, item_status: 'pending' }
        ],
        parcel_orders: [
          { id: 'prc-1', status: 'collected', payment_status: 'paid', payment_mode: 'split', payment_split: { cash: 200, upi: 320 }, grand_total: 520, settled_at: '2026-12-18T11:00:00.000Z' },
          { id: 'prc-rej', status: 'rejected', payment_status: 'unpaid', grand_total: 300, created_at: '2026-12-18T11:05:00.000Z' }
        ],
        parcel_order_items: [
          { id: 'pi-1', parcel_order_id: 'prc-1', item_name: 'Mutton Biryani', unit_price: 450, qty: 1, item_status: 'ready' }
        ]
      }
    });

    // Reject waiter & unauth on dine-in owner_report_audit
    const diUnauth = await cfDineInHandler({
      request: makeCfRequest('https://example.com/api/dine-in?action=owner_report_audit&allTime=1', ''),
      env,
      sb
    });
    assert.equal(diUnauth.status, 401);

    const diWaiter = await cfDineInHandler({
      request: makeCfRequest('https://example.com/api/dine-in?action=owner_report_audit&allTime=1', waiterToken),
      env,
      sb
    });
    assert.equal(diWaiter.status, 401);

    // Owner succeeds on both CF & Node handlers for dine-in
    const diCfRes = await cfDineInHandler({
      request: makeCfRequest('https://example.com/api/dine-in?action=owner_report_audit&startIso=2026-12-18T00:00:00.000Z&endIso=2026-12-18T23:59:59.999Z', ownerToken),
      env,
      sb
    });
    assert.equal(diCfRes.status, 200);
    const diJson = await diCfRes.json();
    assert.equal(diJson.success, true);
    assert.equal(diJson.readOnly, true);
    assert.equal(diJson.sessions.length, 1);
    assert.equal(diJson.sessions[0].id, 'ses-1');
    assert.equal(diJson.itemsBySession['ses-1'].length, 1);
    assert.equal(diJson.itemsBySession['ses-open'], undefined);

    const prevSecret = process.env.SESSION_SECRET;
    process.env.SESSION_SECRET = env.SESSION_SECRET;
    try {
      const diNode = makeNodeReqRes('/api/dine-in?action=owner_report_audit&allTime=1', ownerToken, { sb });
      await nodeDineInHandler(diNode.req, diNode.res);
      assert.equal(diNode.getOut().status, 200);
      assert.equal(diNode.getOut().body.sessions.length, 1);

      // Parcel auth + read-only audit on CF & Node
      const prUnauth = await cfParcelHandler({
        request: makeCfRequest('https://example.com/api/parcel?action=owner_report_audit&allTime=1', ''),
        env,
        sb
      });
      assert.equal(prUnauth.status, 401);

      const prCfRes = await cfParcelHandler({
        request: makeCfRequest('https://example.com/api/parcel?action=owner_report_audit&startIso=2026-12-18T00:00:00.000Z&endIso=2026-12-18T23:59:59.999Z', ownerToken),
        env,
        sb
      });
      assert.equal(prCfRes.status, 200);
      const prJson = await prCfRes.json();
      assert.equal(prJson.success, true);
      assert.equal(prJson.readOnly, true);
      assert.equal(prJson.orders.length, 1);
      assert.equal(prJson.orders[0].id, 'prc-1');
      assert.equal(prJson.itemsByOrder['prc-1'].length, 1);

      const prNode = makeNodeReqRes('/api/parcel?action=owner_report_audit&allTime=1', ownerToken, { sb });
      await nodeParcelHandler(prNode.req, prNode.res);
      assert.equal(prNode.getOut().status, 200);
      assert.equal(prNode.getOut().body.orders.length, 1);
    } finally {
      if (prevSecret === undefined) delete process.env.SESSION_SECRET;
      else process.env.SESSION_SECRET = prevSecret;
    }
  });

  it('degrades gracefully with 200 empty arrays if Dine-In or Parcel migrations are not installed yet', async () => {
    const ownerToken = createAdminToken(undefined, 'owner', env);
    const missingSb = createAuditMockSb({ missingDineIn: true, missingParcel: true });

    const diRes = await cfDineInHandler({
      request: makeCfRequest('https://example.com/api/dine-in?action=owner_report_audit&allTime=1', ownerToken),
      env,
      sb: missingSb
    });
    assert.equal(diRes.status, 200);
    const diJson = await diRes.json();
    assert.equal(diJson.migrationRequired, true);
    assert.deepEqual(diJson.sessions, []);

    const prRes = await cfParcelHandler({
      request: makeCfRequest('https://example.com/api/parcel?action=owner_report_audit&allTime=1', ownerToken),
      env,
      sb: missingSb
    });
    assert.equal(prRes.status, 200);
    const prJson = await prRes.json();
    assert.equal(prJson.migrationRequired, true);
    assert.deepEqual(prJson.orders, []);
  });

  it('chunks large session/order item queries and handles missing out-of-range rows properly', async () => {
    const ownerToken = createAdminToken(undefined, 'owner', env);
    const sessions = [];
    const kotItems = [];
    for (let i = 1; i <= 180; i++) {
      const id = `ses-${i}`;
      sessions.push({
        id,
        status: 'settled',
        settled_at: '2026-12-18T12:00:00.000Z',
        grand_total: 100,
        payment_mode: 'cash',
        table_label: `T${i}`
      });
      kotItems.push({
        id: `ki-${i}`,
        session_id: id,
        item_name: 'Tandoori Roti',
        unit_price: 40,
        qty: 2,
        is_voided: false,
        item_status: 'served'
      });
    }
    const sb = createAuditMockSb({ tables: { dine_in_sessions: sessions, dine_in_kot_items: kotItems } });
    const res = await cfDineInHandler({
      request: makeCfRequest('https://example.com/api/dine-in?action=owner_report_audit&allTime=1', ownerToken),
      env,
      sb
    });
    const json = await res.json();
    assert.equal(json.sessions.length, 180);
    assert.equal(Object.keys(json.itemsBySession).length, 180);
  });

  it('splits Cash, UPI, Card, and Split payments with exact ₹0.01 reconciliation', () => {
    assert.equal(normalizeReportChannel('dine-in'), 'dine_in');
    assert.equal(normalizeReportChannel('DINEIN'), 'dine_in');
    assert.equal(normalizeReportChannel('parcel'), 'parcel');
    assert.equal(normalizeReportChannel('delivery'), 'delivery');
    assert.equal(normalizeReportChannel('anything'), 'all');

    assert.deepEqual(extractCashAndDigitalSplit({ grand_total: 650, payment_mode: 'cash' }), {
      mode: 'cash', cash: 650, upi: 0, card: 0, digital: 0, hasCash: true, hasDigital: false
    });
    assert.deepEqual(extractCashAndDigitalSplit({ grand_total: 650, payment_mode: 'upi' }), {
      mode: 'upi', cash: 0, upi: 650, card: 0, digital: 650, hasCash: false, hasDigital: true
    });
    assert.deepEqual(extractCashAndDigitalSplit({ grand_total: 650, payment_mode: 'card' }), {
      mode: 'card', cash: 0, upi: 0, card: 650, digital: 650, hasCash: false, hasDigital: true
    });
    assert.deepEqual(
      extractCashAndDigitalSplit({
        grand_total: 1245.5,
        payment_mode: 'split',
        payment_split: { cash: 500, upi: 745.5 }
      }),
      { mode: 'split', cash: 500, upi: 745.5, card: 0, digital: 745.5, hasCash: true, hasDigital: true }
    );
    // Split with only cash provided infers digital remainder accurately
    const inferredSplit = extractCashAndDigitalSplit({
      grand_total: 900,
      payment_mode: 'split',
      payment_details: { cashAmount: 350 }
    });
    assert.equal(inferredSplit.cash, 350);
    assert.equal(inferredSplit.upi, 550);
    assert.equal(inferredSplit.digital, 550);
  });

  it('calculates Delivery, Dine-In, Parcel, and combined All channels accurately without double-counting', () => {
    const bounds = {
      start: new Date('2026-12-18T00:00:00.000Z'),
      end: new Date('2026-12-18T23:59:59.999Z'),
      allTime: false
    };

    const deliveryOrders = [
      {
        id: 'DEL-1',
        status: 'delivered',
        total: '₹540',
        subtotal: 500,
        deliveryFee: 40,
        discount: 0,
        paymentMethod: 'COD',
        assignedRiderPin: '1234',
        assignedRiderName: 'Imran',
        addressDetails: { distanceKm: 4.5 },
        deliveredAt: '2026-12-18T12:00:00.000Z',
        items: [{ name: 'Chicken Dum Biryani', quantity: 1, price: 340 }, { name: 'Raita', quantity: 2, price: 80 }]
      },
      {
        id: 'DEL-2',
        status: 'delivered',
        total: '₹300',
        subtotal: 300,
        deliveryFee: 20,
        discount: 20,
        isPaidOnline: true,
        paymentMethod: 'Online',
        assignedRiderPin: '1234',
        assignedRiderName: 'Imran',
        addressDetails: { distanceKm: 2.0 },
        deliveredAt: '2026-12-18T13:00:00.000Z',
        items: [{ name: 'Paneer Tikka', quantity: 1, price: 300 }]
      },
      {
        id: 'DEL-CANC',
        status: 'cancelled',
        total: '₹700',
        createdAt: '2026-12-18T13:30:00.000Z',
        items: [{ name: 'Mutton Biryani', quantity: 1, price: 700 }]
      }
    ];

    const dineInSessions = [
      {
        id: 'DI-1',
        status: 'settled',
        table_label: 'T1',
        waiter_name: 'Raza',
        invoice_number: 'SMM-DIN-0001',
        subtotal: 1000,
        cgst: 25,
        sgst: 25,
        service_charge: 50,
        extra_charges_total: 0,
        discount_amount: 100,
        round_off: 0,
        grand_total: 1000,
        payment_mode: 'split',
        payment_split: { cash: 400, upi: 600 },
        settled_at: '2026-12-18T14:00:00.000Z'
      },
      {
        id: 'DI-OPEN',
        status: 'open',
        table_label: 'T2',
        grand_total: 999,
        created_at: '2026-12-18T14:15:00.000Z'
      }
    ];

    const dineInItems = {
      'DI-1': [
        { item_name: 'Chicken Dum Biryani', unit_price: 340, qty: 2, is_voided: false, item_status: 'served' },
        { item_name: 'Cold Drink', unit_price: 160, qty: 2, is_voided: false, item_status: 'served' },
        { item_name: 'Cancelled Soup', unit_price: 200, qty: 1, is_voided: true, item_status: 'cancelled' }
      ]
    };

    const parcelOrders = [
      {
        id: 'PR-1',
        status: 'collected',
        payment_status: 'paid',
        payment_mode: 'card',
        token_number: 7,
        order_code: 'PRC-007',
        invoice_number: 'SMM-PRC-0001',
        customer_name: 'Amaan',
        subtotal: 400,
        parcel_fee_total: 20,
        cgst: 10.5,
        sgst: 10.5,
        extra_charges_total: 0,
        discount_amount: 0,
        round_off: -1,
        grand_total: 440,
        settled_at: '2026-12-18T15:00:00.000Z'
      }
    ];

    const parcelItems = {
      'PR-1': [
        { item_name: 'Chicken Dum Biryani', unit_price: 340, qty: 1, item_status: 'ready' },
        { item_name: 'Mint Chutney', unit_price: 60, qty: 1, item_status: 'ready' },
        { item_name: 'Rejected Roll', unit_price: 120, qty: 1, item_status: 'rejected' }
      ]
    };

    const delRep = computeDeliveryChannelReport({
      orders: deliveryOrders,
      bounds,
      computePeriodPayoutDrawerSplit: () => ({ totalPayouts: 90, upiPayouts: 30, cashDrawerPayouts: 60 })
    });
    assert.equal(delRep.revenue, 840);
    assert.equal(delRep.count, 2);
    assert.equal(delRep.cashRevenue, 540);
    assert.equal(delRep.digitalRevenue, 300);
    assert.equal(delRep.riderPayouts, 90);
    assert.equal(delRep.netCashInDrawer, 480); // 540 - 60
    assert.equal(delRep.netRetention, 750);    // 840 - 90
    assert.equal(delRep.fleetKms, 6.5);

    const diRep = computeDineInChannelReport({ sessions: dineInSessions, itemsBySession: dineInItems, bounds });
    assert.equal(diRep.revenue, 1000);
    assert.equal(diRep.count, 1);
    assert.equal(diRep.cashRevenue, 400);
    assert.equal(diRep.digitalRevenue, 600);
    assert.equal(diRep.upiRevenue, 600);
    assert.equal(diRep.gstTotal, 50);
    assert.equal(diRep.serviceCharge, 50);
    assert.equal(diRep.discount, 100);
    assert.equal(diRep.riderPayouts, 0);
    assert.equal(diRep.netCashInDrawer, 400);
    assert.equal(diRep.dishes.length, 2); // Excluded cancelled/voided soup

    const prRep = computeParcelChannelReport({ orders: parcelOrders, itemsByOrder: parcelItems, bounds });
    assert.equal(prRep.revenue, 440);
    assert.equal(prRep.count, 1);
    assert.equal(prRep.cashRevenue, 0);
    assert.equal(prRep.cardRevenue, 440);
    assert.equal(prRep.digitalRevenue, 440);
    assert.equal(prRep.parcelFee, 20);
    assert.equal(prRep.gstTotal, 21);
    assert.equal(prRep.riderPayouts, 0);
    assert.equal(prRep.dishes.length, 2); // Excluded rejected item

    const allRep = computeAllChannelsCombinedReport({ delivery: delRep, dineIn: diRep, parcel: prRep });
    assert.equal(allRep.revenue, 2280); // 840 + 1000 + 440
    assert.equal(allRep.count, 4);      // 2 + 1 + 1
    assert.equal(allRep.cashRevenue, 940); // 540 + 400 + 0
    assert.equal(allRep.digitalRevenue, 1340); // 300 + 600 + 440
    assert.equal(allRep.riderPayouts, 90);
    assert.equal(allRep.netCashInDrawer, 880); // 940 - 60 cash drawer payout
    assert.equal(allRep.netRetention, 2190);   // 2280 - 90
    assert.equal(allRep.gstTotal, 71);         // 50 + 21
    assert.equal(allRep.serviceCharge, 50);
    assert.equal(allRep.parcelFee, 20);
    assert.equal(allRep.deliveryFee, 60);
    assert.equal(allRep.discount, 120);

    // Combined Dish Audit merges Chicken Dum Biryani across Delivery(1) + Dine-In(2) + Parcel(1) = 4
    const biryani = allRep.dishes.find(d => d.name === 'Chicken Dum Biryani');
    assert.ok(biryani);
    assert.equal(biryani.qty, 4);
    assert.equal(biryani.revenue, 1360);
    assert.deepEqual(biryani.channels.sort(), ['Delivery', 'Dine-In', 'Parcel']);

    // Unified audit rows include all Delivery (including cancelled for audit), Dine-In, Parcel sorted descending
    assert.equal(allRep.auditRows.length, 5);
    assert.equal(allRep.auditRows[0].channel, 'parcel');
    assert.equal(allRep.auditRows[1].channel, 'dine_in');
  });

  it('wires 4 read-only bars and strict read-only modal controls in owner.html & owner.js without polling', () => {
    const html = readFile('owner.html');
    const js = readFile('owner.js');
    const css = readFile('owner.css');

    // 4-channel bars markup
    for (const ch of ['all', 'delivery', 'dine_in', 'parcel']) {
      assert.match(html, new RegExp(`data-rep-channel="${ch}"`));
    }
    assert.match(html, /id="report-channel-bars"/);
    assert.match(html, /id="report-calc-breakdown-card"/);
    assert.match(html, /id="report-all-mix-wrap"/);
    assert.match(html, /id="rep-plain-math-banner"/);
    assert.match(html, /id="rep-mobile-orders-line"/);
    assert.match(html, /100% Read-Only Audit/);

    // Preserves low-egress report hook assertion from prior regression suite
    assert.match(js, /viewId\s*===\s*'view-reports'\)\s*\{\s*ensureOwnerHistoricalOrdersLoaded\(\)/);
    assert.match(js, /ensureReportChannelAuditsLoaded/);
    assert.match(js, /openChannelAuditBillModal/);
    assert.match(js, /if \(options\?\.readOnly\)[\s\S]*btn-owner-modal-cod-block[\s\S]*btn-owner-modal-return-kitchen/);

    // No setInterval added inside Reports audit fetching
    assert.doesNotMatch(js, /setInterval\s*\([^)]*ensureReportChannelAuditsLoaded/);

    // CSS includes 4-channel bar, channel badge styles, and print suppression
    assert.match(css, /\.report-channel-bars/);
    assert.match(css, /\.rep-ch-badge\.ch-dine-in/);
    assert.match(css, /@media\s+print\s*\{[\s\S]*\.report-channel-bar-wrap/);
  });
});
