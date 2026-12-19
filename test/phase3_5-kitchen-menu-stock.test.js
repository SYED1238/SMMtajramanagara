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

function createPhase35MockSb({ withRpc = true } = {}) {
  const db = {
    categories: [
      { id: 'cat-tandoor', name: 'Tandoor Starters', slug: 'tandoor', emoji: '🔥', sort_order: 1 },
      { id: 'cat-biryani', name: 'Biryanis', slug: 'biryani', emoji: '🍚', sort_order: 2 }
    ],
    dishes: [
      {
        id: 'dish-tandoori',
        name: 'Tandoori Chicken',
        category: 'tandoor',
        price: 380,
        in_stock: true,
        stock_out_date: null,
        stock_out_mode: null,
        sort_order: 1
      },
      {
        id: 'dish-biryani',
        name: 'Chicken Dum Biryani',
        category: 'biryani',
        price: 340,
        in_stock: true,
        stock_out_date: null,
        stock_out_mode: null,
        sort_order: 2
      }
    ],
    dine_in_sections: [{ id: 'sec-1', name: 'Main Hall', sort_order: 1, is_active: true }],
    dine_in_tables: [{ id: 'tbl-1', section_id: 'sec-1', table_number: 'T1', capacity: 4, status: 'free', is_active: true }],
    dine_in_sessions: [],
    dine_in_kot_batches: [],
    dine_in_kot_items: [],
    dine_in_waiters: [{ id: 'wait-1', name: 'Ravi', pin_code: '1111', assigned_section_id: 'sec-1', is_active: true }],
    dine_in_categories: [
      { id: 'dicat-1', name: 'Tandoor Starters', sort_order: 1, is_active: true },
      { id: 'dicat-2', name: 'Biryanis', sort_order: 2, is_active: true },
      { id: 'dicat-3', name: 'Beverages', sort_order: 3, is_active: true }
    ],
    dine_in_menu_items: [
      {
        id: 'di-tandoori',
        category_id: 'dicat-1',
        name: 'Tandoori Chicken',
        price: 390,
        kot_station: 'Tandoor',
        is_available: true,
        source_delivery_item_id: 'dish-tandoori',
        sort_order: 1,
        updated_at: '2026-12-18T00:00:00.000Z'
      },
      {
        id: 'di-water',
        category_id: 'dicat-3',
        name: 'Mineral Water 1L',
        price: 30,
        kot_station: 'Beverages',
        is_available: true,
        source_delivery_item_id: null,
        sort_order: 2,
        updated_at: '2026-12-18T00:00:00.000Z'
      }
    ],
    dine_in_charge_settings: [{ id: 1, gst_enabled: true }],
    parcel_categories: [
      { id: 'prccat-1', name: 'Tandoor Starters', sort_order: 1, is_active: true },
      { id: 'prccat-2', name: 'Biryanis', sort_order: 2, is_active: true }
    ],
    parcel_menu_items: [
      {
        id: 'prc-tandoori',
        category_id: 'prccat-1',
        name: 'Tandoori Chicken',
        price: 400,
        kot_station: 'Tandoor',
        is_available: true,
        source_item_id: 'dish-tandoori',
        source_channel: 'delivery',
        sort_order: 1,
        updated_at: '2026-12-18T00:00:00.000Z'
      },
      {
        id: 'prc-biryani',
        category_id: 'prccat-2',
        name: 'Chicken Dum Biryani',
        price: 350,
        kot_station: 'Main Kitchen',
        is_available: true,
        source_item_id: 'dish-biryani',
        source_channel: 'delivery',
        sort_order: 2,
        updated_at: '2026-12-18T00:00:00.000Z'
      }
    ]
  };

  function makeQuery(table) {
    let op = 'select';
    let payload = null;
    const filters = [];
    const orderBys = [];
    let wantSingle = false;
    let wantMaybeSingle = false;

    const applyFilters = (rows) => rows.filter(r => filters.every(f => {
      if (f.type === 'eq') return r[f.col] === f.val;
      if (f.type === 'in') return f.vals.includes(r[f.col]);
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
        if (wantSingle) {
          if (rows.length === 0) return { data: null, error: { code: 'PGRST116', message: 'No rows' } };
          return { data: structuredClone(rows[0]), error: null };
        }
        if (wantMaybeSingle) {
          return { data: rows[0] ? structuredClone(rows[0]) : null, error: null };
        }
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
      select() { return builder; },
      update(patch) { op = 'update'; payload = patch; return builder; },
      eq(col, val) { filters.push({ type: 'eq', col, val }); return builder; },
      in(col, vals) { filters.push({ type: 'in', col, vals }); return builder; },
      order(col, opts) { orderBys.push({ col, asc: opts?.ascending !== false }); return builder; },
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
      if (fnName === 'kitchen_toggle_item_stock') {
        const ch = String(params.p_channel || 'delivery').toLowerCase();
        const id = String(params.p_item_id || '').trim();
        let cleanName = String(params.p_item_name || '').trim().toLowerCase();
        const avail = Boolean(params.p_new_available);
        const syncAll = params.p_sync_all_channels !== false;
        const mode = avail ? null : (String(params.p_stock_out_mode || 'manual').toLowerCase() === 'today' ? 'today' : 'manual');
        const outDate = mode === 'today' ? nodeDineInLib.getOperationalMenuDayKey() : null;

        let linkedDelId = ch === 'delivery' ? id : null;
        let linkedDiId = ch === 'dine_in' ? id : null;

        if (ch === 'delivery') {
          const r = db.dishes.find(x => String(x.id) === id);
          if (r && !cleanName) cleanName = r.name.trim().toLowerCase();
        } else if (ch === 'dine_in') {
          const r = db.dine_in_menu_items.find(x => String(x.id) === id);
          if (r) {
            if (!cleanName) cleanName = r.name.trim().toLowerCase();
            if (r.source_delivery_item_id) linkedDelId = r.source_delivery_item_id;
          }
        } else if (ch === 'parcel') {
          const r = db.parcel_menu_items.find(x => String(x.id) === id);
          if (r) {
            if (!cleanName) cleanName = r.name.trim().toLowerCase();
            if (r.source_item_id) {
              if (r.source_channel === 'dine-in') linkedDiId = r.source_item_id;
              else linkedDelId = r.source_item_id;
            }
          }
        }

        const delIds = [];
        const diIds = [];
        const prcIds = [];

        if (!syncAll) {
          if (ch === 'delivery') {
            for (const d of db.dishes) {
              if (String(d.id) === id) {
                d.in_stock = avail;
                d.stock_out_mode = mode;
                d.stock_out_date = outDate;
                delIds.push(d.id);
              }
            }
          } else if (ch === 'dine_in') {
            for (const di of db.dine_in_menu_items) {
              if (String(di.id) === id) {
                di.is_available = avail;
                di.stock_out_mode = mode;
                di.stock_out_date = outDate;
                diIds.push(di.id);
              }
            }
          } else if (ch === 'parcel') {
            for (const prc of db.parcel_menu_items) {
              if (String(prc.id) === id) {
                prc.is_available = avail;
                prc.stock_out_mode = mode;
                prc.stock_out_date = outDate;
                prcIds.push(prc.id);
              }
            }
          }
        } else {
          for (const d of db.dishes) {
            if ((ch === 'delivery' && String(d.id) === id) || (linkedDelId && String(d.id) === linkedDelId) || (cleanName && d.name.trim().toLowerCase() === cleanName)) {
              d.in_stock = avail;
              d.stock_out_mode = mode;
              d.stock_out_date = outDate;
              delIds.push(d.id);
            }
          }
          const delSet = new Set(delIds);
          for (const di of db.dine_in_menu_items) {
            if ((ch === 'dine_in' && String(di.id) === id) || (linkedDiId && String(di.id) === linkedDiId) || (di.source_delivery_item_id && delSet.has(di.source_delivery_item_id)) || (cleanName && di.name.trim().toLowerCase() === cleanName)) {
              di.is_available = avail;
              di.stock_out_mode = mode;
              di.stock_out_date = outDate;
              diIds.push(di.id);
            }
          }
          const linkSet = new Set([...delIds, ...diIds]);
          for (const prc of db.parcel_menu_items) {
            if ((ch === 'parcel' && String(prc.id) === id) || (prc.source_item_id && linkSet.has(prc.source_item_id)) || (cleanName && prc.name.trim().toLowerCase() === cleanName)) {
              prc.is_available = avail;
              prc.stock_out_mode = mode;
              prc.stock_out_date = outDate;
              prcIds.push(prc.id);
            }
          }
        }

        return {
          data: {
            is_available: avail,
            updated_delivery_ids: delIds,
            updated_dine_in_ids: diIds,
            updated_parcel_ids: prcIds
          },
          error: null
        };
      }

      if (fnName === 'kitchen_mark_all_in_stock') {
        const scope = String(params.p_channel || 'all').toLowerCase();
        const delIds = [];
        const diIds = [];
        const prcIds = [];

        if (scope === 'all' || scope === 'delivery') {
          for (const d of db.dishes) {
            if (d.in_stock === false) {
              d.in_stock = true;
              d.stock_out_date = null;
              d.stock_out_mode = null;
              delIds.push(d.id);
            }
          }
        }
        if (scope === 'all' || scope === 'dine_in') {
          for (const di of db.dine_in_menu_items) {
            if (di.is_available === false) {
              di.is_available = true;
              diIds.push(di.id);
            }
          }
        }
        if (scope === 'all' || scope === 'parcel') {
          for (const prc of db.parcel_menu_items) {
            if (prc.is_available === false) {
              prc.is_available = true;
              prcIds.push(prc.id);
            }
          }
        }

        return {
          data: {
            is_available: true,
            updated_delivery_ids: delIds,
            updated_dine_in_ids: diIds,
            updated_parcel_ids: prcIds
          },
          error: null
        };
      }

      return { data: null, error: { code: '42883', message: `function ${fnName} does not exist` } };
    };
  }

  return client;
}

describe('PHASE 3.5: KITCHEN-IN READ-ONLY MENU STOCK & CROSS-CHANNEL SYNC', () => {
  test('1. Migration 40 & Rollback 40 SQL and Dual-API Parity', () => {
    const mig = readFile('supabase_migration_40_kitchen_stock_sync.sql');
    const rb = readFile('supabase_rollback_40_kitchen_stock_sync.sql');

    assert.match(mig, /CREATE OR REPLACE FUNCTION public\.kitchen_toggle_item_stock/i);
    assert.match(mig, /CREATE OR REPLACE FUNCTION public\.kitchen_mark_all_in_stock/i);
    assert.match(mig, /SECURITY DEFINER/i);
    assert.match(mig, /GRANT EXECUTE ON FUNCTION public\.kitchen_toggle_item_stock.*TO service_role/i);
    assert.match(mig, /GRANT EXECUTE ON FUNCTION public\.kitchen_mark_all_in_stock.*TO service_role/i);
    assert.doesNotMatch(mig, /ALTER TABLE/i);
    assert.doesNotMatch(mig, /UPDATE\s+public\.(dishes|dine_in_menu_items|parcel_menu_items)\s+SET[^;]*\bprice\b/i);

    assert.match(rb, /DROP FUNCTION IF EXISTS public\.kitchen_mark_all_in_stock/i);
    assert.match(rb, /DROP FUNCTION IF EXISTS public\.kitchen_toggle_item_stock/i);

    assert.equal(readFile('functions/api/_dineIn.js'), readFile('api/_dineIn.js'));
    assert.equal(readFile('functions/api/_dineInService.js'), readFile('api/_dineInService.js'));
  });

  test('2. buildKitchenStockGroups & applyKitchenStockPatchToList Helpers', () => {
    const groups = cfDineInLib.buildKitchenStockGroups({
      deliveryItems: [
        { id: 'd1', name: 'Tandoori Chicken', categoryName: 'Tandoor', kot_station: 'Tandoor', is_available: true },
        { id: 'd2', name: 'Chicken Dum Biryani', categoryName: 'Biryanis', kot_station: 'Main Kitchen', is_available: false }
      ],
      dineInItems: [
        { id: 'di1', name: 'Tandoori Chicken', categoryName: 'Tandoor', kot_station: 'Tandoor', is_available: true, source_delivery_item_id: 'd1' },
        { id: 'di2', name: 'Mineral Water 1L', categoryName: 'Beverages', kot_station: 'Beverages', is_available: true }
      ],
      parcelItems: [
        { id: 'p1', name: 'Tandoori Chicken', categoryName: 'Tandoor', kot_station: 'Tandoor', is_available: false, source_item_id: 'd1', source_channel: 'delivery' }
      ]
    });

    assert.equal(groups.length, 3);
    const tandoori = groups.find(g => g.name === 'Tandoori Chicken');
    assert.ok(tandoori);
    assert.equal(tandoori.channels.delivery.id, 'd1');
    assert.equal(tandoori.channels.dine_in.id, 'di1');
    assert.equal(tandoori.channels.parcel.id, 'p1');
    assert.equal(tandoori.anyOutOfStock, true);
    assert.equal(tandoori.allOutOfStock, false);
    assert.equal(tandoori.is_available, true);
    assert.equal(tandoori.price, undefined);

    const biryani = groups.find(g => g.name === 'Chicken Dum Biryani');
    assert.equal(biryani.anyOutOfStock, true);
    assert.equal(biryani.allOutOfStock, true);

    // Patch Storefront dishes in memory via applyKitchenStockPatchToList
    const rawDishes = [
      { id: 'd1', name: 'Tandoori Chicken', in_stock: true, inStock: true },
      { id: 'd2', name: 'Chicken Dum Biryani', in_stock: true, inStock: true }
    ];
    const patchedDel = nodeDineInLib.applyKitchenStockPatchToList(rawDishes, {
      ids: ['d1'],
      itemName: 'Tandoori Chicken',
      isAvailable: false,
      availField: 'in_stock'
    });
    assert.equal(patchedDel[0].in_stock, false);
    assert.equal(patchedDel[0].inStock, false);
    assert.equal(patchedDel[0].stock_out_mode, 'manual');
    assert.equal(patchedDel[1].in_stock, true);

    const restoredDel = cfDineInLib.applyKitchenStockPatchToList(patchedDel, {
      ids: ['d1'],
      itemName: 'Tandoori Chicken',
      isAvailable: true,
      availField: 'in_stock'
    });
    assert.equal(restoredDel[0].in_stock, true);
    assert.equal(restoredDel[0].stock_out_mode, null);
  });

  test('3. End-to-End CF & Node Handlers: Read-Only Bootstrap, Sync-All Toggle, Isolated Parcel Toggle & Bulk Reset', async () => {
    const env = { SESSION_SECRET: 'test-phase35-kitchen-stock-sync-secret-32chars', ADMIN_PIN: '1234', OWNER_PIN: '9999' };
    const prevSecret = process.env.SESSION_SECRET;
    process.env.NODE_ENV = 'test';
    process.env.SESSION_SECRET = env.SESSION_SECRET;

    const sbRpc = createPhase35MockSb({ withRpc: true });
    const sbFallback = createPhase35MockSb({ withRpc: false });

    const callCf = async (sb, payload, withAuth = true) => {
      const token = withAuth ? createAdminToken(undefined, 'admin', env) : '';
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

    const callNode = async (sb, payload, withAuth = true) => {
      const token = withAuth ? createAdminToken(undefined, 'admin', env) : '';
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
      // Unauthenticated bootstrap rejected
      const unauth = await callCf(sbRpc, { action: 'kitchen_stock_bootstrap' }, false);
      assert.equal(unauth.status, 401);

      // Strictly read-only stock bootstrap returns ZERO prices
      const bootRes = await callCf(sbRpc, { action: 'kitchen_stock_bootstrap' });
      assert.equal(bootRes.status, 200);
      assert.equal(bootRes.data.deliveryItems.length, 2);
      assert.equal(bootRes.data.dineInItems.length, 2);
      assert.equal(bootRes.data.parcelItems.length, 2);
      for (const item of [...bootRes.data.deliveryItems, ...bootRes.data.dineInItems, ...bootRes.data.parcelItems]) {
        assert.equal(item.price, undefined);
      }

      // Sync-All toggle OUT OF STOCK on Tandoori Chicken -> updates Delivery, Dine-In, AND Parcel together
      const syncOffRes = await callCf(sbRpc, {
        action: 'kitchen_toggle_item_stock',
        channel: 'delivery',
        itemId: 'dish-tandoori',
        itemName: 'Tandoori Chicken',
        newAvailable: false,
        syncAllChannels: true
      });
      assert.equal(syncOffRes.status, 200);
      assert.equal(syncOffRes.data.is_available, false);
      assert.deepEqual(syncOffRes.data.updated_delivery_ids, ['dish-tandoori']);
      assert.deepEqual(syncOffRes.data.updated_dine_in_ids, ['di-tandoori']);
      assert.deepEqual(syncOffRes.data.updated_parcel_ids, ['prc-tandoori']);
      assert.equal(sbRpc.db.dishes.find(d => d.id === 'dish-tandoori').in_stock, false);
      assert.equal(sbRpc.db.dishes.find(d => d.id === 'dish-tandoori').price, 380); // Price untouched
      assert.equal(sbRpc.db.dine_in_menu_items.find(d => d.id === 'di-tandoori').is_available, false);
      assert.equal(sbRpc.db.parcel_menu_items.find(d => d.id === 'prc-tandoori').is_available, false);

      // Isolated Single-Channel toggle OUT OF STOCK on Parcel Biryani -> touches ONLY parcel_menu_items
      const parcelOnlyOff = await callNode(sbRpc, {
        action: 'kitchen_toggle_item_stock',
        channel: 'parcel',
        itemId: 'prc-biryani',
        itemName: 'Chicken Dum Biryani',
        newAvailable: false,
        syncAllChannels: false
      });
      assert.equal(parcelOnlyOff.status, 200);
      assert.deepEqual(parcelOnlyOff.data.updated_delivery_ids, []);
      assert.deepEqual(parcelOnlyOff.data.updated_dine_in_ids, []);
      assert.deepEqual(parcelOnlyOff.data.updated_parcel_ids, ['prc-biryani']);
      assert.equal(sbRpc.db.dishes.find(d => d.id === 'dish-biryani').in_stock, true);
      assert.equal(sbRpc.db.parcel_menu_items.find(d => d.id === 'prc-biryani').is_available, false);

      // Single-channel bulk restore ('parcel') -> restores Parcel without restoring Delivery/Dine-In Tandoori
      const restoreParcelRes = await callNode(sbRpc, { action: 'kitchen_mark_all_in_stock', scope: 'parcel' });
      assert.equal(restoreParcelRes.status, 200);
      assert.equal(sbRpc.db.parcel_menu_items.find(d => d.id === 'prc-tandoori').is_available, true);
      assert.equal(sbRpc.db.parcel_menu_items.find(d => d.id === 'prc-biryani').is_available, true);
      assert.equal(sbRpc.db.dishes.find(d => d.id === 'dish-tandoori').in_stock, false);

      // Full-scope Mark All Back In Stock -> restores remaining paused items across all channels
      const restoreAllRes = await callCf(sbRpc, { action: 'kitchen_mark_all_in_stock', scope: 'all' });
      assert.equal(restoreAllRes.status, 200);
      assert.equal(sbRpc.db.dishes.find(d => d.id === 'dish-tandoori').in_stock, true);
      assert.equal(sbRpc.db.dine_in_menu_items.find(d => d.id === 'di-tandoori').is_available, true);

      // Verify Waiter login + bootstrap preserves out-of-stock items in payload so waiter UI locks them visibly
      sbRpc.db.dine_in_menu_items.find(d => d.id === 'di-tandoori').is_available = false;
      const loginRes = await callNode(sbRpc, { action: 'waiter_login', pin: '1111' }, false);
      assert.equal(loginRes.status, 200);
      assert.ok(loginRes.data.token);
      const waiterMockRes = { statusCode: 200, body: null, setHeader() {}, status(c) { this.statusCode = c; return this; }, json(b) { this.body = b; return this; }, end() { return this; } };
      await nodeDineInHandler({
        method: 'POST',
        url: '/api/dine-in',
        headers: { host: 'localhost:5173', authorization: `Bearer ${loginRes.data.token}` },
        body: { action: 'waiter_bootstrap' },
        sb: sbRpc
      }, waiterMockRes);
      assert.equal(waiterMockRes.statusCode, 200);
      const lockedDi = waiterMockRes.body.dineInMenuItems.find(i => i.id === 'di-tandoori');
      assert.ok(lockedDi);
      assert.equal(lockedDi.is_available, false);

      // Verify Non-RPC Fallback path works identically via direct Supabase queries
      const fbOff = await callCf(sbFallback, {
        action: 'kitchen_toggle_item_stock',
        channel: 'dine_in',
        itemId: 'di-tandoori',
        itemName: 'Tandoori Chicken',
        newAvailable: false,
        syncAllChannels: true
      });
      assert.equal(fbOff.status, 200);
      assert.equal(sbFallback.db.dishes.find(d => d.id === 'dish-tandoori').in_stock, false);
      assert.equal(sbFallback.db.dine_in_menu_items.find(d => d.id === 'di-tandoori').is_available, false);
      assert.equal(sbFallback.db.parcel_menu_items.find(d => d.id === 'prc-tandoori').is_available, false);

      const fbRestore = await callNode(sbFallback, { action: 'kitchen_mark_all_in_stock', scope: 'all' });
      assert.equal(fbRestore.status, 200);
      assert.equal(sbFallback.db.dishes.find(d => d.id === 'dish-tandoori').in_stock, true);
      assert.equal(sbFallback.db.dine_in_menu_items.find(d => d.id === 'di-tandoori').is_available, true);
      assert.equal(sbFallback.db.parcel_menu_items.find(d => d.id === 'prc-tandoori').is_available, true);
    } finally {
      if (prevSecret === undefined) delete process.env.SESSION_SECRET;
      else process.env.SESSION_SECRET = prevSecret;
    }
  });

  test('4. UI Read-Only KDS Stock Guardrails & Live Broadcast Cache Patching Across All Portals', () => {
    const kitchenInJs = readFile('src/kitchenIn/KitchenInApp.jsx');
    const supabaseClientJs = readFile('src/services/supabaseClient.js');
    const waiterJs = readFile('src/waiter/WaiterApp.jsx');
    const storefrontJs = readFile('src/App.jsx');
    const dataServiceJs = readFile('dataService.js');
    const adminJs = readFile('admin.js');
    const adminDineInJs = readFile('adminDineIn.js');
    const adminParcelJs = readFile('adminParcel.js');

    // /kitchen-in UI strictly read-only (zero prices, zero edit/delete/+add/category CRUD, zero polling)
    assert.match(kitchenInJs, /Menu Stock/);
    assert.match(kitchenInJs, /All Menus \(Sync\)/);
    assert.match(kitchenInJs, /All Categories/);
    assert.match(kitchenInJs, /Menu Category Filter/);
    assert.match(kitchenInJs, /Mark All Back In Stock/);
    assert.match(kitchenInJs, /New Order Arrived — Back to Tickets/);
    assert.match(kitchenInJs, /IN STOCK/);
    assert.match(kitchenInJs, /OUT OF STOCK/);
    assert.match(kitchenInJs, /kitchen_stock_sync/);
    assert.match(kitchenInJs, /stock_toggled/);
    assert.doesNotMatch(kitchenInJs, /formatRs|₹/);
    assert.doesNotMatch(kitchenInJs, /setInterval\(/);
    assert.doesNotMatch(kitchenInJs, /\+ Add Dish|\+ Add Category|Manage Categories/);

    // Shared broadcast subscriber + zero-refetch cache patches
    assert.match(supabaseClientJs, /export function subscribeKitchenStockSync/);
    assert.match(supabaseClientJs, /channel\('kitchen_stock_sync'\)/);

    assert.match(waiterJs, /kitchen_stock_sync/);
    assert.match(waiterJs, /stock_toggled/);
    assert.match(waiterJs, /applyKitchenStockPatchToList/);
    assert.match(waiterJs, /smm_waiter_menu_cache/);
    assert.match(waiterJs, /OUT OF STOCK/);
    assert.doesNotMatch(waiterJs, /setInterval\(/);

    assert.match(storefrontJs, /subscribeKitchenStockSync/);
    assert.match(storefrontJs, /applyKitchenStockPatchToList/);
    assert.match(storefrontJs, /muteDishesSyncUntilRef/);

    assert.match(dataServiceJs, /kitchen_stock_sync/);
    assert.match(dataServiceJs, /handleKitchenStockSyncBroadcast/);
    assert.match(dataServiceJs, /quickbite:kitchen_stock_sync/);

    assert.match(adminDineInJs, /applyKitchenStockPatch/);
    assert.match(adminParcelJs, /applyKitchenStockPatch/);
    assert.match(adminJs, /quickbite:kitchen_stock_sync/);
    assert.match(adminJs, /Kitchen marked/);
  });

  test('5. Out for Today (auto-returns 1:00 AM IST) vs Manual Off across Migration 46, Dual APIs & Kitchen-In UI', async () => {
    const mig46 = readFile('supabase_migration_46_kitchen_stock_today_mode.sql');
    const rb46 = readFile('supabase_rollback_46_kitchen_stock_today_mode.sql');
    assert.match(mig46, /ADD COLUMN IF NOT EXISTS stock_out_date TEXT/i);
    assert.match(mig46, /ADD COLUMN IF NOT EXISTS stock_out_mode TEXT/i);
    assert.match(mig46, /DROP FUNCTION IF EXISTS public\.kitchen_toggle_item_stock\(TEXT, TEXT, TEXT, BOOLEAN, BOOLEAN\)/i);
    assert.match(mig46, /p_stock_out_mode TEXT DEFAULT 'manual'/i);
    assert.match(rb46, /DROP FUNCTION IF EXISTS public\.kitchen_toggle_item_stock\(TEXT, TEXT, TEXT, BOOLEAN, BOOLEAN, TEXT\)/i);

    const day1Evening = Date.parse('2026-12-18T17:00:00Z'); // 10:30 PM IST Dec 18 -> op day 2026-12-18
    const day1LateNight = Date.parse('2026-12-18T19:00:00Z'); // 12:30 AM IST Dec 19 -> still op day 2026-12-18
    const day2After1Am = Date.parse('2026-12-18T19:45:00Z'); // 1:15 AM IST Dec 19 -> op day 2026-12-19

    assert.equal(nodeDineInLib.getOperationalMenuDayKey(day1Evening), '2026-12-18');
    assert.equal(nodeDineInLib.getOperationalMenuDayKey(day1LateNight), '2026-12-18');
    assert.equal(nodeDineInLib.getOperationalMenuDayKey(day2After1Am), '2026-12-19');
    assert.equal(cfDineInLib.getOperationalMenuDayKey(day2After1Am), '2026-12-19');

    const todayRow = { id: 'x1', is_available: false, stock_out_mode: 'today', stock_out_date: '2026-12-18' };
    const manualRow = { id: 'x2', is_available: false, stock_out_mode: 'manual', stock_out_date: null };
    assert.equal(nodeDineInLib.resolveEffectiveMenuItemAvailability(todayRow, day1LateNight), false);
    assert.equal(nodeDineInLib.resolveEffectiveMenuItemAvailability(todayRow, day2After1Am), true);
    assert.equal(cfDineInLib.resolveEffectiveMenuItemAvailability(todayRow, day2After1Am), true);
    assert.equal(nodeDineInLib.resolveEffectiveMenuItemAvailability(manualRow, day2After1Am), false);
    assert.equal(cfDineInLib.resolveEffectiveMenuItemAvailability(manualRow, day2After1Am), false);

    const effTodayNextDay = nodeDineInLib.applyEffectiveMenuStockToRow(todayRow, day2After1Am);
    assert.equal(effTodayNextDay.is_available, true);
    assert.equal(effTodayNextDay.stock_out_mode, null);
    assert.equal(effTodayNextDay.stock_out_date, null);

    // End-to-end toggle with stockOutMode: 'today' across Delivery, Dine-In & Parcel
    const env = { SESSION_SECRET: 'test-phase35-kitchen-stock-sync-secret-32chars', ADMIN_PIN: '1234', OWNER_PIN: '9999' };
    const prevSecret = process.env.SESSION_SECRET;
    process.env.NODE_ENV = 'test';
    process.env.SESSION_SECRET = env.SESSION_SECRET;
    try {
      const sbFallback = createPhase35MockSb({ withRpc: false });
      const token = createAdminToken(undefined, 'admin', env);
      const mockRes = { statusCode: 200, body: null, setHeader() {}, status(c) { this.statusCode = c; return this; }, json(b) { this.body = b; return this; }, end() { return this; } };
      await nodeDineInHandler({
        method: 'POST',
        url: '/api/dine-in',
        headers: { host: 'localhost:5173', authorization: `Bearer ${token}` },
        body: {
          action: 'kitchen_toggle_item_stock',
          channel: 'delivery',
          itemId: 'dish-tandoori',
          itemName: 'Tandoori Chicken',
          newAvailable: false,
          syncAllChannels: true,
          stockOutMode: 'today'
        },
        sb: sbFallback
      }, mockRes);
      assert.equal(mockRes.statusCode, 200);
      assert.equal(mockRes.body.stock_out_mode, 'today');
      assert.equal(mockRes.body.stock_out_date, nodeDineInLib.getOperationalMenuDayKey());
      assert.equal(sbFallback.db.dishes.find(d => d.id === 'dish-tandoori').stock_out_mode, 'today');
      assert.equal(sbFallback.db.dine_in_menu_items.find(d => d.id === 'di-tandoori').stock_out_mode, 'today');
      assert.equal(sbFallback.db.parcel_menu_items.find(d => d.id === 'prc-tandoori').stock_out_mode, 'today');

      const kitchenInJs = readFile('src/kitchenIn/KitchenInApp.jsx');
      assert.match(kitchenInJs, /Out for Today/);
      assert.match(kitchenInJs, /Keep Off \(Manual\)/);
      assert.match(kitchenInJs, /Today • Back 1 AM/);
      assert.match(kitchenInJs, /stockOutMode/);
    } finally {
      if (prevSecret === undefined) delete process.env.SESSION_SECRET;
      else process.env.SESSION_SECRET = prevSecret;
    }
  });
});
