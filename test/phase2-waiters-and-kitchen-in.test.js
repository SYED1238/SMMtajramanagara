import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { createAdminToken } from '../functions/api/_auth.js';
import { onRequest as cfDineInHandler } from '../functions/api/dine-in.js';
import nodeDineInHandler from '../api/dine-in.js';
import { onRequest as cfOrderActionHandler } from '../functions/api/order-action.js';
import nodeOrderActionHandler from '../api/order-action.js';
import * as cfMath from '../functions/api/_dineIn.js';
import * as nodeMath from '../api/_dineIn.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, '..');

function readFile(rel) {
  return fs.readFileSync(path.join(ROOT, rel), 'utf8');
}

function createPhase2MockSb(seed = {}, { withRpc = false, missingLastKotAt = false } = {}) {
  let seqId = 1;
  let kotSeq = 200;

  const db = {
    dine_in_sections: structuredClone(seed.dine_in_sections || [
      { id: 'sec-main', name: 'Main Hall', sort_order: 1, is_active: true, created_at: '2026-12-18T00:00:00Z' },
      { id: 'sec-ac', name: 'A/C Section', sort_order: 2, is_active: true, created_at: '2026-12-18T00:00:00Z' }
    ]),
    dine_in_tables: structuredClone(seed.dine_in_tables || [
      { id: 'tbl-t7', section_id: 'sec-main', table_number: 'T7', capacity: 4, status: 'free', active_session_id: null, sort_order: 7, is_active: true },
      { id: 'tbl-ac2', section_id: 'sec-ac', table_number: 'AC-2', capacity: 6, status: 'free', active_session_id: null, sort_order: 2, is_active: true }
    ]),
    dine_in_waiters: structuredClone(seed.dine_in_waiters || []),
    dine_in_menu_overrides: structuredClone(seed.dine_in_menu_overrides || []),
    dine_in_categories: structuredClone(seed.dine_in_categories || [
      { id: 'dicat-1', name: 'Biryanis', emoji: '🍚', sort_order: 1, is_active: true, created_at: '2026-12-18T00:00:00Z', updated_at: '2026-12-18T00:00:00Z' },
      { id: 'dicat-2', name: 'Tandoor', emoji: '🔥', sort_order: 2, is_active: true, created_at: '2026-12-18T00:00:00Z', updated_at: '2026-12-18T00:00:00Z' }
    ]),
    dine_in_menu_items: structuredClone(seed.dine_in_menu_items || [
      {
        id: 'di-biryani',
        category_id: 'dicat-1',
        name: 'Chicken Biryani',
        price: 340,
        kot_station: 'Main Kitchen',
        is_available: true,
        in_stock: true,
        diet: 'Non-Veg',
        sort_order: 1,
        created_at: '2026-12-18T00:00:00Z',
        updated_at: '2026-12-18T00:00:00Z'
      },
      {
        id: 'di-naan',
        category_id: 'dicat-2',
        name: 'Butter Naan',
        price: 60,
        kot_station: 'Tandoor',
        is_available: true,
        in_stock: true,
        diet: 'Veg',
        sort_order: 2,
        created_at: '2026-12-18T00:00:00Z',
        updated_at: '2026-12-18T00:00:00Z'
      }
    ]),
    dine_in_charge_settings: structuredClone(seed.dine_in_charge_settings || [
      { ...cfMath.DEFAULT_DINE_IN_CHARGE_SETTINGS }
    ]),
    dine_in_sessions: structuredClone(seed.dine_in_sessions || []),
    dine_in_kot_batches: structuredClone(seed.dine_in_kot_batches || []),
    dine_in_kot_items: structuredClone(seed.dine_in_kot_items || []),
    dishes: structuredClone(seed.dishes || []),
    orders: structuredClone(seed.orders || [
      {
        id: '#TAJ-501',
        created_at: '2026-12-18T09:00:00Z',
        status: 'pending',
        status_label: 'Pending',
        customer_name: 'Unaccepted User',
        items: [{ name: 'Should Not Appear', quantity: 1, price: 200 }],
        total: 200
      },
      {
        id: '#TAJ-502',
        created_at: '2026-12-18T09:05:00Z',
        status: 'accepted',
        status_label: 'Accepted',
        customer_name: 'Aarav Sharma',
        items: [{ name: 'Chicken Biryani', quantity: 2, kot_station: 'Main Kitchen' }],
        items_summary: '2x Chicken Biryani'
      },
      {
        id: '#TAJ-503',
        created_at: '2026-12-18T09:06:00Z',
        status: 'ready_for_pickup',
        status_label: 'Ready to Dispatch',
        customer_name: 'Done User',
        items: [{ name: 'Paneer Tikka', quantity: 1, kot_station: 'Tandoor' }]
      }
    ])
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
      if (f.type === 'in') return f.vals.includes(r[f.col]);
      if (f.type === 'not_null') return r[f.col] !== null && r[f.col] !== undefined;
      if (f.type === 'gte') return r[f.col] !== undefined && r[f.col] !== null && String(r[f.col]) >= String(f.val);
      if (f.type === 'lte') return r[f.col] !== undefined && r[f.col] !== null && String(r[f.col]) <= String(f.val);
      return true;
    }));

    const execute = async () => {
      if (missingLastKotAt && table === 'dine_in_sessions' && orderBys.some(o => o.col === 'last_kot_at')) {
        return { data: null, error: { code: '42703', message: 'column dine_in_sessions.last_kot_at does not exist' } };
      }

      const tableRows = db[table];
      if (tableRows === undefined) {
        return { data: null, error: { code: '42P01', message: `relation "public.${table}" does not exist` } };
      }

      const applyOrAwareFilters = (rows) => rows.filter(r => filters.every(f => {
        if (f.type === 'eq') return r[f.col] === f.val;
        if (f.type === 'neq') return r[f.col] !== f.val;
        if (f.type === 'or') return f.parts.some(p => r[p.col] === p.val);
        if (f.type === 'in') return f.vals.includes(r[f.col]);
        if (f.type === 'not_null') return r[f.col] !== null && r[f.col] !== undefined;
        if (f.type === 'gte') return r[f.col] !== undefined && r[f.col] !== null && String(r[f.col]) >= String(f.val);
        if (f.type === 'lte') return r[f.col] !== undefined && r[f.col] !== null && String(r[f.col]) <= String(f.val);
        return true;
      }));

      if (op === 'select') {
        let rows = applyOrAwareFilters([...tableRows]);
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
        const incoming = Array.isArray(payload) ? payload : [payload];
        const items = [];
        for (const row of incoming) {
          if (table === 'dine_in_waiters' && tableRows.some(w => w.pin_code === row.pin_code)) {
            return { data: null, error: { code: '23505', message: 'duplicate key value violates unique constraint "dine_in_waiters_pin_code_key"' } };
          }
          const id = row.id || `${table}-${seqId++}`;
          const rec = {
            created_at: new Date().toISOString(),
            ...structuredClone(row),
            id
          };
          if (table === 'dine_in_kot_batches' && !rec.kot_number) rec.kot_number = ++kotSeq;
          tableRows.push(rec);
          items.push(rec);
        }
        if (wantSingle || wantMaybeSingle) return { data: structuredClone(items[0]), error: null };
        return { data: structuredClone(items), error: null };
      }

      if (op === 'update') {
        const matched = tableRows.filter(r => filters.every(f => {
          if (f.type === 'eq') return r[f.col] === f.val;
          if (f.type === 'neq') return r[f.col] !== f.val;
          if (f.type === 'in') return f.vals.includes(r[f.col]);
          if (f.type === 'not_null') return r[f.col] !== null && r[f.col] !== undefined;
          return true;
        }));
        if (table === 'dine_in_waiters' && payload.pin_code !== undefined) {
          const conflict = tableRows.some(w => w.pin_code === payload.pin_code && !matched.includes(w));
          if (conflict) {
            return { data: null, error: { code: '23505', message: 'duplicate key value violates unique constraint "dine_in_waiters_pin_code_key"' } };
          }
        }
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
      update(patch) { op = 'update'; payload = patch; return builder; },
      delete() { op = 'delete'; return builder; },
      eq(col, val) { filters.push({ type: 'eq', col, val }); return builder; },
      neq(col, val) { filters.push({ type: 'neq', col, val }); return builder; },
      or(expr) {
        const parts = String(expr || '')
          .split(',')
          .map(s => {
            const m = s.trim().match(/^([^.]+)\.eq\.(.+)$/);
            return m ? { col: m[1], val: m[2] } : null;
          })
          .filter(Boolean);
        if (parts.length > 0) filters.push({ type: 'or', parts });
        return builder;
      },
      in(col, vals) { filters.push({ type: 'in', col, vals: Array.isArray(vals) ? vals : [] }); return builder; },
      not(col, opName, val) { if (opName === 'is' && val === null) filters.push({ type: 'not_null', col }); return builder; },
      gte(col, val) { filters.push({ type: 'gte', col, val }); return builder; },
      lte(col, val) { filters.push({ type: 'lte', col, val }); return builder; },
      limit() { return builder; },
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
      if (fnName === 'verify_waiter_pin') {
        const w = db.dine_in_waiters.find(row => row.pin_code === params.p_pin && row.is_active !== false);
        return { data: w ? { id: w.id, name: w.name, assigned_section_id: w.assigned_section_id || null } : null, error: null };
      }
      if (fnName === 'fire_waiter_kot') {
        const waiter = db.dine_in_waiters.find(w => w.id === params.p_waiter_id && w.is_active !== false);
        if (!waiter) return { data: null, error: { message: 'Waiter inactive or not found' } };
        const tbl = db.dine_in_tables.find(t => t.id === params.p_table_id);
        if (!tbl) return { data: null, error: { message: 'Table not found' } };
        let ses = db.dine_in_sessions.find(s => s.id === tbl.active_session_id && ['open', 'billed'].includes(s.status));
        const nowIso = new Date().toISOString();
        if (!ses) {
          ses = {
            id: `ses-${seqId++}`,
            table_id: tbl.id,
            table_label: tbl.table_number,
            status: 'open',
            waiter_id: waiter.id,
            waiter_name: waiter.name,
            current_round: 1,
            last_kot_at: nowIso,
            subtotal: 0,
            created_at: nowIso
          };
          db.dine_in_sessions.push(ses);
          Object.assign(tbl, { status: 'occupied', active_session_id: ses.id });
        } else {
          ses.current_round = Number(ses.current_round || 0) + 1;
          ses.last_kot_at = nowIso;
          if (!ses.waiter_id) {
            ses.waiter_id = waiter.id;
            ses.waiter_name = waiter.name;
          }
        }
        const batch = {
          id: `batch-${seqId++}`,
          session_id: ses.id,
          kot_number: ++kotSeq,
          station: 'Main Kitchen',
          batch_type: 'new',
          status: 'pending',
          waiter_id: waiter.id,
          waiter_name: waiter.name,
          round_number: ses.current_round,
          created_at: nowIso
        };
        db.dine_in_kot_batches.push(batch);
        for (const item of params.p_items_json || []) {
          db.dine_in_kot_items.push({
            id: `kitem-${seqId++}`,
            kot_batch_id: batch.id,
            session_id: ses.id,
            menu_item_id: item.menu_item_id,
            item_name: item.item_name,
            unit_price: item.unit_price,
            qty: item.qty,
            notes: item.notes || null,
            is_voided: false,
            waiter_id: waiter.id,
            waiter_name: waiter.name,
            kot_station: item.kot_station || 'Main Kitchen',
            round_number: ses.current_round,
            item_status: 'pending',
            created_at: nowIso
          });
        }
        ses.subtotal = db.dine_in_kot_items
          .filter(i => i.session_id === ses.id && !i.is_voided)
          .reduce((acc, i) => acc + Number(i.unit_price) * Number(i.qty), 0);
        return {
          data: {
            session_id: ses.id,
            kot_batch_id: batch.id,
            round_number: ses.current_round,
            table_label: tbl.table_number
          },
          error: null
        };
      }
      if (fnName === 'update_kot_item_status') {
        const item = db.dine_in_kot_items.find(i => i.id === params.p_item_id);
        if (!item) return { data: null, error: { message: 'Item not found' } };
        const st = cfMath.normalizeKotItemStatus(params.p_new_status);
        const nowIso = new Date().toISOString();
        item.item_status = st;
        if (st === 'preparing') item.preparing_at = item.preparing_at || nowIso;
        if (st === 'ready') item.ready_at = item.ready_at || nowIso;
        if (st === 'served') item.served_at = item.served_at || nowIso;
        return { data: structuredClone(item), error: null };
      }
      if (fnName === 'takeover_dine_in_table') {
        const ses = db.dine_in_sessions.find(s => s.id === params.p_session_id);
        const waiter = db.dine_in_waiters.find(w => w.id === params.p_new_waiter_id && w.is_active !== false);
        if (!ses || !waiter) return { data: null, error: { message: 'Session or waiter not found' } };
        ses.waiter_id = waiter.id;
        ses.waiter_name = waiter.name;
        const reassignedIds = [];
        for (const it of db.dine_in_kot_items) {
          if (it.session_id === ses.id && !it.is_voided && ['pending', 'preparing', 'ready'].includes(it.item_status)) {
            it.waiter_id = waiter.id;
            it.waiter_name = waiter.name;
            reassignedIds.push(it.id);
          }
        }
        return { data: { session: structuredClone(ses), reassigned_item_ids: reassignedIds }, error: null };
      }
      return { data: null, error: { code: '42883', message: 'function does not exist' } };
    };
  }

  return client;
}

describe('PHASE 2: WAITERS ADMIN TAB, /waiter PORTAL & /kitchen-in UNIFIED KDS', () => {
  test('1. Migration 38 & Rollback 38 SQL contracts, Dual-API parity, and Portal route configs', () => {
    const mig = readFile('supabase_migration_38_waiters_and_kitchen_in.sql');
    const rb = readFile('supabase_rollback_38_waiters_and_kitchen_in.sql');

    assert.match(mig, /CREATE TABLE IF NOT EXISTS public\.dine_in_waiters/i);
    assert.match(mig, /CHECK\s*\(\s*pin_code\s*~\s*'\^\[0-9\]\{4\}\$'\s*\)/i);
    assert.match(mig, /service_role_manage_dine_in_waiters[\s\S]*TO service_role/i);
    assert.match(mig, /REVOKE ALL ON TABLE public\.dine_in_waiters FROM anon;/i);
    assert.match(mig, /REVOKE ALL ON TABLE public\.dine_in_waiters FROM authenticated;/i);
    assert.match(mig, /ALTER TABLE public\.dine_in_sessions[\s\S]*ADD COLUMN IF NOT EXISTS waiter_id/i);
    assert.match(mig, /ALTER TABLE public\.dine_in_sessions[\s\S]*ADD COLUMN IF NOT EXISTS current_round/i);
    assert.match(mig, /ALTER TABLE public\.dine_in_sessions[\s\S]*ADD COLUMN IF NOT EXISTS last_kot_at/i);
    assert.match(mig, /ALTER TABLE public\.dine_in_kot_batches[\s\S]*ADD COLUMN IF NOT EXISTS round_number/i);
    assert.match(mig, /ALTER TABLE public\.dine_in_kot_items[\s\S]*ADD COLUMN IF NOT EXISTS item_status/i);
    assert.match(mig, /ALTER TABLE public\.dine_in_kot_items[\s\S]*ADD COLUMN IF NOT EXISTS preparing_at/i);
    assert.match(mig, /ALTER TABLE public\.dine_in_kot_items[\s\S]*ADD COLUMN IF NOT EXISTS ready_at/i);
    assert.match(mig, /ALTER TABLE public\.dine_in_kot_items[\s\S]*ADD COLUMN IF NOT EXISTS served_at/i);
    assert.match(mig, /idx_dine_in_kot_items_waiter_status/i);
    assert.match(mig, /idx_dine_in_kot_items_session_round/i);
    assert.match(mig, /ALTER TABLE public\.dine_in_kot_items REPLICA IDENTITY FULL/i);
    assert.match(mig, /CREATE OR REPLACE FUNCTION public\.verify_waiter_pin/i);
    assert.match(mig, /CREATE OR REPLACE FUNCTION public\.fire_waiter_kot/i);
    assert.match(mig, /CREATE OR REPLACE FUNCTION public\.update_kot_item_status/i);
    assert.match(mig, /CREATE OR REPLACE FUNCTION public\.takeover_dine_in_table/i);
    assert.doesNotMatch(mig, /ALTER TABLE public\.(orders|dishes|categories)\s+(ADD|DROP|RENAME)/i, 'Migration 38 must never alter Delivery tables');

    assert.match(rb, /DROP FUNCTION IF EXISTS public\.takeover_dine_in_table/i);
    assert.match(rb, /DROP FUNCTION IF EXISTS public\.update_kot_item_status/i);
    assert.match(rb, /DROP FUNCTION IF EXISTS public\.fire_waiter_kot/i);
    assert.match(rb, /DROP FUNCTION IF EXISTS public\.verify_waiter_pin/i);
    assert.match(rb, /DROP TABLE IF EXISTS public\.dine_in_waiters/i);

    assert.equal(readFile('functions/api/_auth.js'), readFile('api/_auth.js'));
    assert.equal(readFile('functions/api/_dineIn.js'), readFile('api/_dineIn.js'));
    assert.equal(readFile('functions/api/_dineInService.js'), readFile('api/_dineInService.js'));

    const viteCfg = readFile('vite.config.js');
    const workerJs = readFile('worker.js');
    const headersCfg = readFile('public/_headers');
    for (const fileSrc of [viteCfg, workerJs]) {
      assert.match(fileSrc, /'\/waiter':\s*'\/waiter\.html'/);
      assert.match(fileSrc, /'\/kitchen-in':\s*'\/kitchen-in\.html'/);
    }
    assert.match(viteCfg, /waiter:\s*path\.resolve/);
    assert.match(viteCfg, /kitchenIn:\s*path\.resolve/);
    assert.match(headersCfg, /\/waiter/);
    assert.match(headersCfg, /\/kitchen-in/);
  });

  test('2. Pure helpers: PIN format, KDS same-box round ordering, cross-channel batch summary, 3m cold-food alerts & Realtime delta', () => {
    assert.equal(cfMath.isValidWaiterPin('1111'), true);
    assert.equal(cfMath.isValidWaiterPin('0987'), true);
    assert.equal(cfMath.isValidWaiterPin('123'), false);
    assert.equal(cfMath.isValidWaiterPin('12ab'), false);
    assert.equal(nodeMath.normalizeKotItemStatus('READY'), 'ready');
    assert.equal(nodeMath.normalizeKotItemStatus('unknown'), 'pending');

    const sortedRounds = cfMath.sortKdsSessionRounds([
      { id: 'i1', round_number: 1, item_status: 'ready', item_name: 'Chicken Biryani', kot_station: 'Main Kitchen' },
      { id: 'i2', round_number: 2, item_status: 'pending', item_name: 'Butter Naan', kot_station: 'Tandoor' },
      { id: 'i3', round_number: 3, item_status: 'preparing', item_name: 'Sweet Lassi', kot_station: 'Beverages' }
    ]);
    assert.deepEqual(sortedRounds.map(r => r.roundNumber), [3, 2, 1]);
    assert.equal(sortedRounds[0].hasPendingOrPreparing, true);
    assert.equal(sortedRounds[2].allReadyOrServed, true);

    const summaryAll = cfMath.computeBatchCookingSummary({
      dineInItems: [
        { item_name: 'Butter Naan', qty: 3, item_status: 'pending', kot_station: 'Tandoor' },
        { item_name: 'Chicken Biryani', qty: 2, item_status: 'ready', kot_station: 'Main Kitchen' }
      ],
      deliveryOrders: [
        { status: 'accepted', items: [{ name: 'Chicken Biryani', quantity: 2, kot_station: 'Main Kitchen' }] },
        { status: 'ready_for_pickup', items: [{ name: 'Chicken Biryani', quantity: 9, kot_station: 'Main Kitchen' }] }
      ],
      parcelOrders: [
        { status: 'preparing', items: [{ item_name: 'Butter Naan', qty: 2, item_status: 'preparing', kot_station: 'Tandoor' }] }
      ],
      stationFilter: 'all'
    });
    assert.deepEqual(summaryAll, [
      { name: 'Butter Naan', qty: 5 },
      { name: 'Chicken Biryani', qty: 2 }
    ]);

    const summaryTandoor = cfMath.computeBatchCookingSummary({
      dineInItems: [
        { item_name: 'Butter Naan', qty: 3, item_status: 'pending', kot_station: 'Tandoor' },
        { item_name: 'Chicken Biryani', qty: 1, item_status: 'pending', kot_station: 'Main Kitchen' }
      ],
      stationFilter: 'Tandoor'
    });
    assert.deepEqual(summaryTandoor, [{ name: 'Butter Naan', qty: 3 }]);

    const nowMs = Date.parse('2026-12-18T10:05:00Z');
    const alerts = cfMath.detectColdFoodAlerts([
      { id: 'c1', session_id: 'ses-1', item_name: 'Chicken Biryani', qty: 2, item_status: 'ready', ready_at: '2026-12-18T10:01:00Z', waiter_id: 'w1', waiter_name: 'Ravi' },
      { id: 'c2', session_id: 'ses-1', item_name: 'Sweet Lassi', qty: 1, item_status: 'ready', ready_at: '2026-12-18T10:03:30Z', waiter_id: 'w1', waiter_name: 'Ravi' }
    ], [{ id: 'ses-1', table_label: 'T7', status: 'open' }], nowMs);
    assert.equal(alerts.length, 1);
    assert.equal(alerts[0].id, 'c1');
    assert.equal(alerts[0].elapsedMins, 4);

    let list = [{ id: 'a', item_status: 'pending', qty: 1 }];
    list = cfMath.applyRealtimeRowDelta(list, { eventType: 'UPDATE', new: { id: 'a', item_status: 'ready' } }, 'id');
    assert.equal(list[0].item_status, 'ready');
    list = cfMath.applyRealtimeRowDelta(list, { eventType: 'INSERT', new: { id: 'b', item_status: 'pending', qty: 2 } }, 'id');
    assert.equal(list.length, 2);
    list = cfMath.applyRealtimeRowDelta(list, { eventType: 'DELETE', old: { id: 'a' } }, 'id');
    assert.deepEqual(list.map(x => x.id), ['b']);
  });

  test('3. End-to-End Waiter PIN Auth, targeted Ready alarms, Round 2 re-trigger, Takeover & role guards (CF + Node RPC & fallback)', async () => {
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

    const sb = createPhase2MockSb({}, { withRpc: true });

    const callCf = async (payload, token = '') => {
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

    const callNode = async (payload, token = '') => {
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
      await nodeDineInHandler({ method: 'POST', url: '/api/dine-in', headers: reqHeaders, body: payload, sb }, res);
      return { status: res.statusCode, data: res.body };
    };

    try {
      const adminToken = createAdminToken(undefined, 'admin', env);

      // Admin creates Waiter Ravi (1111) & Waiter Imran (2222)
      const raviSave = await callCf({
        action: 'save_waiter',
        waiter: { name: 'Ravi', pin_code: '1111', assigned_section_id: 'sec-main', is_active: true }
      }, adminToken);
      assert.equal(raviSave.status, 200);
      const raviId = raviSave.data.waiter.id;

      const imranSave = await callNode({
        action: 'save_waiter',
        waiter: { name: 'Imran', pin_code: '2222', assigned_section_id: 'sec-ac', is_active: true }
      }, adminToken);
      assert.equal(imranSave.status, 200);
      const imranId = imranSave.data.waiter.id;

      // Duplicate PIN rejected cleanly
      const dupSave = await callCf({
        action: 'save_waiter',
        waiter: { name: 'Dup', pin_code: '1111', is_active: true }
      }, adminToken);
      assert.equal(dupSave.status, 409);

      // Both waiters log in with PIN only -> signed 'waiter' tokens, zero PIN leakage
      const raviLogin = await callCf({ action: 'waiter_login', pin: '1111' });
      const imranLogin = await callNode({ action: 'waiter_login', pin: '2222' });
      assert.equal(raviLogin.status, 200);
      assert.equal(imranLogin.status, 200);
      assert.equal(raviLogin.data.waiter.name, 'Ravi');
      assert.equal(imranLogin.data.waiter.name, 'Imran');
      assert.equal('pin_code' in raviLogin.data.waiter, false);

      // Menu cache check on waiter_bootstrap
      const bootFull = await callCf({ action: 'waiter_bootstrap', knownMenuVersion: '' }, raviLogin.data.token);
      assert.equal(bootFull.status, 200);
      assert.equal(bootFull.data.menuChanged, true);
      assert.equal(bootFull.data.dineInMenuItems.length, 2);
      const version = bootFull.data.menuVersion;

      const bootCached = await callNode({ action: 'waiter_bootstrap', knownMenuVersion: version }, raviLogin.data.token);
      assert.equal(bootCached.status, 200);
      assert.equal(bootCached.data.menuChanged, false);
      assert.equal(bootCached.data.dineInMenuItems, undefined);

      // Waiter cannot invoke Admin actions
      const forbiddenWaiter = await callCf({ action: 'save_waiter', waiter: { name: 'Hack', pin_code: '9999' } }, raviLogin.data.token);
      assert.ok([401, 403].includes(forbiddenWaiter.status));

      // Ravi punches Round 1 on Table T7 -> stamped with Ravi's waiter_id
      const round1 = await callCf({
        action: 'fire_waiter_kot',
        tableId: 'tbl-t7',
        items: [{ menu_item_id: 'di-biryani', item_name: 'Chicken Biryani', unit_price: 340, qty: 2, kot_station: 'Main Kitchen' }]
      }, raviLogin.data.token);
      assert.equal(round1.status, 200);
      assert.equal(round1.data.roundNumber, 1);
      assert.equal(round1.data.createdItems.length, 1);
      const biryaniItemId = round1.data.createdItems[0].id;
      const sessionId = round1.data.session.id;
      assert.equal(round1.data.createdItems[0].waiter_id, raviId);

      // KDS marks Round 1 Preparing -> Ready (using Admin/Kitchen token)
      // Waiter token attempting Preparing must fail with 403
      const waiterPrepDenied = await callCf({
        action: 'update_kot_item_status',
        itemId: biryaniItemId,
        newStatus: 'preparing'
      }, raviLogin.data.token);
      assert.equal(waiterPrepDenied.status, 403);

      const prepRes = await callCf({ action: 'update_kot_item_status', itemId: biryaniItemId, newStatus: 'preparing' }, adminToken);
      assert.equal(prepRes.status, 200);
      assert.equal(prepRes.data.item.item_status, 'preparing');
      assert.ok(prepRes.data.item.preparing_at);

      const readyRes = await callNode({ action: 'update_kot_item_status', itemId: biryaniItemId, newStatus: 'ready' }, adminToken);
      assert.equal(readyRes.status, 200);
      assert.equal(readyRes.data.item.item_status, 'ready');
      assert.ok(readyRes.data.item.ready_at);
      // Targeted alarm ownership: ONLY Ravi owns this item, NOT Imran!
      assert.equal(readyRes.data.item.waiter_id, raviId);
      assert.notEqual(readyRes.data.item.waiter_id, imranId);

      // Imran cannot mark Ravi's Ready item Served before Takeover
      const imranServeDenied = await callCf({ action: 'update_kot_item_status', itemId: biryaniItemId, newStatus: 'served' }, imranLogin.data.token);
      assert.equal(imranServeDenied.status, 403);

      // Ravi marks Round 1 Served
      const raviServed = await callCf({ action: 'update_kot_item_status', itemId: biryaniItemId, newStatus: 'served' }, raviLogin.data.token);
      assert.equal(raviServed.status, 200);
      assert.equal(raviServed.data.item.item_status, 'served');

      // Ravi punches Round 2 (2 Butter Naan) on same T7 -> reuses exact same session!
      const round2 = await callNode({
        action: 'fire_waiter_kot',
        tableId: 'tbl-t7',
        items: [{ menu_item_id: 'di-naan', item_name: 'Butter Naan', unit_price: 60, qty: 2, kot_station: 'Tandoor' }]
      }, raviLogin.data.token);
      assert.equal(round2.status, 200);
      assert.equal(round2.data.roundNumber, 2);
      assert.equal(round2.data.session.id, sessionId);
      const naanItemId = round2.data.createdItems[0].id;

      const sortedAfterR2 = cfMath.sortKdsSessionRounds(sb.db.dine_in_kot_items, sb.db.dine_in_kot_batches);
      assert.deepEqual(sortedAfterR2.map(r => r.roundNumber), [2, 1]);
      assert.equal(sortedAfterR2[0].hasPendingOrPreparing, true);
      assert.equal(sortedAfterR2[1].allReadyOrServed, true);

      // Shift Handover: Imran takes over T7 -> session & unserved Round 2 reassigned to Imran, served Round 1 preserves Ravi
      const takeoverRes = await callCf({ action: 'takeover_dine_in_table', sessionId }, imranLogin.data.token);
      assert.equal(takeoverRes.status, 200);
      assert.equal(takeoverRes.data.session.waiter_id, imranId);
      const naanAfterTakeover = sb.db.dine_in_kot_items.find(i => i.id === naanItemId);
      const biryaniAfterTakeover = sb.db.dine_in_kot_items.find(i => i.id === biryaniItemId);
      assert.equal(naanAfterTakeover.waiter_id, imranId);
      assert.equal(biryaniAfterTakeover.waiter_id, raviId);

      // Deactivating Imran blocks login & bootstrap immediately
      const deactivateRes = await callCf({
        action: 'save_waiter',
        waiter: { id: imranId, name: 'Imran', pin_code: '2222', is_active: false }
      }, adminToken);
      assert.equal(deactivateRes.status, 200);
      const blockedLogin = await callCf({ action: 'waiter_login', pin: '2222' });
      assert.equal(blockedLogin.status, 401);
      const blockedBoot = await callCf({ action: 'waiter_bootstrap' }, imranLogin.data.token);
      assert.equal(blockedBoot.status, 403);
    } finally {
      process.env.NODE_ENV = prevNodeEnv;
      process.env.SESSION_SECRET = prevSecret;
    }
  });

  test('4. Kitchen Inside bootstrap (Accepted/Cooking Delivery, Zero Prices, pre-Mig-38 fallback) + Delivery status advance + Client invariants', async () => {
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

      // Fallback pre-Migration 38 (missing last_kot_at column on dine_in_sessions) succeeds gracefully
      const sbFallback = createPhase2MockSb({}, { withRpc: false, missingLastKotAt: true });
      const resKds = await cfDineInHandler({
        request: new Request('http://localhost:5173/api/dine-in', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminToken}` },
          body: JSON.stringify({ action: 'kitchen_in_bootstrap' })
        }),
        env,
        sb: sbFallback
      });
      assert.equal(resKds.status, 200);
      const kdsBody = await resKds.json();
      assert.equal(kdsBody.deliveryOrders.length, 1);
      assert.equal(kdsBody.deliveryOrders[0].id, '#TAJ-502');
      assert.equal('total' in kdsBody.deliveryOrders[0], false);
      assert.deepEqual(kdsBody.parcelOrders, []);

      // Delivery transition accepted -> cooking -> ready_for_pickup on /api/order-action (CF & Node with mock sb)
      // Note: push_subscriptions table empty array so push dispatch check doesn't throw 42P01
      sbFallback.db.push_subscriptions = [];
      const cfCooking = await cfOrderActionHandler({
        request: new Request('https://smmtaj-ramanagara.foodbliz.in/api/order-action', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminToken}` },
          body: JSON.stringify({
            action: 'update_status',
            orderId: '#TAJ-502',
            status: 'cooking',
            statusLabel: 'Preparing',
            stepIndex: 1
          })
        }),
        env,
        sb: sbFallback
      });
      const cfCookJson = await cfCooking.json();
      assert.equal(cfCooking.status, 200, JSON.stringify(cfCookJson));
      assert.equal(cfCookJson.order.status, 'cooking');

      const nodeReadyRes = {
        statusCode: 200,
        headers: {},
        body: null,
        setHeader() {},
        status(c) { this.statusCode = c; return this; },
        json(b) { this.body = b; return this; },
        end() { return this; }
      };
      await nodeOrderActionHandler({
        method: 'POST',
        url: '/api/order-action',
        headers: { host: 'localhost:5173', authorization: `Bearer ${adminToken}` },
        body: {
          action: 'update_status',
          orderId: '#TAJ-502',
          status: 'ready_for_pickup',
          statusLabel: 'Ready to Dispatch',
          stepIndex: 2
        },
        sb: sbFallback
      }, nodeReadyRes);
      assert.equal(nodeReadyRes.statusCode, 200, JSON.stringify(nodeReadyRes.body));
      assert.equal(nodeReadyRes.body.order.status, 'ready_for_pickup');
      assert.equal(nodeReadyRes.body.order.statusLabel || nodeReadyRes.body.order.status_label, 'Ready to Dispatch');

      // Check Admin 5-tab sidebar exact order & Cold Food banner
      const adminHtml = readFile('admin.html');
      const idxTables = adminHtml.indexOf('capsule-btn-dinein-tables');
      const idxMenu = adminHtml.indexOf('capsule-btn-dinein-menu');
      const idxCharges = adminHtml.indexOf('capsule-btn-dinein-gst');
      const idxBillIt = adminHtml.indexOf('capsule-btn-dinein-bill');
      const idxWaiters = adminHtml.indexOf('capsule-btn-dinein-waiters');
      assert.ok(idxTables > 0 && idxTables < idxMenu && idxMenu < idxCharges && idxCharges < idxBillIt && idxBillIt < idxWaiters);
      assert.match(adminHtml, /id="di-cold-food-alert-strip"/);

      // Check Waiter Portal client invariants: server-side waiter_id Realtime filter, zero setInterval polling, localStorage cache
      const waiterSrc = readFile('src/waiter/WaiterApp.jsx');
      const audioSrc = readFile('src/utils/kitchenAudio.js');
      assert.match(waiterSrc, /filter:\s*`waiter_id=eq\.\$\{waiterId\}`/);
      assert.doesNotMatch(waiterSrc, /\bsetInterval\s*\(/);
      assert.match(waiterSrc, /localStorage\./);
      assert.match(waiterSrc, /playWaiterReadyDoubleChime/);
      assert.match(audioSrc, /navigator\.vibrate\(\[250,\s*120,\s*250\]\)/);

      // Check Kitchen Inside Portal invariants: zero setInterval polling, zero currency/prices, all 3 channel badges
      const kitchenSrc = readFile('src/kitchenIn/KitchenInApp.jsx');
      assert.doesNotMatch(kitchenSrc, /\bsetInterval\s*\(/);
      assert.doesNotMatch(kitchenSrc, /formatRs|₹/);
      assert.match(kitchenSrc, /Delivery • PACK/);
      assert.match(kitchenSrc, /Dine-In • PLATE/);
      assert.match(kitchenSrc, /Parcel • PACK/);
      assert.match(kitchenSrc, /Mark Ready for Rider/);
    } finally {
      process.env.NODE_ENV = prevNodeEnv;
      process.env.SESSION_SECRET = prevSecret;
    }
  });
});
