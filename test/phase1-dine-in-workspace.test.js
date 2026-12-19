import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { createAdminToken } from '../functions/api/_auth.js';
import { onRequest as cfDineInHandler } from '../functions/api/dine-in.js';
import nodeDineInHandler from '../api/dine-in.js';
import * as cfMath from '../functions/api/_dineIn.js';
import * as nodeMath from '../api/_dineIn.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, '..');

function readFile(rel) {
  return fs.readFileSync(path.join(ROOT, rel), 'utf8');
}

function createInMemoryDineInSb(seed = {}) {
  let seqId = 1;
  let kotSeq = 100;
  const db = {
    dine_in_sections: structuredClone(seed.dine_in_sections || [
      { id: 'sec-main', name: 'Main Hall', description: 'Primary hall', sort_order: 1, is_active: true, created_at: '2026-12-18T00:00:00Z' },
      { id: 'sec-ac', name: 'A/C Section', description: 'A/C hall', sort_order: 2, is_active: true, created_at: '2026-12-18T00:00:00Z' }
    ]),
    dine_in_tables: structuredClone(seed.dine_in_tables || [
      { id: 'tbl-t1', section_id: 'sec-main', table_number: 'T1', capacity: 4, status: 'free', active_session_id: null, sort_order: 1, is_active: true },
      { id: 'tbl-ac1', section_id: 'sec-ac', table_number: 'AC-1', capacity: 4, status: 'free', active_session_id: null, sort_order: 1, is_active: true }
    ]),
    dine_in_menu_overrides: structuredClone(seed.dine_in_menu_overrides || []),
    dine_in_charge_settings: structuredClone(seed.dine_in_charge_settings || [
      { ...cfMath.DEFAULT_DINE_IN_CHARGE_SETTINGS }
    ]),
    dine_in_sessions: structuredClone(seed.dine_in_sessions || []),
    dine_in_kot_batches: structuredClone(seed.dine_in_kot_batches || []),
    dine_in_kot_items: structuredClone(seed.dine_in_kot_items || []),
    dishes: structuredClone(seed.dishes || [
      { id: 'dish-biryani', name: 'Chicken Dum Biryani', price: 340, category: 'biryani', in_stock: true },
      { id: 'dish-tikka', name: 'Paneer Tikka', price: 280, category: 'tandoor', in_stock: true },
      { id: 'dish-lassi', name: 'Sweet Lassi', price: 90, category: 'beverages', in_stock: true }
    ])
  };

  function makeQuery(table) {
    let op = 'select';
    let payload = null;
    let filters = [];
    let orderBys = [];
    let wantSingle = false;
    let wantMaybeSingle = false;
    let wantHead = false;
    let wantCount = false;

    const applyFilters = (rows) => rows.filter(r => filters.every(f => {
      if (f.type === 'eq') return r[f.col] === f.val;
      if (f.type === 'in') return f.vals.includes(r[f.col]);
      if (f.type === 'not_null') return r[f.col] !== null && r[f.col] !== undefined;
      return true;
    }));

    const execute = async () => {
      const tableRows = db[table];
      if (!tableRows) {
        return { data: null, error: { code: '42P01', message: `relation "public.${table}" does not exist` } };
      }

      if (op === 'select') {
        let rows = applyFilters([...tableRows]);
        if (orderBys.length > 0) {
          rows.sort((a, b) => {
            for (const o of orderBys) {
              const av = a[o.col];
              const bv = b[o.col];
              if (av === bv) continue;
              if (av === undefined || av === null) return 1;
              if (bv === undefined || bv === null) return -1;
              const cmp = av < bv ? -1 : 1;
              return o.asc ? cmp : -cmp;
            }
            return 0;
          });
        }
        const totalCount = rows.length;
        if (wantHead) return { data: null, count: wantCount ? totalCount : null, error: null };
        if (wantSingle) {
          if (rows.length === 0) return { data: null, error: { code: 'PGRST116', message: 'No rows' } };
          return { data: structuredClone(rows[0]), error: null };
        }
        if (wantMaybeSingle) {
          return { data: rows[0] ? structuredClone(rows[0]) : null, error: null };
        }
        return { data: structuredClone(rows), count: wantCount ? totalCount : null, error: null };
      }

      if (op === 'insert') {
        const items = (Array.isArray(payload) ? payload : [payload]).map(row => {
          const id = row.id || `${table}-${seqId++}`;
          const rec = {
            created_at: new Date().toISOString(),
            ...structuredClone(row),
            id
          };
          if (table === 'dine_in_kot_batches' && !rec.kot_number) {
            rec.kot_number = ++kotSeq;
          }
          return rec;
        });
        // Check unique constraints on sections.name / tables.table_number / overrides.menu_item_id
        for (const rec of items) {
          if (table === 'dine_in_sections' && tableRows.some(r => r.name === rec.name)) {
            return { data: null, error: { code: '23505', message: 'duplicate key' } };
          }
          if (table === 'dine_in_tables' && tableRows.some(r => r.table_number === rec.table_number)) {
            return { data: null, error: { code: '23505', message: 'duplicate key' } };
          }
        }
        tableRows.push(...items);
        if (wantSingle || wantMaybeSingle) return { data: structuredClone(items[0]), error: null };
        return { data: structuredClone(items), error: null };
      }

      if (op === 'upsert') {
        const items = Array.isArray(payload) ? payload : [payload];
        const conflictKey = table === 'dine_in_menu_overrides' ? 'menu_item_id' : 'id';
        const out = [];
        for (const item of items) {
          const idx = tableRows.findIndex(r => r[conflictKey] === item[conflictKey]);
          if (idx >= 0) {
            tableRows[idx] = { ...tableRows[idx], ...structuredClone(item) };
            out.push(tableRows[idx]);
          } else {
            const rec = { id: item.id || `${table}-${seqId++}`, ...structuredClone(item) };
            tableRows.push(rec);
            out.push(rec);
          }
        }
        if (wantSingle || wantMaybeSingle) return { data: structuredClone(out[0]), error: null };
        return { data: structuredClone(out), error: null };
      }

      if (op === 'update') {
        const matched = applyFilters(tableRows);
        for (const row of matched) {
          Object.assign(row, structuredClone(payload));
        }
        if (wantSingle || wantMaybeSingle) {
          return { data: matched[0] ? structuredClone(matched[0]) : null, error: null };
        }
        return { data: structuredClone(matched), error: null };
      }

      if (op === 'delete') {
        const toKeep = [];
        const deleted = [];
        for (const r of tableRows) {
          if (applyFilters([r]).length > 0) deleted.push(r);
          else toKeep.push(r);
        }
        db[table] = toKeep;
        return { data: structuredClone(deleted), error: null };
      }
      return { data: null, error: null };
    };

    const builder = {
      select(_cols, opts) {
        if (opts?.head) wantHead = true;
        if (opts?.count) wantCount = true;
        return builder;
      },
      insert(rows) { op = 'insert'; payload = rows; return builder; },
      upsert(rows) { op = 'upsert'; payload = rows; return builder; },
      update(patch) { op = 'update'; payload = patch; return builder; },
      delete() { op = 'delete'; return builder; },
      eq(col, val) { filters.push({ type: 'eq', col, val }); return builder; },
      in(col, vals) { filters.push({ type: 'in', col, vals: Array.isArray(vals) ? vals : [] }); return builder; },
      not(col, opName, val) {
        if (opName === 'is' && val === null) filters.push({ type: 'not_null', col });
        return builder;
      },
      order(col, opts = {}) { orderBys.push({ col, asc: opts.ascending !== false }); return builder; },
      single() { wantSingle = true; return execute(); },
      maybeSingle() { wantMaybeSingle = true; return execute(); },
      then(resolve, reject) { return execute().then(resolve, reject); }
    };
    return builder;
  }

  return {
    db,
    from(table) {
      return makeQuery(table);
    }
  };
}

function makeNodeRes() {
  return {
    statusCode: 200,
    headers: {},
    body: null,
    setHeader(k, v) { this.headers[k] = v; },
    status(c) { this.statusCode = c; return this; },
    json(b) { this.body = b; return this; },
    end() { return this; }
  };
}

describe('PHASE 1: 3-MODE SWITCHER + FULL DINE-IN WORKSPACE', () => {
  test('1. Migration 36 SQL, Rollback 36 SQL, and Dual-API file parity', () => {
    const mig = readFile('supabase_migration_36_dine_in_architecture.sql');
    const rb = readFile('supabase_rollback_36_dine_in_architecture.sql');

    for (const tbl of [
      'dine_in_sections',
      'dine_in_tables',
      'dine_in_menu_overrides',
      'dine_in_charge_settings',
      'dine_in_sessions',
      'dine_in_kot_batches',
      'dine_in_kot_items'
    ]) {
      assert.match(mig, new RegExp(`CREATE TABLE IF NOT EXISTS public\\.${tbl}`, 'i'), `Missing ${tbl} in migration 36`);
      assert.match(rb, new RegExp(`DROP TABLE IF EXISTS public\\.${tbl}`, 'i'), `Missing ${tbl} drop in rollback 36`);
    }

    assert.match(mig, /menu_item_id TEXT NOT NULL UNIQUE REFERENCES public\.dishes\(id\)/i, 'menu_item_id must match dishes.id TEXT PK');
    assert.match(mig, /'Main Hall'/);
    assert.match(mig, /'A\/C Section'/);
    assert.match(mig, /ON CONFLICT .* DO NOTHING/i);
    assert.match(mig, /ALTER PUBLICATION supabase_realtime ADD TABLE public\.dine_in_tables/);
    assert.match(mig, /ALTER PUBLICATION supabase_realtime ADD TABLE public\.dine_in_sessions/);
    assert.match(mig, /ALTER PUBLICATION supabase_realtime ADD TABLE public\.dine_in_kot_batches/);
    assert.doesNotMatch(mig, /ALTER TABLE public\.orders/i, 'Migration 36 must never alter existing Delivery orders table');

    assert.equal(readFile('functions/api/_dineIn.js'), readFile('api/_dineIn.js'), 'Pure Dine-In math module must have byte-for-byte parity');
    assert.equal(readFile('functions/api/_dineInService.js'), readFile('api/_dineInService.js'), 'Dine-In service module must have byte-for-byte parity');

    const viteCfg = readFile('vite.config.js');
    const workerJs = readFile('worker.js');
    assert.match(viteCfg, /'\/api\/dine-in':\s*'dine-in\.js'/);
    assert.match(workerJs, /'\/api\/dine-in':\s*dineIn/);
  });

  test('2. Authoritative GST, Service Charge, Custom Extra Charges & Round-Off Math', () => {
    const sample = [
      { item_name: 'Biryani', unit_price: 340, qty: 1 },
      { item_name: 'Pepper Fry', unit_price: 330, qty: 2 }
    ]; // ₹1,000 total

    // Regular 5% Exclusive
    const b1 = cfMath.calculateDineInBill(sample, {
      gst_enabled: true,
      gst_scheme: 'regular_5',
      gst_mode: 'exclusive',
      service_charge_enabled: false,
      extra_charges: [],
      auto_round_off: true
    });
    assert.equal(b1.documentTitle, 'TAX INVOICE');
    assert.equal(b1.subtotal, 1000);
    assert.equal(b1.cgst, 25);
    assert.equal(b1.sgst, 25);
    assert.equal(b1.grandTotal, 1050);

    // Specified Hotel 18% Exclusive
    const b2 = cfMath.calculateDineInBill(sample, {
      gst_enabled: true,
      gst_scheme: 'specified_18',
      gst_mode: 'exclusive'
    });
    assert.equal(b2.cgst, 90);
    assert.equal(b2.sgst, 90);
    assert.equal(b2.grandTotal, 1180);

    // Regular 5% Inclusive back-calculation (₹1,000 => ₹952.38 + ₹23.81 + ₹23.81)
    const b3 = cfMath.calculateDineInBill(sample, {
      gst_enabled: true,
      gst_scheme: 'regular_5',
      gst_mode: 'inclusive'
    });
    assert.equal(b3.subtotal, 952.38);
    assert.equal(b3.cgst, 23.81);
    assert.equal(b3.sgst, 23.81);
    assert.equal(b3.grandTotal, 1000);

    // Composition Scheme (0% — Bill of Supply)
    const b4 = cfMath.calculateDineInBill(sample, {
      gst_enabled: true,
      gst_scheme: 'composition',
      gst_mode: 'exclusive'
    });
    assert.equal(b4.documentTitle, 'BILL OF SUPPLY');
    assert.equal(b4.cgst, 0);
    assert.equal(b4.sgst, 0);
    assert.equal(b4.grandTotal, 1000);

    // Service Charge + Taxable Flat Extra + Non-Taxable Flat Extra + Round-Off
    const b5 = cfMath.calculateDineInBill(sample, {
      gst_enabled: true,
      gst_scheme: 'regular_5',
      gst_mode: 'exclusive',
      service_charge_enabled: true,
      service_charge_percent: 5,
      service_charge_removable: true,
      extra_charges: [
        { id: 'c1', label: 'A/C Charge', type: 'flat', value: 100, taxable: true, enabled: true },
        { id: 'c2', label: 'Water', type: 'flat', value: 20, taxable: false, enabled: true }
      ],
      auto_round_off: true
    });
    // Taxable = 1000 + 50 (SC) + 100 (taxable A/C) = 1150 => CGST 28.75, SGST 28.75 => 57.50
    // Pre-round = 1000 + 50 + 120 + 57.50 = 1227.50 -> roundOff +0.50 -> grandTotal 1228
    assert.equal(b5.serviceCharge, 50);
    assert.equal(b5.extraChargesTotal, 120);
    assert.equal(b5.cgst, 28.75);
    assert.equal(b5.sgst, 28.75);
    assert.equal(b5.grandTotal, 1228);

    // Guest-requested Service Charge waiver
    const b5Waived = cfMath.calculateDineInBill(sample, {
      gst_enabled: true,
      gst_scheme: 'regular_5',
      gst_mode: 'exclusive',
      service_charge_enabled: true,
      service_charge_percent: 5,
      service_charge_removable: true
    }, { serviceChargeWaived: true });
    assert.equal(b5Waived.serviceCharge, 0);
    assert.equal(b5Waived.grandTotal, 1050);

    assert.equal(nodeMath.calculateDineInBill(sample, b5).grandTotal, cfMath.calculateDineInBill(sample, b5).grandTotal);
  });

  test('3. Dual-API /api/dine-in enforces auth and completes full Table -> KOT -> Bill -> Settle lifecycle without altering Delivery dishes', async () => {
    const sb = createInMemoryDineInSb();
    const env = {
      NODE_ENV: 'test',
      SESSION_SECRET: 'test-session-secret-0123456789abcdef012345',
      SUPABASE_URL: 'https://example.supabase.co',
      SUPABASE_SERVICE_ROLE_KEY: 'test-service-key'
    };
    const prevNodeEnv = process.env.NODE_ENV;
    const prevSecret = process.env.SESSION_SECRET;
    process.env.NODE_ENV = 'test';
    process.env.SESSION_SECRET = env.SESSION_SECRET;

    try {
      const adminToken = createAdminToken(undefined, 'admin', env);
      const riderToken = createAdminToken(undefined, 'rider', env, { riderPin: '3141' });

    // Unauthenticated rejected
    const unauthRes = await cfDineInHandler({
      request: new Request('http://localhost:5173/api/dine-in', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'bootstrap' })
      }),
      env,
      sb
    });
    assert.equal(unauthRes.status, 401);

    // Rider rejected
    const riderRes = await cfDineInHandler({
      request: new Request('http://localhost:5173/api/dine-in', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${riderToken}` },
        body: JSON.stringify({ action: 'bootstrap' })
      }),
      env,
      sb
    });
    assert.equal(riderRes.status, 401);

    // Save Dine-In price override & station via Node handler — Delivery dish.price must remain untouched!
    const ovReq = {
      method: 'POST',
      url: '/api/dine-in',
      headers: { host: 'localhost:5173', authorization: `Bearer ${adminToken}` },
      body: {
        action: 'save_menu_override',
        override: { menu_item_id: 'dish-tikka', dine_in_price: 310, is_available_dine_in: true, kot_station: 'Tandoor' }
      },
      sb
    };
    const ovRes = makeNodeRes();
    await nodeDineInHandler(ovReq, ovRes);
    assert.equal(ovRes.statusCode, 200);
    assert.equal(ovRes.body.override.dine_in_price, 310);
    assert.equal(sb.db.dishes.find(d => d.id === 'dish-tikka').price, 280, 'Delivery master dish price must NEVER change');

    // Fire KOT with items across 2 stations (Tandoor + Beverages) via CF handler
    const kotRes = await cfDineInHandler({
      request: new Request('http://localhost:5173/api/dine-in', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminToken}` },
        body: JSON.stringify({
          action: 'fire_kot',
          tableId: 'tbl-ac1',
          items: [
            { menuItemId: 'dish-tikka', qty: 2, notes: 'Less spicy' },
            { menuItemId: 'dish-lassi', qty: 1, notes: '' }
          ]
        })
      }),
      env,
      sb
    });
    assert.equal(kotRes.status, 200);
    const kotBody = await kotRes.json();
    assert.equal(kotBody.table.status, 'occupied');
    assert.equal(kotBody.createdBatches.length, 2, 'Items from Tandoor and Beverages must create 2 station KOT batches');
    // 2 * 310 (override) + 1 * 90 (base) = 710; 5% GST = 35.50 => 745.50 => rounded 746
    assert.equal(kotBody.bill.subtotal, 710);
    assert.equal(kotBody.bill.grandTotal, 746);

    // Generate Bill
    const billRes = await cfDineInHandler({
      request: new Request('http://localhost:5173/api/dine-in', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminToken}` },
        body: JSON.stringify({ action: 'generate_bill', tableId: 'tbl-ac1', sessionId: kotBody.session.id })
      }),
      env,
      sb
    });
    assert.equal(billRes.status, 200);
    const billBody = await billRes.json();
    assert.equal(billBody.table.status, 'billed');
    assert.match(billBody.session.invoice_number, /^SMM-DIN-\d{4}$/);

    // Settle via Split Payment (Cash + UPI) -> frees table!
    const settleReq = {
      method: 'POST',
      url: '/api/dine-in',
      headers: { host: 'localhost:5173', authorization: `Bearer ${adminToken}` },
      body: {
        action: 'settle_session',
        sessionId: kotBody.session.id,
        tableId: 'tbl-ac1',
        paymentMode: 'split',
        paymentDetails: { cashAmount: 400, upiAmount: 346 }
      },
      sb
    };
    const settleRes = makeNodeRes();
    await nodeDineInHandler(settleReq, settleRes);
    assert.equal(settleRes.statusCode, 200);
    assert.equal(settleRes.body.session.status, 'settled');
    assert.equal(settleRes.body.table.status, 'free');
    assert.equal(settleRes.body.table.active_session_id, null);

    // Bulk Sync All Prices from Delivery resets custom override back to null without touching Delivery dishes
    const syncRes = await cfDineInHandler({
      request: new Request('http://localhost:5173/api/dine-in', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminToken}` },
        body: JSON.stringify({ action: 'sync_all_prices_from_delivery' })
      }),
      env,
      sb
    });
    assert.equal(syncRes.status, 200);
    assert.equal(sb.db.dine_in_menu_overrides[0].dine_in_price, null);
    assert.equal(sb.db.dishes.find(d => d.id === 'dish-tikka').price, 280);
    } finally {
      if (prevNodeEnv === undefined) delete process.env.NODE_ENV; else process.env.NODE_ENV = prevNodeEnv;
      if (prevSecret === undefined) delete process.env.SESSION_SECRET; else process.env.SESSION_SECRET = prevSecret;
    }
  });

  test('4. UI Wiring, Zero Polling, Zero Direct supabase.from, and Background Delivery Alert Guards', () => {
    const adminHtml = readFile('admin.html');
    const adminJs = readFile('admin.js');
    const adminDineInJs = readFile('adminDineIn.js');
    const dataServiceJs = readFile('dataService.js');

    // Top 3-mode switcher & sidebar tabs
    for (const id of [
      'admin-workspace-switcher',
      'ws-btn-delivery',
      'ws-btn-dine-in',
      'ws-btn-parcel',
      'ws-badge-delivery',
      'ws-badge-dinein',
      'admin-capsule-delivery',
      'admin-capsule-dinein',
      'capsule-btn-dinein-tables',
      'capsule-btn-dinein-menu',
      'capsule-btn-dinein-gst',
      'view-dinein-tables',
      'view-dinein-menu',
      'view-dinein-gst',
      'view-parcel',
      'di-table-drawer-backdrop',
      'di-live-bill-preview'
    ]) {
      assert.ok(adminHtml.includes(`id="${id}"`), `admin.html must expose #${id}`);
    }

    // Dine-In sidebar tab order: Tables -> Menu -> GST & Charges
    const diNavStart = adminHtml.indexOf('id="admin-capsule-dinein"');
    const diNavEnd = adminHtml.indexOf('</nav>', diNavStart);
    const diNavHtml = adminHtml.slice(diNavStart, diNavEnd);
    const idxTables = diNavHtml.indexOf('capsule-btn-dinein-tables');
    const idxMenu = diNavHtml.indexOf('capsule-btn-dinein-menu');
    const idxGst = diNavHtml.indexOf('capsule-btn-dinein-gst');
    assert.ok(idxTables !== -1 && idxMenu > idxTables && idxGst > idxMenu, 'Dine-In sidebar must stack Tables, Menu, GST & Charges in exact order');

    // Workspace persistence & cross-mode Delivery toast
    assert.match(adminJs, /WORKSPACE_STORAGE_KEY\s*=\s*['"]admin_active_workspace['"]/);
    assert.match(adminJs, /actionLabel:\s*['"]Switch to Delivery['"]/);
    assert.match(adminJs, /wsBadgeDelivery\.textContent\s*=\s*String\(activeCount\)/);

    // Strict security & zero polling checks on Dine-In client modules
    assert.doesNotMatch(adminDineInJs, /supabase\s*\.from\(/, 'adminDineIn.js must never call supabase.from(...)');
    assert.doesNotMatch(adminDineInJs, /setInterval\s*\(/, 'adminDineIn.js must use zero setInterval polling');
    assert.match(dataServiceJs, /dataService\.setupDineInRealtime\s*=/, 'dataService.js must expose Supabase Realtime Dine-In subscription');
  });
});
