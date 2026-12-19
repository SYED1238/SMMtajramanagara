import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { createAdminToken } from '../functions/api/_auth.js';
import { onRequest as cfInventoryHandler } from '../functions/api/inventory.js';
import nodeInventoryHandler from '../api/inventory.js';
import * as cfInvLib from '../functions/api/_inventory.js';
import * as nodeInvLib from '../api/_inventory.js';
import { createParcelController } from '../adminParcel.js';
import { createInventoryController } from '../adminInventory.js';
import { createDineInController } from '../adminDineIn.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, '..');

function readFile(rel) {
  return fs.readFileSync(path.join(ROOT, rel), 'utf8');
}

function createPhase4InventoryMockSb({ withRpc = true, missingTables = false, withCategoriesTable = false } = {}) {
  let seqId = 1;
  const db = missingTables ? {} : {
    inventory_items: [],
    inventory_transactions: [],
    ...(withCategoriesTable ? {
      inventory_categories: cfInvLib.DEFAULT_INVENTORY_CATEGORY_ROWS.map((c, idx) => ({
        id: `inv-cat-${idx + 1}`,
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
        ...structuredClone(c)
      }))
    } : {})
  };

  function makeQuery(table) {
    let op = 'select';
    let payload = null;
    const filters = [];
    const orderBys = [];
    let wantSingle = false;
    let wantMaybeSingle = false;
    let limitNum = null;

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
        if (limitNum !== null) rows = rows.slice(0, limitNum);
        if (wantSingle) {
          if (rows.length === 0) return { data: null, error: { code: 'PGRST116', message: 'No rows' } };
          return { data: structuredClone(rows[0]), error: null };
        }
        if (wantMaybeSingle) {
          return { data: rows[0] ? structuredClone(rows[0]) : null, error: null };
        }
        return { data: structuredClone(rows), error: null };
      }

      if (op === 'insert') {
        const inputRows = Array.isArray(payload) ? payload : [payload];
        if (table === 'inventory_items') {
          for (const row of inputRows) {
            if (tableRows.some(ex => ex.name.toLowerCase() === String(row.name || '').trim().toLowerCase())) {
              return { data: null, error: { code: '23505', message: 'duplicate key value violates unique constraint' } };
            }
          }
        }
        const inserted = inputRows.map(row => {
          const rec = {
            id: row.id || `${table}-${seqId++}`,
            created_at: row.created_at || new Date().toISOString(),
            updated_at: row.updated_at || new Date().toISOString(),
            ...structuredClone(row)
          };
          tableRows.push(rec);
          return rec;
        });
        if (wantSingle || wantMaybeSingle) return { data: structuredClone(inserted[0]), error: null };
        return { data: structuredClone(inserted), error: null };
      }

      if (op === 'update') {
        const matched = applyFilters(tableRows);
        if (table === 'inventory_items' && payload.name) {
          for (const m of matched) {
            if (tableRows.some(ex => ex.id !== m.id && ex.name.toLowerCase() === String(payload.name).trim().toLowerCase())) {
              return { data: null, error: { code: '23505', message: 'duplicate key value violates unique constraint' } };
            }
          }
        }
        for (const row of matched) Object.assign(row, structuredClone(payload));
        if (wantSingle || wantMaybeSingle) return { data: matched[0] ? structuredClone(matched[0]) : null, error: null };
        return { data: structuredClone(matched), error: null };
      }

      if (op === 'delete') {
        const matchedIds = new Set(applyFilters(tableRows).map(r => r.id));
        db[table] = tableRows.filter(r => !matchedIds.has(r.id));
        if (table === 'inventory_items' && db.inventory_transactions) {
          db.inventory_transactions = db.inventory_transactions.filter(tx => !matchedIds.has(tx.item_id));
        }
        return { data: null, error: null };
      }

      return { data: null, error: null };
    };

    const builder = {
      select() { return builder; },
      insert(rows) { op = 'insert'; payload = rows; return builder; },
      update(patch) { op = 'update'; payload = patch; return builder; },
      delete() { op = 'delete'; return builder; },
      eq(col, val) { filters.push({ type: 'eq', col, val }); return builder; },
      in(col, vals) { filters.push({ type: 'in', col, vals }); return builder; },
      limit(n) { limitNum = n; return builder; },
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

  if (withRpc && !missingTables) {
    client.rpc = async (fnName, params) => {
      if (fnName === 'record_inventory_purchase') {
        const item = db.inventory_items.find(it => it.id === params.p_item_id);
        if (!item) return { data: null, error: { message: 'Inventory item not found' } };
        const wAdd = item.tracking_mode === 'quantity' ? 0 : cfInvLib.round2(Math.max(0, Number(params.p_weight_add) || 0));
        const qAdd = item.tracking_mode === 'weight' ? 0 : cfInvLib.round2(Math.max(0, Number(params.p_qty_add) || 0));
        const cost = cfInvLib.round2(Math.max(0, Number(params.p_total_cost) || 0));
        if (wAdd <= 0 && qAdd <= 0) return { data: null, error: { message: 'Purchase weight or quantity added must be greater than 0' } };

        const oldUnits = item.tracking_mode === 'quantity'
          ? item.qty_value
          : (wAdd > 0 ? item.weight_value : item.qty_value);
        const addUnits = item.tracking_mode === 'quantity' ? qAdd : (wAdd > 0 ? wAdd : qAdd);
        if (cost > 0 && addUnits > 0) {
          item.avg_unit_cost = cfInvLib.round2(((oldUnits * item.avg_unit_cost) + cost) / (oldUnits + addUnits));
        }
        item.weight_value = cfInvLib.round2(item.weight_value + wAdd);
        item.qty_value = cfInvLib.round2(item.qty_value + qAdd);
        if (item.tracking_mode !== 'quantity') {
          item.full_weight_capacity = cfInvLib.round2(Math.max(Number(item.full_weight_capacity) || 0, item.weight_value, Number(item.min_par_weight) || 0));
        }
        if (item.tracking_mode !== 'weight') {
          item.full_qty_capacity = cfInvLib.round2(Math.max(Number(item.full_qty_capacity) || 0, item.qty_value, Number(item.min_par_qty) || 0));
        }
        if (params.p_supplier_name) item.supplier_name = params.p_supplier_name;
        if (params.p_supplier_phone) item.supplier_phone = params.p_supplier_phone;
        item.stock_status = cfInvLib.computeInventoryStockStatus(item, { isPurchase: true });
        item.chef_alert_active = false;
        item.chef_alert_note = null;
        item.chef_alert_at = null;
        item.updated_at = new Date().toISOString();

        db.inventory_transactions.unshift({
          id: `tx-${seqId++}`,
          item_id: item.id,
          tx_type: 'purchase',
          weight_delta: wAdd,
          qty_delta: qAdd,
          total_cost: cost,
          payment_mode: params.p_payment_mode,
          supplier_name: params.p_supplier_name || item.supplier_name || null,
          supplier_phone: params.p_supplier_phone || item.supplier_phone || null,
          reason: params.p_note || 'Stock Purchase',
          actor_role: 'admin',
          created_at: new Date().toISOString()
        });
        return { data: structuredClone(item), error: null };
      }

      if (fnName === 'admin_adjust_inventory_quantity' || fnName === 'chef_adjust_inventory_quantity') {
        const isKitchen = fnName === 'chef_adjust_inventory_quantity';
        const item = db.inventory_items.find(it => it.id === params.p_item_id);
        if (!item) return { data: null, error: { message: 'Inventory item not found' } };
        const wD = item.tracking_mode === 'quantity' ? 0 : cfInvLib.round2(Number(params.p_weight_delta) || 0);
        const qD = item.tracking_mode === 'weight' ? 0 : cfInvLib.round2(Number(params.p_qty_delta) || 0);
        const oldW = item.weight_value;
        const oldQ = item.qty_value;
        item.weight_value = cfInvLib.round2(Math.max(0, oldW + wD));
        item.qty_value = cfInvLib.round2(Math.max(0, oldQ + qD));
        const actW = cfInvLib.round2(item.weight_value - oldW);
        const actQ = cfInvLib.round2(item.qty_value - oldQ);
        if (!isKitchen) {
          if (item.tracking_mode !== 'quantity') {
            item.full_weight_capacity = cfInvLib.round2(Math.max(Number(item.full_weight_capacity) || 0, item.weight_value, Number(item.min_par_weight) || 0));
          }
          if (item.tracking_mode !== 'weight') {
            item.full_qty_capacity = cfInvLib.round2(Math.max(Number(item.full_qty_capacity) || 0, item.qty_value, Number(item.min_par_qty) || 0));
          }
        }
        item.stock_status = cfInvLib.computeInventoryStockStatus(item, { isPurchase: false });
        if (isKitchen) {
          if (item.stock_status === 'out_of_stock' || item.stock_status === 'low') {
            item.chef_alert_active = true;
            item.chef_alert_at = item.chef_alert_at || new Date().toISOString();
            item.chef_alert_note = params.p_note || (item.stock_status === 'out_of_stock' ? 'Reduced to Out of Stock by Chef' : 'Running Low — Kitchen Usage');
          } else {
            item.chef_alert_active = false;
            item.chef_alert_at = null;
            item.chef_alert_note = null;
          }
        } else if (item.stock_status === 'in_stock') {
          item.chef_alert_active = false;
          item.chef_alert_at = null;
          item.chef_alert_note = null;
        }
        item.updated_at = new Date().toISOString();
        if (actW !== 0 || actQ !== 0) {
          const isNetDed = (actW < 0 || actQ < 0) && actW <= 0 && actQ <= 0;
          db.inventory_transactions.unshift({
            id: `tx-${seqId++}`,
            item_id: item.id,
            tx_type: isKitchen ? (isNetDed ? 'usage' : 'adjustment') : 'adjustment',
            weight_delta: actW,
            qty_delta: actQ,
            total_cost: 0,
            payment_mode: null,
            supplier_name: null,
            supplier_phone: null,
            reason: params.p_note || params.p_reason || (isKitchen ? 'Kitchen Usage (-)' : 'Admin Quick +/- Adjustment'),
            actor_role: isKitchen ? 'kitchen' : 'admin',
            created_at: new Date().toISOString()
          });
        }
        return {
          data: isKitchen ? cfInvLib.sanitizeKitchenInventoryItem(item) : structuredClone(item),
          error: null
        };
      }

      if (fnName === 'record_inventory_deduction_or_waste') {
        const item = db.inventory_items.find(it => it.id === params.p_item_id);
        if (!item) return { data: null, error: { message: 'Inventory item not found' } };
        const wSub = item.tracking_mode === 'quantity' ? 0 : cfInvLib.round2(Math.max(0, Number(params.p_weight_sub) || 0));
        const qSub = item.tracking_mode === 'weight' ? 0 : cfInvLib.round2(Math.max(0, Number(params.p_qty_sub) || 0));
        if (wSub <= 0 && qSub <= 0) return { data: null, error: { message: 'Deduction weight or quantity must be greater than 0' } };

        const newW = cfInvLib.round2(Math.max(0, item.weight_value - wSub));
        const newQ = cfInvLib.round2(Math.max(0, item.qty_value - qSub));
        const actW = cfInvLib.round2(item.weight_value - newW);
        const actQ = cfInvLib.round2(item.qty_value - newQ);
        const estCost = item.tracking_mode === 'quantity'
          ? cfInvLib.round2(actQ * item.avg_unit_cost)
          : cfInvLib.round2((actW > 0 ? actW : actQ) * item.avg_unit_cost);

        item.weight_value = newW;
        item.qty_value = newQ;
        item.stock_status = cfInvLib.computeInventoryStockStatus(item, { isPurchase: false });
        item.updated_at = new Date().toISOString();

        db.inventory_transactions.unshift({
          id: `tx-${seqId++}`,
          item_id: item.id,
          tx_type: params.p_tx_type,
          weight_delta: -actW,
          qty_delta: -actQ,
          total_cost: estCost,
          payment_mode: null,
          supplier_name: null,
          reason: params.p_reason || 'Wastage',
          actor_role: 'admin',
          created_at: new Date().toISOString()
        });
        return { data: structuredClone(item), error: null };
      }

      if (fnName === 'chef_update_inventory_status') {
        const item = db.inventory_items.find(it => it.id === params.p_item_id);
        if (!item) return { data: null, error: { message: 'Inventory item not found' } };
        const st = params.p_status;
        let wDelta = 0;
        let qDelta = 0;
        if (st === 'out_of_stock') {
          wDelta = -item.weight_value;
          qDelta = -item.qty_value;
          item.weight_value = 0;
          item.qty_value = 0;
          item.stock_status = 'out_of_stock';
          item.chef_alert_active = true;
          item.chef_alert_at = new Date().toISOString();
          item.chef_alert_note = params.p_note || 'Marked Out of Stock by Chef';
        } else if (st === 'low') {
          item.stock_status = 'low';
          item.chef_alert_active = true;
          item.chef_alert_at = new Date().toISOString();
          item.chef_alert_note = params.p_note || 'Running Low — Kitchen Alert';
        } else {
          item.stock_status = 'in_stock';
          item.chef_alert_active = false;
          item.chef_alert_at = null;
          item.chef_alert_note = null;
        }
        item.updated_at = new Date().toISOString();
        db.inventory_transactions.unshift({
          id: `tx-${seqId++}`,
          item_id: item.id,
          tx_type: 'chef_flag',
          weight_delta: wDelta,
          qty_delta: qDelta,
          total_cost: 0,
          payment_mode: null,
          supplier_name: null,
          reason: item.chef_alert_note || 'Marked In Stock by Chef',
          actor_role: 'kitchen',
          created_at: new Date().toISOString()
        });
        return { data: cfInvLib.sanitizeKitchenInventoryItem(item), error: null };
      }

      return { data: null, error: { code: '42883', message: `function ${fnName} does not exist` } };
    };
  }

  return client;
}

describe('PHASE 4: INVENTORY MODULE (ADMIN WORKSPACE + /kitchen-in STOCK SWITCHER)', () => {
  test('1. Migration 42 & Rollback 42 SQL Contracts, Dual-API Parity & Route Registration', () => {
    const mig = readFile('supabase_migration_42_inventory_module.sql');
    const rb = readFile('supabase_rollback_42_inventory_module.sql');
    const workerJs = readFile('worker.js');
    const viteCfg = readFile('vite.config.js');
    const mwJs = readFile('functions/_middleware.js');

    assert.match(mig, /CREATE TABLE IF NOT EXISTS public\.inventory_items/i);
    assert.match(mig, /CREATE TABLE IF NOT EXISTS public\.inventory_transactions/i);
    assert.match(mig, /ALTER PUBLICATION supabase_realtime ADD TABLE public\.inventory_items/i);
    assert.match(mig, /ALTER TABLE public\.inventory_items REPLICA IDENTITY FULL/i);
    assert.match(mig, /REVOKE ALL ON TABLE public\.inventory_transactions FROM anon/i);
    assert.match(mig, /CREATE OR REPLACE FUNCTION public\.record_inventory_purchase/i);
    assert.match(mig, /CREATE OR REPLACE FUNCTION public\.record_inventory_deduction_or_waste/i);
    assert.match(mig, /CREATE OR REPLACE FUNCTION public\.chef_update_inventory_status/i);
    assert.match(mig, /GRANT EXECUTE ON FUNCTION public\.record_inventory_purchase.*TO service_role/i);
    assert.match(mig, /GRANT EXECUTE ON FUNCTION public\.record_inventory_deduction_or_waste.*TO service_role/i);
    assert.match(mig, /GRANT EXECUTE ON FUNCTION public\.chef_update_inventory_status.*TO service_role/i);
    assert.doesNotMatch(mig, /ALTER TABLE public\.(dishes|orders|dine_in_menu_items|parcel_menu_items)/i);

    assert.match(rb, /DROP FUNCTION IF EXISTS public\.chef_update_inventory_status/i);
    assert.match(rb, /DROP FUNCTION IF EXISTS public\.record_inventory_deduction_or_waste/i);
    assert.match(rb, /DROP FUNCTION IF EXISTS public\.record_inventory_purchase/i);
    assert.match(rb, /DROP TABLE IF EXISTS public\.inventory_transactions/i);
    assert.match(rb, /DROP TABLE IF EXISTS public\.inventory_items/i);

    assert.equal(readFile('functions/api/_inventory.js'), readFile('api/_inventory.js'));
    assert.equal(readFile('functions/api/_inventoryService.js'), readFile('api/_inventoryService.js'));

    assert.match(workerJs, /'\/api\/inventory':\s*inventory/);
    assert.match(viteCfg, /'\/api\/inventory':\s*'inventory\.js'/);
    assert.match(mwJs, /'\/api\/inventory'/);
  });

  test('2. Pure Helpers: formatInventoryStock (Weight / Quantity / Both), Ratio Auto-Calc, Privacy Sanitizer & WhatsApp Bazaar List', () => {
    assert.equal(cfInvLib.formatInventoryStock({ tracking_mode: 'weight', weight_value: 12.5, weight_unit: 'kg' }), '12.5 kg');
    assert.equal(cfInvLib.formatInventoryStock({ tracking_mode: 'weight', weight_value: 8.0, weight_unit: 'L' }), '8 L');
    assert.equal(cfInvLib.formatInventoryStock({ tracking_mode: 'quantity', qty_value: 48, qty_unit: 'pcs' }), '48 pcs');
    assert.equal(cfInvLib.formatInventoryStock({ tracking_mode: 'quantity', qty_value: 120, qty_unit: 'box' }), '120 boxes');
    assert.equal(
      nodeInvLib.formatInventoryStock({ tracking_mode: 'both', qty_value: 8, qty_unit: 'pack', weight_value: 4, weight_unit: 'kg' }),
      '8 packs • 4 kg'
    );
    assert.equal(
      nodeInvLib.formatInventoryStock({ tracking_mode: 'both', qty_value: 12, qty_unit: 'pcs', weight_value: 15, weight_unit: 'kg' }),
      '12 pcs • 15 kg'
    );

    assert.equal(cfInvLib.computeAutoWeightFromQty(8, 0.5), 4);
    assert.equal(cfInvLib.computeAutoWeightFromQty(3, 1.25), 3.75);
    assert.equal(cfInvLib.computeAutoWeightFromQty(5, null), null);

    const sanitized = cfInvLib.sanitizeKitchenInventoryItem({
      id: 'inv-1',
      name: 'Paneer',
      category: 'Dairy',
      tracking_mode: 'both',
      weight_value: 4,
      weight_unit: 'kg',
      min_par_weight: 1,
      qty_value: 8,
      qty_unit: 'pack',
      min_par_qty: 2,
      avg_unit_cost: 380,
      supplier_name: 'Secret Vendor',
      stock_status: 'in_stock',
      linked_dish_names: ['Paneer Tikka'],
      chef_alert_active: false,
      updated_at: '2026-12-18T10:00:00Z'
    });
    assert.equal(sanitized.avg_unit_cost, undefined);
    assert.equal(sanitized.supplier_name, undefined);
    assert.equal(sanitized.min_par_weight, undefined);
    assert.equal(sanitized.min_par_qty, undefined);
    assert.equal(sanitized.name, 'Paneer');
    assert.deepEqual(sanitized.linked_dish_names, ['Paneer Tikka']);

    const bazaar = cfInvLib.buildWhatsAppBazaarList([
      { name: 'Lauki', category: 'Vegs', tracking_mode: 'weight', weight_value: 0, weight_unit: 'kg', min_par_weight: 2, stock_status: 'out_of_stock', chef_alert_active: true, chef_alert_note: 'Marked Out of Stock by Chef', is_active: true },
      { name: 'Paneer', category: 'Dairy', tracking_mode: 'both', qty_value: 1, qty_unit: 'pack', min_par_qty: 2, weight_value: 0.5, weight_unit: 'kg', min_par_weight: 1, stock_status: 'low', chef_alert_active: false, is_active: true },
      { name: 'Onion', category: 'Vegs', tracking_mode: 'weight', weight_value: 25, weight_unit: 'kg', min_par_weight: 5, stock_status: 'in_stock', chef_alert_active: false, is_active: true }
    ], { dateLabel: '2026-12-18' });

    assert.match(bazaar, /\*Vegs\*/);
    assert.match(bazaar, /\*Dairy\*/);
    assert.match(bazaar, /\[OUT\] \*Lauki\*/);
    assert.match(bazaar, /\[LOW\] \*Paneer\*/);
    assert.doesNotMatch(bazaar, /Onion/);
  });

  test('3. E2E Dual-API Lifecycle: Seed, Save Modes, Privacy Bootstrap, Chef Alert, Purchase Restock & Wastage (RPC & Fallback)', async () => {
    const env = { SESSION_SECRET: 'test-phase4-inventory-secret-32chars-xyz', ADMIN_PIN: '1234', OWNER_PIN: '9999' };
    const prevSecret = process.env.SESSION_SECRET;
    process.env.NODE_ENV = 'test';
    process.env.SESSION_SECRET = env.SESSION_SECRET;

    const callCf = async (sb, payload, withAuth = true) => {
      const token = withAuth ? createAdminToken(undefined, 'admin', env) : '';
      const headers = { 'Content-Type': 'application/json' };
      if (token) headers.Authorization = `Bearer ${token}`;
      const res = await cfInventoryHandler({
        request: new Request('http://localhost:5173/api/inventory', {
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
      await nodeInventoryHandler({ method: 'POST', url: '/api/inventory', headers: reqHeaders, body: payload, sb }, res);
      return { status: res.statusCode, data: res.body };
    };

    try {
      // Unauthenticated request rejected + missing table graceful fallback
      const unauth = await callCf(createPhase4InventoryMockSb(), { action: 'bootstrap' }, false);
      assert.equal(unauth.status, 401);

      const missingSb = createPhase4InventoryMockSb({ missingTables: true });
      const missingRes = await callCf(missingSb, { action: 'bootstrap' });
      assert.equal(missingRes.status, 200);
      assert.equal(missingRes.data.migrationRequired, true);

      for (const withRpc of [true, false]) {
        const sb = createPhase4InventoryMockSb({ withRpc });

        // 1. Seed starter staples
        const seedRes = await callCf(sb, { action: 'seed_starter_staples' });
        assert.equal(seedRes.status, 200);
        assert.equal(seedRes.data.addedCount, 8);
        assert.equal(seedRes.data.items.length, 8);

        // 2. Save custom items in weight, quantity, and both modes + duplicate guard
        const addWeight = await callNode(sb, {
          action: 'save_item',
          item: {
            name: 'Cooking Oil',
            category: 'Dry & Masala',
            tracking_mode: 'weight',
            weight_value: 15,
            weight_unit: 'L',
            min_par_weight: 4,
            avg_unit_cost: 140
          }
        });
        assert.equal(addWeight.status, 200);
        assert.equal(addWeight.data.item.stock_status, 'in_stock');

        const dupRes = await callCf(sb, {
          action: 'save_item',
          item: { name: 'Cooking Oil', category: 'Dry & Masala', tracking_mode: 'weight', weight_value: 5, weight_unit: 'L' }
        });
        assert.equal(dupRes.status, 409);

        // 3. Kitchen bootstrap returns ZERO financial fields
        const kdsBoot = await callNode(sb, { action: 'kitchen_inventory_bootstrap' });
        assert.equal(kdsBoot.status, 200);
        assert.equal(kdsBoot.data.items.length, 9);
        for (const row of kdsBoot.data.items) {
          assert.equal(row.avg_unit_cost, undefined);
          assert.equal(row.min_par_weight, undefined);
          assert.equal(row.min_par_qty, undefined);
        }

        // 4. Chef marks Lauki OUT OF STOCK -> weight_value=0, chef_alert_active=true, zero financial data returned
        const lauki = kdsBoot.data.items.find(i => i.name === 'Lauki');
        const chefOos = await callCf(sb, {
          action: 'chef_update_inventory_status',
          itemId: lauki.id,
          status: 'out_of_stock'
        });
        assert.equal(chefOos.status, 200);
        assert.equal(chefOos.data.item.stock_status, 'out_of_stock');
        assert.equal(chefOos.data.item.weight_value, 0);
        assert.equal(chefOos.data.item.chef_alert_active, true);
        assert.equal(chefOos.data.item.avg_unit_cost, undefined);

        // 5. Chef marks Paneer LOW
        const paneer = kdsBoot.data.items.find(i => i.name === 'Paneer');
        const chefLow = await callNode(sb, {
          action: 'chef_update_inventory_status',
          itemId: paneer.id,
          status: 'low'
        });
        assert.equal(chefLow.status, 200);
        assert.equal(chefLow.data.item.stock_status, 'low');
        assert.equal(chefLow.data.item.chef_alert_active, true);

        // 6. Admin logs purchase on Lauki (weight mode) -> restores to in_stock, clears chef_alert_active, records UPI
        const restockLauki = await callCf(sb, {
          action: 'record_purchase',
          itemId: lauki.id,
          weightAdd: 8,
          qtyAdd: 99, // ignored because tracking_mode === 'weight'
          totalCost: 320,
          paymentMode: 'upi',
          supplierName: 'Ramanagara Mandi'
        });
        assert.equal(restockLauki.status, 200);
        assert.equal(restockLauki.data.item.weight_value, 8);
        assert.equal(restockLauki.data.item.qty_value, 0);
        assert.equal(restockLauki.data.item.stock_status, 'in_stock');
        assert.equal(restockLauki.data.item.chef_alert_active, false);
        assert.equal(restockLauki.data.item.avg_unit_cost, 40);
        assert.equal(restockLauki.data.transaction.payment_mode, 'upi');

        // 7. Admin logs purchase on Paneer (both mode) -> adds both qty & weight, restores to in_stock
        const restockPaneer = await callNode(sb, {
          action: 'record_purchase',
          itemId: paneer.id,
          qtyAdd: 4,
          weightAdd: 2,
          totalCost: 760,
          paymentMode: 'credit_udhar',
          supplierName: 'Nandini Dairy'
        });
        assert.equal(restockPaneer.status, 200);
        assert.equal(restockPaneer.data.item.qty_value, 12);
        assert.equal(restockPaneer.data.item.weight_value, 6);
        assert.equal(restockPaneer.data.item.stock_status, 'in_stock');
        assert.equal(restockPaneer.data.item.chef_alert_active, false);

        // 8. Admin logs wastage on Parcel Box 500ml (quantity mode) -> drops from 180 to 30 <= 40 min_par -> 'low', then 50 more -> clamped at 0 -> 'out_of_stock'
        const box = sb.db.inventory_items.find(i => i.name === 'Parcel Box 500ml');
        const wasteLow = await callCf(sb, {
          action: 'record_deduction',
          itemId: box.id,
          txType: 'wastage',
          qtySub: 150,
          reason: 'Damaged in rain'
        });
        assert.equal(wasteLow.status, 200);
        assert.equal(wasteLow.data.item.qty_value, 30);
        assert.equal(wasteLow.data.item.stock_status, 'low');
        assert.equal(wasteLow.data.transaction.total_cost, 900);

        const wasteOos = await callNode(sb, {
          action: 'record_deduction',
          itemId: box.id,
          txType: 'wastage',
          qtySub: 50,
          reason: 'Remaining damaged'
        });
        assert.equal(wasteOos.status, 200);
        assert.equal(wasteOos.data.item.qty_value, 0);
        assert.equal(wasteOos.data.item.stock_status, 'out_of_stock');
        assert.equal(wasteOos.data.transaction.qty_delta, -30);

        // 9. Admin bootstrap reflects todayPurchases & transactions
        const adminBoot = await callCf(sb, { action: 'bootstrap' });
        assert.equal(adminBoot.status, 200);
        assert.equal(adminBoot.data.todayPurchases.upi, 320);
        assert.equal(adminBoot.data.todayPurchases.credit_udhar, 760);
        assert.equal(adminBoot.data.todayPurchases.total, 1080);
      }
    } finally {
      if (prevSecret === undefined) delete process.env.SESSION_SECRET;
      else process.env.SESSION_SECRET = prevSecret;
    }
  });

  test('4. UI Wiring, Strict Kitchen Privacy & Zero-Polling Guardrails', () => {
    const adminHtml = readFile('admin.html');
    const adminJs = readFile('admin.js');
    const adminInvJs = readFile('adminInventory.js');
    const dataServiceJs = readFile('dataService.js');
    const kitchenInJs = readFile('src/kitchenIn/KitchenInApp.jsx');

    // Admin top switcher + 4 rail tabs + tracking modes + WhatsApp bazaar list
    assert.match(adminHtml, /id="ws-btn-inventory"/);
    assert.match(adminHtml, /id="admin-capsule-inventory"/);
    assert.match(adminHtml, /data-inventory-target="view-inventory-stock"/);
    assert.match(adminHtml, /data-inventory-target="view-inventory-purchases"/);
    assert.match(adminHtml, /data-inventory-target="view-inventory-wastage"/);
    assert.match(adminHtml, /data-inventory-target="view-inventory-alerts"/);
    assert.match(adminHtml, /Quick Seed Starter Staples/);
    assert.match(adminHtml, /Copy WhatsApp Bazaar List/);
    assert.match(adminHtml, /Both \(Qty \+ Weight\)/);

    assert.match(adminJs, /createInventoryController/);
    assert.match(adminJs, /Open Inventory/);
    assert.match(adminJs, /Kitchen Alert:/);

    assert.doesNotMatch(adminInvJs, /setInterval\(/);
    assert.match(dataServiceJs, /setupInventoryRealtime/);
    assert.match(dataServiceJs, /table:\s*'inventory_items'/);

    // /kitchen-in Stock switcher, 7 categories, 3-state buttons, linked-dish cascade, ZERO prices/costs/CRUD/polling
    assert.match(kitchenInJs, /Menu Stock/);
    assert.match(kitchenInJs, /Inventory Stock/);
    assert.match(kitchenInJs, /IN STOCK/);
    assert.match(kitchenInJs, /LOW/);
    assert.match(kitchenInJs, /OUT OF STOCK/);
    assert.match(kitchenInJs, /Also pause linked dishes on Menu Stock\?/);
    assert.match(kitchenInJs, /No, Only Alert Admin/);
    assert.match(kitchenInJs, /sanitizeKitchenInventoryItem/);
    assert.match(kitchenInJs, /table:\s*'inventory_items'/);

    assert.doesNotMatch(kitchenInJs, /avg_unit_cost|supplier_name|total_cost/);
    assert.doesNotMatch(kitchenInJs, /formatRs|₹/);
    assert.doesNotMatch(kitchenInJs, /setInterval\(/);
    assert.doesNotMatch(kitchenInJs, /\+ Add Dish|\+ Add Category|Manage Categories|\+ Add Item/);
  });

  test('5. Admin Workspace Switching: Parcel/Dine-In Background Bootstrap & Realtime Cannot Bleed Into Inventory', async () => {
    const adminJs = readFile('admin.js');
    const adminVibeCss = readFile('admin-vibe.css');

    assert.match(adminJs, /dataset\.adminWorkspace\s*=\s*activeWorkspace/);
    assert.match(adminJs, /isActiveWorkspace:\s*\(\)\s*=>\s*activeWorkspace === 'parcel'/);
    assert.match(adminJs, /isActiveWorkspace:\s*\(\)\s*=>\s*activeWorkspace === 'inventory'/);
    assert.match(adminJs, /isActiveWorkspace:\s*\(\)\s*=>\s*activeWorkspace === 'dine-in'/);
    assert.match(adminJs, /else if \(nextWs === 'inventory'\)/);
    assert.match(adminVibeCss, /body\.admin-body\[data-admin-workspace="inventory"\] #view-parcel/);

    const makeClassList = (initial = []) => {
      const set = new Set(initial);
      return {
        add: (...names) => names.forEach(n => set.add(n)),
        remove: (...names) => names.forEach(n => set.delete(n)),
        toggle: (name, force) => {
          if (force === true) { set.add(name); return true; }
          if (force === false) { set.delete(name); return false; }
          if (set.has(name)) { set.delete(name); return false; }
          set.add(name);
          return true;
        },
        contains: (name) => set.has(name)
      };
    };

    const makeEl = (id, { attrs = {}, classes = [] } = {}) => ({
      id,
      classList: makeClassList(classes),
      style: {},
      textContent: '',
      value: '',
      innerHTML: '',
      checked: false,
      disabled: false,
      children: [],
      attributes: { ...attrs },
      getAttribute: (k) => (k in attrs ? attrs[k] : null),
      setAttribute: (k, v) => { attrs[k] = String(v); },
      addEventListener: () => {},
      querySelector: () => null,
      querySelectorAll: () => [],
      closest: () => null,
      appendChild: () => {},
      remove: () => {}
    });

    const elementsById = new Map();
    const registerEl = (id, opts) => {
      const el = makeEl(id, opts);
      elementsById.set(id, el);
      return el;
    };

    const sectionIds = [
      'view-parcel', 'view-parcel-menu', 'view-parcel-gst', 'view-parcel-bill',
      'view-inventory-stock', 'view-inventory-purchases', 'view-inventory-wastage', 'view-inventory-alerts',
      'view-dinein-tables', 'view-dinein-menu', 'view-dinein-gst', 'view-dinein-bill', 'view-dinein-waiters'
    ];
    for (const id of sectionIds) registerEl(id, { classes: ['admin-view'] });

    const prcNavBtns = [
      makeEl('capsule-btn-parcel-orders', { attrs: { 'data-parcel-target': 'view-parcel' } }),
      makeEl('capsule-btn-parcel-menu', { attrs: { 'data-parcel-target': 'view-parcel-menu' } }),
      makeEl('capsule-btn-parcel-gst', { attrs: { 'data-parcel-target': 'view-parcel-gst' } }),
      makeEl('capsule-btn-parcel-bill', { attrs: { 'data-parcel-target': 'view-parcel-bill' } })
    ];
    const invNavBtns = [
      makeEl('capsule-btn-inv-stock', { attrs: { 'data-inventory-target': 'view-inventory-stock' } }),
      makeEl('capsule-btn-inv-purchases', { attrs: { 'data-inventory-target': 'view-inventory-purchases' } }),
      makeEl('capsule-btn-inv-wastage', { attrs: { 'data-inventory-target': 'view-inventory-wastage' } }),
      makeEl('capsule-btn-inv-alerts', { attrs: { 'data-inventory-target': 'view-inventory-alerts' } })
    ];
    const diNavBtns = [
      makeEl('capsule-btn-dinein-tables', { attrs: { 'data-dinein-target': 'view-dinein-tables' } }),
      makeEl('capsule-btn-dinein-menu', { attrs: { 'data-dinein-target': 'view-dinein-menu' } }),
      makeEl('capsule-btn-dinein-gst', { attrs: { 'data-dinein-target': 'view-dinein-gst' } }),
      makeEl('capsule-btn-dinein-bill', { attrs: { 'data-dinein-target': 'view-dinein-bill' } }),
      makeEl('capsule-btn-dinein-waiters', { attrs: { 'data-dinein-target': 'view-dinein-waiters' } })
    ];

    const prevDoc = globalThis.document;
    const prevWin = globalThis.window;
    const prevFetch = globalThis.fetch;

    let parcelRealtimeCb = null;
    let inventoryRealtimeCb = null;
    let currentWs = 'inventory';

    globalThis.document = {
      hidden: false,
      body: { dataset: {} },
      getElementById: (id) => elementsById.get(id) || null,
      querySelectorAll: (sel) => {
        if (sel.includes('data-parcel-target')) return prcNavBtns;
        if (sel.includes('data-inventory-target')) return invNavBtns;
        if (sel.includes('data-dinein-target')) return diNavBtns;
        return [];
      },
      addEventListener: () => {}
    };
    globalThis.window = { scrollTo: () => {} };
    globalThis.fetch = async (url) => {
      if (String(url).includes('/api/parcel')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            parcelCategories: [],
            parcelMenuItems: [],
            chargeSettings: {},
            orders: [{ id: 'p1', order_code: 'PRC-001', status: 'pending', payment_status: 'unpaid', items: [] }],
            itemsByOrder: { p1: [] },
            settledTodayOrders: [],
            settledListOrders: []
          })
        };
      }
      if (String(url).includes('/api/dinein')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({ sections: [], tables: [], sessions: [], kotBatches: [], kotItems: [], chargeSettings: {}, dineInCategories: [], dineInMenuItems: [], waiters: [] })
        };
      }
      return {
        ok: true,
        status: 200,
        json: async () => ({ items: [], transactions: [] })
      };
    };

    try {
      const mockDataService = {
        getDishes: () => [],
        setupParcelRealtime: (cb) => { parcelRealtimeCb = cb; },
        setupInventoryRealtime: (cb) => { inventoryRealtimeCb = cb; },
        setupDineInRealtime: () => {},
        teardownDineInRealtime: () => {}
      };
      const baseDeps = {
        dataService: mockDataService,
        showToast: () => {},
        escapeHtml: (s) => String(s ?? ''),
        sanitizeUrl: (u) => String(u ?? ''),
        backNav: { pushStep: () => {}, removeStep: () => {} },
        ensureAdminToken: async () => 'tok-test',
        isStaffSessionActive: () => true
      };

      const parcelCtrl = createParcelController({
        ...baseDeps,
        isActiveWorkspace: () => currentWs === 'parcel'
      });
      const inventoryCtrl = createInventoryController({
        ...baseDeps,
        isActiveWorkspace: () => currentWs === 'inventory'
      });
      const dineInCtrl = createDineInController({
        ...baseDeps,
        isActiveWorkspace: () => currentWs === 'dine-in'
      });

      parcelCtrl.startRealtime();
      inventoryCtrl.startRealtime();

      // Switch to Inventory and step through all 4 sub-tabs while Parcel & Dine-In bootstrap/realtime fire in background
      currentWs = 'inventory';
      for (const subTab of ['raw_stock', 'purchases', 'wastage', 'alerts']) {
        inventoryCtrl.switchInventoryView(subTab);
        await parcelCtrl.bootstrap(true);
        await dineInCtrl.bootstrap(true);
        parcelRealtimeCb?.({
          table: 'parcel_orders',
          payload: { eventType: 'UPDATE', new: { id: 'p1', order_code: 'PRC-001', status: 'preparing' } }
        });

        assert.equal(elementsById.get('view-parcel').classList.contains('active'), false, `Parcel must NOT become active during Inventory (${subTab})`);
        assert.equal(elementsById.get('view-dinein-tables').classList.contains('active'), false, `Dine-In must NOT become active during Inventory (${subTab})`);
        const expectedSection = {
          raw_stock: 'view-inventory-stock',
          purchases: 'view-inventory-purchases',
          wastage: 'view-inventory-wastage',
          alerts: 'view-inventory-alerts'
        }[subTab];
        assert.equal(elementsById.get(expectedSection).classList.contains('active'), true, `${expectedSection} should stay active`);
      }

      // Switch to Parcel -> Inventory realtime/bootstrap must NOT bleed into Parcel
      currentWs = 'parcel';
      elementsById.get('view-inventory-alerts').classList.remove('active');
      parcelCtrl.renderActiveView();
      await inventoryCtrl.bootstrap(true);
      inventoryRealtimeCb?.({
        table: 'inventory_items',
        payload: { eventType: 'UPDATE', new: { id: 'i1', name: 'Lauki', stock_status: 'out_of_stock', chef_alert_active: true } }
      });

      assert.equal(elementsById.get('view-parcel').classList.contains('active'), true, 'Parcel should become active when currentWs=parcel');
      assert.equal(elementsById.get('view-inventory-stock').classList.contains('active'), false, 'Inventory stock must NOT bleed into Parcel');
      assert.equal(elementsById.get('view-inventory-alerts').classList.contains('active'), false, 'Inventory alerts must NOT bleed into Parcel');
    } finally {
      globalThis.document = prevDoc;
      globalThis.window = prevWin;
      globalThis.fetch = prevFetch;
    }
  });

  test('6. Enhancements: Migration 43 Hardening, Unit Steppers, 10/50 Bar (Zero-Safe), Supplier Call/WhatsApp & 600ms Debounce', async () => {
    const mig43 = readFile('supabase_migration_43_inventory_enhancements.sql');
    const rb43 = readFile('supabase_rollback_43_inventory_enhancements.sql');

    // SQL Migration 43 security & columns
    assert.match(mig43, /ADD COLUMN IF NOT EXISTS supplier_name/i);
    assert.match(mig43, /ADD COLUMN IF NOT EXISTS supplier_phone/i);
    assert.match(mig43, /ADD COLUMN IF NOT EXISTS full_weight_capacity/i);
    assert.match(mig43, /ADD COLUMN IF NOT EXISTS full_qty_capacity/i);
    assert.match(mig43, /CREATE OR REPLACE FUNCTION public\.admin_adjust_inventory_quantity[\s\S]*SECURITY DEFINER[\s\S]*SET search_path = public/i);
    assert.match(mig43, /CREATE OR REPLACE FUNCTION public\.chef_adjust_inventory_quantity[\s\S]*SECURITY DEFINER[\s\S]*SET search_path = public/i);
    assert.match(mig43, /REVOKE ALL ON FUNCTION public\.chef_adjust_inventory_quantity.*FROM PUBLIC, anon, authenticated/i);
    assert.match(mig43, /GRANT EXECUTE ON FUNCTION public\.chef_adjust_inventory_quantity.*TO service_role/i);
    assert.match(rb43, /DROP FUNCTION IF EXISTS public\.chef_adjust_inventory_quantity/i);

    // Pure helpers: Exact unit step increments (0.5 kg/L, 100 g/ml, 1 qty)
    assert.equal(cfInvLib.getWeightUnitStep('kg'), 0.5);
    assert.equal(cfInvLib.getWeightUnitStep('L'), 0.5);
    assert.equal(cfInvLib.getWeightUnitStep('g'), 100);
    assert.equal(cfInvLib.getWeightUnitStep('ml'), 100);
    assert.equal(cfInvLib.getQtyUnitStep('pcs'), 1);

    const bothStep = cfInvLib.computeInventoryStepDelta({
      tracking_mode: 'both',
      qty_value: 8,
      qty_unit: 'pack',
      weight_value: 4,
      weight_unit: 'kg',
      unit_weight_ratio: 0.5
    }, -1);
    assert.equal(bothStep.qtyDelta, -1);
    assert.equal(bothStep.weightDelta, -0.5);

    // Progress bar ("10 / 50 kg left") and safe full_capacity = 0 (never NaN%)
    const barOk = cfInvLib.getInventoryProgressMeta({
      tracking_mode: 'weight',
      weight_value: 10,
      weight_unit: 'kg',
      full_weight_capacity: 50,
      stock_status: 'low'
    });
    assert.equal(barOk.primaryText, '10 / 50 kg left');
    assert.equal(barOk.percent, 20);
    assert.equal(barOk.tone, 'low');

    const barZero = cfInvLib.getInventoryProgressMeta({
      tracking_mode: 'quantity',
      qty_value: 0,
      qty_unit: 'pcs',
      full_qty_capacity: 0,
      stock_status: 'out_of_stock'
    });
    assert.equal(barZero.percent, 0);
    assert.ok(Number.isFinite(barZero.percent));
    assert.doesNotMatch(barZero.primaryText, /NaN/);

    // Supplier Call tel: & WhatsApp wa.me (91 prefix on 10-digit Indian phone)
    assert.equal(cfInvLib.buildSupplierTelHref('98765 43210'), 'tel:9876543210');
    assert.equal(cfInvLib.buildSupplierTelHref('+91-98765-43210'), 'tel:+919876543210');
    const wa10 = cfInvLib.buildSupplierWhatsAppUrl({
      name: 'Lauki',
      tracking_mode: 'weight',
      weight_value: 2,
      weight_unit: 'kg',
      supplier_name: 'Mandi Ramesh',
      supplier_phone: '98765 43210'
    });
    assert.match(wa10, /^https:\/\/wa\.me\/919876543210\?text=/);
    assert.match(decodeURIComponent(wa10), /Lauki/);
    assert.match(decodeURIComponent(wa10), /2 kg/);

    // Privacy check on kitchen sanitizer
    const sanitizedChef = cfInvLib.sanitizeKitchenInventoryItem({
      id: 'k1',
      name: 'Paneer',
      category: 'Dairy',
      tracking_mode: 'both',
      qty_value: 4,
      qty_unit: 'pack',
      full_qty_capacity: 10,
      weight_value: 2,
      weight_unit: 'kg',
      full_weight_capacity: 5,
      unit_weight_ratio: 0.5,
      supplier_name: 'Secret Vendor',
      supplier_phone: '9876543210',
      avg_unit_cost: 380
    });
    assert.equal(sanitizedChef.supplier_name, undefined);
    assert.equal(sanitizedChef.supplier_phone, undefined);
    assert.equal(sanitizedChef.avg_unit_cost, undefined);
    assert.equal(sanitizedChef.full_qty_capacity, 10);
    assert.equal(sanitizedChef.full_weight_capacity, 5);

    // E2E Dual-API chef_adjust_quantity & adjust_quantity + 600ms debounce test
    const env = { SESSION_SECRET: 'test-phase4-inv-m43-secret-32chars', ADMIN_PIN: '1234' };
    const prevSecret = process.env.SESSION_SECRET;
    process.env.SESSION_SECRET = env.SESSION_SECRET;

    const callCf = async (sb, payload) => {
      const token = createAdminToken(undefined, 'admin', env);
      const res = await cfInventoryHandler({
        request: new Request('http://localhost:5173/api/inventory', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
          body: JSON.stringify(payload)
        }),
        env,
        sb
      });
      return { status: res.status, data: await res.json() };
    };

    try {
      for (const withRpc of [true, false]) {
        const sb = createPhase4InventoryMockSb({ withRpc });
        const created = await callCf(sb, {
          action: 'save_item',
          item: {
            name: 'Tomato',
            category: 'Vegs',
            tracking_mode: 'weight',
            weight_value: 10,
            weight_unit: 'kg',
            min_par_weight: 2,
            full_weight_capacity: 50,
            supplier_name: 'Kolar Veg',
            supplier_phone: '9988776655',
            avg_unit_cost: 30
          }
        });
        assert.equal(created.status, 200);
        const itemId = created.data.item.id;

        // Chef reduces by 8.5 kg (down to 1.5 kg <= 2 kg min par) -> auto LOW & alert + usage log + zero supplier/cost leak
        const chefLow = await callCf(sb, {
          action: 'chef_adjust_quantity',
          itemId,
          weightDelta: -8.5
        });
        assert.equal(chefLow.status, 200);
        assert.equal(chefLow.data.item.weight_value, 1.5);
        assert.equal(chefLow.data.item.stock_status, 'low');
        assert.equal(chefLow.data.item.chef_alert_active, true);
        assert.equal(chefLow.data.item.supplier_phone, undefined);
        assert.equal(chefLow.data.item.avg_unit_cost, undefined);
        assert.ok(sb.db.inventory_transactions.some(t => t.tx_type === 'usage' && t.actor_role === 'kitchen' && t.weight_delta === -8.5));

        // Chef quick undo +1 kg -> back to 2.5 kg -> IN STOCK
        const chefUndo = await callCf(sb, {
          action: 'chef_adjust_quantity',
          itemId,
          weightDelta: 1
        });
        assert.equal(chefUndo.status, 200);
        assert.equal(chefUndo.data.item.weight_value, 2.5);
        assert.equal(chefUndo.data.item.stock_status, 'in_stock');
        assert.equal(chefUndo.data.item.chef_alert_active, false);
        assert.ok(sb.db.inventory_transactions.some(t => t.tx_type === 'adjustment' && t.actor_role === 'kitchen' && t.weight_delta === 1));

        // Purchase with supplierPhone stores & expands full capacity if > 50
        const purRes = await callCf(sb, {
          action: 'record_purchase',
          itemId,
          weightAdd: 55,
          totalCost: 1650,
          paymentMode: 'upi',
          supplierName: 'Kolar Veg',
          supplierPhone: '9988776655'
        });
        assert.equal(purRes.status, 200);
        assert.equal(purRes.data.item.weight_value, 57.5);
        assert.equal(purRes.data.item.full_weight_capacity, 57.5);
        assert.equal(purRes.data.transaction.supplier_phone, '9988776655');
      }

      // 600ms debounced rapid tap consolidation test on adminInventory.js (stepDebounceMs: 35 for speed)
      const prevDoc = globalThis.document;
      const prevWin = globalThis.window;
      const prevFetch = globalThis.fetch;
      const fetchCalls = [];
      let liveItem = {
        id: 'itm-deb-1',
        name: 'Butter',
        category: 'Dairy',
        tracking_mode: 'weight',
        weight_value: 10,
        weight_unit: 'kg',
        min_par_weight: 2,
        full_weight_capacity: 20,
        qty_value: 0,
        qty_unit: 'pcs',
        min_par_qty: 0,
        full_qty_capacity: 0,
        stock_status: 'in_stock',
        supplier_name: 'Amul Dist',
        supplier_phone: '9876543210'
      };

      const viewEl = { id: 'view-inventory-stock', classList: { toggle: () => {}, add: () => {}, remove: () => {} } };
      const viewPurEl = { id: 'view-inventory-purchases', classList: { toggle: () => {}, add: () => {}, remove: () => {} } };
      const gridEl = { innerHTML: '', addEventListener: () => {} };
      globalThis.document = {
        hidden: false,
        getElementById: (id) => {
          if (id === 'view-inventory-stock') return viewEl;
          if (id === 'view-inventory-purchases') return viewPurEl;
          if (id === 'inv-items-grid') return gridEl;
          return null;
        },
        querySelectorAll: () => [],
        addEventListener: () => {}
      };
      globalThis.window = { scrollTo: () => {} };
      globalThis.fetch = async (url, init) => {
        const parsed = JSON.parse(init?.body || '{}');
        fetchCalls.push({ url, parsed });
        if (parsed.action === 'bootstrap') {
          return { ok: true, status: 200, json: async () => ({ items: [liveItem], transactions: [] }) };
        }
        if (parsed.action === 'adjust_quantity') {
          liveItem = {
            ...liveItem,
            weight_value: cfInvLib.round2(liveItem.weight_value + Number(parsed.weightDelta || 0))
          };
          return { ok: true, status: 200, json: async () => ({ success: true, item: liveItem, transaction: { id: 't1', tx_type: 'adjustment' } }) };
        }
        return { ok: true, status: 200, json: async () => ({}) };
      };

      try {
        const ctrl = createInventoryController({
          dataService: { getDishes: () => [] },
          showToast: () => {},
          escapeHtml: (s) => String(s ?? ''),
          ensureAdminToken: async () => 'tok-test',
          isStaffSessionActive: () => true,
          isActiveWorkspace: () => true,
          stepDebounceMs: 35
        });
        await ctrl.bootstrap(true);
        fetchCalls.length = 0;

        // Rapid taps: -0.5, -0.5, -0.5, +0.5 => combined net -1.0 kg after debounce!
        ctrl.queueAdminStepAdjustment('itm-deb-1', -1);
        ctrl.queueAdminStepAdjustment('itm-deb-1', -1);
        ctrl.queueAdminStepAdjustment('itm-deb-1', -1);
        ctrl.queueAdminStepAdjustment('itm-deb-1', 1);

        // Immediately reflected optimistically in rendered card HTML (10 - 1.5 + 0.5 = 9 / 20 kg left)
        assert.match(gridEl.innerHTML, /9 \/ 20 kg left/);
        assert.match(gridEl.innerHTML, /href="tel:9876543210"/);
        assert.match(gridEl.innerHTML, /href="https:\/\/wa\.me\/919876543210\?text=/);
        assert.equal(fetchCalls.length, 0, 'Zero network calls before debounce settles');

        await new Promise(r => setTimeout(r, 70));
        assert.equal(fetchCalls.length, 1, 'Multiple rapid taps must consolidate into ONE atomic RPC call');
        assert.equal(fetchCalls[0].parsed.action, 'adjust_quantity');
        assert.equal(fetchCalls[0].parsed.weightDelta, -1);

        // Rapid -0.5 followed by +0.5 cancels cleanly with ZERO RPC calls
        fetchCalls.length = 0;
        ctrl.queueAdminStepAdjustment('itm-deb-1', -1);
        ctrl.queueAdminStepAdjustment('itm-deb-1', 1);
        await new Promise(r => setTimeout(r, 70));
        assert.equal(fetchCalls.length, 0, 'Cancelled +/- taps inside debounce window must send ZERO RPC calls');

        // Tapping -0.5 and immediately switching tabs MUST flush immediately instead of dropping delta
        ctrl.queueAdminStepAdjustment('itm-deb-1', -1);
        assert.equal(fetchCalls.length, 0);
        ctrl.switchInventoryView('view-inventory-purchases');
        await new Promise(r => setTimeout(r, 15));
        assert.equal(fetchCalls.length, 1, 'Switching inventory tabs must flush pending debounced adjustment immediately');
        assert.equal(fetchCalls[0].parsed.action, 'adjust_quantity');
        assert.equal(fetchCalls[0].parsed.weightDelta, -0.5);
      } finally {
        globalThis.document = prevDoc;
        globalThis.window = prevWin;
        globalThis.fetch = prevFetch;
      }

      // Kitchen privacy regex guardrails on KitchenInApp.jsx
      const kdsSrc = readFile('src/kitchenIn/KitchenInApp.jsx');
      assert.doesNotMatch(kdsSrc, /supplier_name|supplier_phone|avg_unit_cost|total_cost|wa\.me|tel:/);

      // PGRST204 schema-cache missing Migration 43 column fallback test (live Migration 42 only DB)
      const baseOnlySb = createPhase4InventoryMockSb({ withRpc: false });
      const m43ColsByTable = {
        inventory_items: new Set(['supplier_phone', 'supplier_name', 'full_weight_capacity', 'full_qty_capacity']),
        inventory_transactions: new Set(['supplier_phone'])
      };
      const origFrom = baseOnlySb.from.bind(baseOnlySb);
      baseOnlySb.from = (table) => {
        const q = origFrom(table);
        const origInsert = q.insert.bind(q);
        const origUpdate = q.update.bind(q);
        const origSelect = q.select.bind(q);
        const m43Cols = m43ColsByTable[table] || new Set();
        let rejectedErr = null;
        q.select = (cols) => {
          if (typeof cols === 'string' && Array.from(m43Cols).some(c => cols.includes(c))) {
            rejectedErr = { code: 'PGRST204', message: 'Could not find Migration 43 column in schema cache' };
          }
          origSelect(cols);
          return q;
        };
        q.insert = (rows) => {
          const arr = Array.isArray(rows) ? rows : [rows];
          for (const r of arr) {
            if (r && Object.keys(r).some(k => m43Cols.has(k))) {
              rejectedErr = { code: 'PGRST204', message: `Could not find Migration 43 column on '${table}' in the schema cache` };
            }
          }
          origInsert(rows);
          return q;
        };
        q.update = (patch) => {
          if (patch && Object.keys(patch).some(k => m43Cols.has(k))) {
            rejectedErr = { code: 'PGRST204', message: `Could not find Migration 43 column on '${table}' in the schema cache` };
          }
          origUpdate(patch);
          return q;
        };
        const origSingle = q.single.bind(q);
        const origMaybeSingle = q.maybeSingle.bind(q);
        const origThen = q.then.bind(q);
        q.single = async () => (rejectedErr ? { data: null, error: rejectedErr } : origSingle());
        q.maybeSingle = async () => (rejectedErr ? { data: null, error: rejectedErr } : origMaybeSingle());
        q.then = (res, rej) => (rejectedErr ? Promise.resolve({ data: null, error: rejectedErr }).then(res, rej) : origThen(res, rej));
        return q;
      };

      const seedM42 = await callCf(baseOnlySb, { action: 'seed_starter_staples' });
      assert.equal(seedM42.status, 200);
      const laukiM42 = seedM42.data.items.find(i => i.name === 'Lauki');
      const kdsBootM42 = await callCf(baseOnlySb, { action: 'kitchen_inventory_bootstrap' });
      assert.equal(kdsBootM42.status, 200);
      assert.equal(kdsBootM42.data.items.find(i => i.name === 'Basmati Rice').unit_weight_ratio, 25);

      const chefStepM42 = await callCf(baseOnlySb, {
        action: 'chef_adjust_quantity',
        itemId: laukiM42.id,
        weightDelta: -0.5
      });
      assert.equal(chefStepM42.status, 200);
      assert.equal(chefStepM42.data.item.weight_value, 5.5);

      const adminStepM42 = await callCf(baseOnlySb, {
        action: 'adjust_quantity',
        itemId: laukiM42.id,
        weightDelta: 0.5
      });
      assert.equal(adminStepM42.status, 200);
      assert.equal(adminStepM42.data.item.weight_value, 6);
    } finally {
      if (prevSecret === undefined) delete process.env.SESSION_SECRET;
      else process.env.SESSION_SECRET = prevSecret;
    }
  });

  test('13. Migration 44: Custom categories (+ Add Category beside Other), R2 dishes/ item images & cleaner cards', async () => {
    const prevSecret = process.env.SESSION_SECRET;
    process.env.SESSION_SECRET = 'test-phase4-inv-m44-secret-32chars';
    try {
      const m44Sql = readFile('supabase_migration_44_inventory_categories_and_images.sql');
      const rb44Sql = readFile('supabase_rollback_44_inventory_categories_and_images.sql');
      assert.match(m44Sql, /CREATE TABLE IF NOT EXISTS public\.inventory_categories/);
      assert.match(m44Sql, /ADD COLUMN IF NOT EXISTS image_url TEXT DEFAULT NULL/);
      assert.match(m44Sql, /DROP CONSTRAINT IF EXISTS chk_inventory_items_category/);
      assert.match(m44Sql, /chk_inventory_items_category_len/);
      assert.match(m44Sql, /'image_url', v_updated\.image_url/);
      assert.match(rb44Sql, /DROP TABLE IF EXISTS public\.inventory_categories/);
      assert.match(rb44Sql, /DROP COLUMN IF EXISTS image_url/);

      // Shared URL sanitizer & dynamic category helpers parity
      assert.equal(cfInvLib.sanitizeInventoryImageUrl('https://cdn.example.com/dishes/inv_paneer.jpg'), 'https://cdn.example.com/dishes/inv_paneer.jpg');
      assert.equal(cfInvLib.sanitizeInventoryImageUrl('/api/r2-image?key=dishes%2Finv_1.jpg'), '/api/r2-image?key=dishes%2Finv_1.jpg');
      assert.equal(cfInvLib.sanitizeInventoryImageUrl('javascript:alert(1)'), null);
      assert.equal(cfInvLib.sanitizeInventoryImageUrl('data:image/png;base64,AAA'), null);
      assert.equal(cfInvLib.sanitizeInventoryImageUrl('https://cdn.example.com/bad.svg'), null);

      const merged = cfInvLib.mergeInventoryCategoryList(
        [...cfInvLib.DEFAULT_INVENTORY_CATEGORY_ROWS, { id: 'c-custom', name: 'Frozen Foods', sort_order: 70, is_default: false, is_active: true }],
        []
      );
      assert.equal(merged[merged.length - 1].name, 'Other', 'Other must stay right before + Add Category');
      assert.ok(merged.some(c => c.name === 'Frozen Foods'));

      const r2Src = readFile('cloudflareR2Service.js');
      assert.match(r2Src, /lowerOrig\.startsWith\('inv_'\)/);
      assert.match(r2Src, /isInventory \? 'inv_' : 'dish_'/);

      // Verify actual uploadImage helper sends inv_ image to dishes/ folder with admin token
      const env = { SESSION_SECRET: 'test-phase4-inv-m44-secret-32chars', ADMIN_PIN: '1234' };
      const adminToken = await createAdminToken('admin', env);
      const prevFetchR2 = globalThis.fetch;
      const prevSessStorage = globalThis.sessionStorage;
      let capturedR2Headers = null;
      globalThis.sessionStorage = {
        getItem: (k) => (k === 'quickbite_admin_token' ? adminToken : null),
        setItem: () => {},
        removeItem: () => {}
      };
      globalThis.fetch = async (url, init) => {
        if (String(url).includes('/api/r2-upload')) {
          capturedR2Headers = init?.headers || {};
          const xKey = String(capturedR2Headers['x-key'] || '');
          return {
            ok: true,
            status: 200,
            json: async () => ({
              success: true,
              key: xKey,
              url: `https://media.smm.test/${xKey}`
            })
          };
        }
        return { ok: false, status: 404, json: async () => ({}) };
      };
      try {
        const { cloudflareR2Service } = await import('../cloudflareR2Service.js');
        const upRes = await cloudflareR2Service.uploadImage(
          'data:image/jpeg;base64,/9j/4AAQSkZJRgABAQ==',
          'inv_paneer.jpg',
          'dishes'
        );
        assert.equal(upRes.success, true);
        assert.match(String(capturedR2Headers['x-key'] || ''), /^dishes\/inv_\d+_paneer\.jpe?g$/);
        assert.match(upRes.key, /^dishes\/inv_\d+_paneer\.jpe?g$/);
      } finally {
        globalThis.fetch = prevFetchR2;
        if (prevSessStorage === undefined) delete globalThis.sessionStorage;
        else globalThis.sessionStorage = prevSessStorage;
      }

      // Dual-API Category CRUD + Item Image flow
      const makeCall = (handler, sb) => async (body) => {
        const req = new Request('https://example.com/api/inventory', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminToken}` },
          body: JSON.stringify(body)
        });
        let status = 200;
        let data = null;
        if (handler === cfInventoryHandler) {
          const r = await handler({
            request: req,
            env,
            sb,
            waitUntil: () => {}
          });
          status = r.status;
          data = await r.json();
        } else {
          const prevAdminPin = process.env.ADMIN_PIN;
          process.env.ADMIN_PIN = env.ADMIN_PIN;
          try {
            const mockRes = {
              status(code) { status = code; return this; },
              setHeader() { return this; },
              json(obj) { data = obj; return this; },
              end() { return this; }
            };
            await handler({
              method: 'POST',
              headers: { authorization: `Bearer ${adminToken}`, host: 'localhost' },
              body,
              sb
            }, mockRes);
          } finally {
            if (prevAdminPin === undefined) delete process.env.ADMIN_PIN;
            else process.env.ADMIN_PIN = prevAdminPin;
          }
        }
        return { status, data };
      };

      for (const [label, handler] of [['Cloudflare', cfInventoryHandler], ['Node', nodeInventoryHandler]]) {
        const sb = createPhase4InventoryMockSb({ withRpc: true, withCategoriesTable: true });
        const call = makeCall(handler, sb);

        const bootRes = await call({ action: 'bootstrap' });
        assert.equal(bootRes.status, 200, `${label} bootstrap`);
        assert.equal(bootRes.data.migrationV44Required, false);
        assert.equal(bootRes.data.categories.length, 7);

        // Create custom category
        const createCat = await call({ action: 'save_category', name: 'Sauces & Oils' });
        assert.equal(createCat.status, 200);
        assert.equal(createCat.data.category.name, 'Sauces & Oils');
        assert.ok(createCat.data.categories.some(c => c.name === 'Sauces & Oils'));

        // Save item in custom category with R2 image_url
        const saveItem = await call({
          action: 'save_item',
          item: {
            name: 'Olive Oil 5L',
            category: 'Sauces & Oils',
            image_url: 'https://media.smm.test/dishes/inv_123_olive.jpg',
            tracking_mode: 'weight',
            weight_value: 10,
            weight_unit: 'L',
            min_par_weight: 2,
            avg_unit_cost: 650,
            supplier_name: 'Metro Cash & Carry'
          }
        });
        assert.equal(saveItem.status, 200);
        assert.equal(saveItem.data.item.category, 'Sauces & Oils');
        assert.equal(saveItem.data.item.image_url, 'https://media.smm.test/dishes/inv_123_olive.jpg');

        // Kitchen bootstrap preserves image_url & custom category while hiding financials
        const kdsBoot = await call({ action: 'kitchen_inventory_bootstrap' });
        assert.equal(kdsBoot.status, 200);
        assert.ok(kdsBoot.data.categories.some(c => c.name === 'Sauces & Oils'));
        const kdsOlive = kdsBoot.data.items.find(i => i.name === 'Olive Oil 5L');
        assert.equal(kdsOlive.image_url, 'https://media.smm.test/dishes/inv_123_olive.jpg');
        assert.equal('avg_unit_cost' in kdsOlive, false);
        assert.equal('supplier_name' in kdsOlive, false);

        // Chef flags low -> Admin overrides via 1-tap status switch (admin_set_stock_status) preserving qty & clearing alert
        const chefFlagRes = await call({
          action: 'chef_update_inventory_status',
          itemId: saveItem.data.item.id,
          status: 'low',
          note: 'Half tin left'
        });
        assert.equal(chefFlagRes.status, 200);
        assert.equal(chefFlagRes.data.item.chef_alert_active, true);

        const adminOos = await call({
          action: 'admin_set_stock_status',
          itemId: saveItem.data.item.id,
          status: 'out_of_stock'
        });
        assert.equal(adminOos.status, 200, `${label} admin_set_stock_status -> out_of_stock`);
        assert.equal(adminOos.data.item.stock_status, 'out_of_stock');
        assert.equal(adminOos.data.item.weight_value, 10);
        assert.equal(adminOos.data.item.chef_alert_active, false);
        assert.equal(adminOos.data.transaction.tx_type, 'adjustment');

        const adminRestore = await call({
          action: 'admin_set_stock_status',
          itemId: saveItem.data.item.id,
          status: 'in_stock'
        });
        assert.equal(adminRestore.status, 200, `${label} admin_set_stock_status -> in_stock`);
        assert.equal(adminRestore.data.item.stock_status, 'in_stock');
        assert.equal(adminRestore.data.item.weight_value, 10);
        assert.equal(adminRestore.data.item.chef_alert_active, false);

        const adminBadStatus = await call({
          action: 'admin_set_stock_status',
          itemId: saveItem.data.item.id,
          status: 'invalid_state'
        });
        assert.equal(adminBadStatus.status, 400);

        // Rename custom category and verify item propagates
        const renCat = await call({
          action: 'save_category',
          id: createCat.data.category.id,
          oldName: 'Sauces & Oils',
          name: 'Oils & Condiments'
        });
        assert.equal(renCat.status, 200);
        assert.equal(renCat.data.updatedItems[0].category, 'Oils & Condiments');
        assert.equal(sb.db.inventory_items[0].category, 'Oils & Condiments');

        // Delete custom category reassigns items safely to Other
        const delCat = await call({ action: 'delete_category', id: createCat.data.category.id });
        assert.equal(delCat.status, 200);
        assert.equal(delCat.data.reassignedItems[0].category, 'Other');
        assert.equal(sb.db.inventory_items[0].category, 'Other');

        // Built-in default categories cannot be deleted
        const otherCat = bootRes.data.categories.find(c => c.name === 'Other');
        const delOther = await call({ action: 'delete_category', id: otherCat.id });
        assert.equal(delOther.status, 400);
      }

      // Live DB backward compatibility check (Migration 42+43 present, Migration 44 not yet applied)
      const unmigratedM44Sb = createPhase4InventoryMockSb({ withRpc: true, withCategoriesTable: false });
      const callUnmigrated = makeCall(cfInventoryHandler, unmigratedM44Sb);
      const bootM43Only = await callUnmigrated({ action: 'bootstrap' });
      assert.equal(bootM43Only.status, 200);
      assert.equal(bootM43Only.data.migrationRequired, false);
      assert.equal(bootM43Only.data.migrationV44Required, true);
      assert.equal(bootM43Only.data.categories.length, 7);
      const catBeforeM44 = await callUnmigrated({ action: 'save_category', name: 'Frozen' });
      assert.equal(catBeforeM44.status, 503);
      assert.match(catBeforeM44.data.error, /supabase_migration_44_inventory_categories_and_images\.sql/);

      // Runtime DOM render verification for category placement + photo thumbnails + cleaner card
      const prevDoc = globalThis.document;
      const prevWin = globalThis.window;
      const prevFetchDom = globalThis.fetch;
      const viewEl = { id: 'view-inventory-stock', classList: { toggle: () => {}, add: () => {}, remove: () => {} } };
      const pillsEl = { innerHTML: '', addEventListener: () => {} };
      const gridEl = { innerHTML: '', addEventListener: () => {} };
      const kpiInEl = { textContent: '' };
      const kpiCatSubEl = { textContent: '' };
      const kpiStockValEl = { textContent: '' };
      globalThis.document = {
        hidden: false,
        getElementById: (id) => {
          if (id === 'view-inventory-stock') return viewEl;
          if (id === 'inv-category-pills') return pillsEl;
          if (id === 'inv-items-grid') return gridEl;
          if (id === 'inv-kpi-in') return kpiInEl;
          if (id === 'inv-kpi-cat-sub') return kpiCatSubEl;
          if (id === 'inv-kpi-stock-value') return kpiStockValEl;
          return null;
        },
        querySelectorAll: () => [],
        addEventListener: () => {}
      };
      globalThis.window = { scrollTo: () => {} };
      globalThis.fetch = async () => ({
        ok: true,
        status: 200,
        json: async () => ({
          migrationRequired: false,
          migrationV44Required: false,
          categories: [...cfInvLib.DEFAULT_INVENTORY_CATEGORY_ROWS, { id: 'c1', name: 'Frozen', sort_order: 70, is_default: false, is_active: true }],
          items: [
            {
              id: 'i1',
              name: 'Paneer',
              category: 'Dairy',
              image_url: 'https://media.smm.test/dishes/inv_1_paneer.jpg',
              tracking_mode: 'weight',
              weight_value: 4,
              weight_unit: 'kg',
              min_par_weight: 1,
              full_weight_capacity: 4,
              avg_unit_cost: 380,
              stock_status: 'in_stock'
            },
            {
              id: 'i2',
              name: 'Green Peas',
              category: 'Frozen',
              image_url: null,
              tracking_mode: 'weight',
              weight_value: 3,
              weight_unit: 'kg',
              min_par_weight: 1,
              full_weight_capacity: 5,
              avg_unit_cost: 120,
              stock_status: 'in_stock'
            }
          ],
          transactions: []
        })
      });
      try {
        const ctrl = createInventoryController({
          dataService: { getDishes: () => [] },
          showToast: () => {},
          escapeHtml: (s) => String(s ?? ''),
          ensureAdminToken: async () => 'tok-m44',
          isStaffSessionActive: () => true,
          isActiveWorkspace: () => true
        });
        await ctrl.bootstrap(true);
        const otherIdx = pillsEl.innerHTML.indexOf('Other (0)');
        const addCatIdx = pillsEl.innerHTML.indexOf('id="btn-inv-add-category"');
        assert.ok(otherIdx > -1 && addCatIdx > otherIdx, '+ Add Category button must sit right beside Other category pill');
        assert.match(pillsEl.innerHTML, /Categories:/);
        assert.match(pillsEl.innerHTML, /Frozen \(1\)/);
        assert.match(gridEl.innerHTML, /inv-cat-group-card/);
        assert.match(gridEl.innerHTML, /inv-item-row/);
        assert.match(gridEl.innerHTML, /inv-status-switch-group/);
        assert.match(gridEl.innerHTML, /inv-cat-val-chip/);
        assert.match(gridEl.innerHTML, /inv-val-chip/);
        assert.match(gridEl.innerHTML, /inv-cat-add-item-btn/);
        assert.match(gridEl.innerHTML, /inv-card-stepper-bar is-sehri-pill/);
        assert.match(gridEl.innerHTML, /Stock Value:/);
        assert.match(gridEl.innerHTML, /src="https:\/\/media\.smm\.test\/dishes\/inv_1_paneer\.jpg"/);
        assert.match(gridEl.innerHTML, /inv-item-thumb-wrap is-md is-fallback/);
        assert.match(gridEl.innerHTML, /₹380\/kg<\/strong>/);
        assert.match(gridEl.innerHTML, /inv-fb-btn-coral/);
        assert.equal(kpiInEl.textContent, '2');
        assert.equal(kpiCatSubEl.textContent, '8 categories');
        assert.equal(kpiStockValEl.textContent, '₹1,880');
        assert.doesNotMatch(gridEl.innerHTML, /inv-stock-readout|inv-mode-pill/);
      } finally {
        globalThis.document = prevDoc;
        globalThis.window = prevWin;
        globalThis.fetch = prevFetchDom;
      }

      // Clean UI & Kitchen guardrails assertions (including full Sehri Editorial theming)
      const adminHtml = readFile('admin.html');
      const adminInvJs = readFile('adminInventory.js');
      const adminVibeCss = readFile('admin-vibe.css');
      const kdsSrc = readFile('src/kitchenIn/KitchenInApp.jsx');
      const kdsCss = readFile('src/kitchenIn/kitchenIn.css');
      assert.match(adminHtml, /inv-sehri-cmd-header/);
      assert.match(adminHtml, /inv-sehri-control-card/);
      assert.match(adminHtml, /inv-sehri-modal-eyebrow/);
      assert.match(adminVibeCss, /body\.admin-body\[data-admin-workspace="inventory"\]/);
      assert.match(adminVibeCss, /#E66B50/);
      assert.match(adminVibeCss, /#F5F0E7/);
      assert.match(adminHtml, /id="btn-inv-add-category"/);
      assert.match(adminHtml, /id="btn-inv-hero-add-category"/);
      assert.match(adminHtml, /data-inv-status-kpi="all"/);
      assert.match(adminHtml, /id="inv-item-image-input"/);
      assert.match(adminHtml, /id="inv-item-file-upload"/);
      assert.match(adminHtml, /id="modal-inv-category-backdrop"/);
      assert.match(adminInvJs, /btn-inv-add-category/);
      assert.match(adminInvJs, /btn-inv-manage-categories/);
      assert.match(adminInvJs, /inv-item-thumb-wrap/);
      assert.doesNotMatch(adminInvJs, /class="inv-stock-readout/);
      assert.doesNotMatch(adminInvJs, /class="inv-mode-pill/);
      assert.match(kdsSrc, /is-sehri-inv-workspace/);
      assert.match(kdsSrc, /kds-inv-cat-group/);
      assert.match(kdsSrc, /kds-inv-kpi-tile/);
      assert.match(kdsSrc, /kds-inv-card-left/);
      assert.match(kdsSrc, /kds-inv-card-right/);
      assert.match(kdsSrc, /kds-inv-ratio-chip/);
      assert.match(kdsSrc, /kds-inv-step-mid-txt/);
      assert.match(kdsCss, /\.is-sehri-inv-workspace \.kds-inv-grid\s*\{\s*display:\s*flex;\s*flex-direction:\s*column/);
      assert.match(kdsCss, /\.kds-stock-workspace\.is-sehri-inv-workspace/);
      assert.match(kdsCss, /#E66B50/);
      assert.match(kdsSrc, /kds-inv-thumb/);
      assert.match(kdsSrc, /mergeInventoryCategoryList/);
      assert.doesNotMatch(kdsSrc, /\+ Add Dish|\+ Add Category|Manage Categories|\+ Add Item/);
      assert.doesNotMatch(kdsSrc, /supplier_name|supplier_phone|avg_unit_cost|total_cost|wa\.me|tel:/);

      // Audit Regression Guards: Migration 45 column privacy, debounced flush on tab switch/pagehide & clean seed
      const m45Sql = readFile('supabase_migration_45_inventory_realtime_privacy.sql');
      const rb45Sql = readFile('supabase_rollback_45_inventory_realtime_privacy.sql');
      const dsSrc = readFile('dataService.js');
      assert.match(m45Sql, /REVOKE ALL ON TABLE public\.inventory_items FROM anon/i);
      assert.match(m45Sql, /GRANT SELECT \([\s\S]*?stock_status[\s\S]*?\) ON TABLE public\.inventory_items TO anon, authenticated/i);
      const m45GrantBlock = m45Sql.match(/GRANT SELECT \(([\s\S]*?)\) ON TABLE public\.inventory_items/i)?.[1] || '';
      assert.doesNotMatch(m45GrantBlock, /avg_unit_cost|supplier_name|supplier_phone/i);
      assert.match(rb45Sql, /GRANT SELECT ON TABLE public\.inventory_items TO anon, authenticated/i);

      assert.match(kdsSrc, /flushPendingInvSteps/);
      assert.match(kdsSrc, /if \(item\.stock_status === nextStatus\) return;/);
      assert.match(kdsSrc, /select:\s*\[\s*'id',\s*'name'/);
      assert.match(dsSrc, /select:\s*\[\s*'id',\s*'name'/);
      assert.match(adminInvJs, /flushPendingAdminSteps/);
      assert.doesNotMatch(adminInvJs, /async function handleSeedStaples\(\)[\s\S]{0,400}existing\?\.name/);
    } finally {
      if (prevSecret === undefined) delete process.env.SESSION_SECRET;
      else process.env.SESSION_SECRET = prevSecret;
    }
  });
});
