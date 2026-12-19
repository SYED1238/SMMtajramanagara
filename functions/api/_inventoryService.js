/**
 * Shared Server Handler for Inventory Management API (/api/inventory)
 * Used identically by functions/api/inventory.js and api/inventory.js.
 */
import { createClient } from '@supabase/supabase-js';
import { verifyAdminToken, isOriginAllowed } from './_auth.js';
import { getIstDayBoundsIso } from './_dineIn.js';
import {
  INVENTORY_CATEGORIES,
  DEFAULT_INVENTORY_CATEGORY_ROWS,
  INVENTORY_PAYMENT_MODES,
  INVENTORY_STOCK_STATUSES,
  STARTER_INVENTORY_STAPLES,
  round2,
  normalizeInventoryCategory,
  normalizePaymentMode,
  normalizeStockStatus,
  normalizeSupplierPhone,
  mergeInventoryCategoryList,
  computeInventoryStockStatus,
  sanitizeKitchenInventoryItem,
  sanitizeAdminInventoryItemPayload
} from './_inventory.js';

function getHeader(headers, key) {
  if (!headers) return '';
  if (typeof headers.get === 'function') return headers.get(key) || '';
  const target = key.toLowerCase();
  for (const [k, v] of Object.entries(headers)) {
    if (String(k).toLowerCase() === target) {
      return Array.isArray(v) ? (v[0] || '') : String(v || '');
    }
  }
  return '';
}

function buildCorsHeaders(headersObj, env) {
  const origin = getHeader(headersObj, 'origin');
  const out = {
    'Content-Type': 'application/json',
    'Cache-Control': 'no-store, no-cache, must-revalidate'
  };
  if (origin && isOriginAllowed(origin, env)) {
    out['Access-Control-Allow-Origin'] = origin;
    out['Access-Control-Allow-Methods'] = 'GET, POST, OPTIONS';
    out['Access-Control-Allow-Headers'] = 'Content-Type, Authorization, x-admin-token';
    out['Access-Control-Allow-Credentials'] = 'true';
  }
  return out;
}

export function isMissingInventoryTableError(err) {
  if (!err) return false;
  const code = String(err.code || '').toUpperCase();
  const msg = String(err.message || err.details || '');
  return code === '42P01' ||
    code === 'PGRST205' ||
    msg.includes('does not exist') ||
    msg.includes('Could not find the table');
}

function isMissingRpcOrColumnError(err) {
  if (!err) return false;
  const code = String(err.code || '').toUpperCase();
  const msg = String(err.message || err.details || '');
  return code === '42883' ||
    code === 'PGRST202' ||
    code === 'PGRST204' ||
    code === 'PGRST200' ||
    code === 'PGRST100' ||
    code === '42703' ||
    msg.includes('Could not find the function') ||
    msg.includes('Could not find the') ||
    msg.includes('schema cache') ||
    msg.includes('does not exist');
}

function normalizeMissingInventoryResponse(corsHeaders) {
  return {
    status: 503,
    headers: corsHeaders,
    body: {
      error: 'Inventory database tables are not installed yet. Run supabase_migration_42_inventory_module.sql in Supabase SQL Editor.',
      migrationRequired: true
    }
  };
}

function computePurchaseTotalsSummary(transactions = [], bounds = null) {
  const startMs = bounds?.startIso ? new Date(bounds.startIso).getTime() : null;
  const endMs = bounds?.endIso ? new Date(bounds.endIso).getTime() : null;
  let total = 0;
  let cash_drawer = 0;
  let upi = 0;
  let bank = 0;
  let credit_udhar = 0;

  for (const tx of Array.isArray(transactions) ? transactions : []) {
    if (!tx || tx.tx_type !== 'purchase') continue;
    if (startMs !== null && endMs !== null) {
      const ts = new Date(tx.created_at || 0).getTime();
      if (!Number.isFinite(ts) || ts < startMs || ts > endMs) continue;
    }
    const cost = round2(Number(tx.total_cost) || 0);
    total = round2(total + cost);
    const pm = tx.payment_mode;
    if (pm === 'cash_drawer') cash_drawer = round2(cash_drawer + cost);
    else if (pm === 'upi') upi = round2(upi + cost);
    else if (pm === 'bank') bank = round2(bank + cost);
    else if (pm === 'credit_udhar') credit_udhar = round2(credit_udhar + cost);
  }

  return {
    total,
    cash_drawer,
    upi,
    bank,
    upi_bank: round2(upi + bank),
    credit_udhar
  };
}

async function fetchInventoryCategoriesSafe(sb) {
  try {
    const res = await sb
      .from('inventory_categories')
      .select('*')
      .order('sort_order', { ascending: true })
      .order('name', { ascending: true });
    if (res?.error) {
      if (isMissingInventoryTableError(res.error) || isMissingRpcOrColumnError(res.error)) {
        return { rows: [], migrationV44Required: true };
      }
      throw res.error;
    }
    return {
      rows: Array.isArray(res?.data) ? res.data : [],
      migrationV44Required: false
    };
  } catch (err) {
    if (isMissingInventoryTableError(err) || isMissingRpcOrColumnError(err)) {
      return { rows: [], migrationV44Required: true };
    }
    throw err;
  }
}

async function fetchAdminInventoryBootstrap(sb) {
  const todayBounds = getIstDayBoundsIso('today');

  let txQuery = sb
    .from('inventory_transactions')
    .select('*')
    .order('created_at', { ascending: false });
  if (typeof txQuery.limit === 'function') txQuery = txQuery.limit(500);

  const [itemsRes, txRes, catResult] = await Promise.all([
    sb.from('inventory_items').select('*').order('category', { ascending: true }).order('name', { ascending: true }),
    txQuery,
    fetchInventoryCategoriesSafe(sb)
  ]);

  const anyErr = itemsRes.error || txRes.error;
  if (anyErr) {
    if (isMissingInventoryTableError(anyErr)) {
      return {
        success: true,
        migrationRequired: true,
        migrationV44Required: true,
        items: [],
        categories: mergeInventoryCategoryList([], []),
        transactions: [],
        todayPurchases: computePurchaseTotalsSummary([])
      };
    }
    throw anyErr;
  }

  const items = Array.isArray(itemsRes.data) ? itemsRes.data : [];
  const transactions = Array.isArray(txRes.data) ? txRes.data : [];
  const todayPurchases = computePurchaseTotalsSummary(transactions, todayBounds);
  const categories = mergeInventoryCategoryList(catResult.rows, items);

  return {
    success: true,
    migrationRequired: false,
    migrationV44Required: catResult.migrationV44Required,
    items,
    categories,
    transactions,
    todayPurchases
  };
}

function omitMigration44ItemColumns(row = {}) {
  const { image_url, ...rest } = row || {};
  void image_url;
  return rest;
}

function omitMigration43ItemColumns(row = {}) {
  const { supplier_name, supplier_phone, full_weight_capacity, full_qty_capacity, image_url, ...rest } = row || {};
  void supplier_name;
  void supplier_phone;
  void full_weight_capacity;
  void full_qty_capacity;
  void image_url;
  return rest;
}

function omitMigration43TxColumns(row = {}) {
  const { supplier_phone, ...rest } = row || {};
  void supplier_phone;
  return rest;
}

const KITCHEN_ITEM_SELECT_V44 = 'id, name, category, image_url, tracking_mode, weight_value, weight_unit, full_weight_capacity, qty_value, qty_unit, full_qty_capacity, unit_weight_ratio, stock_status, linked_dish_names, chef_alert_active, updated_at';
const KITCHEN_ITEM_SELECT_V43 = 'id, name, category, tracking_mode, weight_value, weight_unit, full_weight_capacity, qty_value, qty_unit, full_qty_capacity, unit_weight_ratio, stock_status, linked_dish_names, chef_alert_active, updated_at';
const KITCHEN_ITEM_SELECT_BASE = 'id, name, category, tracking_mode, weight_value, weight_unit, qty_value, qty_unit, unit_weight_ratio, stock_status, linked_dish_names, chef_alert_active, updated_at';

async function runRecordPurchaseFallback(sb, item, {
  weightAdd,
  qtyAdd,
  totalCost,
  paymentMode,
  supplierName,
  supplierPhone,
  note
}) {
  const wAdd = item.tracking_mode === 'quantity' ? 0 : round2(Math.max(0, weightAdd));
  const qAdd = item.tracking_mode === 'weight' ? 0 : round2(Math.max(0, qtyAdd));
  if (wAdd <= 0 && qAdd <= 0) {
    throw Object.assign(new Error('Purchase weight or quantity added must be greater than 0'), { statusCode: 400 });
  }

  const newWeight = round2(Math.max(0, (Number(item.weight_value) || 0) + wAdd));
  const newQty = round2(Math.max(0, (Number(item.qty_value) || 0) + qAdd));
  const newFullWeight = item.tracking_mode === 'quantity'
    ? 0
    : round2(Math.max(Number(item.full_weight_capacity) || 0, newWeight, Number(item.min_par_weight) || 0));
  const newFullQty = item.tracking_mode === 'weight'
    ? 0
    : round2(Math.max(Number(item.full_qty_capacity) || 0, newQty, Number(item.min_par_qty) || 0));

  let oldUnits = 0;
  let addUnits = 0;
  if (item.tracking_mode === 'quantity') {
    oldUnits = Math.max(0, Number(item.qty_value) || 0);
    addUnits = qAdd;
  } else if (item.tracking_mode === 'weight') {
    oldUnits = Math.max(0, Number(item.weight_value) || 0);
    addUnits = wAdd;
  } else if (wAdd > 0) {
    oldUnits = Math.max(0, Number(item.weight_value) || 0);
    addUnits = wAdd;
  } else {
    oldUnits = Math.max(0, Number(item.qty_value) || 0);
    addUnits = qAdd;
  }

  let newAvgCost = round2(Number(item.avg_unit_cost) || 0);
  if (totalCost > 0 && addUnits > 0) {
    newAvgCost = round2(((oldUnits * newAvgCost) + totalCost) / (oldUnits + addUnits));
  }

  const newStatus = computeInventoryStockStatus({
    ...item,
    weight_value: newWeight,
    qty_value: newQty
  }, { isPurchase: true });

  const nextSupplierName = supplierName || item.supplier_name || null;
  const nextSupplierPhone = supplierPhone || item.supplier_phone || null;

  const nowIso = new Date().toISOString();
  const fullUpdatePatch = {
    weight_value: newWeight,
    qty_value: newQty,
    full_weight_capacity: newFullWeight,
    full_qty_capacity: newFullQty,
    avg_unit_cost: newAvgCost,
    supplier_name: nextSupplierName,
    supplier_phone: nextSupplierPhone,
    stock_status: newStatus,
    chef_alert_active: false,
    chef_alert_note: null,
    chef_alert_at: null,
    updated_at: nowIso
  };

  let updRes = await sb
    .from('inventory_items')
    .update(fullUpdatePatch)
    .eq('id', item.id)
    .select('*')
    .single();
  if (updRes.error && isMissingRpcOrColumnError(updRes.error)) {
    updRes = await sb
      .from('inventory_items')
      .update(omitMigration43ItemColumns(fullUpdatePatch))
      .eq('id', item.id)
      .select('*')
      .single();
  }
  if (updRes.error) throw updRes.error;
  const updatedItem = updRes.data;

  const txPayload = {
    item_id: item.id,
    tx_type: 'purchase',
    weight_delta: wAdd,
    qty_delta: qAdd,
    total_cost: totalCost,
    payment_mode: paymentMode,
    supplier_name: nextSupplierName,
    supplier_phone: nextSupplierPhone,
    reason: note || 'Stock Purchase',
    actor_role: 'admin'
  };

  let txRes = await sb
    .from('inventory_transactions')
    .insert([txPayload])
    .select('*')
    .single();
  if (txRes.error && isMissingRpcOrColumnError(txRes.error)) {
    txRes = await sb
      .from('inventory_transactions')
      .insert([omitMigration43TxColumns(txPayload)])
      .select('*')
      .single();
  }
  if (txRes.error) throw txRes.error;

  return { item: updatedItem, transaction: txRes.data };
}

async function runAdjustQuantityFallback(sb, item, {
  weightDelta = 0,
  qtyDelta = 0,
  note = null,
  actorRole = 'admin'
}) {
  const wDelta = item.tracking_mode === 'quantity' ? 0 : round2(Number(weightDelta) || 0);
  const qDelta = item.tracking_mode === 'weight' ? 0 : round2(Number(qtyDelta) || 0);
  if (wDelta === 0 && qDelta === 0) {
    return { item, transaction: null };
  }

  const oldW = Math.max(0, Number(item.weight_value) || 0);
  const oldQ = Math.max(0, Number(item.qty_value) || 0);
  const newWeight = round2(Math.max(0, oldW + wDelta));
  const newQty = round2(Math.max(0, oldQ + qDelta));
  const actualWDelta = round2(newWeight - oldW);
  const actualQDelta = round2(newQty - oldQ);

  const newStatus = computeInventoryStockStatus({
    ...item,
    weight_value: newWeight,
    qty_value: newQty
  }, { isPurchase: false });

  const nowIso = new Date().toISOString();
  const cleanNote = note ? String(note).trim().slice(0, 140) : null;
  const isNetDeduction = (actualWDelta < 0 || actualQDelta < 0) && actualWDelta <= 0 && actualQDelta <= 0;
  const txType = actorRole === 'kitchen'
    ? (isNetDeduction ? 'usage' : 'adjustment')
    : 'adjustment';

  const patch = {
    weight_value: newWeight,
    qty_value: newQty,
    stock_status: newStatus,
    updated_at: nowIso
  };
  if (actorRole === 'admin') {
    if (item.tracking_mode !== 'quantity') {
      patch.full_weight_capacity = round2(Math.max(Number(item.full_weight_capacity) || 0, newWeight, Number(item.min_par_weight) || 0));
    }
    if (item.tracking_mode !== 'weight') {
      patch.full_qty_capacity = round2(Math.max(Number(item.full_qty_capacity) || 0, newQty, Number(item.min_par_qty) || 0));
    }
    if (newStatus === 'in_stock') {
      patch.chef_alert_active = false;
      patch.chef_alert_note = null;
      patch.chef_alert_at = null;
    }
  } else {
    if (newStatus === 'out_of_stock') {
      patch.chef_alert_active = true;
      patch.chef_alert_at = item.chef_alert_at || nowIso;
      patch.chef_alert_note = cleanNote || 'Reduced to Out of Stock by Chef';
    } else if (newStatus === 'low') {
      patch.chef_alert_active = true;
      patch.chef_alert_at = item.chef_alert_at || nowIso;
      patch.chef_alert_note = cleanNote || 'Running Low — Kitchen Usage';
    } else {
      patch.chef_alert_active = false;
      patch.chef_alert_at = null;
      patch.chef_alert_note = null;
    }
  }

  let updRes = await sb
    .from('inventory_items')
    .update(patch)
    .eq('id', item.id)
    .select(actorRole === 'kitchen' ? KITCHEN_ITEM_SELECT_V44 : '*')
    .single();
  if (updRes.error && isMissingRpcOrColumnError(updRes.error)) {
    updRes = await sb
      .from('inventory_items')
      .update(omitMigration44ItemColumns(patch))
      .eq('id', item.id)
      .select(actorRole === 'kitchen' ? KITCHEN_ITEM_SELECT_V43 : '*')
      .single();
  }
  if (updRes.error && isMissingRpcOrColumnError(updRes.error)) {
    updRes = await sb
      .from('inventory_items')
      .update(omitMigration43ItemColumns(patch))
      .eq('id', item.id)
      .select(actorRole === 'kitchen' ? KITCHEN_ITEM_SELECT_BASE : '*')
      .single();
  }
  if (updRes.error) throw updRes.error;

  let txRow = null;
  if (actualWDelta !== 0 || actualQDelta !== 0) {
    const defaultReason = actorRole === 'kitchen'
      ? (isNetDeduction ? 'Kitchen Usage (-)' : 'Kitchen Undo (+)')
      : 'Admin Quick +/- Adjustment';
    const txPayload = {
      item_id: item.id,
      tx_type: txType,
      weight_delta: actualWDelta,
      qty_delta: actualQDelta,
      total_cost: 0,
      payment_mode: null,
      supplier_name: null,
      supplier_phone: null,
      reason: cleanNote || defaultReason,
      actor_role: actorRole
    };
    let txRes = await sb.from('inventory_transactions').insert([txPayload]).select('*').single();
    if (txRes.error && isMissingRpcOrColumnError(txRes.error)) {
      txRes = await sb.from('inventory_transactions').insert([omitMigration43TxColumns(txPayload)]).select('*').single();
    }
    if (txRes.error) throw txRes.error;
    txRow = txRes.data || null;
  }

  return { item: updRes.data, transaction: txRow };
}

async function runRecordDeductionFallback(sb, item, {
  txType,
  weightSub,
  qtySub,
  reason
}) {
  const wSub = item.tracking_mode === 'quantity' ? 0 : round2(Math.max(0, weightSub));
  const qSub = item.tracking_mode === 'weight' ? 0 : round2(Math.max(0, qtySub));
  if (wSub <= 0 && qSub <= 0) {
    throw Object.assign(new Error('Deduction weight or quantity must be greater than 0'), { statusCode: 400 });
  }

  const oldW = Math.max(0, Number(item.weight_value) || 0);
  const oldQ = Math.max(0, Number(item.qty_value) || 0);
  const newWeight = round2(Math.max(0, oldW - wSub));
  const newQty = round2(Math.max(0, oldQ - qSub));
  const actualWSub = round2(Math.max(0, oldW - newWeight));
  const actualQSub = round2(Math.max(0, oldQ - newQty));

  const unitCost = Math.max(0, Number(item.avg_unit_cost) || 0);
  const estCost = item.tracking_mode === 'quantity'
    ? round2(actualQSub * unitCost)
    : (actualWSub > 0 ? round2(actualWSub * unitCost) : round2(actualQSub * unitCost));

  const newStatus = computeInventoryStockStatus({
    ...item,
    weight_value: newWeight,
    qty_value: newQty
  }, { isPurchase: false });

  const nowIso = new Date().toISOString();
  const { data: updatedItem, error: updErr } = await sb
    .from('inventory_items')
    .update({
      weight_value: newWeight,
      qty_value: newQty,
      stock_status: newStatus,
      updated_at: nowIso
    })
    .eq('id', item.id)
    .select('*')
    .single();
  if (updErr) throw updErr;

  const { data: txRow, error: txErr } = await sb
    .from('inventory_transactions')
    .insert([{
      item_id: item.id,
      tx_type: txType,
      weight_delta: -actualWSub,
      qty_delta: -actualQSub,
      total_cost: estCost,
      payment_mode: null,
      supplier_name: null,
      reason: reason || (txType === 'wastage' ? 'Wastage / Spoilage' : 'Kitchen Usage'),
      actor_role: 'admin'
    }])
    .select('*')
    .single();
  if (txErr) throw txErr;

  return { item: updatedItem, transaction: txRow };
}

async function runChefUpdateStatusFallback(sb, item, { status, note }) {
  const nowIso = new Date().toISOString();
  const cleanNote = note ? String(note).trim().slice(0, 140) : null;
  let patch;
  let wDelta = 0;
  let qDelta = 0;
  let reason;

  if (status === 'out_of_stock') {
    wDelta = -round2(Math.max(0, Number(item.weight_value) || 0));
    qDelta = -round2(Math.max(0, Number(item.qty_value) || 0));
    reason = cleanNote || 'Marked Out of Stock by Chef';
    patch = {
      stock_status: 'out_of_stock',
      weight_value: 0,
      qty_value: 0,
      chef_alert_active: true,
      chef_alert_at: nowIso,
      chef_alert_note: reason,
      updated_at: nowIso
    };
  } else if (status === 'low') {
    reason = cleanNote || 'Running Low — Kitchen Alert';
    patch = {
      stock_status: 'low',
      chef_alert_active: true,
      chef_alert_at: nowIso,
      chef_alert_note: reason,
      updated_at: nowIso
    };
  } else {
    reason = cleanNote || 'Marked In Stock by Chef';
    patch = {
      stock_status: 'in_stock',
      chef_alert_active: false,
      chef_alert_at: null,
      chef_alert_note: null,
      updated_at: nowIso
    };
  }

  let updRes = await sb
    .from('inventory_items')
    .update(patch)
    .eq('id', item.id)
    .select(KITCHEN_ITEM_SELECT_V44)
    .single();
  if (updRes.error && isMissingRpcOrColumnError(updRes.error)) {
    updRes = await sb
      .from('inventory_items')
      .update(patch)
      .eq('id', item.id)
      .select(KITCHEN_ITEM_SELECT_V43)
      .single();
  }
  if (updRes.error && isMissingRpcOrColumnError(updRes.error)) {
    updRes = await sb
      .from('inventory_items')
      .update(patch)
      .eq('id', item.id)
      .select(KITCHEN_ITEM_SELECT_BASE)
      .single();
  }
  if (updRes.error) throw updRes.error;
  const updatedItem = updRes.data;

  const { error: txErr } = await sb
    .from('inventory_transactions')
    .insert([{
      item_id: item.id,
      tx_type: 'chef_flag',
      weight_delta: wDelta,
      qty_delta: qDelta,
      total_cost: 0,
      payment_mode: null,
      supplier_name: null,
      reason,
      actor_role: 'kitchen'
    }]);
  if (txErr) throw txErr;

  return sanitizeKitchenInventoryItem(updatedItem);
}

export async function handleInventoryRequest({
  method = 'POST',
  req = null,
  headers = {},
  body = {},
  requestUrl = '',
  env = {},
  sb: injectedSb = null
} = {}) {
  const upperMethod = String(method || 'GET').toUpperCase();
  const corsHeaders = buildCorsHeaders(headers, env);

  if (upperMethod === 'OPTIONS') {
    return { status: 204, headers: corsHeaders, body: null };
  }
  if (upperMethod !== 'GET' && upperMethod !== 'POST') {
    return {
      status: 405,
      headers: { ...corsHeaders, Allow: 'GET, POST, OPTIONS' },
      body: { error: 'Method not allowed' }
    };
  }

  let action = '';
  if (upperMethod === 'GET') {
    try {
      const parsed = new URL(requestUrl || 'http://localhost/api/inventory');
      action = String(parsed.searchParams.get('action') || 'bootstrap').trim();
    } catch {
      action = 'bootstrap';
    }
  } else {
    action = String(body?.action || '').trim();
  }

  if (!action) {
    return { status: 400, headers: corsHeaders, body: { error: 'Action parameter is required' } };
  }

  const requestLike = req && req.headers
    ? req
    : { headers: { get: (k) => getHeader(headers, k) } };

  const auth = verifyAdminToken(requestLike, env, ['admin', 'owner']);
  if (!auth || !auth.valid) {
    return {
      status: auth?.status || 401,
      headers: corsHeaders,
      body: { error: auth?.error || 'Unauthorized session token' }
    };
  }

  let sb = injectedSb;
  if (!sb) {
    const supabaseUrl = env?.VITE_SUPABASE_URL || env?.SUPABASE_URL ||
      (typeof process !== 'undefined' && process.env && (process.env.VITE_SUPABASE_URL || process.env.SUPABASE_URL));
    const serviceKey = env?.SUPABASE_SERVICE_ROLE_KEY || env?.SUPABASE_SERVICE_KEY ||
      (typeof process !== 'undefined' && process.env && (process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.SUPABASE_SERVICE_KEY));

    if (!supabaseUrl || !serviceKey) {
      return { status: 503, headers: corsHeaders, body: { error: 'Supabase service credentials not configured' } };
    }
    sb = createClient(supabaseUrl, serviceKey);
  }

  try {
    switch (action) {
      case 'bootstrap': {
        const payload = await fetchAdminInventoryBootstrap(sb);
        return { status: 200, headers: corsHeaders, body: payload };
      }

      case 'save_item': {
        const raw = body?.item && typeof body.item === 'object' ? body.item : body;
        const id = raw?.id ? String(raw.id).trim() : null;
        const catMeta = await fetchInventoryCategoriesSafe(sb);
        let payload;
        try {
          payload = sanitizeAdminInventoryItemPayload(raw, catMeta.rows);
        } catch (err) {
          return { status: 400, headers: corsHeaders, body: { error: err.message } };
        }

        const nowIso = new Date().toISOString();
        let existing = null;
        if (id) {
          const { data: exRow, error: exErr } = await sb.from('inventory_items').select('*').eq('id', id).maybeSingle();
          if (exErr) {
            if (isMissingInventoryTableError(exErr)) return normalizeMissingInventoryResponse(corsHeaders);
            throw exErr;
          }
          if (!exRow) {
            return { status: 404, headers: corsHeaders, body: { error: 'Inventory item not found' } };
          }
          existing = exRow;
        }

        const computedStatus = computeInventoryStockStatus(payload, { isPurchase: false });
        const keepChefLow = Boolean(
          existing &&
          existing.chef_alert_active &&
          existing.stock_status === 'low' &&
          computedStatus === 'in_stock' &&
          round2(existing.weight_value) === payload.weight_value &&
          round2(existing.qty_value) === payload.qty_value
        );
        const stock_status = raw?.stock_status
          ? normalizeStockStatus(raw.stock_status)
          : (keepChefLow ? 'low' : computedStatus);

        const hasExplicitFullW = raw?.full_weight_capacity !== undefined || raw?.fullWeightCapacity !== undefined;
        const hasExplicitFullQ = raw?.full_qty_capacity !== undefined || raw?.fullQtyCapacity !== undefined;
        if (existing) {
          if (!hasExplicitFullW && payload.tracking_mode !== 'quantity') {
            payload.full_weight_capacity = round2(Math.max(Number(existing.full_weight_capacity) || 0, payload.full_weight_capacity));
          }
          if (!hasExplicitFullQ && payload.tracking_mode !== 'weight') {
            payload.full_qty_capacity = round2(Math.max(Number(existing.full_qty_capacity) || 0, payload.full_qty_capacity));
          }
        }

        const record = {
          ...payload,
          stock_status,
          ...(stock_status === 'in_stock' ? { chef_alert_active: false, chef_alert_note: null, chef_alert_at: null } : {}),
          updated_at: nowIso
        };

        let res = id
          ? await sb.from('inventory_items').update(record).eq('id', id).select('*').single()
          : await sb.from('inventory_items').insert([record]).select('*').single();

        if (res.error && isMissingRpcOrColumnError(res.error)) {
          if (payload.image_url) {
            return {
              status: 503,
              headers: corsHeaders,
              body: {
                error: 'Run supabase_migration_44_inventory_categories_and_images.sql in Supabase SQL Editor to save item images.',
                migrationRequired: true
              }
            };
          }
          const noImgRecord = omitMigration44ItemColumns(record);
          res = id
            ? await sb.from('inventory_items').update(noImgRecord).eq('id', id).select('*').single()
            : await sb.from('inventory_items').insert([noImgRecord]).select('*').single();
        }

        if (res.error && isMissingRpcOrColumnError(res.error)) {
          const baseRecord = omitMigration43ItemColumns(record);
          res = id
            ? await sb.from('inventory_items').update(baseRecord).eq('id', id).select('*').single()
            : await sb.from('inventory_items').insert([baseRecord]).select('*').single();
        }

        if (res.error) {
          if (isMissingInventoryTableError(res.error)) return normalizeMissingInventoryResponse(corsHeaders);
          if (res.error.code === '23505') {
            return { status: 409, headers: corsHeaders, body: { error: `Inventory item "${payload.name}" already exists` } };
          }
          if (res.error.code === '23514' && !INVENTORY_CATEGORIES.includes(payload.category)) {
            return {
              status: 503,
              headers: corsHeaders,
              body: {
                error: 'Run supabase_migration_44_inventory_categories_and_images.sql in Supabase SQL Editor to save custom categories.',
                migrationRequired: true
              }
            };
          }
          throw res.error;
        }

        if (!catMeta.migrationV44Required && payload.category) {
          const existsCat = catMeta.rows.some(c => String(c?.name || '').toLowerCase() === payload.category.toLowerCase());
          if (!existsCat) {
            const maxSort = catMeta.rows
              .filter(c => String(c?.name || '').toLowerCase() !== 'other')
              .reduce((m, c) => Math.max(m, Number(c?.sort_order) || 0), 60);
            await sb.from('inventory_categories').insert([{
              name: payload.category,
              sort_order: maxSort + 10,
              is_default: INVENTORY_CATEGORIES.includes(payload.category),
              is_active: true,
              updated_at: nowIso
            }]).select('*').maybeSingle();
          }
        }

        return { status: 200, headers: corsHeaders, body: { success: true, item: res.data } };
      }

      case 'save_category': {
        const raw = body?.category && typeof body.category === 'object' ? body.category : body;
        const id = raw?.id ? String(raw.id).trim() : null;
        const rawName = String(raw?.name || '').replace(/\s+/g, ' ').trim().slice(0, 60);
        if (!rawName || rawName.toLowerCase() === 'all') {
          return { status: 400, headers: corsHeaders, body: { error: 'Category name is required and cannot be "All"' } };
        }
        const cleanName = normalizeInventoryCategory(rawName);
        const nowIso = new Date().toISOString();

        const catMeta = await fetchInventoryCategoriesSafe(sb);
        if (catMeta.migrationV44Required) {
          return {
            status: 503,
            headers: corsHeaders,
            body: {
              error: 'Run supabase_migration_44_inventory_categories_and_images.sql in Supabase SQL Editor to create and manage custom inventory categories.',
              migrationRequired: true
            }
          };
        }

        let existingCat = null;
        if (id) {
          existingCat = catMeta.rows.find(c => String(c.id) === id) || null;
          if (!existingCat) {
            return { status: 404, headers: corsHeaders, body: { error: 'Category not found' } };
          }
        }

        const oldName = String(raw?.oldName || existingCat?.name || '').trim();
        const conflict = catMeta.rows.find(c => (
          String(c.name || '').trim().toLowerCase() === cleanName.toLowerCase() &&
          (!existingCat || String(c.id) !== String(existingCat.id))
        ));
        if (conflict) {
          return { status: 409, headers: corsHeaders, body: { error: `Category "${conflict.name}" already exists` } };
        }

        if (existingCat && existingCat.name === 'Other' && cleanName !== 'Other') {
          return { status: 400, headers: corsHeaders, body: { error: 'The default "Other" category cannot be renamed' } };
        }

        const fallbackSort = catMeta.rows
          .filter(c => String(c?.name || '').toLowerCase() !== 'other')
          .reduce((m, c) => Math.max(m, Number(c?.sort_order) || 0), 60) + 10;
        const sort_order = raw?.sort_order !== undefined && raw?.sort_order !== null && raw?.sort_order !== ''
          ? Math.max(0, Math.round(Number(raw.sort_order) || 0))
          : (existingCat ? existingCat.sort_order : fallbackSort);

        const catRecord = {
          name: cleanName,
          sort_order,
          is_active: raw?.is_active !== false,
          updated_at: nowIso
        };

        const saveCatRes = existingCat
          ? await sb.from('inventory_categories').update(catRecord).eq('id', existingCat.id).select('*').single()
          : await sb.from('inventory_categories').insert([{ ...catRecord, is_default: DEFAULT_INVENTORY_CATEGORY_ROWS.some(d => d.name === cleanName) }]).select('*').single();

        if (saveCatRes.error) {
          if (saveCatRes.error.code === '23505') {
            return { status: 409, headers: corsHeaders, body: { error: `Category "${cleanName}" already exists` } };
          }
          if (isMissingInventoryTableError(saveCatRes.error)) {
            return {
              status: 503,
              headers: corsHeaders,
              body: { error: 'Run supabase_migration_44_inventory_categories_and_images.sql in Supabase SQL Editor first.', migrationRequired: true }
            };
          }
          throw saveCatRes.error;
        }

        let updatedItems = null;
        if (existingCat && oldName && oldName !== cleanName) {
          const updItemsRes = await sb
            .from('inventory_items')
            .update({ category: cleanName, updated_at: nowIso })
            .eq('category', oldName)
            .select('*');
          if (updItemsRes.error && updItemsRes.error.code === '23514') {
            return {
              status: 503,
              headers: corsHeaders,
              body: {
                error: 'Run supabase_migration_44_inventory_categories_and_images.sql to rename item categories in database.',
                migrationRequired: true
              }
            };
          }
          if (Array.isArray(updItemsRes.data)) {
            updatedItems = updItemsRes.data;
          }
        }

        const refreshed = await fetchInventoryCategoriesSafe(sb);
        const categories = mergeInventoryCategoryList(refreshed.rows, []);

        return {
          status: 200,
          headers: corsHeaders,
          body: {
            success: true,
            category: saveCatRes.data,
            categories,
            ...(updatedItems ? { updatedItems } : {})
          }
        };
      }

      case 'delete_category': {
        const id = String(body?.id || '').trim();
        const reqName = String(body?.name || '').trim();
        if (!id && !reqName) {
          return { status: 400, headers: corsHeaders, body: { error: 'Category id or name is required' } };
        }

        const catMeta = await fetchInventoryCategoriesSafe(sb);
        if (catMeta.migrationV44Required) {
          return {
            status: 503,
            headers: corsHeaders,
            body: {
              error: 'Run supabase_migration_44_inventory_categories_and_images.sql in Supabase SQL Editor to manage categories.',
              migrationRequired: true
            }
          };
        }

        const target = id
          ? catMeta.rows.find(c => String(c.id) === id)
          : catMeta.rows.find(c => String(c.name || '').toLowerCase() === reqName.toLowerCase());
        if (!target) {
          return { status: 404, headers: corsHeaders, body: { error: 'Category not found' } };
        }
        if (target.is_default || String(target.name || '').toLowerCase() === 'other') {
          return { status: 400, headers: corsHeaders, body: { error: `Built-in category "${target.name}" cannot be deleted` } };
        }

        const nowIso = new Date().toISOString();
        const { data: reassigned } = await sb
          .from('inventory_items')
          .update({ category: 'Other', updated_at: nowIso })
          .eq('category', target.name)
          .select('*');

        const { error: delErr } = await sb.from('inventory_categories').delete().eq('id', target.id);
        if (delErr) throw delErr;

        const refreshed = await fetchInventoryCategoriesSafe(sb);
        return {
          status: 200,
          headers: corsHeaders,
          body: {
            success: true,
            id: target.id,
            deletedName: target.name,
            reassignedItems: Array.isArray(reassigned) ? reassigned : [],
            categories: mergeInventoryCategoryList(refreshed.rows, [])
          }
        };
      }

      case 'delete_item': {
        const id = String(body?.id || '').trim();
        if (!id) return { status: 400, headers: corsHeaders, body: { error: 'Inventory item ID is required' } };
        const { error } = await sb.from('inventory_items').delete().eq('id', id);
        if (error) {
          if (isMissingInventoryTableError(error)) return normalizeMissingInventoryResponse(corsHeaders);
          throw error;
        }
        return { status: 200, headers: corsHeaders, body: { success: true, id } };
      }

      case 'seed_starter_staples': {
        const { data: existingRows, error: exErr } = await sb.from('inventory_items').select('id, name');
        if (exErr) {
          if (isMissingInventoryTableError(exErr)) return normalizeMissingInventoryResponse(corsHeaders);
          throw exErr;
        }
        const existingNames = new Set((existingRows || []).map(r => String(r?.name || '').trim().toLowerCase()));
        const nowIso = new Date().toISOString();
        const toInsert = STARTER_INVENTORY_STAPLES
          .filter(s => !existingNames.has(s.name.toLowerCase()))
          .map(s => ({
            ...s,
            stock_status: computeInventoryStockStatus(s),
            chef_alert_active: false,
            is_active: true,
            updated_at: nowIso
          }));

        let inserted = [];
        if (toInsert.length > 0) {
          let seedRes = await sb.from('inventory_items').insert(toInsert).select('*');
          if (seedRes.error && isMissingRpcOrColumnError(seedRes.error)) {
            seedRes = await sb.from('inventory_items').insert(toInsert.map(omitMigration43ItemColumns)).select('*');
          }
          if (seedRes.error) throw seedRes.error;
          inserted = Array.isArray(seedRes.data) ? seedRes.data : [];
        }

        const { data: allItems, error: allErr } = await sb
          .from('inventory_items')
          .select('*')
          .order('category', { ascending: true })
          .order('name', { ascending: true });
        if (allErr) throw allErr;

        return {
          status: 200,
          headers: corsHeaders,
          body: {
            success: true,
            addedCount: inserted.length,
            items: Array.isArray(allItems) ? allItems : []
          }
        };
      }

      case 'record_purchase': {
        const itemId = String(body?.itemId ?? body?.item_id ?? '').trim();
        if (!itemId) return { status: 400, headers: corsHeaders, body: { error: 'itemId is required' } };

        const weightAdd = round2(Math.max(0, Number(body?.weightAdd ?? body?.weight_add ?? 0) || 0));
        const qtyAdd = round2(Math.max(0, Number(body?.qtyAdd ?? body?.qty_add ?? 0) || 0));
        const totalCost = round2(Math.max(0, Number(body?.totalCost ?? body?.total_cost ?? 0) || 0));
        const rawMode = String(body?.paymentMode ?? body?.payment_mode ?? 'cash_drawer').trim().toLowerCase();
        if (!INVENTORY_PAYMENT_MODES.includes(rawMode)) {
          return { status: 400, headers: corsHeaders, body: { error: 'Invalid paymentMode (cash_drawer | upi | bank | credit_udhar)' } };
        }
        const paymentMode = normalizePaymentMode(rawMode);
        const supplierName = String(body?.supplierName ?? body?.supplier_name ?? '').trim().slice(0, 100) || null;
        const supplierPhone = normalizeSupplierPhone(body?.supplierPhone ?? body?.supplier_phone) || null;
        const note = String(body?.note ?? body?.reason ?? '').trim().slice(0, 180) || null;

        const { data: itemRow, error: itemErr } = await sb
          .from('inventory_items')
          .select('*')
          .eq('id', itemId)
          .maybeSingle();
        if (itemErr) {
          if (isMissingInventoryTableError(itemErr)) return normalizeMissingInventoryResponse(corsHeaders);
          throw itemErr;
        }
        if (!itemRow) return { status: 404, headers: corsHeaders, body: { error: 'Inventory item not found' } };

        let updatedItem = null;
        let txRow = null;

        if (typeof sb.rpc === 'function') {
          const { data: rpcItem, error: rpcErr } = await sb.rpc('record_inventory_purchase', {
            p_item_id: itemId,
            p_weight_add: weightAdd,
            p_qty_add: qtyAdd,
            p_total_cost: totalCost,
            p_payment_mode: paymentMode,
            p_supplier_name: supplierName,
            p_note: note,
            p_supplier_phone: supplierPhone
          });
          if (!rpcErr && rpcItem) {
            updatedItem = rpcItem;
            let latestTxQuery = sb
              .from('inventory_transactions')
              .select('*')
              .eq('item_id', itemId)
              .eq('tx_type', 'purchase')
              .order('created_at', { ascending: false });
            if (typeof latestTxQuery.limit === 'function') latestTxQuery = latestTxQuery.limit(1);
            const { data: latestTx } = await latestTxQuery;
            txRow = Array.isArray(latestTx) ? (latestTx[0] || null) : null;
          } else if (rpcErr && !isMissingRpcOrColumnError(rpcErr)) {
            if (isMissingInventoryTableError(rpcErr)) return normalizeMissingInventoryResponse(corsHeaders);
            return { status: 400, headers: corsHeaders, body: { error: rpcErr.message || 'Could not record purchase' } };
          }
        }

        if (!updatedItem) {
          const out = await runRecordPurchaseFallback(sb, itemRow, {
            weightAdd,
            qtyAdd,
            totalCost,
            paymentMode,
            supplierName,
            supplierPhone,
            note
          });
          updatedItem = out.item;
          txRow = out.transaction;
        }

        return {
          status: 200,
          headers: corsHeaders,
          body: { success: true, item: updatedItem, transaction: txRow }
        };
      }

      case 'record_deduction': {
        const itemId = String(body?.itemId ?? body?.item_id ?? '').trim();
        const txType = String(body?.txType ?? body?.tx_type ?? 'wastage').trim().toLowerCase();
        if (!itemId) return { status: 400, headers: corsHeaders, body: { error: 'itemId is required' } };
        if (!['wastage', 'usage'].includes(txType)) {
          return { status: 400, headers: corsHeaders, body: { error: 'txType must be wastage or usage' } };
        }

        const weightSub = round2(Math.max(0, Number(body?.weightSub ?? body?.weight_sub ?? 0) || 0));
        const qtySub = round2(Math.max(0, Number(body?.qtySub ?? body?.qty_sub ?? 0) || 0));
        const reason = String(body?.reason ?? body?.note ?? '').trim().slice(0, 180) || null;

        const { data: itemRow, error: itemErr } = await sb
          .from('inventory_items')
          .select('*')
          .eq('id', itemId)
          .maybeSingle();
        if (itemErr) {
          if (isMissingInventoryTableError(itemErr)) return normalizeMissingInventoryResponse(corsHeaders);
          throw itemErr;
        }
        if (!itemRow) return { status: 404, headers: corsHeaders, body: { error: 'Inventory item not found' } };

        let updatedItem = null;
        let txRow = null;

        if (typeof sb.rpc === 'function') {
          const { data: rpcItem, error: rpcErr } = await sb.rpc('record_inventory_deduction_or_waste', {
            p_item_id: itemId,
            p_tx_type: txType,
            p_weight_sub: weightSub,
            p_qty_sub: qtySub,
            p_reason: reason
          });
          if (!rpcErr && rpcItem) {
            updatedItem = rpcItem;
            let latestTxQuery = sb
              .from('inventory_transactions')
              .select('*')
              .eq('item_id', itemId)
              .eq('tx_type', txType)
              .order('created_at', { ascending: false });
            if (typeof latestTxQuery.limit === 'function') latestTxQuery = latestTxQuery.limit(1);
            const { data: latestTx } = await latestTxQuery;
            txRow = Array.isArray(latestTx) ? (latestTx[0] || null) : null;
          } else if (rpcErr && !isMissingRpcOrColumnError(rpcErr)) {
            if (isMissingInventoryTableError(rpcErr)) return normalizeMissingInventoryResponse(corsHeaders);
            return { status: 400, headers: corsHeaders, body: { error: rpcErr.message || 'Could not record deduction' } };
          }
        }

        if (!updatedItem) {
          const out = await runRecordDeductionFallback(sb, itemRow, {
            txType,
            weightSub,
            qtySub,
            reason
          });
          updatedItem = out.item;
          txRow = out.transaction;
        }

        return {
          status: 200,
          headers: corsHeaders,
          body: { success: true, item: updatedItem, transaction: txRow }
        };
      }

      case 'adjust_quantity': {
        const itemId = String(body?.itemId ?? body?.item_id ?? '').trim();
        if (!itemId) return { status: 400, headers: corsHeaders, body: { error: 'itemId is required' } };
        const weightDelta = round2(Number(body?.weightDelta ?? body?.weight_delta ?? 0) || 0);
        const qtyDelta = round2(Number(body?.qtyDelta ?? body?.qty_delta ?? 0) || 0);
        const reason = String(body?.reason ?? body?.note ?? '').trim().slice(0, 180) || null;

        const { data: itemRow, error: itemErr } = await sb
          .from('inventory_items')
          .select('*')
          .eq('id', itemId)
          .maybeSingle();
        if (itemErr) {
          if (isMissingInventoryTableError(itemErr)) return normalizeMissingInventoryResponse(corsHeaders);
          throw itemErr;
        }
        if (!itemRow) return { status: 404, headers: corsHeaders, body: { error: 'Inventory item not found' } };

        let updatedItem = null;
        let txRow = null;

        if (typeof sb.rpc === 'function') {
          const { data: rpcItem, error: rpcErr } = await sb.rpc('admin_adjust_inventory_quantity', {
            p_item_id: itemId,
            p_weight_delta: weightDelta,
            p_qty_delta: qtyDelta,
            p_reason: reason
          });
          if (!rpcErr && rpcItem) {
            updatedItem = rpcItem;
            let latestTxQuery = sb
              .from('inventory_transactions')
              .select('*')
              .eq('item_id', itemId)
              .eq('tx_type', 'adjustment')
              .order('created_at', { ascending: false });
            if (typeof latestTxQuery.limit === 'function') latestTxQuery = latestTxQuery.limit(1);
            const { data: latestTx } = await latestTxQuery;
            txRow = Array.isArray(latestTx) ? (latestTx[0] || null) : null;
          } else if (rpcErr && !isMissingRpcOrColumnError(rpcErr)) {
            if (isMissingInventoryTableError(rpcErr)) return normalizeMissingInventoryResponse(corsHeaders);
            return { status: 400, headers: corsHeaders, body: { error: rpcErr.message || 'Could not adjust stock quantity' } };
          }
        }

        if (!updatedItem) {
          const out = await runAdjustQuantityFallback(sb, itemRow, {
            weightDelta,
            qtyDelta,
            note: reason,
            actorRole: 'admin'
          });
          updatedItem = out.item;
          txRow = out.transaction;
        }

        return {
          status: 200,
          headers: corsHeaders,
          body: { success: true, item: updatedItem, transaction: txRow }
        };
      }

      case 'admin_set_stock_status': {
        const itemId = String(body?.itemId ?? body?.item_id ?? '').trim();
        const rawStatus = String(body?.status ?? body?.stock_status ?? '').trim().toLowerCase();
        if (!itemId) return { status: 400, headers: corsHeaders, body: { error: 'itemId is required' } };
        if (!INVENTORY_STOCK_STATUSES.includes(rawStatus)) {
          return { status: 400, headers: corsHeaders, body: { error: 'Valid status (in_stock | low | out_of_stock) is required' } };
        }
        const status = normalizeStockStatus(rawStatus);
        const nowIso = new Date().toISOString();

        const { data: exItem, error: exErr } = await sb
          .from('inventory_items')
          .select('*')
          .eq('id', itemId)
          .maybeSingle();
        if (exErr) {
          if (isMissingInventoryTableError(exErr)) return normalizeMissingInventoryResponse(corsHeaders);
          throw exErr;
        }
        if (!exItem) return { status: 404, headers: corsHeaders, body: { error: 'Inventory item not found' } };

        const patch = {
          stock_status: status,
          chef_alert_active: false,
          chef_alert_note: null,
          chef_alert_at: null,
          updated_at: nowIso
        };

        const { data: updatedItem, error: uErr } = await sb
          .from('inventory_items')
          .update(patch)
          .eq('id', itemId)
          .select('*')
          .single();
        if (uErr) throw uErr;

        const labelText = status === 'in_stock' ? 'In Stock' : (status === 'low' ? 'Low Stock' : 'Out of Stock');
        let txRow = null;
        try {
          const { data: insertedTx } = await sb
            .from('inventory_transactions')
            .insert([{
              item_id: itemId,
              tx_type: 'adjustment',
              weight_delta: 0,
              qty_delta: 0,
              total_cost: 0,
              reason: `Admin marked ${labelText}`,
              actor_role: 'admin'
            }])
            .select('*')
            .single();
          txRow = insertedTx || null;
        } catch {}

        return {
          status: 200,
          headers: corsHeaders,
          body: { success: true, item: updatedItem, transaction: txRow }
        };
      }

      case 'kitchen_inventory_bootstrap': {
        // Strictly select ONLY non-financial columns (ZERO avg_unit_cost / supplier / cost data)
        const catMeta = await fetchInventoryCategoriesSafe(sb);
        let res = await sb
          .from('inventory_items')
          .select(KITCHEN_ITEM_SELECT_V44)
          .eq('is_active', true)
          .order('category', { ascending: true })
          .order('name', { ascending: true });

        if (res.error && isMissingRpcOrColumnError(res.error)) {
          res = await sb
            .from('inventory_items')
            .select(KITCHEN_ITEM_SELECT_V43)
            .eq('is_active', true)
            .order('category', { ascending: true })
            .order('name', { ascending: true });
        }

        if (res.error && isMissingRpcOrColumnError(res.error)) {
          res = await sb
            .from('inventory_items')
            .select(KITCHEN_ITEM_SELECT_BASE)
            .eq('is_active', true)
            .order('category', { ascending: true })
            .order('name', { ascending: true });
        }

        if (res.error) {
          if (isMissingInventoryTableError(res.error)) {
            return {
              status: 200,
              headers: corsHeaders,
              body: { success: true, migrationRequired: true, items: [], categories: mergeInventoryCategoryList([], []) }
            };
          }
          throw res.error;
        }

        const safeItems = (Array.isArray(res.data) ? res.data : []).map(sanitizeKitchenInventoryItem).filter(Boolean);
        const categories = mergeInventoryCategoryList(catMeta.rows, safeItems);
        return {
          status: 200,
          headers: corsHeaders,
          body: { success: true, migrationRequired: false, items: safeItems, categories }
        };
      }

      case 'chef_adjust_quantity': {
        const itemId = String(body?.itemId ?? body?.item_id ?? '').trim();
        if (!itemId) return { status: 400, headers: corsHeaders, body: { error: 'itemId is required' } };
        const weightDelta = round2(Number(body?.weightDelta ?? body?.weight_delta ?? 0) || 0);
        const qtyDelta = round2(Number(body?.qtyDelta ?? body?.qty_delta ?? 0) || 0);
        const note = body?.note ? String(body.note).trim().slice(0, 140) : null;

        let safeItem = null;
        if (typeof sb.rpc === 'function') {
          const { data: rpcItem, error: rpcErr } = await sb.rpc('chef_adjust_inventory_quantity', {
            p_item_id: itemId,
            p_weight_delta: weightDelta,
            p_qty_delta: qtyDelta,
            p_note: note
          });
          if (!rpcErr && rpcItem) {
            safeItem = sanitizeKitchenInventoryItem(rpcItem);
          } else if (rpcErr && !isMissingRpcOrColumnError(rpcErr)) {
            if (isMissingInventoryTableError(rpcErr)) return normalizeMissingInventoryResponse(corsHeaders);
            return { status: 400, headers: corsHeaders, body: { error: rpcErr.message || 'Could not adjust inventory quantity' } };
          }
        }

        if (!safeItem) {
          let exRes = await sb
            .from('inventory_items')
            .select(`${KITCHEN_ITEM_SELECT_V44}, min_par_weight, min_par_qty, chef_alert_at`)
            .eq('id', itemId)
            .maybeSingle();
          if (exRes.error && isMissingRpcOrColumnError(exRes.error)) {
            exRes = await sb
              .from('inventory_items')
              .select(`${KITCHEN_ITEM_SELECT_V43}, min_par_weight, min_par_qty, chef_alert_at`)
              .eq('id', itemId)
              .maybeSingle();
          }
          if (exRes.error && isMissingRpcOrColumnError(exRes.error)) {
            exRes = await sb
              .from('inventory_items')
              .select(`${KITCHEN_ITEM_SELECT_BASE}, min_par_weight, min_par_qty, chef_alert_at`)
              .eq('id', itemId)
              .maybeSingle();
          }
          if (exRes.error) {
            if (isMissingInventoryTableError(exRes.error)) return normalizeMissingInventoryResponse(corsHeaders);
            throw exRes.error;
          }
          if (!exRes.data) return { status: 404, headers: corsHeaders, body: { error: 'Inventory item not found' } };
          const out = await runAdjustQuantityFallback(sb, exRes.data, {
            weightDelta,
            qtyDelta,
            note,
            actorRole: 'kitchen'
          });
          safeItem = sanitizeKitchenInventoryItem(out.item);
        }

        return {
          status: 200,
          headers: corsHeaders,
          body: { success: true, item: safeItem }
        };
      }

      case 'chef_update_inventory_status': {
        const itemId = String(body?.itemId ?? body?.item_id ?? '').trim();
        const rawStatus = String(body?.status ?? body?.stock_status ?? '').trim().toLowerCase();
        const note = body?.note ? String(body.note).trim().slice(0, 140) : null;

        if (!itemId) return { status: 400, headers: corsHeaders, body: { error: 'itemId is required' } };
        if (!INVENTORY_STOCK_STATUSES.includes(rawStatus)) {
          return { status: 400, headers: corsHeaders, body: { error: 'Valid status (in_stock | low | out_of_stock) is required' } };
        }
        const status = normalizeStockStatus(rawStatus);

        let safeItem = null;
        if (typeof sb.rpc === 'function') {
          const { data: rpcItem, error: rpcErr } = await sb.rpc('chef_update_inventory_status', {
            p_item_id: itemId,
            p_status: status,
            p_note: note
          });
          if (!rpcErr && rpcItem) {
            safeItem = sanitizeKitchenInventoryItem(rpcItem);
          } else if (rpcErr && !isMissingRpcOrColumnError(rpcErr)) {
            if (isMissingInventoryTableError(rpcErr)) return normalizeMissingInventoryResponse(corsHeaders);
            return { status: 400, headers: corsHeaders, body: { error: rpcErr.message || 'Could not update inventory status' } };
          }
        }

        if (!safeItem) {
          let exRes = await sb
            .from('inventory_items')
            .select(KITCHEN_ITEM_SELECT_V44)
            .eq('id', itemId)
            .maybeSingle();
          if (exRes.error && isMissingRpcOrColumnError(exRes.error)) {
            exRes = await sb
              .from('inventory_items')
              .select(KITCHEN_ITEM_SELECT_V43)
              .eq('id', itemId)
              .maybeSingle();
          }
          if (exRes.error && isMissingRpcOrColumnError(exRes.error)) {
            exRes = await sb
              .from('inventory_items')
              .select(KITCHEN_ITEM_SELECT_BASE)
              .eq('id', itemId)
              .maybeSingle();
          }
          if (exRes.error) {
            if (isMissingInventoryTableError(exRes.error)) return normalizeMissingInventoryResponse(corsHeaders);
            throw exRes.error;
          }
          if (!exRes.data) return { status: 404, headers: corsHeaders, body: { error: 'Inventory item not found' } };
          safeItem = await runChefUpdateStatusFallback(sb, exRes.data, { status, note });
        }

        return {
          status: 200,
          headers: corsHeaders,
          body: { success: true, item: safeItem }
        };
      }

      default:
        return { status: 400, headers: corsHeaders, body: { error: `Unknown Inventory action: ${action}` } };
    }
  } catch (err) {
    if (isMissingInventoryTableError(err)) {
      return normalizeMissingInventoryResponse(corsHeaders);
    }
    if (err?.statusCode) {
      return { status: err.statusCode, headers: corsHeaders, body: { error: err.message } };
    }
    return { status: 500, headers: corsHeaders, body: { error: err?.message || 'Inventory API failure' } };
  }
}
