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

function createFullDineInSb(seed = {}, { withRpc = false } = {}) {
  let seqId = 1;
  let kotSeq = 100;
  let invSeq = 0;

  const db = {
    dine_in_sections: structuredClone(seed.dine_in_sections || [
      { id: 'sec-main', name: 'Main Hall', sort_order: 1, is_active: true, created_at: '2026-12-18T00:00:00Z' },
      { id: 'sec-ac', name: 'A/C Section', sort_order: 2, is_active: true, created_at: '2026-12-18T00:00:00Z' }
    ]),
    dine_in_tables: structuredClone(seed.dine_in_tables || [
      { id: 'tbl-t7', section_id: 'sec-main', table_number: 'T7', capacity: 4, status: 'free', active_session_id: null, sort_order: 7, is_active: true },
      { id: 'tbl-ac2', section_id: 'sec-ac', table_number: 'AC-2', capacity: 6, status: 'free', active_session_id: null, sort_order: 2, is_active: true }
    ]),
    dine_in_menu_overrides: structuredClone(seed.dine_in_menu_overrides || []),
    dine_in_categories: structuredClone(seed.dine_in_categories || []),
    dine_in_menu_items: structuredClone(seed.dine_in_menu_items || []),
    dine_in_charge_settings: structuredClone(seed.dine_in_charge_settings || [
      {
        ...cfMath.DEFAULT_DINE_IN_CHARGE_SETTINGS,
        upi_id: 'smmtaj@okaxis',
        upi_payee_name: 'SMM Taj Imperia',
        qr_enabled_on_bill: true,
        bill_footer_note: 'Visit again!'
      }
    ]),
    dine_in_sessions: structuredClone(seed.dine_in_sessions || []),
    dine_in_kot_batches: structuredClone(seed.dine_in_kot_batches || []),
    dine_in_kot_items: structuredClone(seed.dine_in_kot_items || []),
    categories: structuredClone(seed.categories || [
      { id: 'cat-biryani', name: 'Biryanis', slug: 'biryani', emoji: '🍚', sort_order: 1, image: 'https://cdn.example/biryani.jpg' },
      { id: 'cat-tandoor', name: 'Tandoor Starters', slug: 'tandoor', emoji: '🔥', sort_order: 2, image: 'https://cdn.example/tandoor.jpg' },
      { id: 'cat-bev', name: 'Beverages', slug: 'beverages', emoji: '🥤', sort_order: 3, image: '' }
    ]),
    dishes: structuredClone(seed.dishes || [
      {
        id: 'dish-biryani',
        name: 'Chicken Dum Biryani',
        category: 'biryani',
        price: 340,
        diet: 'Non-Veg',
        image: 'https://cdn.example/ch-biryani.jpg',
        in_stock: true,
        portion_variants: {
          enabled: true,
          defaultPortion: 'full',
          portions: [
            { key: 'half', label: 'Half', price: 210, inStock: true },
            { key: 'full', label: 'Full', price: 340, inStock: true }
          ]
        },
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
      },
      {
        id: 'dish-lassi',
        name: 'Sweet Lassi',
        category: 'beverages',
        price: 90,
        diet: 'Veg',
        in_stock: true,
        sort_order: 3
      }
    ])
  };

  function makeQuery(table) {
    let op = 'select';
    let payload = null;
    const filters = [];
    const orderBys = [];
    let limitCount = null;
    let wantSingle = false;
    let wantMaybeSingle = false;
    let wantHead = false;
    let wantCount = false;

    const applyFilters = (rows) => rows.filter(r => filters.every(f => {
      if (f.type === 'eq') return r[f.col] === f.val;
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
        if (limitCount !== null) rows = rows.slice(0, limitCount);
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
        tableRows.push(...items);
        if (wantSingle || wantMaybeSingle) return { data: structuredClone(items[0]), error: null };
        return { data: structuredClone(items), error: null };
      }

      if (op === 'upsert') {
        const items = Array.isArray(payload) ? payload : [payload];
        const out = [];
        for (const item of items) {
          const conflictKey = item.menu_item_id ? 'menu_item_id' : 'id';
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
      in(col, vals) { filters.push({ type: 'in', col, vals: Array.isArray(vals) ? vals : [] }); return builder; },
      not(col, opName, val) { if (opName === 'is' && val === null) filters.push({ type: 'not_null', col }); return builder; },
      gte(col, val) { filters.push({ type: 'gte', col, val }); return builder; },
      lte(col, val) { filters.push({ type: 'lte', col, val }); return builder; },
      limit(n) { limitCount = n; return builder; },
      order(col, opts = {}) { orderBys.push({ col, asc: opts.ascending !== false }); return builder; },
      single() { wantSingle = true; return execute(); },
      maybeSingle() { wantMaybeSingle = true; return execute(); },
      then(resolve, reject) { return execute().then(resolve, reject); }
    };
    return builder;
  }

  const rpcCalls = [];
  const client = {
    db,
    rpcCalls,
    from(table) {
      return makeQuery(table);
    }
  };

  if (withRpc) {
    client.rpc = async (fnName, params) => {
      rpcCalls.push({ fnName, params });
      if (fnName === 'generate_dine_in_bill') {
        const ses = db.dine_in_sessions.find(s => s.id === params.p_session_id);
        if (!ses) return { data: null, error: { message: 'Session not found' } };
        const cfg = cfMath.sanitizeDineInChargeSettings(db.dine_in_charge_settings[0]);
        const items = db.dine_in_kot_items.filter(i => i.session_id === ses.id && !i.is_voided);
        const bill = cfMath.calculateDineInBill(items, cfg, {
          serviceChargeWaived: params.p_remove_service_charge,
          discountAmount: params.p_discount_amount
        });
        const inv = ses.invoice_number || cfMath.formatDineInInvoiceNumber(cfg.invoice_prefix, ++invSeq);
        Object.assign(ses, {
          status: 'billed',
          invoice_number: inv,
          billed_at: ses.billed_at || new Date().toISOString(),
          discount_amount: bill.discountAmount,
          discount_reason: params.p_discount_reason || null,
          service_charge_removed: Boolean(params.p_remove_service_charge),
          service_charge_waived: Boolean(params.p_remove_service_charge),
          subtotal: bill.subtotal,
          service_charge: bill.serviceCharge,
          extra_charges_total: bill.extraChargesTotal,
          cgst: bill.cgst,
          sgst: bill.sgst,
          round_off: bill.roundOff,
          grand_total: bill.grandTotal
        });
        const tbl = db.dine_in_tables.find(t => t.id === ses.table_id);
        if (tbl) Object.assign(tbl, { status: 'billed', active_session_id: ses.id });
        return { data: { session: structuredClone(ses), items: structuredClone(items) }, error: null };
      }
      if (fnName === 'settle_dine_in_bill') {
        const ses = db.dine_in_sessions.find(s => s.id === params.p_session_id);
        if (!ses) return { data: null, error: { message: 'Session not found' } };
        if (!ses.invoice_number) {
          const gen = await client.rpc('generate_dine_in_bill', {
            p_session_id: ses.id,
            p_discount_amount: ses.discount_amount || 0,
            p_discount_reason: ses.discount_reason || null,
            p_remove_service_charge: Boolean(ses.service_charge_removed)
          });
          if (gen.error) return gen;
        }
        Object.assign(ses, {
          status: 'settled',
          payment_mode: params.p_payment_mode,
          payment_split: params.p_payment_split,
          payment_details: params.p_payment_split || {},
          settled_at: new Date().toISOString()
        });
        const tbl = db.dine_in_tables.find(t => t.id === ses.table_id);
        if (tbl) Object.assign(tbl, { status: 'free', active_session_id: null });
        return { data: { session: structuredClone(ses), table: tbl ? structuredClone(tbl) : null }, error: null };
      }
      return { data: null, error: { code: '42883', message: 'function does not exist' } };
    };
  }

  return client;
}

describe('PHASE 1.5 & 1.6: INDEPENDENT DINE-IN MENU, COPY FROM DELIVERY, & BILL IT', () => {
  test('1. Migration 37 & Rollback 37 SQL contracts, Dual-API parity, and Realtime subscriptions', () => {
    const mig = readFile('supabase_migration_37_dine_in_menu_and_bill_it.sql');
    const rb = readFile('supabase_rollback_37_dine_in_menu_and_bill_it.sql');

    assert.match(mig, /CREATE TABLE IF NOT EXISTS public\.dine_in_categories/i);
    assert.match(mig, /CREATE TABLE IF NOT EXISTS public\.dine_in_menu_items/i);
    assert.match(mig, /DROP CONSTRAINT IF EXISTS dine_in_kot_items_menu_item_id_fkey/i);
    assert.match(mig, /ADD COLUMN IF NOT EXISTS upi_id/i);
    assert.match(mig, /ADD COLUMN IF NOT EXISTS upi_payee_name/i);
    assert.match(mig, /ADD COLUMN IF NOT EXISTS qr_enabled_on_bill/i);
    assert.match(mig, /ADD COLUMN IF NOT EXISTS bill_footer_note/i);
    assert.match(mig, /ADD COLUMN IF NOT EXISTS discount_amount/i);
    assert.match(mig, /ADD COLUMN IF NOT EXISTS payment_split/i);
    assert.match(mig, /CREATE SEQUENCE IF NOT EXISTS public\.dine_in_invoice_seq/i);
    assert.match(mig, /CREATE OR REPLACE FUNCTION public\.generate_dine_in_bill/i);
    assert.match(mig, /CREATE OR REPLACE FUNCTION public\.settle_dine_in_bill/i);
    assert.match(mig, /ALTER PUBLICATION supabase_realtime ADD TABLE public\.dine_in_categories/i);
    assert.match(mig, /ALTER PUBLICATION supabase_realtime ADD TABLE public\.dine_in_menu_items/i);
    assert.match(mig, /ALTER PUBLICATION supabase_realtime ADD TABLE public\.dine_in_kot_items/i);
    assert.doesNotMatch(mig, /ALTER TABLE public\.(orders|dishes|categories)\s+(ADD|DROP|RENAME)/i, 'Migration 37 must never alter Delivery tables');

    assert.match(rb, /DROP FUNCTION IF EXISTS public\.settle_dine_in_bill/i);
    assert.match(rb, /DROP FUNCTION IF EXISTS public\.generate_dine_in_bill/i);
    assert.match(rb, /DROP TABLE IF EXISTS public\.dine_in_menu_items/i);
    assert.match(rb, /DROP TABLE IF EXISTS public\.dine_in_categories/i);

    assert.equal(readFile('functions/api/_dineIn.js'), readFile('api/_dineIn.js'));
    assert.equal(readFile('functions/api/_dineInService.js'), readFile('api/_dineInService.js'));

    const dataServiceJs = readFile('dataService.js');
    assert.match(dataServiceJs, /table:\s*'dine_in_categories'/);
    assert.match(dataServiceJs, /table:\s*'dine_in_menu_items'/);
  });

  test('2. Pure helpers: discount math, UPI QR URI formatting, item consolidation & Parcel-ready clone planner', () => {
    const sample = [
      { item_name: 'Biryani', unit_price: 340, qty: 1 },
      { item_name: 'Biryani', unit_price: 340, qty: 2 },
      { item_name: 'Mineral Water 1L', unit_price: 30, qty: 2 }
    ]; // 3*340 + 2*30 = 1080
    const consolidated = cfMath.formatConsolidatedBillItems(sample);
    assert.equal(consolidated.length, 2);
    assert.equal(consolidated[0].qty, 3);
    assert.equal(consolidated[0].line_total, 1020);

    // 10% discount on 1080 -> 108 discount -> 972 net -> 5% GST = 48.60 -> 1020.60 -> roundOff +0.40 -> 1021
    const discountedBill = cfMath.calculateDineInBill(sample, {
      gst_enabled: true,
      gst_scheme: 'regular_5',
      gst_mode: 'exclusive',
      auto_round_off: true
    }, { discountType: 'percent', discountValue: 10 });
    assert.equal(discountedBill.discountAmount, 108);
    assert.equal(discountedBill.subtotal, 972);
    assert.equal(discountedBill.grandTotal, 1021);

    // UPI URI generation
    const uri = cfMath.buildUpiPaymentUri({
      upiId: 'smmtaj@okaxis',
      payeeName: 'SMM Taj Imperia',
      amount: 1021,
      invoiceNumber: 'SMM-DIN-0001',
      tableLabel: 'T7'
    });
    assert.equal(
      uri,
      'upi://pay?pa=smmtaj%40okaxis&pn=SMM%20Taj%20Imperia&am=1021.00&cu=INR&tn=Bill-SMM-DIN-0001-T7'
    );
    assert.equal(nodeMath.buildUpiPaymentUri({ upiId: '' }), '');

    // Reusable buildMenuClonePlan
    const planMerge = cfMath.buildMenuClonePlan({
      sourceCategories: [{ id: 'c1', name: 'Biryanis', slug: 'biryani' }],
      sourceItems: [{ id: 'd1', name: 'Dum Biryani', category: 'biryani', price: 340 }],
      existingCategories: [{ id: 'di-c1', name: 'Biryanis', source_delivery_category_id: 'c1' }],
      existingItems: [{ id: 'di-1', source_delivery_item_id: 'd1', price: 390 }],
      mode: 'merge'
    });
    assert.equal(planMerge.itemsToInsert.length, 0);
    assert.equal(planMerge.skippedItems, 1);

    const planReplace = cfMath.buildMenuClonePlan({
      sourceCategories: [{ id: 'c1', name: 'Biryanis', slug: 'biryani' }],
      sourceItems: [{ id: 'd1', name: 'Dum Biryani', category: 'biryani', price: 340 }],
      existingCategories: [{ id: 'di-c1', name: 'Biryanis', source_delivery_category_id: 'c1' }],
      existingItems: [{ id: 'di-1', source_delivery_item_id: 'd1', price: 390 }],
      mode: 'replace'
    });
    assert.equal(planReplace.clearExisting, true);
    assert.equal(planReplace.itemsToInsert.length, 1);
    assert.equal(planReplace.itemsToInsert[0].price, 340);
  });

  test('3. End-to-End Copy from Delivery -> Standalone Dish CRUD -> 2 KOT Rounds -> RPC Bill It -> UPI QR & Split Settlement', async () => {
    const sb = createFullDineInSb({}, { withRpc: true });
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

    const callCf = async (payload) => {
      const token = createAdminToken(undefined, 'admin', env);
      const res = await cfDineInHandler({
        request: new Request('http://localhost:5173/api/dine-in', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
          body: JSON.stringify(payload)
        }),
        env,
        sb
      });
      return { status: res.status, data: await res.json() };
    };

    const callNode = async (payload) => {
      const token = createAdminToken(undefined, 'admin', env);
      const res = { statusCode: 200, headers: {}, body: null, setHeader() {}, status(c) { this.statusCode = c; return this; }, json(b) { this.body = b; return this; }, end() { return this; } };
      await nodeDineInHandler({ method: 'POST', url: '/api/dine-in', headers: { host: 'localhost:5173', authorization: `Bearer ${token}` }, body: payload, sb }, res);
      return { status: res.statusCode, data: res.body };
    };

    try {
      // 1. Copy full menu from Delivery into standalone Dine-In tables
      const copy1 = await callCf({ action: 'copy_menu_from_delivery', mode: 'merge' });
      assert.equal(copy1.status, 200);
      assert.equal(copy1.data.categoriesAdded, 3);
      assert.equal(copy1.data.itemsAdded, 3);

      const copiedTikka = copy1.data.dineInMenuItems.find(i => i.source_delivery_item_id === 'dish-tikka');
      assert.ok(copiedTikka);
      assert.equal(copiedTikka.image_url, 'https://cdn.example/tikka.jpg');
      assert.equal(copiedTikka.kot_station, 'Tandoor');

      // 2. Create brand-new standalone Dine-In-only dish (Mineral Water 1L) -> ZERO impact on Delivery dishes!
      const waterRes = await callNode({
        action: 'save_dinein_item',
        item: {
          name: 'Mineral Water 1L',
          price: 30,
          kot_station: 'Beverages',
          is_veg: true,
          is_available: true
        }
      });
      assert.equal(waterRes.status, 200);
      assert.equal(waterRes.data.item.source_delivery_item_id, null);
      assert.equal(sb.db.dishes.length, 3, 'Delivery dishes table count must remain untouched');
      assert.equal(sb.db.dishes.some(d => d.name === 'Mineral Water 1L'), false);

      // 3. Edit Dine-In copy of Paneer Tikka price to 320 & confirm Delivery Paneer Tikka remains 280
      const editTikka = await callNode({
        action: 'save_dinein_item',
        item: { ...copiedTikka, price: 320 }
      });
      assert.equal(editTikka.status, 200);
      assert.equal(editTikka.data.item.price, 320);
      assert.equal(sb.db.dishes.find(d => d.id === 'dish-tikka').price, 280);

      // 4. Re-run safe merge -> preserves edited ₹320 Paneer Tikka & standalone Mineral Water 1L
      const copyMerge2 = await callCf({ action: 'copy_menu_from_delivery', mode: 'merge' });
      assert.equal(copyMerge2.data.itemsAdded, 0);
      assert.equal(copyMerge2.data.itemsSkipped, 3);
      assert.equal(copyMerge2.data.dineInMenuItems.length, 4);
      assert.equal(copyMerge2.data.dineInMenuItems.find(i => i.id === copiedTikka.id).price, 320);

      // 5. Fire KOT Round 1 + Round 2 on T7 using standalone Dine-In items & portions
      const copiedBiryani = copyMerge2.data.dineInMenuItems.find(i => i.source_delivery_item_id === 'dish-biryani');
      const r1 = await callCf({
        action: 'fire_kot',
        tableId: 'tbl-t7',
        items: [
          { menuItemId: copiedTikka.id, qty: 2 }, // 2 * 320 = 640
          { menuItemId: waterRes.data.item.id, qty: 2 } // 2 * 30 = 60
        ]
      });
      assert.equal(r1.status, 200);
      assert.equal(r1.data.session.invoice_number || null, null, 'Invoice number must NOT lock until Bill Fire/Settle');
      assert.equal(r1.data.createdBatches.length, 2, 'Tandoor + Beverages split into 2 KOT batches');

      const r2 = await callNode({
        action: 'fire_kot',
        tableId: 'tbl-t7',
        items: [{ menuItemId: copiedBiryani.id, qty: 1, portionKey: 'half', portionLabel: 'Half' }] // + 210
      });
      assert.equal(r2.status, 200);
      // Total raw items = 640 + 60 + 210 = 910; 5% GST = 45.50 => 955.50 => rounded 956
      assert.equal(r2.data.bill.subtotal, 910);
      assert.equal(r2.data.bill.grandTotal, 956);

      // 6. Fire Bill & Show QR Receipt via generate_dine_in_bill RPC with ₹10 discount -> raw 910 - 10 = 900; 5% GST = 45 => 945
      const genBill = await callCf({
        action: 'generate_bill',
        sessionId: r2.data.session.id,
        tableId: 'tbl-t7',
        discountAmount: 10,
        discountReason: 'Loyalty'
      });
      assert.equal(genBill.status, 200);
      assert.equal(genBill.data.session.status, 'billed');
      assert.equal(genBill.data.table.status, 'billed');
      assert.equal(genBill.data.session.invoice_number, 'SMM-DIN-0001');
      assert.equal(genBill.data.bill.grandTotal, 945);
      assert.ok(sb.rpcCalls.some(c => c.fnName === 'generate_dine_in_bill'));

      // 7. Split mismatch rejected cleanly (400)
      const badSplit = await callNode({
        action: 'settle_session',
        sessionId: genBill.data.session.id,
        paymentMode: 'split',
        paymentSplit: { cash: 500, upi: 400 }
      });
      assert.equal(badSplit.status, 400);

      // 8. Valid Split Settlement (500 Cash + 445 UPI = 945) via settle_dine_in_bill RPC -> frees T7!
      const goodSettle = await callNode({
        action: 'settle_session',
        sessionId: genBill.data.session.id,
        tableId: 'tbl-t7',
        paymentMode: 'split',
        paymentSplit: { cash: 500, upi: 445 }
      });
      assert.equal(goodSettle.status, 200);
      assert.equal(goodSettle.data.session.status, 'settled');
      assert.equal(goodSettle.data.session.invoice_number, 'SMM-DIN-0001');
      assert.equal(goodSettle.data.table.status, 'free');
      assert.equal(goodSettle.data.table.active_session_id, null);
      assert.ok(sb.rpcCalls.some(c => c.fnName === 'settle_dine_in_bill'));

      // 9. list_settled_bills & get_session_receipt return settled receipt for reprint
      const settledList = await callCf({ action: 'list_settled_bills', dateFilter: 'today' });
      assert.equal(settledList.status, 200);
      assert.equal(settledList.data.sessions.length, 1);

      const reprint = await callNode({ action: 'get_session_receipt', sessionId: genBill.data.session.id });
      assert.equal(reprint.status, 200);
      assert.equal(reprint.data.items.length, 3);
      assert.equal(reprint.data.bill.grandTotal, 945);

      // 10. Deleting a Dine-In category unlinks dishes cleanly & never modifies Delivery categories
      const catId = copy1.data.dineInCategories[0].id;
      const delCat = await callCf({ action: 'delete_dinein_category', id: catId });
      assert.equal(delCat.status, 200);
      assert.equal(sb.db.categories.length, 3, 'Delivery categories must stay untouched');
    } finally {
      if (prevNodeEnv === undefined) delete process.env.NODE_ENV; else process.env.NODE_ENV = prevNodeEnv;
      if (prevSecret === undefined) delete process.env.SESSION_SECRET; else process.env.SESSION_SECRET = prevSecret;
    }
  });

  test('4. UI Wiring: 4-tab Sidebar Order, Independent Menu/Copy Modals, Bill It, QR Print Isolation & Zero Polling', () => {
    const adminHtml = readFile('admin.html');
    const adminJs = readFile('admin.js');
    const adminDineInJs = readFile('adminDineIn.js');
    const adminVibeCss = readFile('admin-vibe.css');

    // 4-tab Dine-In sidebar exact order: Tables -> Menu -> GST & Charges -> Bill It
    const navStart = adminHtml.indexOf('id="admin-capsule-dinein"');
    const navEnd = adminHtml.indexOf('</nav>', navStart);
    const navHtml = adminHtml.slice(navStart, navEnd);
    const iTables = navHtml.indexOf('capsule-btn-dinein-tables');
    const iMenu = navHtml.indexOf('capsule-btn-dinein-menu');
    const iGst = navHtml.indexOf('capsule-btn-dinein-gst');
    const iBill = navHtml.indexOf('capsule-btn-dinein-bill');
    assert.ok(iTables !== -1 && iMenu > iTables && iGst > iMenu && iBill > iGst);

    for (const id of [
      'btn-di-copy-from-delivery',
      'btn-di-add-dish',
      'btn-di-add-category',
      'btn-di-manage-categories',
      'di-menu-empty-state',
      'di-qr-enabled',
      'di-upi-id',
      'di-upi-payee-name',
      'di-bill-footer-note',
      'view-dinein-bill',
      'btn-di-export-csv',
      'di-bill-table-search',
      'btn-di-fire-bill-qr',
      'btn-di-mark-paid',
      'modal-di-copy-menu-backdrop',
      'modal-di-categories-backdrop',
      'modal-di-category-backdrop',
      'modal-di-dish-backdrop',
      'modal-di-receipt-backdrop'
    ]) {
      assert.ok(adminHtml.includes(`id="${id}"`), `Missing #${id} in admin.html`);
    }

    assert.match(adminJs, /viewDineInBill\s*=\s*document\.getElementById\('view-dinein-bill'\)/);
    assert.match(adminJs, /cloudflareR2Service/);
    assert.match(adminDineInJs, /import QRCode from 'qrcode'/);
    assert.match(adminDineInJs, /QRCode\.toDataURL/);
    assert.match(adminDineInJs, /SMM-DineIn-Bills-/);
    assert.doesNotMatch(adminDineInJs, /supabase\s*\.from\(/);
    assert.doesNotMatch(adminDineInJs, /setInterval\s*\(/);

    const printIdx = adminVibeCss.indexOf('@media print');
    assert.ok(printIdx !== -1);
    const printSection = adminVibeCss.slice(printIdx);
    assert.match(printSection, /\.admin-modal-backdrop/);
  });
});
