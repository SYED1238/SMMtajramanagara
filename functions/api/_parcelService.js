/**
 * Shared Server Handler for Parcel Management API (/api/parcel)
 * Used identically by functions/api/parcel.js and api/parcel.js.
 */
import { createClient } from '@supabase/supabase-js';
import { verifyAdminToken, isOriginAllowed } from './_auth.js';
import {
  getIstDayBoundsIso,
  inferKotStationFromDish,
  normalizeKotStation,
  resolveEffectiveMenuItemAvailability,
  applyEffectiveMenuStockToRow
} from './_dineIn.js';
import {
  DEFAULT_PARCEL_CHARGE_SETTINGS,
  PARCEL_ORDER_STATUSES,
  PARCEL_ORDER_ITEM_STATUSES,
  sanitizeParcelChargeSettings,
  calculateParcelBill,
  normalizeParcelOrderStatus,
  normalizeParcelOrderItemStatus,
  formatParcelCode,
  formatParcelInvoiceNumber,
  planParcelMenuCopy,
  round2
} from './_parcel.js';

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

export function isMissingParcelTableError(err) {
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
    code === '42703' ||
    msg.includes('Could not find the function') ||
    msg.includes('does not exist');
}

function normalizeMissingParcelResponse(corsHeaders) {
  return {
    status: 503,
    headers: corsHeaders,
    body: {
      error: 'Parcel database tables are not installed yet. Run supabase_migration_39_parcel_workspace.sql in Supabase SQL Editor.',
      migrationRequired: true
    }
  };
}

function sanitizeCategoryPayload(raw = {}) {
  const name = String(raw?.name || '').trim().slice(0, 80);
  if (!name) throw new Error('Category name is required');
  const rawSlug = String(raw?.slug || '').trim().toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/^-|-$/g, '');
  const slug = rawSlug || name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || `cat-${Date.now()}`;
  const emoji = String(raw?.emoji || raw?.icon || '🛍️').trim().slice(0, 240) || '🛍️';
  const icon = String(raw?.icon || raw?.emoji || '🛍️').trim().slice(0, 240) || '🛍️';
  const subtitle = String(raw?.subtitle || '').trim().slice(0, 140);
  const image = String(raw?.image || raw?.image_url || '').trim();
  const tint = String(raw?.tint || '#F4EAE6').trim().slice(0, 32) || '#F4EAE6';
  const sortOrder = Number.isFinite(Number(raw?.sort_order ?? raw?.sortOrder))
    ? Math.max(0, Math.round(Number(raw.sort_order ?? raw.sortOrder)))
    : 0;
  const isActive = (raw?.is_active ?? raw?.isActive) !== false;
  return { name, slug, emoji, icon, subtitle, image, tint, sort_order: sortOrder, is_active: isActive };
}

function sanitizeParcelItemPayload(raw = {}) {
  const name = String(raw?.name || '').trim().slice(0, 120);
  if (!name) throw new Error('Dish name is required');

  const rawPrice = Number(raw?.price);
  if (!Number.isFinite(rawPrice) || rawPrice < 0) {
    throw new Error('Dish price must be a valid non-negative number');
  }
  const price = round2(rawPrice);

  let originalPrice = null;
  const rawOrig = raw?.original_price ?? raw?.originalPrice;
  if (rawOrig !== null && rawOrig !== undefined && String(rawOrig).trim() !== '') {
    const parsedOrig = Number(rawOrig);
    if (Number.isFinite(parsedOrig) && parsedOrig >= 0) {
      originalPrice = round2(parsedOrig);
    }
  }

  const rawDiet = String(raw?.diet || '').trim();
  const isVeg = raw?.is_veg !== undefined
    ? Boolean(raw.is_veg)
    : (rawDiet ? rawDiet.toLowerCase() === 'veg' : true);
  const diet = rawDiet
    ? (rawDiet.toLowerCase() === 'non-veg' ? 'Non-Veg' : (isVeg ? 'Veg' : rawDiet))
    : (isVeg ? 'Veg' : 'Non-Veg');

  const rawCategoryId = raw?.category_id ?? raw?.categoryId ?? null;
  const categoryId = rawCategoryId && String(rawCategoryId).trim() ? String(rawCategoryId).trim() : null;

  const variants = Array.isArray(raw?.variants)
    ? raw.variants
    : (Array.isArray(raw?.portions) ? raw.portions : []);
  const addons = Array.isArray(raw?.addons)
    ? raw.addons
    : (Array.isArray(raw?.spice_levels) ? raw.spice_levels : []);
  const tags = Array.isArray(raw?.tags)
    ? raw.tags.map(t => String(t || '').trim()).filter(Boolean).slice(0, 20)
    : [];

  return {
    category_id: categoryId,
    name,
    description: String(raw?.description || '').trim(),
    short_desc: String(raw?.short_desc ?? raw?.shortDesc ?? '').trim().slice(0, 240),
    price,
    original_price: originalPrice,
    image_url: String(raw?.image_url ?? raw?.imageUrl ?? raw?.image ?? '').trim(),
    r2_key: String(raw?.r2_key ?? raw?.r2Key ?? '').trim(),
    is_veg: isVeg,
    diet: diet.slice(0, 32),
    badge: String(raw?.badge || '').trim().slice(0, 48),
    time: String(raw?.time || '15 Min').trim().slice(0, 32) || '15 Min',
    calories: String(raw?.calories || '').trim().slice(0, 32),
    tint: String(raw?.tint || '#F5EAE7').trim().slice(0, 32) || '#F5EAE7',
    variants,
    portion_variants: (raw?.portion_variants && typeof raw.portion_variants === 'object') ? raw.portion_variants : null,
    addons,
    detail_options: (raw?.detail_options && typeof raw.detail_options === 'object') ? raw.detail_options : null,
    combo_items: Array.isArray(raw?.combo_items) ? raw.combo_items : null,
    is_combo: Boolean(raw?.is_combo ?? raw?.isCombo),
    tags,
    sort_order: Number.isFinite(Number(raw?.sort_order ?? raw?.sortOrder))
      ? Math.max(0, Math.round(Number(raw.sort_order ?? raw.sortOrder)))
      : 0,
    kot_station: normalizeKotStation(raw?.kot_station ?? raw?.kotStation ?? inferKotStationFromDish(name)),
    is_available: (raw?.is_available ?? raw?.isAvailable) !== false
  };
}

async function fetchParcelChargeSettings(sb) {
  const { data, error } = await sb
    .from('parcel_charge_settings')
    .select('*')
    .eq('id', 1)
    .maybeSingle();
  if (error) {
    if (isMissingParcelTableError(error)) {
      return { migrationRequired: true, settings: { ...DEFAULT_PARCEL_CHARGE_SETTINGS } };
    }
    throw error;
  }
  return {
    migrationRequired: false,
    settings: sanitizeParcelChargeSettings(data || DEFAULT_PARCEL_CHARGE_SETTINGS)
  };
}

async function generateNextParcelInvoiceNumber(sb, prefix) {
  const cleanPrefix = String(prefix || 'SMM-PRC-').trim() || 'SMM-PRC-';
  const { count, error } = await sb
    .from('parcel_orders')
    .select('id', { count: 'exact', head: true })
    .not('invoice_number', 'is', null);
  if (error && !isMissingParcelTableError(error)) {
    return `${cleanPrefix}${String(Date.now()).slice(-6)}`;
  }
  const nextSeq = (Number(count) || 0) + 1;
  return formatParcelInvoiceNumber(cleanPrefix, nextSeq);
}

async function fetchParcelOrderItemsMap(sb, orderIds = []) {
  if (!Array.isArray(orderIds) || orderIds.length === 0) return {};
  const uniqueIds = Array.from(new Set(orderIds.map(id => String(id || '').trim()).filter(Boolean)));
  const map = {};
  for (let i = 0; i < uniqueIds.length; i += 150) {
    const chunk = uniqueIds.slice(i, i + 150);
    const { data, error } = await sb
      .from('parcel_order_items')
      .select('*')
      .in('parcel_order_id', chunk)
      .order('created_at', { ascending: true });
    if (error) {
      if (isMissingParcelTableError(error)) return map;
      throw error;
    }
    for (const row of data || []) {
      if (!row || !row.parcel_order_id) continue;
      const key = String(row.parcel_order_id);
      if (!map[key]) map[key] = [];
      map[key].push(row);
    }
  }
  return map;
}

function parseParcelAuditBounds(upperMethod, requestUrl, body) {
  let rawAllTime = body?.allTime ?? body?.all_time;
  let rawStart = body?.startIso ?? body?.start_iso;
  let rawEnd = body?.endIso ?? body?.end_iso;
  if (upperMethod === 'GET') {
    try {
      const parsed = new URL(requestUrl || 'http://localhost/api/parcel');
      if (parsed.searchParams.has('allTime')) rawAllTime = parsed.searchParams.get('allTime');
      if (parsed.searchParams.has('startIso')) rawStart = parsed.searchParams.get('startIso');
      if (parsed.searchParams.has('endIso')) rawEnd = parsed.searchParams.get('endIso');
    } catch {}
  }
  const allTime = rawAllTime === true || ['true', '1', 'yes'].includes(String(rawAllTime || '').trim().toLowerCase());
  if (allTime) {
    return { allTime: true, startIso: null, endIso: null, startMs: null, endMs: null };
  }
  const startMs = Date.parse(String(rawStart || '').trim());
  const endMs = Date.parse(String(rawEnd || '').trim());
  if (Number.isFinite(startMs) && Number.isFinite(endMs) && startMs <= endMs) {
    return {
      allTime: false,
      startIso: new Date(startMs).toISOString(),
      endIso: new Date(endMs).toISOString(),
      startMs,
      endMs
    };
  }
  const today = getIstDayBoundsIso('today');
  return {
    allTime: false,
    startIso: today.startIso,
    endIso: today.endIso,
    startMs: new Date(today.startIso).getTime(),
    endMs: new Date(today.endIso).getTime()
  };
}

async function fetchSettledParcelAudit(sb, bounds) {
  let q = sb
    .from('parcel_orders')
    .select('*')
    .eq('payment_status', 'paid')
    .order('settled_at', { ascending: false });
  if (!bounds.allTime && bounds.startIso && typeof q.gte === 'function') q = q.gte('settled_at', bounds.startIso);
  if (!bounds.allTime && bounds.endIso && typeof q.lte === 'function') q = q.lte('settled_at', bounds.endIso);
  if (typeof q.limit === 'function') q = q.limit(bounds.allTime ? 2000 : 1000);

  const { data, error } = await q;
  if (error) {
    if (isMissingParcelTableError(error)) {
      return { migrationRequired: true, orders: [], itemsByOrder: {} };
    }
    throw error;
  }

  const orders = (Array.isArray(data) ? data : []).filter(ord => {
    if (!ord) return false;
    if (String(ord.payment_status || '').toLowerCase() !== 'paid') return false;
    if (['rejected', 'cancelled'].includes(String(ord.status || '').toLowerCase())) return false;
    if (bounds.allTime) return true;
    const ts = ord.settled_at || ord.billed_at || ord.created_at;
    if (!ts) return false;
    const ms = new Date(ts).getTime();
    return Number.isFinite(ms) && ms >= bounds.startMs && ms <= bounds.endMs;
  });

  const orderIds = orders.map(o => o.id).filter(Boolean);
  const itemsByOrder = await fetchParcelOrderItemsMap(sb, orderIds);
  return { migrationRequired: false, orders, itemsByOrder };
}

async function fetchSettledParcelOrdersInBounds(sb, bounds) {
  if (!bounds?.startIso || !bounds?.endIso) return [];
  const { data, error } = await sb
    .from('parcel_orders')
    .select('*')
    .eq('payment_status', 'paid')
    .gte('settled_at', bounds.startIso)
    .lte('settled_at', bounds.endIso)
    .order('settled_at', { ascending: false });
  if (error) {
    if (isMissingParcelTableError(error)) return [];
    throw error;
  }
  return Array.isArray(data) ? data : [];
}

async function resolveAuthoritativeParcelItems(sb, rawItems = []) {
  const { data: menuRows, error: menuErr } = await sb
    .from('parcel_menu_items')
    .select('*');
  if (menuErr) throw menuErr;
  const itemById = new Map((menuRows || []).map(r => [String(r.id), r]));

  const normalizedItems = [];
  for (const rawIt of Array.isArray(rawItems) ? rawItems : []) {
    const qty = Math.max(1, Math.min(99, Math.round(Number(rawIt?.qty ?? rawIt?.quantity ?? 1) || 1)));
    const menuItemId = String(rawIt?.menuItemId ?? rawIt?.menu_item_id ?? '').trim();
    const notes = String(rawIt?.notes || '').trim().slice(0, 140) || null;
    const portionKey = String(rawIt?.portionKey ?? rawIt?.portion_key ?? rawIt?.variantKey ?? '').trim();
    const pItem = menuItemId ? itemById.get(menuItemId) : null;

    if (pItem && !resolveEffectiveMenuItemAvailability(pItem)) {
      throw Object.assign(new Error(`"${pItem.name}" is currently marked Out of Stock on the Parcel menu`), { statusCode: 400 });
    }

    let unitPrice = round2(Number(pItem ? pItem.price : (rawIt?.unitPrice ?? rawIt?.unit_price ?? rawIt?.price ?? 0)) || 0);
    let variantLabel = '';
    if (pItem && portionKey) {
      if (pItem.portion_variants?.enabled && Array.isArray(pItem.portion_variants.portions)) {
        const foundPortion = pItem.portion_variants.portions.find(p => String(p.key || '').trim() === portionKey);
        if (foundPortion && Number.isFinite(Number(foundPortion.price))) {
          unitPrice = round2(Number(foundPortion.price));
          variantLabel = String(foundPortion.label || portionKey).trim();
        }
      } else if (Array.isArray(pItem.variants)) {
        const foundVar = pItem.variants.find(v => String(v.key || v.label || '').trim() === portionKey);
        if (foundVar && Number.isFinite(Number(foundVar.price))) {
          unitPrice = round2(Number(foundVar.price));
          variantLabel = String(foundVar.label || portionKey).trim();
        }
      }
    }

    const baseName = pItem?.name || String(rawIt?.itemName ?? rawIt?.item_name ?? rawIt?.name ?? 'Dish').trim();
    const itemName = (variantLabel && !baseName.toLowerCase().includes(variantLabel.toLowerCase()))
      ? `${baseName} (${variantLabel})`
      : baseName;

    const station = normalizeKotStation(
      pItem?.kot_station || rawIt?.kot_station || rawIt?.station || inferKotStationFromDish(baseName)
    );

    normalizedItems.push({
      menu_item_id: pItem ? String(pItem.id) : (menuItemId || null),
      item_name: itemName.slice(0, 120),
      unit_price: unitPrice,
      qty,
      notes,
      kot_station: station
    });
  }

  return normalizedItems;
}

async function runGenerateParcelBillFallback(sb, order, settings, { discountAmount, discountReason }) {
  const { data: items, error: iErr } = await sb
    .from('parcel_order_items')
    .select('*')
    .eq('parcel_order_id', order.id);
  if (iErr) throw iErr;

  const activeItems = (items || []).filter(i => i.item_status !== 'rejected');
  if (activeItems.length === 0) {
    throw Object.assign(new Error('Parcel order has no active billable items'), { statusCode: 400 });
  }

  const bill = calculateParcelBill(activeItems, settings, {
    discountAmount,
    parcelFeeEnabled: order.parcel_fee_mode && order.parcel_fee_mode !== 'none',
    parcelFeeMode: order.parcel_fee_mode || settings.parcel_fee_mode,
    parcelFeeAmount: order.parcel_fee_rate !== undefined && order.parcel_fee_rate !== null
      ? Number(order.parcel_fee_rate)
      : settings.parcel_fee_amount,
    parcelFeeTaxable: order.parcel_fee_taxable !== undefined ? Boolean(order.parcel_fee_taxable) : settings.parcel_fee_taxable
  });

  const invoiceNumber = order.invoice_number || await generateNextParcelInvoiceNumber(sb, settings.invoice_prefix);
  const nowIso = new Date().toISOString();

  const { data: updatedOrder, error: uErr } = await sb
    .from('parcel_orders')
    .update({
      invoice_number: invoiceNumber,
      billed_at: order.billed_at || nowIso,
      discount_amount: bill.discountAmount,
      discount_reason: discountReason,
      subtotal: bill.subtotal,
      parcel_fee_total: bill.parcelFeeTotal,
      extra_charges_total: bill.extraChargesTotal,
      cgst: bill.cgst,
      sgst: bill.sgst,
      round_off: bill.roundOff,
      grand_total: bill.grandTotal
    })
    .eq('id', order.id)
    .select('*')
    .single();
  if (uErr) throw uErr;

  return { order: updatedOrder, items: activeItems, bill };
}

async function runSettleParcelBillFallback(sb, order, settings, { paymentMode, paymentSplit, markCollected, discountAmount, discountReason }) {
  let workingOrder = order;
  if (!workingOrder.invoice_number) {
    const gen = await runGenerateParcelBillFallback(sb, workingOrder, settings, {
      discountAmount: discountAmount !== undefined ? discountAmount : Number(workingOrder.discount_amount || 0),
      discountReason: discountReason !== undefined ? discountReason : workingOrder.discount_reason
    });
    workingOrder = gen.order;
  }

  if (paymentMode === 'split') {
    const totalPaid = round2((paymentSplit?.cash || 0) + (paymentSplit?.upi || 0));
    if (Math.abs(totalPaid - Number(workingOrder.grand_total || 0)) > 0.01) {
      throw Object.assign(
        new Error(`Split amounts (₹${totalPaid.toFixed(2)}) must equal Grand Total (₹${Number(workingOrder.grand_total || 0).toFixed(2)})`),
        { statusCode: 400 }
      );
    }
  }

  const nowIso = new Date().toISOString();
  const splitPayload = paymentMode === 'split'
    ? {
        cash: round2(paymentSplit.cash || 0),
        upi: round2(paymentSplit.upi || 0),
        cashAmount: round2(paymentSplit.cash || 0),
        upiAmount: round2(paymentSplit.upi || 0)
      }
    : null;

  const patch = {
    payment_status: 'paid',
    payment_mode: paymentMode,
    payment_split: splitPayload,
    settled_at: workingOrder.settled_at || nowIso
  };
  if (markCollected) {
    patch.status = 'collected';
    patch.collected_at = workingOrder.collected_at || nowIso;
  }

  const { data: updatedOrder, error: uErr } = await sb
    .from('parcel_orders')
    .update(patch)
    .eq('id', workingOrder.id)
    .select('*')
    .single();
  if (uErr) throw uErr;

  return { order: updatedOrder };
}

async function fetchBootstrapPayload(sb, { settledDateFilter = 'today', settledCustomDate = '' } = {}) {
  const todayBounds = getIstDayBoundsIso('today');
  const requestedBounds = getIstDayBoundsIso(settledDateFilter, settledCustomDate);

  const [catRes, itemRes, cfgRes, recentOrdRes, activeOrdRes, settledTodayRes, settledListRes] = await Promise.all([
    sb.from('parcel_categories').select('*').order('sort_order', { ascending: true }).order('created_at', { ascending: true }),
    sb.from('parcel_menu_items').select('*').order('sort_order', { ascending: true }).order('created_at', { ascending: true }),
    sb.from('parcel_charge_settings').select('*').eq('id', 1).maybeSingle(),
    sb.from('parcel_orders').select('*').gte('created_at', todayBounds.startIso).order('created_at', { ascending: false }),
    sb.from('parcel_orders').select('*').in('status', ['pending', 'preparing', 'ready', 'rejected']).order('created_at', { ascending: false }),
    fetchSettledParcelOrdersInBounds(sb, todayBounds),
    settledDateFilter === 'today'
      ? Promise.resolve(null)
      : fetchSettledParcelOrdersInBounds(sb, requestedBounds)
  ]);

  const anyErr = catRes.error || itemRes.error || cfgRes.error || recentOrdRes.error || activeOrdRes.error;
  if (anyErr) {
    if (isMissingParcelTableError(anyErr)) {
      return {
        success: true,
        migrationRequired: true,
        parcelCategories: [],
        parcelMenuItems: [],
        chargeSettings: { ...DEFAULT_PARCEL_CHARGE_SETTINGS },
        orders: [],
        itemsByOrder: {},
        settledTodayOrders: [],
        settledListOrders: []
      };
    }
    throw anyErr;
  }

  const ordersMap = new Map();
  for (const row of [...(activeOrdRes.data || []), ...(recentOrdRes.data || [])]) {
    if (row && row.id) ordersMap.set(String(row.id), row);
  }
  const orders = Array.from(ordersMap.values())
    .sort((a, b) => new Date(b.created_at || 0).getTime() - new Date(a.created_at || 0).getTime());

  const settledListOrders = settledListRes === null ? settledTodayRes : settledListRes;
  const allOrderIds = Array.from(new Set([
    ...orders.map(o => o.id),
    ...settledTodayRes.map(o => o.id),
    ...settledListOrders.map(o => o.id)
  ].filter(Boolean)));

  const itemsByOrder = await fetchParcelOrderItemsMap(sb, allOrderIds);

  return {
    success: true,
    migrationRequired: false,
    parcelCategories: Array.isArray(catRes.data) ? catRes.data : [],
    parcelMenuItems: (Array.isArray(itemRes.data) ? itemRes.data : []).map(r => applyEffectiveMenuStockToRow(r)),
    chargeSettings: sanitizeParcelChargeSettings(cfgRes.data || DEFAULT_PARCEL_CHARGE_SETTINGS),
    orders,
    itemsByOrder,
    settledTodayOrders: settledTodayRes,
    settledListOrders
  };
}

export async function handleParcelRequest({
  method = 'GET',
  req = null,
  headers = {},
  body = {},
  requestUrl = '',
  env = {},
  sb: injectedSb = null
} = {}) {
  const corsHeaders = buildCorsHeaders(headers, env);
  const upperMethod = String(method || 'GET').toUpperCase();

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
      const parsed = new URL(requestUrl || 'http://localhost/api/parcel');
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
      body: { error: auth?.error || 'Unauthorized: Admin/Owner authentication required for Parcel POS' }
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
        const parsed = new URL(requestUrl || 'http://localhost/api/parcel');
        const settledDateFilter = String(body?.dateFilter ?? parsed.searchParams.get('dateFilter') ?? 'today').trim();
        const settledCustomDate = String(body?.customDate ?? parsed.searchParams.get('customDate') ?? '').trim();
        const payload = await fetchBootstrapPayload(sb, { settledDateFilter, settledCustomDate });
        return { status: 200, headers: corsHeaders, body: payload };
      }

      case 'owner_report_audit': {
        const bounds = parseParcelAuditBounds(upperMethod, requestUrl, body);
        const audit = await fetchSettledParcelAudit(sb, bounds);
        return {
          status: 200,
          headers: corsHeaders,
          body: {
            success: true,
            readOnly: true,
            channel: 'parcel',
            migrationRequired: audit.migrationRequired,
            allTime: bounds.allTime,
            startIso: bounds.startIso,
            endIso: bounds.endIso,
            orders: audit.orders,
            itemsByOrder: audit.itemsByOrder
          }
        };
      }

      case 'save_parcel_fee_quick': {
        const cfgRes = await fetchParcelChargeSettings(sb);
        if (cfgRes.migrationRequired) return normalizeMissingParcelResponse(corsHeaders);
        const merged = sanitizeParcelChargeSettings({
          ...cfgRes.settings,
          parcel_fee_enabled: body?.parcel_fee_enabled ?? body?.parcelFeeEnabled ?? cfgRes.settings.parcel_fee_enabled,
          parcel_fee_mode: body?.parcel_fee_mode ?? body?.parcelFeeMode ?? cfgRes.settings.parcel_fee_mode,
          parcel_fee_amount: body?.parcel_fee_amount ?? body?.parcelFeeAmount ?? cfgRes.settings.parcel_fee_amount,
          parcel_fee_taxable: body?.parcel_fee_taxable ?? body?.parcelFeeTaxable ?? cfgRes.settings.parcel_fee_taxable
        });
        const { data, error } = await sb
          .from('parcel_charge_settings')
          .upsert({ ...merged, updated_at: new Date().toISOString() })
          .select('*')
          .single();
        if (error) {
          if (isMissingParcelTableError(error)) return normalizeMissingParcelResponse(corsHeaders);
          throw error;
        }
        return {
          status: 200,
          headers: corsHeaders,
          body: { success: true, settings: sanitizeParcelChargeSettings(data || merged) }
        };
      }

      case 'save_charge_settings': {
        const sanitized = sanitizeParcelChargeSettings(body?.settings || body);
        const { data, error } = await sb
          .from('parcel_charge_settings')
          .upsert({ ...sanitized, updated_at: new Date().toISOString() })
          .select('*')
          .single();
        if (error) {
          if (isMissingParcelTableError(error)) return normalizeMissingParcelResponse(corsHeaders);
          throw error;
        }
        return {
          status: 200,
          headers: corsHeaders,
          body: { success: true, settings: sanitizeParcelChargeSettings(data || sanitized) }
        };
      }

      case 'copy_menu': {
        const sourceChannel = String(body?.sourceChannel || body?.source || 'delivery').trim().toLowerCase() === 'dine-in'
          ? 'dine-in'
          : 'delivery';
        const mode = String(body?.mode || 'merge').trim().toLowerCase() === 'replace' ? 'replace' : 'merge';

        const [srcCatRes, srcDishRes, exCatRes, exItemRes] = await Promise.all([
          sourceChannel === 'dine-in'
            ? sb.from('dine_in_categories').select('*').order('sort_order', { ascending: true }).order('created_at', { ascending: true })
            : sb.from('categories').select('*').order('sort_order', { ascending: true }),
          sourceChannel === 'dine-in'
            ? sb.from('dine_in_menu_items').select('*').order('sort_order', { ascending: true }).order('created_at', { ascending: true })
            : sb.from('dishes').select('*').order('sort_order', { ascending: true }),
          sb.from('parcel_categories').select('*'),
          sb.from('parcel_menu_items').select('*')
        ]);

        if (srcCatRes.error) throw srcCatRes.error;
        if (srcDishRes.error) throw srcDishRes.error;
        if (exCatRes.error) {
          if (isMissingParcelTableError(exCatRes.error)) return normalizeMissingParcelResponse(corsHeaders);
          throw exCatRes.error;
        }
        if (exItemRes.error) {
          if (isMissingParcelTableError(exItemRes.error)) return normalizeMissingParcelResponse(corsHeaders);
          throw exItemRes.error;
        }

        const existingCategories = mode === 'replace' ? [] : (exCatRes.data || []);
        const existingItems = mode === 'replace' ? [] : (exItemRes.data || []);

        const plan = planParcelMenuCopy({
          sourceCategories: srcCatRes.data || [],
          sourceItems: srcDishRes.data || [],
          existingCategories,
          existingItems,
          mode,
          sourceChannel
        });

        if (mode === 'replace') {
          const delItemsRes = await sb.from('parcel_menu_items').delete().not('id', 'is', null);
          if (delItemsRes.error) throw delItemsRes.error;
          const delCatsRes = await sb.from('parcel_categories').delete().not('id', 'is', null);
          if (delCatsRes.error) throw delCatsRes.error;
        }

        const catIdMap = new Map();
        for (const exCat of existingCategories) {
          if (exCat.source_category_id && exCat.source_channel === sourceChannel) {
            catIdMap.set(String(exCat.source_category_id), exCat.id);
          }
          if (exCat.slug) catIdMap.set(String(exCat.slug), exCat.id);
          if (exCat.name) catIdMap.set(`name:${String(exCat.name).trim().toLowerCase()}`, exCat.id);
        }

        let categoriesAdded = 0;
        if (plan.categoriesToInsert.length > 0) {
          const cleanCats = plan.categoriesToInsert.map(c => {
            const copy = { ...c };
            delete copy._tempSourceKeys;
            return copy;
          });
          const { data: insertedCats, error: insCatErr } = await sb
            .from('parcel_categories')
            .insert(cleanCats)
            .select('*');
          if (insCatErr) throw insCatErr;

          for (let i = 0; i < plan.categoriesToInsert.length; i++) {
            const inserted = (insertedCats || [])[i];
            if (!inserted) continue;
            categoriesAdded += 1;
            const tempKeys = plan.categoriesToInsert[i]._tempSourceKeys || [];
            for (const k of tempKeys) {
              if (k) catIdMap.set(String(k), inserted.id);
            }
            if (inserted.name) {
              catIdMap.set(`name:${String(inserted.name).trim().toLowerCase()}`, inserted.id);
            }
          }
        }

        let itemsAdded = 0;
        if (plan.itemsToInsert.length > 0) {
          const finalItems = plan.itemsToInsert.map(it => {
            const copy = { ...it };
            const srcKey = String(copy._sourceCategoryKey || '').trim();
            delete copy._sourceCategoryKey;
            copy.category_id = (srcKey && (catIdMap.get(srcKey) || catIdMap.get(`name:${srcKey.toLowerCase()}`))) || null;
            return copy;
          });
          const { data: insertedItems, error: insItemErr } = await sb
            .from('parcel_menu_items')
            .insert(finalItems)
            .select('*');
          if (insItemErr) throw insItemErr;
          itemsAdded = (insertedItems || []).length;
        }

        const [freshCatsRes, freshItemsRes] = await Promise.all([
          sb.from('parcel_categories').select('*').order('sort_order', { ascending: true }).order('created_at', { ascending: true }),
          sb.from('parcel_menu_items').select('*').order('sort_order', { ascending: true }).order('created_at', { ascending: true })
        ]);

        return {
          status: 200,
          headers: corsHeaders,
          body: {
            success: true,
            sourceChannel,
            mode,
            categoriesAdded,
            itemsAdded,
            skippedItems: plan.skippedItems,
            parcelCategories: freshCatsRes.data || [],
            parcelMenuItems: freshItemsRes.data || []
          }
        };
      }

      case 'save_category': {
        const raw = body?.category && typeof body.category === 'object' ? body.category : body;
        const id = raw?.id ? String(raw.id).trim() : null;
        const payload = sanitizeCategoryPayload(raw);
        const nowIso = new Date().toISOString();

        const res = id
          ? await sb.from('parcel_categories').update({ ...payload, updated_at: nowIso }).eq('id', id).select('*').single()
          : await sb.from('parcel_categories').insert([{ ...payload, created_at: nowIso, updated_at: nowIso }]).select('*').single();

        if (res.error) {
          if (isMissingParcelTableError(res.error)) return normalizeMissingParcelResponse(corsHeaders);
          throw res.error;
        }
        return { status: 200, headers: corsHeaders, body: { success: true, category: res.data } };
      }

      case 'delete_category': {
        const id = String(body?.id || '').trim();
        if (!id) return { status: 400, headers: corsHeaders, body: { error: 'Category ID is required' } };
        const { error } = await sb.from('parcel_categories').delete().eq('id', id);
        if (error) {
          if (isMissingParcelTableError(error)) return normalizeMissingParcelResponse(corsHeaders);
          throw error;
        }
        return { status: 200, headers: corsHeaders, body: { success: true, id } };
      }

      case 'save_menu_item': {
        const raw = body?.item && typeof body.item === 'object' ? body.item : body;
        const id = raw?.id ? String(raw.id).trim() : null;
        const payload = sanitizeParcelItemPayload(raw);
        const nowIso = new Date().toISOString();

        const res = id
          ? await sb.from('parcel_menu_items').update({ ...payload, updated_at: nowIso }).eq('id', id).select('*').single()
          : await sb.from('parcel_menu_items').insert([{ ...payload, created_at: nowIso, updated_at: nowIso }]).select('*').single();

        if (res.error) {
          if (isMissingParcelTableError(res.error)) return normalizeMissingParcelResponse(corsHeaders);
          throw res.error;
        }
        return { status: 200, headers: corsHeaders, body: { success: true, item: res.data } };
      }

      case 'update_menu_item_quick': {
        const id = String(body?.id || '').trim();
        if (!id) return { status: 400, headers: corsHeaders, body: { error: 'Item ID is required' } };
        const patch = { updated_at: new Date().toISOString() };
        if (body?.price !== undefined) {
          const parsed = Number(body.price);
          if (!Number.isFinite(parsed) || parsed < 0) {
            return { status: 400, headers: corsHeaders, body: { error: 'Price must be non-negative' } };
          }
          patch.price = round2(parsed);
        }
        if (body?.kot_station !== undefined || body?.kotStation !== undefined) {
          patch.kot_station = normalizeKotStation(body.kot_station ?? body.kotStation);
        }
        if (body?.is_available !== undefined || body?.isAvailable !== undefined) {
          patch.is_available = Boolean(body.is_available ?? body.isAvailable);
          if (patch.is_available) {
            patch.stock_out_date = null;
            patch.stock_out_mode = null;
          }
        }
        let { data, error } = await sb
          .from('parcel_menu_items')
          .update(patch)
          .eq('id', id)
          .select('*')
          .single();
        if (error && (String(error.code || '') === '42703' || String(error.message || '').includes('stock_out_'))) {
          delete patch.stock_out_date;
          delete patch.stock_out_mode;
          ({ data, error } = await sb
            .from('parcel_menu_items')
            .update(patch)
            .eq('id', id)
            .select('*')
            .single());
        }
        if (error) {
          if (isMissingParcelTableError(error)) return normalizeMissingParcelResponse(corsHeaders);
          throw error;
        }
        return { status: 200, headers: corsHeaders, body: { success: true, item: data } };
      }

      case 'delete_menu_item': {
        const id = String(body?.id || '').trim();
        if (!id) return { status: 400, headers: corsHeaders, body: { error: 'Item ID is required' } };
        const { error } = await sb.from('parcel_menu_items').delete().eq('id', id);
        if (error) {
          if (isMissingParcelTableError(error)) return normalizeMissingParcelResponse(corsHeaders);
          throw error;
        }
        return { status: 200, headers: corsHeaders, body: { success: true, id } };
      }

      case 'create_parcel_order': {
        const rawItems = Array.isArray(body?.items) ? body.items : [];
        if (rawItems.length === 0) {
          return { status: 400, headers: corsHeaders, body: { error: 'Add at least one item to create a parcel order' } };
        }
        const customerName = String(body?.customerName ?? body?.customer_name ?? '').trim().slice(0, 80) || null;
        const customerPhone = String(body?.customerPhone ?? body?.customer_phone ?? '').trim().slice(0, 24) || null;

        const cfgRes = await fetchParcelChargeSettings(sb);
        if (cfgRes.migrationRequired) return normalizeMissingParcelResponse(corsHeaders);
        const settings = cfgRes.settings;

        const normalizedItems = await resolveAuthoritativeParcelItems(sb, rawItems);
        const feeEnabled = body?.parcelFeeEnabled !== undefined || body?.parcel_fee_enabled !== undefined
          ? Boolean(body?.parcelFeeEnabled ?? body?.parcel_fee_enabled)
          : settings.parcel_fee_enabled;
        const feeMode = String(body?.parcelFeeMode ?? body?.parcel_fee_mode ?? settings.parcel_fee_mode).trim().toLowerCase() === 'per_item'
          ? 'per_item'
          : 'per_order';
        const feeAmount = body?.parcelFeeAmount !== undefined || body?.parcel_fee_amount !== undefined
          ? round2(Math.max(0, Number(body?.parcelFeeAmount ?? body?.parcel_fee_amount) || 0))
          : settings.parcel_fee_amount;

        if (typeof sb.rpc === 'function') {
          const { data: rpcData, error: rpcErr } = await sb.rpc('create_parcel_order', {
            p_items_json: normalizedItems,
            p_customer_name: customerName,
            p_customer_phone: customerPhone,
            p_parcel_fee_enabled: feeEnabled,
            p_parcel_fee_mode: feeMode,
            p_parcel_fee_amount: feeAmount
          });
          if (!rpcErr && rpcData?.order) {
            return {
              status: 200,
              headers: corsHeaders,
              body: {
                success: true,
                order: rpcData.order,
                items: Array.isArray(rpcData.items) ? rpcData.items : []
              }
            };
          }
          if (rpcErr && !isMissingRpcOrColumnError(rpcErr)) {
            if (isMissingParcelTableError(rpcErr)) return normalizeMissingParcelResponse(corsHeaders);
            return { status: 400, headers: corsHeaders, body: { error: rpcErr.message || 'Could not create parcel order' } };
          }
        }

        // Fallback non-RPC creation path
        const bill = calculateParcelBill(normalizedItems, settings, {
          parcelFeeEnabled: feeEnabled,
          parcelFeeMode: feeMode,
          parcelFeeAmount: feeAmount
        });
        const { count } = await sb.from('parcel_orders').select('id', { count: 'exact', head: true });
        const nextToken = (Number(count) || 0) + 1;
        const orderCode = formatParcelCode(nextToken);

        const { data: createdOrd, error: ordErr } = await sb
          .from('parcel_orders')
          .insert([{
            token_number: nextToken,
            order_code: orderCode,
            customer_name: customerName,
            customer_phone: customerPhone,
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
            round_off: bill.roundOff,
            grand_total: bill.grandTotal
          }])
          .select('*')
          .single();
        if (ordErr) throw ordErr;

        const { data: createdItems, error: itemsErr } = await sb
          .from('parcel_order_items')
          .insert(normalizedItems.map(it => ({
            parcel_order_id: createdOrd.id,
            menu_item_id: it.menu_item_id,
            item_name: it.item_name,
            unit_price: it.unit_price,
            qty: it.qty,
            notes: it.notes,
            kot_station: it.kot_station,
            item_status: 'pending'
          })))
          .select('*');
        if (itemsErr) throw itemsErr;

        return {
          status: 200,
          headers: corsHeaders,
          body: { success: true, order: createdOrd, items: createdItems || [], bill }
        };
      }

      case 'generate_parcel_bill': {
        const orderId = String(body?.orderId ?? body?.order_id ?? '').trim();
        if (!orderId) return { status: 400, headers: corsHeaders, body: { error: 'orderId is required' } };

        const { data: order, error: fErr } = await sb
          .from('parcel_orders')
          .select('*')
          .eq('id', orderId)
          .maybeSingle();
        if (fErr) {
          if (isMissingParcelTableError(fErr)) return normalizeMissingParcelResponse(corsHeaders);
          throw fErr;
        }
        if (!order) return { status: 404, headers: corsHeaders, body: { error: 'Parcel order not found' } };
        if (['rejected', 'cancelled'].includes(order.status)) {
          return { status: 409, headers: corsHeaders, body: { error: `Order is ${order.status} and cannot be billed` } };
        }

        const cfgRes = await fetchParcelChargeSettings(sb);
        const settings = cfgRes.settings;
        const { data: ordItems, error: iErr } = await sb
          .from('parcel_order_items')
          .select('*')
          .eq('parcel_order_id', order.id);
        if (iErr) throw iErr;

        const activeItems = (ordItems || []).filter(i => i.item_status !== 'rejected');
        let discountAmount = Number(order.discount_amount || 0);
        if (body?.discountType === 'percent') {
          const pre = calculateParcelBill(activeItems, settings, {
            discountType: 'percent',
            discountValue: Number(body?.discountValue ?? 0) || 0
          });
          discountAmount = pre.discountAmount;
        } else if (body?.discountAmount !== undefined || body?.discountValue !== undefined) {
          discountAmount = round2(Math.max(0, Number(body?.discountAmount ?? body?.discountValue ?? 0) || 0));
        }
        const discountReason = body?.discountReason !== undefined
          ? (String(body.discountReason || '').trim().slice(0, 120) || null)
          : (order.discount_reason || null);

        if (typeof sb.rpc === 'function') {
          const { data: rpcData, error: rpcErr } = await sb.rpc('generate_parcel_bill', {
            p_order_id: order.id,
            p_discount_amount: discountAmount,
            p_discount_reason: discountReason
          });
          if (!rpcErr && rpcData?.order) {
            const bill = calculateParcelBill(activeItems, settings, {
              discountAmount,
              parcelFeeEnabled: rpcData.order.parcel_fee_mode && rpcData.order.parcel_fee_mode !== 'none',
              parcelFeeMode: rpcData.order.parcel_fee_mode || 'none',
              parcelFeeAmount: Number(rpcData.order.parcel_fee_rate || 0),
              parcelFeeTaxable: rpcData.order.parcel_fee_taxable !== false
            });
            return {
              status: 200,
              headers: corsHeaders,
              body: {
                success: true,
                order: rpcData.order,
                items: Array.isArray(rpcData.items) ? rpcData.items : activeItems,
                bill
              }
            };
          }
          if (rpcErr && !isMissingRpcOrColumnError(rpcErr)) {
            throw rpcErr;
          }
        }

        const out = await runGenerateParcelBillFallback(sb, order, settings, { discountAmount, discountReason });
        return { status: 200, headers: corsHeaders, body: { success: true, ...out } };
      }

      case 'settle_parcel_bill': {
        const orderId = String(body?.orderId ?? body?.order_id ?? '').trim();
        const paymentMode = String(body?.paymentMode ?? body?.payment_mode ?? 'cash').trim().toLowerCase();
        const markCollected = Boolean(body?.markCollected ?? body?.mark_collected);
        if (!orderId) return { status: 400, headers: corsHeaders, body: { error: 'orderId is required' } };
        if (!['cash', 'upi', 'card', 'split'].includes(paymentMode)) {
          return { status: 400, headers: corsHeaders, body: { error: 'Valid paymentMode (cash/upi/card/split) is required' } };
        }

        const { data: order, error: fErr } = await sb
          .from('parcel_orders')
          .select('*')
          .eq('id', orderId)
          .maybeSingle();
        if (fErr) {
          if (isMissingParcelTableError(fErr)) return normalizeMissingParcelResponse(corsHeaders);
          throw fErr;
        }
        if (!order) return { status: 404, headers: corsHeaders, body: { error: 'Parcel order not found' } };
        if (['rejected', 'cancelled'].includes(order.status)) {
          return { status: 409, headers: corsHeaders, body: { error: `Cannot settle a ${order.status} parcel order` } };
        }

        const paymentSplitRaw = body?.paymentSplit ?? body?.payment_split ?? {};
        const paymentSplit = paymentMode === 'split'
          ? {
              cash: round2(Math.max(0, Number(paymentSplitRaw.cash ?? paymentSplitRaw.cashAmount ?? 0) || 0)),
              upi: round2(Math.max(0, Number(paymentSplitRaw.upi ?? paymentSplitRaw.upiAmount ?? 0) || 0))
            }
          : null;

        if (paymentMode === 'split') {
          const totalPaid = round2(paymentSplit.cash + paymentSplit.upi);
          const expectedTotal = round2(Number(order.grand_total || 0));
          if (order.invoice_number && Math.abs(totalPaid - expectedTotal) > 0.01) {
            return {
              status: 400,
              headers: corsHeaders,
              body: { error: `Split amounts (₹${totalPaid.toFixed(2)}) must equal Grand Total (₹${expectedTotal.toFixed(2)})` }
            };
          }
        }

        if (typeof sb.rpc === 'function') {
          const { data: rpcData, error: rpcErr } = await sb.rpc('settle_parcel_bill', {
            p_order_id: order.id,
            p_payment_mode: paymentMode,
            p_payment_split: paymentSplit,
            p_mark_collected: markCollected
          });
          if (!rpcErr && rpcData?.order) {
            return { status: 200, headers: corsHeaders, body: { success: true, order: rpcData.order } };
          }
          if (rpcErr && !isMissingRpcOrColumnError(rpcErr)) {
            return { status: 400, headers: corsHeaders, body: { error: rpcErr.message || 'Could not settle parcel bill' } };
          }
        }

        const cfgRes = await fetchParcelChargeSettings(sb);
        const out = await runSettleParcelBillFallback(sb, order, cfgRes.settings, {
          paymentMode,
          paymentSplit,
          markCollected
        });
        return { status: 200, headers: corsHeaders, body: { success: true, ...out } };
      }

      case 'update_parcel_status': {
        const orderId = String(body?.orderId ?? body?.order_id ?? '').trim();
        const nextStatus = normalizeParcelOrderStatus(body?.status);
        const markRefunded = Boolean(body?.refunded);
        if (!orderId || !PARCEL_ORDER_STATUSES.includes(nextStatus)) {
          return { status: 400, headers: corsHeaders, body: { error: 'Valid orderId and status are required' } };
        }

        const nowIso = new Date().toISOString();
        const patch = { status: nextStatus };
        if (nextStatus === 'preparing') patch.preparing_at = nowIso;
        if (nextStatus === 'ready') patch.ready_at = nowIso;
        if (nextStatus === 'collected') patch.collected_at = nowIso;
        if (markRefunded) patch.payment_status = 'refunded';

        const { data: updatedOrder, error: uErr } = await sb
          .from('parcel_orders')
          .update(patch)
          .eq('id', orderId)
          .select('*')
          .single();
        if (uErr) {
          if (isMissingParcelTableError(uErr)) return normalizeMissingParcelResponse(corsHeaders);
          throw uErr;
        }

        if (nextStatus === 'preparing' || nextStatus === 'ready') {
          await sb
            .from('parcel_order_items')
            .update({ item_status: nextStatus })
            .eq('parcel_order_id', orderId);
        } else if (nextStatus === 'collected') {
          await sb
            .from('parcel_order_items')
            .update({ item_status: 'ready' })
            .eq('parcel_order_id', orderId)
            .in('item_status', ['pending', 'preparing']);
        }

        const { data: refreshedItems } = await sb
          .from('parcel_order_items')
          .select('*')
          .eq('parcel_order_id', orderId);

        return {
          status: 200,
          headers: corsHeaders,
          body: { success: true, order: updatedOrder, items: refreshedItems || [] }
        };
      }

      case 'update_parcel_item_status': {
        const itemId = String(body?.itemId ?? body?.item_id ?? '').trim();
        const nextStatus = normalizeParcelOrderItemStatus(body?.newStatus ?? body?.status);
        if (!itemId || !PARCEL_ORDER_ITEM_STATUSES.includes(nextStatus)) {
          return { status: 400, headers: corsHeaders, body: { error: 'Valid itemId and newStatus are required' } };
        }

        const { data: updItem, error: uErr } = await sb
          .from('parcel_order_items')
          .update({ item_status: nextStatus })
          .eq('id', itemId)
          .select('*')
          .single();
        if (uErr) {
          if (isMissingParcelTableError(uErr)) return normalizeMissingParcelResponse(corsHeaders);
          throw uErr;
        }

        let updatedOrder = null;
        if (updItem?.parcel_order_id && nextStatus === 'preparing') {
          const { data: ordRow } = await sb
            .from('parcel_orders')
            .select('*')
            .eq('id', updItem.parcel_order_id)
            .maybeSingle();
          if (ordRow && ordRow.status === 'pending') {
            const { data: bumped } = await sb
              .from('parcel_orders')
              .update({ status: 'preparing', preparing_at: ordRow.preparing_at || new Date().toISOString() })
              .eq('id', ordRow.id)
              .select('*')
              .single();
            updatedOrder = bumped || null;
          }
        }

        return { status: 200, headers: corsHeaders, body: { success: true, item: updItem, order: updatedOrder } };
      }

      case 'reject_parcel_order': {
        const orderId = String(body?.orderId ?? body?.order_id ?? '').trim();
        if (!orderId) return { status: 400, headers: corsHeaders, body: { error: 'orderId is required' } };
        const reason = String(body?.reason || 'Item Out of Stock').trim().slice(0, 160) || 'Item Out of Stock';
        const markItemsUnavailable = (body?.markItemsUnavailable ?? body?.mark_items_unavailable) !== false;
        const rawOos = Array.isArray(body?.outOfStockItems ?? body?.out_of_stock_items)
          ? (body.outOfStockItems ?? body.out_of_stock_items)
          : [];
        const cleanOos = rawOos.map(it => ({
          menu_item_id: it?.menu_item_id ?? it?.menuItemId ?? null,
          item_name: String(it?.item_name ?? it?.itemName ?? it?.name ?? '').trim().slice(0, 120)
        })).filter(it => it.item_name || it.menu_item_id);

        if (typeof sb.rpc === 'function') {
          const { data: rpcData, error: rpcErr } = await sb.rpc('reject_parcel_order', {
            p_order_id: orderId,
            p_reason: reason,
            p_out_of_stock_items: cleanOos,
            p_mark_items_unavailable: markItemsUnavailable
          });
          if (!rpcErr && rpcData?.order) {
            return {
              status: 200,
              headers: corsHeaders,
              body: {
                success: true,
                order: rpcData.order,
                disabledMenuItemIds: Array.isArray(rpcData.disabled_menu_item_ids) ? rpcData.disabled_menu_item_ids : []
              }
            };
          }
          if (rpcErr && !isMissingRpcOrColumnError(rpcErr)) {
            if (isMissingParcelTableError(rpcErr)) return normalizeMissingParcelResponse(corsHeaders);
            throw rpcErr;
          }
        }

        const nowIso = new Date().toISOString();
        const { data: updatedOrder, error: ordErr } = await sb
          .from('parcel_orders')
          .update({
            status: 'rejected',
            rejection_reason: reason,
            out_of_stock_items: cleanOos,
            rejected_at: nowIso
          })
          .eq('id', orderId)
          .select('*')
          .single();
        if (ordErr) {
          if (isMissingParcelTableError(ordErr)) return normalizeMissingParcelResponse(corsHeaders);
          throw ordErr;
        }

        await sb
          .from('parcel_order_items')
          .update({ item_status: 'rejected' })
          .eq('parcel_order_id', orderId);

        const disabledMenuItemIds = [];
        if (markItemsUnavailable) {
          const targetMenuIds = Array.from(new Set(cleanOos.map(o => o.menu_item_id).filter(Boolean).map(String)));
          if (targetMenuIds.length > 0) {
            await sb
              .from('parcel_menu_items')
              .update({ is_available: false, updated_at: nowIso })
              .in('id', targetMenuIds);
            disabledMenuItemIds.push(...targetMenuIds);
          }
        }

        return {
          status: 200,
          headers: corsHeaders,
          body: { success: true, order: updatedOrder, disabledMenuItemIds }
        };
      }

      default:
        return { status: 400, headers: corsHeaders, body: { error: `Unknown Parcel action: ${action}` } };
    }
  } catch (err) {
    if (isMissingParcelTableError(err)) {
      return normalizeMissingParcelResponse(corsHeaders);
    }
    if (err?.statusCode) {
      return { status: err.statusCode, headers: corsHeaders, body: { error: err.message } };
    }
    return { status: 500, headers: corsHeaders, body: { error: err?.message || 'Parcel operation failed' } };
  }
}
