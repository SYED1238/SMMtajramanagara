import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { createAdminToken } from '../functions/api/_auth.js';
import { onRequest as cfDineInHandler } from '../functions/api/dine-in.js';
import nodeDineInHandler from '../api/dine-in.js';
import * as cfDineInLib from '../functions/api/_dineIn.js';
import * as nodeDineInLib from '../api/_dineIn.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, '..');

function readFile(rel) {
  return fs.readFileSync(path.join(ROOT, rel), 'utf8');
}

function createPhase36MockSb({ withRpc = true } = {}) {
  let seqId = 1;
  let batchSeq = 0;

  const db = {
    dine_in_sections: [{ id: 'sec-1', name: 'Main Hall', sort_order: 1, is_active: true }],
    dine_in_tables: [{ id: 'tbl-7', section_id: 'sec-1', table_number: 'T7', capacity: 4, status: 'free', active_session_id: null, is_active: true }],
    dine_in_waiters: [
      { id: 'wait-ravi', name: 'Ravi', pin_code: '1111', assigned_section_id: 'sec-1', is_active: true }
    ],
    dine_in_categories: [
      { id: 'dicat-1', name: 'Main Course', sort_order: 1, is_active: true },
      { id: 'dicat-2', name: 'Tandoor', sort_order: 2, is_active: true }
    ],
    dine_in_menu_items: [
      { id: 'di-biryani', category_id: 'dicat-1', name: 'Chicken Biryani', price: 300, kot_station: 'Main Kitchen', is_available: true, sort_order: 1 },
      { id: 'di-tikka', category_id: 'dicat-2', name: 'Paneer Tikka', price: 250, kot_station: 'Tandoor', is_available: true, sort_order: 2 },
      { id: 'di-naan', category_id: 'dicat-2', name: 'Butter Naan', price: 60, kot_station: 'Tandoor', is_available: true, sort_order: 3 }
    ],
    dine_in_menu_overrides: [],
    dine_in_charge_settings: [{ ...cfDineInLib.DEFAULT_DINE_IN_CHARGE_SETTINGS, gst_enabled: true, gst_scheme: 'regular_5', gst_mode: 'exclusive', auto_round_off: true }],
    dine_in_sessions: [],
    dine_in_kot_batches: [],
    dine_in_kot_items: [],
    dishes: [],
    orders: [],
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
        const rows = (Array.isArray(payload) ? payload : [payload]).map(row => {
          const rec = {
            created_at: new Date().toISOString(),
            ...structuredClone(row),
            id: row.id || `${table}-${seqId++}`
          };
          if (table === 'dine_in_kot_batches' && !rec.kot_number) rec.kot_number = ++batchSeq;
          tableRows.push(rec);
          return rec;
        });
        if (wantSingle || wantMaybeSingle) return { data: structuredClone(rows[0]), error: null };
        return { data: structuredClone(rows), error: null };
      }

      if (op === 'update') {
        const matched = applyFilters(tableRows);
        for (const row of matched) Object.assign(row, structuredClone(payload));
        if (wantSingle || wantMaybeSingle) return { data: matched[0] ? structuredClone(matched[0]) : null, error: null };
        return { data: structuredClone(matched), error: null };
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
      update(patch) { op = 'update'; payload = patch; return builder; },
      eq(col, val) { filters.push({ type: 'eq', col, val }); return builder; },
      neq(col, val) { filters.push({ type: 'neq', col, val }); return builder; },
      in(col, vals) { filters.push({ type: 'in', col, vals }); return builder; },
      not(col, opName, val) { if (opName === 'is' && val === null) filters.push({ type: 'not_null', col }); return builder; },
      limit() { return builder; },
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
      if (fnName === 'verify_waiter_pin') {
        const w = db.dine_in_waiters.find(row => row.pin_code === params.p_pin && row.is_active !== false);
        return { data: w ? { id: w.id, name: w.name, assigned_section_id: w.assigned_section_id } : null, error: null };
      }
      if (fnName === 'fire_waiter_kot') {
        const w = db.dine_in_waiters.find(row => row.id === params.p_waiter_id && row.is_active !== false);
        const tbl = db.dine_in_tables.find(t => t.id === params.p_table_id);
        let ses = tbl.active_session_id ? db.dine_in_sessions.find(s => s.id === tbl.active_session_id) : null;
        let round = 1;
        if (!ses) {
          ses = {
            id: `ses-${seqId++}`,
            table_id: tbl.id,
            table_label: tbl.table_number,
            status: 'open',
            waiter_id: w.id,
            waiter_name: w.name,
            current_round: 1,
            subtotal: 0,
            service_charge: 0,
            extra_charges_total: 0,
            cgst: 0,
            sgst: 0,
            round_off: 0,
            grand_total: 0,
            last_kot_at: new Date().toISOString(),
            created_at: new Date().toISOString()
          };
          db.dine_in_sessions.push(ses);
          tbl.status = 'occupied';
          tbl.active_session_id = ses.id;
        } else {
          round = (ses.current_round || 0) + 1;
          ses.current_round = round;
          ses.last_kot_at = new Date().toISOString();
        }
        const batch = {
          id: `bat-${seqId++}`,
          kot_number: ++batchSeq,
          session_id: ses.id,
          station: 'Main Kitchen',
          batch_type: 'new',
          status: 'pending',
          waiter_id: w.id,
          waiter_name: w.name,
          round_number: round,
          created_at: new Date().toISOString()
        };
        db.dine_in_kot_batches.push(batch);
        for (const it of params.p_items_json || []) {
          db.dine_in_kot_items.push({
            id: `item-${seqId++}`,
            kot_batch_id: batch.id,
            session_id: ses.id,
            menu_item_id: it.menu_item_id || null,
            item_name: it.item_name,
            unit_price: Number(it.unit_price),
            qty: Number(it.qty) || 1,
            notes: it.notes || '',
            is_voided: false,
            waiter_id: w.id,
            waiter_name: w.name,
            kot_station: it.kot_station || 'Main Kitchen',
            round_number: round,
            item_status: 'pending',
            cancelled_at: null,
            cancelled_by_role: null,
            cancelled_by_name: null,
            cancel_reason: null,
            was_preparing_on_cancel: false,
            cancel_acknowledged_at: null
          });
        }
        return { data: { session_id: ses.id, kot_batch_id: batch.id, round_number: round, table_label: tbl.table_number }, error: null };
      }
      if (fnName === 'update_kot_item_status') {
        const it = db.dine_in_kot_items.find(x => x.id === params.p_item_id);
        if (!it) return { data: null, error: { message: 'KOT item not found' } };
        it.item_status = params.p_new_status;
        if (params.p_new_status === 'preparing') it.preparing_at = it.preparing_at || new Date().toISOString();
        if (params.p_new_status === 'ready') it.ready_at = it.ready_at || new Date().toISOString();
        if (params.p_new_status === 'served') it.served_at = it.served_at || new Date().toISOString();
        return { data: structuredClone(it), error: null };
      }
      if (fnName === 'cancel_dine_in_kot_item') {
        const it = db.dine_in_kot_items.find(x => x.id === params.p_item_id);
        if (!it) return { data: null, error: { message: 'KOT item not found' } };
        const ses = db.dine_in_sessions.find(s => s.id === it.session_id);
        if (!ses || ['settled', 'voided'].includes(ses.status)) {
          return { data: null, error: { message: 'Cannot cancel items on a settled or voided session' } };
        }
        if (params.p_actor_role === 'waiter' && ['ready', 'served'].includes(it.item_status)) {
          return { data: null, error: { message: 'Only cashier/admin can void ready or served items' } };
        }
        const wasPrep = it.item_status === 'preparing';
        const cancelQty = Math.max(1, Math.min(it.qty, params.p_cancel_qty));
        const nowIso = new Date().toISOString();
        let cancelledRow;
        let remainingRow = null;
        let wasPartial = false;

        if (cancelQty >= it.qty) {
          Object.assign(it, {
            item_status: 'cancelled',
            is_voided: true,
            cancelled_at: nowIso,
            cancelled_by_role: params.p_actor_role,
            cancelled_by_name: params.p_actor_name,
            cancel_reason: params.p_reason,
            was_preparing_on_cancel: wasPrep,
            cancel_acknowledged_at: null
          });
          cancelledRow = it;
        } else {
          wasPartial = true;
          it.qty -= cancelQty;
          remainingRow = it;
          cancelledRow = {
            ...structuredClone(it),
            id: `item-${seqId++}`,
            qty: cancelQty,
            item_status: 'cancelled',
            is_voided: true,
            cancelled_at: nowIso,
            cancelled_by_role: params.p_actor_role,
            cancelled_by_name: params.p_actor_name,
            cancel_reason: params.p_reason,
            was_preparing_on_cancel: wasPrep,
            cancel_acknowledged_at: null
          };
          db.dine_in_kot_items.push(cancelledRow);
        }

        const newSub = db.dine_in_kot_items
          .filter(x => x.session_id === it.session_id && !x.is_voided && x.item_status !== 'cancelled')
          .reduce((s, x) => s + (x.unit_price * x.qty), 0);
        ses.subtotal = newSub;
        ses.last_kot_at = nowIso;

        return {
          data: {
            item: structuredClone(cancelledRow),
            remaining_item: remainingRow ? structuredClone(remainingRow) : null,
            session_id: ses.id,
            session_subtotal: newSub,
            was_partial: wasPartial
          },
          error: null
        };
      }
      if (fnName === 'acknowledge_cancelled_kot_item') {
        const it = db.dine_in_kot_items.find(x => x.id === params.p_item_id && x.item_status === 'cancelled');
        if (!it) return { data: null, error: { message: 'Cancelled KOT item not found' } };
        it.cancel_acknowledged_at = it.cancel_acknowledged_at || new Date().toISOString();
        return { data: structuredClone(it), error: null };
      }
      return { data: null, error: { code: '42883', message: `function ${fnName} does not exist` } };
    };
  }

  return client;
}

describe('PHASE 3.6: DINE-IN DISH CANCELLATION LOOP & SAME-BOX KDS ALARM', () => {
  test('1. Migration 41 & Rollback 41 SQL Contracts & Dual-API Parity', () => {
    const mig = readFile('supabase_migration_41_dine_in_item_cancel.sql');
    const rb = readFile('supabase_rollback_41_dine_in_item_cancel.sql');

    assert.match(mig, /ADD COLUMN IF NOT EXISTS cancelled_at TIMESTAMPTZ/i);
    assert.match(mig, /ADD COLUMN IF NOT EXISTS cancelled_by_role TEXT/i);
    assert.match(mig, /ADD COLUMN IF NOT EXISTS cancelled_by_name TEXT/i);
    assert.match(mig, /ADD COLUMN IF NOT EXISTS cancel_reason TEXT/i);
    assert.match(mig, /ADD COLUMN IF NOT EXISTS was_preparing_on_cancel BOOLEAN/i);
    assert.match(mig, /ADD COLUMN IF NOT EXISTS cancel_acknowledged_at TIMESTAMPTZ/i);
    assert.match(mig, /CHECK \(item_status IN \('pending', 'preparing', 'ready', 'served', 'cancelled'\)\)/i);
    assert.match(mig, /CREATE OR REPLACE FUNCTION public\.cancel_dine_in_kot_item/i);
    assert.match(mig, /CREATE OR REPLACE FUNCTION public\.acknowledge_cancelled_kot_item/i);
    assert.match(mig, /Only cashier\/admin can void ready or served items/i);
    assert.match(mig, /GRANT EXECUTE ON FUNCTION public\.cancel_dine_in_kot_item.*TO service_role/i);
    assert.match(mig, /GRANT EXECUTE ON FUNCTION public\.acknowledge_cancelled_kot_item.*TO service_role/i);
    assert.doesNotMatch(mig, /ALTER TABLE public\.(orders|dishes|categories|parcel_orders)/i);

    assert.match(rb, /DROP FUNCTION IF EXISTS public\.acknowledge_cancelled_kot_item/i);
    assert.match(rb, /DROP FUNCTION IF EXISTS public\.cancel_dine_in_kot_item/i);
    assert.match(rb, /DROP COLUMN IF EXISTS cancel_acknowledged_at/i);

    assert.equal(readFile('functions/api/_dineIn.js'), readFile('api/_dineIn.js'));
    assert.equal(readFile('functions/api/_dineInService.js'), readFile('api/_dineInService.js'));
  });

  test('2. Pure Cancellation Helpers: Partitioning, Role Guard, Batch Subtraction & Bill Exclusion', () => {
    assert.equal(cfDineInLib.canWaiterCancelKotItem({ item_status: 'pending', is_voided: false }), true);
    assert.equal(cfDineInLib.canWaiterCancelKotItem({ item_status: 'preparing', is_voided: false }), true);
    assert.equal(cfDineInLib.canWaiterCancelKotItem({ item_status: 'ready', is_voided: false }), false);
    assert.equal(cfDineInLib.canWaiterCancelKotItem({ item_status: 'served', is_voided: false }), false);
    assert.equal(cfDineInLib.canWaiterCancelKotItem({ item_status: 'cancelled', is_voided: true }), false);

    const items = [
      { id: 'i1', item_name: 'Chicken Biryani', unit_price: 300, qty: 2, round_number: 1, item_status: 'ready', kot_station: 'Main Kitchen', is_voided: false },
      { id: 'i2', item_name: 'Paneer Tikka', unit_price: 250, qty: 1, round_number: 1, item_status: 'cancelled', kot_station: 'Tandoor', is_voided: true, cancelled_by_role: 'waiter', cancelled_by_name: 'Ravi', cancel_reason: 'Customer Changed Mind', was_preparing_on_cancel: true, cancelled_at: '2026-12-18T10:05:00Z', cancel_acknowledged_at: null },
      { id: 'i3', item_name: 'Butter Naan', unit_price: 60, qty: 2, round_number: 2, item_status: 'preparing', kot_station: 'Tandoor', is_voided: false },
      { id: 'i4', item_name: 'Butter Naan', unit_price: 60, qty: 1, round_number: 2, item_status: 'cancelled', kot_station: 'Tandoor', is_voided: true, cancelled_at: '2026-12-18T10:01:00Z', cancel_acknowledged_at: '2026-12-18T10:02:00Z' }
    ];

    const part = cfDineInLib.partitionKdsSessionItems(items, []);
    assert.equal(part.unackCancelledItems.length, 1);
    assert.equal(part.unackCancelledItems[0].id, 'i2');
    assert.equal(part.ackCancelledItems.length, 1);
    assert.equal(part.ackCancelledItems[0].id, 'i4');
    assert.equal(part.rounds.length, 2);
    assert.equal(part.rounds[0].roundNumber, 2); // Preparing round 2 first, Ready round 1 dimmed below
    assert.equal(part.rounds[1].allReadyOrServed, true);

    // Waiter includes cancelled items in fired rounds while bill excludes them
    const waiterRounds = nodeDineInLib.sortKdsSessionRounds(items, [], { includeCancelled: true });
    assert.equal(waiterRounds.find(r => r.roundNumber === 1).items.length, 2);
    const defaultRounds = nodeDineInLib.sortKdsSessionRounds(items, []);
    assert.equal(defaultRounds.find(r => r.roundNumber === 1).items.length, 1);

    // Batch cooking summary excludes cancelled naan (only counts 2 pending/preparing naans)
    const batchSum = cfDineInLib.computeBatchCookingSummary({ dineInItems: items });
    assert.deepEqual(batchSum, [{ name: 'Butter Naan', qty: 2 }]);

    // Bill excludes Paneer Tikka (250) and 1 cancelled Butter Naan (60): 2*300 + 2*60 = 720
    const bill = nodeDineInLib.calculateDineInBill(items, { gst_enabled: true, gst_scheme: 'regular_5', gst_mode: 'exclusive', auto_round_off: true });
    assert.equal(bill.subtotal, 720);
    assert.equal(bill.grandTotal, 756);

    assert.equal(
      cfDineInLib.formatCancelledItemAttribution(items[1]),
      'Waiter: Ravi • Customer Changed Mind'
    );
  });

  test('3. E2E Waiter & Admin Cancellation Loop, Partial Qty Split, Anti-Theft Guard & Auto Bill Recalc (CF + Node RPC & Fallback)', async () => {
    const env = { SESSION_SECRET: 'test-phase36-cancel-loop-secret-32chars', ADMIN_PIN: '1234', OWNER_PIN: '9999' };
    const prevSecret = process.env.SESSION_SECRET;
    process.env.NODE_ENV = 'test';
    process.env.SESSION_SECRET = env.SESSION_SECRET;

    const callCf = async (sb, payload, token) => {
      const headers = { 'Content-Type': 'application/json' };
      if (token) headers.Authorization = `Bearer ${token}`;
      const res = await cfDineInHandler({
        request: new Request('http://localhost:5173/api/dine-in', {
          method: 'POST',
          headers,
          body: JSON.stringify(payload)
        }),
        env,
        sb
      });
      return { status: res.status, data: await res.json() };
    };

    const callNode = async (sb, payload, token) => {
      const reqHeaders = { host: 'localhost:5173' };
      if (token) reqHeaders.authorization = `Bearer ${token}`;
      const res = {
        statusCode: 200,
        body: null,
        setHeader() {},
        status(c) { this.statusCode = c; return this; },
        json(b) { this.body = b; return this; },
        end() { return this; }
      };
      await nodeDineInHandler({ method: 'POST', url: '/api/dine-in', headers: reqHeaders, body: payload, sb }, res);
      return { status: res.statusCode, data: res.body };
    };

    try {
      for (const withRpc of [true, false]) {
        const sb = createPhase36MockSb({ withRpc });
        const adminTok = createAdminToken(undefined, 'admin', env);
        const loginRes = await callCf(sb, { action: 'waiter_login', pin: '1111' }, '');
        assert.equal(loginRes.status, 200);
        const waiterTok = loginRes.data.token;

        // 1. Waiter punches 2x Chicken Biryani (600) + 1x Paneer Tikka (250) + 3x Butter Naan (180) = 1030 on T7
        const fireRes = await callCf(sb, {
          action: 'fire_waiter_kot',
          tableId: 'tbl-7',
          items: [
            { menuItemId: 'di-biryani', itemName: 'Chicken Biryani', unitPrice: 300, qty: 2, station: 'Main Kitchen' },
            { menuItemId: 'di-tikka', itemName: 'Paneer Tikka', unitPrice: 250, qty: 1, station: 'Tandoor' },
            { menuItemId: 'di-naan', itemName: 'Butter Naan', unitPrice: 60, qty: 3, station: 'Tandoor' }
          ]
        }, waiterTok);
        assert.equal(fireRes.status, 200);
        const sesId = fireRes.data.session.id;
        const biryaniRow = fireRes.data.createdItems.find(i => i.item_name === 'Chicken Biryani');
        const tikkaRow = fireRes.data.createdItems.find(i => i.item_name === 'Paneer Tikka');
        const naanRow = fireRes.data.createdItems.find(i => i.item_name === 'Butter Naan');

        // 2. Chef sets Paneer Tikka to preparing, Chicken Biryani to ready
        await callNode(sb, { action: 'update_kot_item_status', itemId: tikkaRow.id, newStatus: 'preparing' }, adminTok);
        await callCf(sb, { action: 'update_kot_item_status', itemId: biryaniRow.id, newStatus: 'ready' }, adminTok);

        // 3. Anti-theft guard: Waiter CANNOT cancel already-ready Chicken Biryani -> 403
        const blockedWaiterVoid = await callNode(sb, {
          action: 'cancel_dine_in_kot_item',
          itemId: biryaniRow.id,
          cancelQty: 1,
          reason: 'Customer Changed Mind'
        }, waiterTok);
        assert.equal(blockedWaiterVoid.status, 403);
        assert.match(blockedWaiterVoid.data.error, /Ask Cashier to Void/i);

        // 4. Waiter cancels preparing Paneer Tikka -> sets was_preparing_on_cancel=true, unack alarm, recalcs subtotal (1030 - 250 = 780)
        const cancelTikka = await callNode(sb, {
          action: 'cancel_dine_in_kot_item',
          itemId: tikkaRow.id,
          cancelQty: 1,
          reason: 'Customer Changed Mind'
        }, waiterTok);
        assert.equal(cancelTikka.status, 200);
        assert.equal(cancelTikka.data.cancelledItem.item_status, 'cancelled');
        assert.equal(cancelTikka.data.cancelledItem.is_voided, true);
        assert.equal(cancelTikka.data.cancelledItem.was_preparing_on_cancel, true);
        assert.equal(cancelTikka.data.cancelledItem.cancel_acknowledged_at, null);
        assert.equal(cancelTikka.data.bill.subtotal, 780);

        // 5. Partial cancel: Waiter cancels 1 of 3 Butter Naan -> remaining row has qty=2, sibling cancelled row has qty=1
        const partialNaan = await callCf(sb, {
          action: 'cancel_dine_in_kot_item',
          itemId: naanRow.id,
          cancelQty: 1,
          reason: 'Wrong Entry'
        }, waiterTok);
        assert.equal(partialNaan.status, 200);
        assert.equal(partialNaan.data.wasPartial, true);
        assert.equal(partialNaan.data.remainingItem.qty, 2);
        assert.equal(partialNaan.data.cancelledItem.qty, 1);
        assert.equal(partialNaan.data.cancelledItem.item_status, 'cancelled');
        assert.equal(partialNaan.data.bill.subtotal, 720); // 600 + 120

        // 6. kitchen_in_bootstrap receives cancelled items alongside active items, zero prices in KDS card helper
        const kdsBoot = await callCf(sb, { action: 'kitchen_in_bootstrap' }, adminTok);
        assert.equal(kdsBoot.status, 200);
        const kdsSesItems = kdsBoot.data.kotItems.filter(i => i.session_id === sesId);
        const part = cfDineInLib.partitionKdsSessionItems(kdsSesItems, kdsBoot.data.kotBatches);
        assert.equal(part.unackCancelledItems.length, 2);

        // 7. Chef acknowledges cancelled Paneer Tikka -> stamps cancel_acknowledged_at, only 1 unack cancel left
        const ackRes = await callNode(sb, { action: 'acknowledge_cancelled_kot_item', itemId: tikkaRow.id }, adminTok);
        assert.equal(ackRes.status, 200);
        assert.ok(ackRes.data.item.cancel_acknowledged_at);

        // 8. Admin Cashier requires non-empty reason (400 if empty), can void Ready item with reason -> subtotal drops by 300 (1 Biryani) -> 420
        const adminNoReason = await callCf(sb, {
          action: 'cancel_dine_in_kot_item',
          itemId: biryaniRow.id,
          cancelQty: 1,
          reason: ''
        }, adminTok);
        assert.equal(adminNoReason.status, 400);

        const adminPartialReady = await callNode(sb, {
          action: 'cancel_dine_in_kot_item',
          itemId: biryaniRow.id,
          cancelQty: 1,
          reason: 'Guest found hair / remake'
        }, adminTok);
        assert.equal(adminPartialReady.status, 200);
        assert.equal(adminPartialReady.data.bill.subtotal, 420); // 300 + 120
        assert.equal(adminPartialReady.data.cancelledItem.cancelled_by_role, 'admin');
      }
    } finally {
      if (prevSecret === undefined) delete process.env.SESSION_SECRET;
      else process.env.SESSION_SECRET = prevSecret;
    }
  });

  test('4. UI Wiring: Waiter Cancel Sheet, Admin Tables + Bill It Modals & Kitchen-In Red Alarm Guardrails', () => {
    const audioJs = readFile('src/utils/kitchenAudio.js');
    const waiterJs = readFile('src/waiter/WaiterApp.jsx');
    const adminHtml = readFile('admin.html');
    const adminDineInJs = readFile('adminDineIn.js');
    const kitchenInJs = readFile('src/kitchenIn/KitchenInApp.jsx');

    assert.match(audioJs, /export function playKitchenCancelAlarm/);

    assert.match(waiterJs, /canWaiterCancelKotItem/);
    assert.match(waiterJs, /Confirm Cancel Dish/);
    assert.match(waiterJs, /Already Ready\/Served — Ask Cashier to Void/);
    assert.match(waiterJs, /Cancel All/);
    assert.match(waiterJs, /• Cancelled/);
    assert.doesNotMatch(waiterJs, /setInterval\(/);

    assert.match(adminHtml, /modal-di-cancel-item-backdrop/);
    assert.match(adminHtml, /Confirm Cancel \/ Void/);
    assert.match(adminDineInJs, /data-void-item-id/);
    assert.match(adminDineInJs, /data-bill-void-item-id/);
    assert.match(adminDineInJs, /cancel_dine_in_kot_item/);

    assert.match(kitchenInJs, /playKitchenCancelAlarm/);
    assert.match(kitchenInJs, /partitionKdsSessionItems/);
    assert.match(kitchenInJs, /ITEM CANCELLED/);
    assert.match(kitchenInJs, /STOP COOKING/);
    assert.match(kitchenInJs, /✓ Got It/);
    assert.match(kitchenInJs, /acknowledge_cancelled_kot_item/);
    assert.doesNotMatch(kitchenInJs, /formatRs|₹/);
    assert.doesNotMatch(kitchenInJs, /setInterval\(/);
  });
});
