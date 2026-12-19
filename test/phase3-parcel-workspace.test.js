import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { createAdminToken } from '../functions/api/_auth.js';
import { onRequest as cfParcelHandler } from '../functions/api/parcel.js';
import nodeParcelHandler from '../api/parcel.js';
import { onRequest as cfDineInHandler } from '../functions/api/dine-in.js';
import * as cfParcelMath from '../functions/api/_parcel.js';
import * as nodeParcelMath from '../api/_parcel.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, '..');

function readFile(rel) {
  return fs.readFileSync(path.join(ROOT, rel), 'utf8');
}

function createPhase3MockSb({ withRpc = false } = {}) {
  let seqId = 1;
  let tokenSeq = 0;
  let invSeq = 0;

  const db = {
    categories: [
      { id: 'cat-biryani', name: 'Biryanis', slug: 'biryani', emoji: '🍚', sort_order: 1, image: 'https://cdn.example/biryani.jpg' },
      { id: 'cat-tandoor', name: 'Tandoor Starters', slug: 'tandoor', emoji: '🔥', sort_order: 2, image: '' }
    ],
    dishes: [
      {
        id: 'dish-biryani',
        name: 'Chicken Dum Biryani',
        category: 'biryani',
        price: 340,
        diet: 'Non-Veg',
        image: 'https://cdn.example/ch-biryani.jpg',
        in_stock: true,
        sort_order: 1
      },
      {
        id: 'dish-tikka',
        name: 'Paneer Tikka',
        category: 'tandoor',
        price: 280,
        diet: 'Veg',
        image: 'https://cdn.example/tikka.jpg',
        in_stock: true,
        sort_order: 2
      }
    ],
    dine_in_sections: [{ id: 'sec-1', name: 'Main Hall', sort_order: 1, is_active: true }],
    dine_in_tables: [],
    dine_in_sessions: [],
    dine_in_categories: [
      { id: 'dicat-1', name: 'Beverages', slug: 'beverages', emoji: '🥤', sort_order: 3, is_active: true }
    ],
    dine_in_menu_items: [
      {
        id: 'di-water',
        category_id: 'dicat-1',
        name: 'Mineral Water 1L',
        price: 30,
        diet: 'Veg',
        kot_station: 'Beverages',
        is_available: true,
        sort_order: 1
      }
    ],
    orders: [],
    parcel_categories: [],
    parcel_menu_items: [],
    parcel_charge_settings: [{ ...cfParcelMath.DEFAULT_PARCEL_CHARGE_SETTINGS, upi_id: 'smmtaj@okaxis' }],
    parcel_orders: [],
    parcel_order_items: []
  };

  function makeQuery(table) {
    let op = 'select';
    let payload = null;
    const filters = [];
    const orderBys = [];
    let wantSingle = false;
    let wantMaybeSingle = false;
    let wantHead = false;
    let wantCount = false;

    const applyFilters = (rows) => rows.filter(r => filters.every(f => {
      if (f.type === 'eq') return r[f.col] === f.val;
      if (f.type === 'neq') return r[f.col] !== f.val;
      if (f.type === 'in') return f.vals.includes(r[f.col]);
      if (f.type === 'not_null') return r[f.col] !== null && r[f.col] !== undefined;
      if (f.type === 'gte') return r[f.col] !== undefined && r[f.col] !== null && String(r[f.col]) >= String(f.val);
      if (f.type === 'lte') return r[f.col] !== undefined && r[f.col] !== null && String(r[f.col]) <= String(f.val);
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
          const rec = {
            created_at: new Date().toISOString(),
            ...structuredClone(row),
            id: row.id || `${table}-${seqId++}`
          };
          tableRows.push(rec);
          return rec;
        });
        if (wantSingle || wantMaybeSingle) return { data: structuredClone(items[0]), error: null };
        return { data: structuredClone(items), error: null };
      }

      if (op === 'upsert') {
        const items = Array.isArray(payload) ? payload : [payload];
        const out = [];
        for (const item of items) {
          const key = item.id !== undefined ? 'id' : Object.keys(item)[0];
          const idx = tableRows.findIndex(r => r[key] === item[key]);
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
        for (const row of matched) Object.assign(row, structuredClone(payload));
        if (wantSingle || wantMaybeSingle) return { data: matched[0] ? structuredClone(matched[0]) : null, error: null };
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
      neq(col, val) { filters.push({ type: 'neq', col, val }); return builder; },
      in(col, vals) { filters.push({ type: 'in', col, vals: Array.isArray(vals) ? vals : [] }); return builder; },
      not(col, opName, val) { if (opName === 'is' && val === null) filters.push({ type: 'not_null', col }); return builder; },
      gte(col, val) { filters.push({ type: 'gte', col, val }); return builder; },
      lte(col, val) { filters.push({ type: 'lte', col, val }); return builder; },
      order(col, opts = {}) { orderBys.push({ col, asc: opts.ascending !== false }); return builder; },
      single() { wantSingle = true; return execute(); },
      maybeSingle() { wantMaybeSingle = true; return execute(); },
      then(resolve, reject) { return execute().then(resolve, reject); }
    };
    return builder;
  }

  const client = {
    db,
    from(table) {
      return makeQuery(table);
    }
  };

  if (withRpc) {
    client.rpc = async (fnName, params) => {
      if (fnName === 'create_parcel_order') {
        const cfg = cfParcelMath.sanitizeParcelChargeSettings(db.parcel_charge_settings[0]);
        const bill = cfParcelMath.calculateParcelBill(params.p_items_json || [], cfg, {
          parcelFeeEnabled: params.p_parcel_fee_enabled,
          parcelFeeMode: params.p_parcel_fee_mode,
          parcelFeeAmount: params.p_parcel_fee_amount
        });
        const tok = ++tokenSeq;
        const ord = {
          id: `prc-ord-${seqId++}`,
          token_number: tok,
          order_code: cfParcelMath.formatParcelCode(tok),
          invoice_number: null,
          customer_name: params.p_customer_name || null,
          customer_phone: params.p_customer_phone || null,
          status: 'pending',
          payment_status: 'unpaid',
          subtotal: bill.subtotal,
          parcel_fee_mode: bill.parcelFeeMode,
          parcel_fee_rate: bill.parcelFeeRate,
          parcel_fee_total: bill.parcelFeeTotal,
          parcel_fee_taxable: bill.parcelFeeTaxable,
          extra_charges_total: bill.extraChargesTotal,
          cgst: bill.cgst,
          sgst: bill.sgst,
          discount_amount: 0,
          round_off: bill.roundOff,
          grand_total: bill.grandTotal,
          out_of_stock_items: [],
          created_at: new Date().toISOString()
        };
        db.parcel_orders.push(ord);
        const createdItems = [];
        for (const raw of params.p_items_json || []) {
          const item = {
            id: `prc-it-${seqId++}`,
            parcel_order_id: ord.id,
            menu_item_id: raw.menu_item_id || null,
            item_name: raw.item_name,
            unit_price: raw.unit_price,
            qty: raw.qty,
            notes: raw.notes || null,
            kot_station: raw.kot_station || 'Main Kitchen',
            item_status: 'pending',
            created_at: new Date().toISOString()
          };
          db.parcel_order_items.push(item);
          createdItems.push(item);
        }
        return { data: { order: structuredClone(ord), items: structuredClone(createdItems) }, error: null };
      }
      if (fnName === 'generate_parcel_bill') {
        const ord = db.parcel_orders.find(o => o.id === params.p_order_id);
        if (!ord) return { data: null, error: { message: 'Parcel order not found' } };
        const cfg = cfParcelMath.sanitizeParcelChargeSettings(db.parcel_charge_settings[0]);
        const items = db.parcel_order_items.filter(i => i.parcel_order_id === ord.id && i.item_status !== 'rejected');
        const bill = cfParcelMath.calculateParcelBill(items, cfg, {
          discountAmount: params.p_discount_amount,
          parcelFeeEnabled: ord.parcel_fee_mode !== 'none',
          parcelFeeMode: ord.parcel_fee_mode || 'none',
          parcelFeeAmount: ord.parcel_fee_rate,
          parcelFeeTaxable: ord.parcel_fee_taxable
        });
        ord.invoice_number = ord.invoice_number || cfParcelMath.formatParcelInvoiceNumber(cfg.invoice_prefix, ++invSeq);
        ord.billed_at = ord.billed_at || new Date().toISOString();
        ord.discount_amount = bill.discountAmount;
        ord.discount_reason = params.p_discount_reason || null;
        ord.subtotal = bill.subtotal;
        ord.parcel_fee_total = bill.parcelFeeTotal;
        ord.cgst = bill.cgst;
        ord.sgst = bill.sgst;
        ord.round_off = bill.roundOff;
        ord.grand_total = bill.grandTotal;
        return { data: { order: structuredClone(ord), items: structuredClone(items) }, error: null };
      }
      if (fnName === 'settle_parcel_bill') {
        const ord = db.parcel_orders.find(o => o.id === params.p_order_id);
        if (!ord) return { data: null, error: { message: 'Parcel order not found' } };
        if (!ord.invoice_number) {
          await client.rpc('generate_parcel_bill', {
            p_order_id: ord.id,
            p_discount_amount: ord.discount_amount || 0,
            p_discount_reason: ord.discount_reason || null
          });
        }
        if (params.p_payment_mode === 'split') {
          const cashAmt = Number(params.p_payment_split?.cash || 0);
          const upiAmt = Number(params.p_payment_split?.upi || 0);
          if (Math.abs((cashAmt + upiAmt) - Number(ord.grand_total || 0)) > 0.01) {
            return { data: null, error: { message: 'Split amounts must equal grand total' } };
          }
        }
        ord.payment_status = 'paid';
        ord.payment_mode = params.p_payment_mode;
        ord.payment_split = params.p_payment_mode === 'split' ? params.p_payment_split : null;
        ord.settled_at = ord.settled_at || new Date().toISOString();
        if (params.p_mark_collected) {
          ord.status = 'collected';
          ord.collected_at = ord.collected_at || new Date().toISOString();
        }
        return { data: { order: structuredClone(ord) }, error: null };
      }
      if (fnName === 'reject_parcel_order') {
        const ord = db.parcel_orders.find(o => o.id === params.p_order_id);
        if (!ord) return { data: null, error: { message: 'Parcel order not found' } };
        ord.status = 'rejected';
        ord.rejection_reason = params.p_reason || 'Item Out of Stock';
        ord.out_of_stock_items = params.p_out_of_stock_items || [];
        ord.rejected_at = new Date().toISOString();
        for (const it of db.parcel_order_items) {
          if (it.parcel_order_id === ord.id) it.item_status = 'rejected';
        }
        const disabledIds = [];
        if (params.p_mark_items_unavailable !== false) {
          for (const oos of ord.out_of_stock_items) {
            const mi = db.parcel_menu_items.find(m => m.id === oos.menu_item_id);
            if (mi) {
              mi.is_available = false;
              disabledIds.push(mi.id);
            }
          }
        }
        return { data: { order: structuredClone(ord), disabled_menu_item_ids: disabledIds }, error: null };
      }
      return { data: null, error: { code: '42883', message: 'function does not exist' } };
    };
  }

  return client;
}

describe('PHASE 3: PARCEL WORKSPACE (ORDERS | MENU | GST & CHARGES | BILL IT) & LIVE KDS', () => {
  test('1. Migration 39 & Rollback 39 SQL, Dual-API Parity, and /api/parcel Routing', () => {
    const mig = readFile('supabase_migration_39_parcel_workspace.sql');
    const rb = readFile('supabase_rollback_39_parcel_workspace.sql');

    assert.match(mig, /CREATE TABLE IF NOT EXISTS public\.parcel_categories/i);
    assert.match(mig, /CREATE TABLE IF NOT EXISTS public\.parcel_menu_items/i);
    assert.match(mig, /CREATE TABLE IF NOT EXISTS public\.parcel_charge_settings/i);
    assert.match(mig, /parcel_fee_mode TEXT NOT NULL DEFAULT 'per_order'/i);
    assert.match(mig, /CREATE TABLE IF NOT EXISTS public\.parcel_orders/i);
    assert.match(mig, /CREATE TABLE IF NOT EXISTS public\.parcel_order_items/i);
    assert.match(mig, /CREATE SEQUENCE IF NOT EXISTS public\.parcel_invoice_seq/i);
    assert.match(mig, /CREATE OR REPLACE FUNCTION public\.create_parcel_order/i);
    assert.match(mig, /CREATE OR REPLACE FUNCTION public\.generate_parcel_bill/i);
    assert.match(mig, /CREATE OR REPLACE FUNCTION public\.settle_parcel_bill/i);
    assert.match(mig, /CREATE OR REPLACE FUNCTION public\.reject_parcel_order/i);
    assert.match(mig, /ALTER TABLE public\.parcel_orders REPLICA IDENTITY FULL/i);
    assert.match(mig, /ALTER PUBLICATION supabase_realtime ADD TABLE public\.parcel_orders/i);
    assert.doesNotMatch(mig, /ALTER TABLE public\.(orders|dishes|categories|dine_in_tables|dine_in_menu_items)\s+(ADD|DROP|RENAME)/i);

    assert.match(rb, /DROP FUNCTION IF EXISTS public\.reject_parcel_order/i);
    assert.match(rb, /DROP FUNCTION IF EXISTS public\.settle_parcel_bill/i);
    assert.match(rb, /DROP FUNCTION IF EXISTS public\.generate_parcel_bill/i);
    assert.match(rb, /DROP FUNCTION IF EXISTS public\.create_parcel_order/i);
    assert.match(rb, /DROP TABLE IF EXISTS public\.parcel_order_items/i);

    assert.equal(readFile('functions/api/_parcel.js'), readFile('api/_parcel.js'));
    assert.equal(readFile('functions/api/_parcelService.js'), readFile('api/_parcelService.js'));

    const viteCfg = readFile('vite.config.js');
    const workerJs = readFile('worker.js');
    assert.match(viteCfg, /'\/api\/parcel':\s*'parcel\.js'/);
    assert.match(workerJs, /'\/api\/parcel':\s*parcel/);
  });

  test('2. Authoritative Parcel Fee Math: Per Item vs Full Parcel vs Disabled, Inclusive/Exclusive GST & Round-Off', () => {
    const items = [
      { item_name: 'Biryani', unit_price: 340, qty: 2 },
      { item_name: 'Paneer Tikka', unit_price: 280, qty: 1 }
    ]; // Subtotal = 680 + 280 = 960, totalQty = 3

    // Per Item (₹10 x 3 = ₹30) + 5% Exclusive GST (taxable Parcel Fee): (960 + 30) * 5% = 49.50 -> 1039.50 -> round 1040 (+0.50)
    const perItemBill = cfParcelMath.calculateParcelBill(items, {
      gst_enabled: true,
      gst_scheme: 'regular_5',
      gst_mode: 'exclusive',
      parcel_fee_enabled: true,
      parcel_fee_mode: 'per_item',
      parcel_fee_amount: 10,
      parcel_fee_taxable: true,
      auto_round_off: true
    });
    assert.equal(perItemBill.subtotal, 960);
    assert.equal(perItemBill.totalQty, 3);
    assert.equal(perItemBill.parcelFeeTotal, 30);
    assert.equal(perItemBill.taxableValue, 990);
    assert.equal(perItemBill.totalGst, 49.5);
    assert.equal(perItemBill.grandTotal, 1040);

    // Full Parcel (₹20 flat once regardless of qty = ₹20) + Non-Taxable Parcel Fee + 5% Exclusive GST
    const perOrderBill = nodeParcelMath.calculateParcelBill(items, {
      gst_enabled: true,
      gst_scheme: 'regular_5',
      gst_mode: 'exclusive',
      parcel_fee_enabled: true,
      parcel_fee_mode: 'per_order',
      parcel_fee_amount: 20,
      parcel_fee_taxable: false,
      auto_round_off: true
    });
    assert.equal(perOrderBill.parcelFeeMode, 'per_order');
    assert.equal(perOrderBill.parcelFeeTotal, 20);
    assert.equal(perOrderBill.taxableValue, 960);
    assert.equal(perOrderBill.totalGst, 48); // 5% of 960
    assert.equal(perOrderBill.grandTotal, 1028);

    // Parcel Fee Disabled
    const offBill = cfParcelMath.calculateParcelBill(items, {
      parcel_fee_enabled: false,
      parcel_fee_mode: 'per_item',
      parcel_fee_amount: 50
    });
    assert.equal(offBill.parcelFeeTotal, 0);
    assert.equal(offBill.parcelFeeMode, 'none');
  });

  test('3. End-to-End Parcel Lifecycle: Auth, Copy (Delivery & Dine-In), Quick Fee Sync, KDS Bootstrap, Ready/Bill/Settle & Reject (CF + Node)', async () => {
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

    const sb = createPhase3MockSb({ withRpc: true });

    const callCf = async (payload, withAuth = true) => {
      const token = withAuth ? createAdminToken(undefined, 'admin', env) : '';
      const headers = { 'Content-Type': 'application/json' };
      if (token) headers.Authorization = `Bearer ${token}`;
      const res = await cfParcelHandler({
        request: new Request('http://localhost:5173/api/parcel', {
          method: 'POST',
          headers,
          body: JSON.stringify(payload)
        }),
        env,
        sb
      });
      return { status: res.status, data: await res.json() };
    };

    const callNode = async (payload, withAuth = true) => {
      const token = withAuth ? createAdminToken(undefined, 'admin', env) : '';
      const reqHeaders = { host: 'localhost:5173' };
      if (token) reqHeaders.authorization = `Bearer ${token}`;
      const res = {
        statusCode: 200,
        headers: {},
        body: null,
        setHeader() {},
        status(c) { this.statusCode = c; return this; },
        json(b) { this.body = b; return this; },
        end() { return this; }
      };
      await nodeParcelHandler({ method: 'POST', url: '/api/parcel', headers: reqHeaders, body: payload, sb }, res);
      return { status: res.statusCode, data: res.body };
    };

    try {
      // Unauthenticated request rejected
      const unauth = await callCf({ action: 'bootstrap' }, false);
      assert.equal(unauth.status, 401);

      // Copy from Delivery (Merge) -> 2 categories, 2 dishes; Delivery untouched
      const copyDel = await callCf({ action: 'copy_menu', sourceChannel: 'delivery', mode: 'merge' });
      assert.equal(copyDel.status, 200);
      assert.equal(copyDel.data.itemsAdded, 2);

      // Copy from Dine-In (Merge) -> adds Mineral Water 1L cleanly without duplicating Delivery items
      const copyDi = await callNode({ action: 'copy_menu', sourceChannel: 'dine-in', mode: 'merge' });
      assert.equal(copyDi.status, 200);
      assert.equal(copyDi.data.itemsAdded, 1);
      assert.equal(sb.db.parcel_menu_items.length, 3);

      // Modify price in Parcel Menu -> Delivery & Dine-In untouched
      const prcBiryani = sb.db.parcel_menu_items.find(i => i.name === 'Chicken Dum Biryani');
      const prcTikka = sb.db.parcel_menu_items.find(i => i.name === 'Paneer Tikka');
      await callCf({ action: 'update_menu_item_quick', id: prcBiryani.id, price: 360 });
      assert.equal(sb.db.dishes.find(d => d.id === 'dish-biryani').price, 340);

      // Quick Top Parcel Fee update (Per Item ₹12)
      const feeRes = await callNode({
        action: 'save_parcel_fee_quick',
        parcel_fee_enabled: true,
        parcel_fee_mode: 'per_item',
        parcel_fee_amount: 12
      });
      assert.equal(feeRes.status, 200);
      assert.equal(feeRes.data.settings.parcel_fee_mode, 'per_item');
      assert.equal(feeRes.data.settings.parcel_fee_amount, 12);

      // Create Parcel Order #1 (2x Chicken Biryani @360 + 1x Paneer Tikka @280 = 3 qty, Parcel Fee = ₹36)
      const ord1Res = await callCf({
        action: 'create_parcel_order',
        customerName: 'Rohan',
        items: [
          { menu_item_id: prcBiryani.id, qty: 2, notes: 'Less oil' },
          { menu_item_id: prcTikka.id, qty: 1 }
        ]
      });
      assert.equal(ord1Res.status, 200);
      assert.equal(ord1Res.data.order.order_code, 'PRC-001');
      assert.equal(ord1Res.data.order.parcel_fee_total, 36);
      assert.equal(ord1Res.data.order.status, 'pending');

      // /kitchen-in KDS bootstrap includes PRC-001 with zero financial price fields on items
      const token = createAdminToken(undefined, 'admin', env);
      const kdsRes = await cfDineInHandler({
        request: new Request('http://localhost:5173/api/dine-in', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
          body: JSON.stringify({ action: 'kitchen_in_bootstrap' })
        }),
        env,
        sb
      });
      const kdsJson = await kdsRes.json();
      assert.equal(kdsRes.status, 200);
      assert.equal(kdsJson.parcelOrders.length, 1);
      assert.equal(kdsJson.parcelOrders[0].token, 'PRC-001');
      assert.equal(kdsJson.parcelOrders[0].items.length, 2);

      // Kitchen marks Preparing -> Ready
      const prepRes = await callCf({ action: 'update_parcel_status', orderId: ord1Res.data.order.id, status: 'preparing' });
      assert.equal(prepRes.data.order.status, 'preparing');
      const readyRes = await callNode({ action: 'update_parcel_status', orderId: ord1Res.data.order.id, status: 'ready' });
      assert.equal(readyRes.data.order.status, 'ready');
      assert.ok(readyRes.data.order.ready_at);

      // Cashier Fires Bill -> assigns unbroken sequential invoice SMM-PRC-0001
      const billRes = await callCf({ action: 'generate_parcel_bill', orderId: ord1Res.data.order.id, discountAmount: 0 });
      assert.equal(billRes.status, 200);
      assert.equal(billRes.data.order.invoice_number, 'SMM-PRC-0001');

      // Cashier settles Split -> mismatched rejected 400; exact succeeds + marks Collected
      const gTotal = billRes.data.order.grand_total;
      const badSplit = await callCf({
        action: 'settle_parcel_bill',
        orderId: ord1Res.data.order.id,
        paymentMode: 'split',
        paymentSplit: { cash: 1, upi: 1 },
        markCollected: true
      });
      assert.equal(badSplit.status, 400);

      const goodSettle = await callNode({
        action: 'settle_parcel_bill',
        orderId: ord1Res.data.order.id,
        paymentMode: 'split',
        paymentSplit: { cash: 500, upi: round2Val(gTotal - 500) },
        markCollected: true
      });
      assert.equal(goodSettle.status, 200);
      assert.equal(goodSettle.data.order.payment_status, 'paid');
      assert.equal(goodSettle.data.order.status, 'collected');

      // Create Parcel Order #2 -> Kitchen rejects Paneer Tikka Out of Stock -> disables Paneer Tikka on Parcel Menu
      const ord2Res = await callCf({
        action: 'create_parcel_order',
        items: [{ menu_item_id: prcTikka.id, qty: 1 }]
      });
      assert.equal(ord2Res.status, 200);
      const rejRes = await callNode({
        action: 'reject_parcel_order',
        orderId: ord2Res.data.order.id,
        reason: 'Ingredients Finished',
        outOfStockItems: [{ menu_item_id: prcTikka.id, item_name: 'Paneer Tikka' }],
        markItemsUnavailable: true
      });
      assert.equal(rejRes.status, 200);
      assert.equal(rejRes.data.order.status, 'rejected');
      assert.equal(sb.db.parcel_menu_items.find(i => i.id === prcTikka.id).is_available, false);

      // Re-punching disabled Paneer Tikka fails cleanly (400)
      const oosOrder = await callCf({
        action: 'create_parcel_order',
        items: [{ menu_item_id: prcTikka.id, qty: 1 }]
      });
      assert.equal(oosOrder.status, 400);
      assert.match(oosOrder.data.error, /Out of Stock/i);
    } finally {
      process.env.NODE_ENV = prevNodeEnv;
      process.env.SESSION_SECRET = prevSecret;
    }
  });

  test('4. Admin UI Sidebar, Dual Parcel Fee Bars, Realtime Listeners, Zero Polling & KDS Parcel Reject Modal', () => {
    const adminHtml = readFile('admin.html');
    const adminParcelJs = readFile('adminParcel.js');
    const dataServiceJs = readFile('dataService.js');
    const kitchenInJs = readFile('src/kitchenIn/KitchenInApp.jsx');

    // 4-tab Parcel sidebar in exact order: Orders -> Menu -> GST & Charges -> Bill It
    const idxOrders = adminHtml.indexOf('capsule-btn-parcel-orders');
    const idxMenu = adminHtml.indexOf('capsule-btn-parcel-menu');
    const idxGst = adminHtml.indexOf('capsule-btn-parcel-gst');
    const idxBill = adminHtml.indexOf('capsule-btn-parcel-bill');
    assert.ok(idxOrders > 0 && idxOrders < idxMenu && idxMenu < idxGst && idxGst < idxBill);

    // Compact Top Parcel Fee Bars in BOTH Orders and Menu + Create Order / Order Subtabs
    assert.match(adminHtml, /id="prc-fee-quick-bar-orders"/);
    assert.match(adminHtml, /id="prc-fee-quick-bar-menu"/);
    assert.match(adminHtml, /data-prc-fee-mode="per_item"/);
    assert.match(adminHtml, /data-prc-fee-mode="per_order"/);
    assert.match(adminHtml, /id="prc-urgent-alert-banner"/);
    assert.match(adminHtml, /id="btn-prc-subtab-create"/);
    assert.match(adminHtml, /id="btn-prc-subtab-orders"/);
    assert.match(adminHtml, /id="prc-created-orders-list"/);
    assert.match(adminHtml, /id="prc-created-order-detail"/);

    // Zero polling, zero direct supabase.from in adminParcel.js, shared receipt reuse, valid role arg to ensureAdminToken
    assert.doesNotMatch(adminParcelJs, /\bsetInterval\s*\(/);
    assert.doesNotMatch(adminParcelJs, /supabase\s*\.from\(/);
    assert.match(adminParcelJs, /from '\.\/adminReceipt\.js'/);
    assert.match(adminParcelJs, /ensureAdminToken\s*\(\s*'admin'/);
    assert.doesNotMatch(adminParcelJs, /ensureAdminToken\s*\(\s*(?:true|false)\s*[,)]/);
    assert.match(adminParcelJs, /data-prc-change-status/);
    assert.match(adminParcelJs, /update_parcel_status/);
    assert.match(adminParcelJs, /ordersSubTab\s*=\s*'orders'/);
    assert.match(dataServiceJs, /dataService\.setupParcelRealtime\s*=/);
    assert.match(dataServiceJs, /table:\s*'parcel_orders'/);
    assert.match(dataServiceJs, /table:\s*'parcel_order_items'/);

    // Kitchen-In live Parcel wiring + Out-of-Stock Modal + zero setInterval + zero prices
    assert.match(kitchenInJs, /table:\s*'parcel_orders'/);
    assert.match(kitchenInJs, /table:\s*'parcel_order_items'/);
    assert.match(kitchenInJs, /reject_parcel_order/);
    assert.match(kitchenInJs, /Confirm Reject/);
    assert.doesNotMatch(kitchenInJs, /\bsetInterval\s*\(/);
    assert.doesNotMatch(kitchenInJs, /formatRs|₹/);

    // Parcel Orders view removes Paid/Unpaid clutter & provides direct Paid + Print Bill buttons
    assert.match(adminParcelJs, /data-prc-detail-mark-paid/);
    assert.match(adminParcelJs, /data-prc-detail-print-bill/);
    assert.match(adminParcelJs, /data-prc-detail-pay-mode/);
    assert.match(adminParcelJs, /handleCreatedOrderMarkPaid/);
    assert.match(adminParcelJs, /handleParcelPrintBillDirect/);
    assert.doesNotMatch(adminParcelJs, /Open in Bill It/);
    const adminCss = readFile('admin.css');
    assert.match(adminCss, /#kot-print-area \.di-rcpt-row/);
    assert.match(adminCss, /#kot-print-area \.di-rcpt-qr-setup-link\s*\{\s*display:\s*none\s*!important/);
  });

  test('5. Parcel Orders Direct Paid Button & Direct Connected-Printer Print Bill Flow', async () => {
    const { createParcelController } = await import('../adminParcel.js');
    const prevDoc = globalThis.document;
    const prevWin = globalThis.window;
    const prevFetch = globalThis.fetch;

    const listEl = { innerHTML: '', addEventListener: () => {} };
    let switchToOrdersClick = null;
    const btnSubtabOrdersEl = {
      classList: { toggle: () => {} },
      setAttribute: () => {},
      addEventListener: (evt, fn) => {
        if (evt === 'click') switchToOrdersClick = fn;
      }
    };
    let detailClickHandler = null;
    const detailEl = {
      innerHTML: '',
      addEventListener: (evt, fn) => {
        if (evt === 'click') detailClickHandler = fn;
      }
    };
    const printAreaEl = { innerHTML: '' };
    let printedCalls = 0;
    const apiCalls = [];

    let sampleOrd = {
      id: 'prc-direct-1',
      token_number: 3,
      order_code: 'PRC-003',
      invoice_number: null,
      customer_name: null,
      status: 'collected',
      payment_status: 'unpaid',
      subtotal: 780,
      cgst: 19.5,
      sgst: 19.5,
      round_off: 0,
      grand_total: 819,
      created_at: new Date().toISOString()
    };
    const sampleItems = [
      { id: 'i1', parcel_order_id: 'prc-direct-1', item_name: 'Tandoori Mandi', unit_price: 780, qty: 1, kot_station: 'Tandoor', item_status: 'ready' }
    ];

    globalThis.document = {
      activeElement: null,
      getElementById: (id) => {
        if (id === 'btn-prc-subtab-orders') return btnSubtabOrdersEl;
        if (id === 'prc-created-orders-list') return listEl;
        if (id === 'prc-created-order-detail') return detailEl;
        if (id === 'kot-print-area') return printAreaEl;
        return null;
      },
      querySelectorAll: () => [],
      addEventListener: () => {}
    };
    globalThis.window = {
      scrollTo: () => {},
      print: () => { printedCalls += 1; }
    };
    globalThis.fetch = async (_url, opts) => {
      const payload = JSON.parse(opts.body);
      apiCalls.push(payload);
      if (payload.action === 'bootstrap') {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            migrationRequired: false,
            categories: [],
            menuItems: [],
            chargeSettings: cfParcelMath.DEFAULT_PARCEL_CHARGE_SETTINGS,
            orders: [sampleOrd],
            itemsByOrder: { [sampleOrd.id]: sampleItems },
            settledTodayOrders: [],
            settledListOrders: []
          })
        };
      }
      if (payload.action === 'settle_parcel_bill') {
        sampleOrd = {
          ...sampleOrd,
          payment_status: 'paid',
          payment_mode: payload.paymentMode,
          invoice_number: sampleOrd.invoice_number || 'SMM-PRC-0009'
        };
        return { ok: true, status: 200, json: async () => ({ success: true, order: sampleOrd }) };
      }
      if (payload.action === 'generate_parcel_bill') {
        sampleOrd = { ...sampleOrd, invoice_number: sampleOrd.invoice_number || 'SMM-PRC-0009' };
        return {
          ok: true,
          status: 200,
          json: async () => ({
            success: true,
            order: sampleOrd,
            items: sampleItems,
            bill: cfParcelMath.calculateParcelBill(sampleItems, cfParcelMath.DEFAULT_PARCEL_CHARGE_SETTINGS)
          })
        };
      }
      return { ok: true, status: 200, json: async () => ({ success: true }) };
    };

    try {
      const ctrl = createParcelController({
        dataService: {},
        showToast: () => {},
        escapeHtml: (s) => String(s ?? ''),
        ensureAdminToken: async () => 'tok-prc-5',
        isStaffSessionActive: () => true,
        isActiveWorkspace: () => true
      });
      await ctrl.bootstrap(true);
      switchToOrdersClick?.();

      // Left card & detail card must NOT show Paid / Unpaid pill clutter
      assert.doesNotMatch(listEl.innerHTML, />Unpaid<|>Paid<|prc-badge-pill is-unpaid/);
      assert.doesNotMatch(detailEl.innerHTML, /Open in Bill It|>Unpaid<|>Paid</);
      assert.match(detailEl.innerHTML, /data-prc-detail-mark-paid="prc-direct-1"/);
      assert.match(detailEl.innerHTML, /data-prc-detail-print-bill="prc-direct-1"/);

      // 1. Click UPI mode then Paid button directly inside Order Detail
      await detailClickHandler({
        target: { closest: (sel) => (sel === '[data-prc-detail-pay-mode]' ? { getAttribute: () => 'upi' } : null) }
      });
      await detailClickHandler({
        target: { closest: (sel) => (sel === '[data-prc-detail-mark-paid]' ? { getAttribute: () => 'prc-direct-1' } : null) }
      });
      const settleCall = apiCalls.find(c => c.action === 'settle_parcel_bill');
      assert.equal(settleCall.paymentMode, 'upi');
      assert.equal(settleCall.markCollected, true);
      assert.match(detailEl.innerHTML, /Paid \(UPI\)/);

      // 2. Click Print Bill directly -> generates invoice + renders #kot-print-area + triggers window.print()
      await detailClickHandler({
        target: { closest: (sel) => (sel === '[data-prc-detail-print-bill]' ? { getAttribute: () => 'prc-direct-1' } : null) }
      });
      assert.ok(apiCalls.some(c => c.action === 'generate_parcel_bill'));
      assert.match(printAreaEl.innerHTML, /SMM-PRC-0009/);
      assert.match(printAreaEl.innerHTML, /Tandoori Mandi/);
      assert.equal(printedCalls, 1);
    } finally {
      globalThis.document = prevDoc;
      globalThis.window = prevWin;
      globalThis.fetch = prevFetch;
    }
  });
});

function round2Val(n) {
  return Math.round((Number(n) + Number.EPSILON) * 100) / 100;
}
