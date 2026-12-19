/**
 * Shared Server Handler for Dine-In Management API (/api/dine-in)
 * Used identically by functions/api/dine-in.js and api/dine-in.js.
 */
import { createClient } from '@supabase/supabase-js';
import { verifyAdminToken, createAdminToken, isOriginAllowed } from './_auth.js';
import { invalidatePublicMenuCache } from './admin-store.js';
import {
  DEFAULT_DINE_IN_CHARGE_SETTINGS,
  DINE_IN_STATIONS,
  sanitizeDineInChargeSettings,
  calculateDineInBill,
  resolveDineInDishPrice,
  normalizeKotStation,
  inferKotStationFromDish,
  groupKotItemsByStation,
  formatDineInInvoiceNumber,
  buildMenuClonePlan,
  getIstDayBoundsIso,
  isValidWaiterPin,
  normalizeKotItemStatus,
  buildMenuVersionToken,
  getOperationalMenuDayKey,
  normalizeMenuStockOutMode,
  resolveEffectiveMenuItemAvailability,
  applyEffectiveMenuStockToRow,
  round2
} from './_dineIn.js';

const WAITER_LOGIN_ATTEMPTS = new Map();
const WAITER_MAX_ATTEMPTS = 10;
const WAITER_LOCKOUT_MS = 5 * 60 * 1000;
const WAITER_ALLOWED_ACTIONS = new Set([
  'waiter_bootstrap',
  'fire_waiter_kot',
  'update_kot_item_status',
  'cancel_dine_in_kot_item',
  'takeover_dine_in_table'
]);

function getClientIpFromHeaders(headers) {
  return getHeader(headers, 'cf-connecting-ip') ||
    getHeader(headers, 'x-real-ip') ||
    getHeader(headers, 'x-forwarded-for').split(',')[0].trim() ||
    'unknown';
}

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

export function isMissingDineInTableError(err) {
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

function normalizeMissingTableResponse(corsHeaders) {
  return {
    status: 503,
    headers: corsHeaders,
    body: {
      error: 'Dine-In database tables are not installed yet. Run supabase_migration_36_dine_in_architecture.sql in Supabase SQL Editor.',
      migrationRequired: true
    }
  };
}

function normalizeMissingMenuMigrationResponse(corsHeaders) {
  return {
    status: 503,
    headers: corsHeaders,
    body: {
      error: 'Standalone Dine-In Menu & Bill It tables are not installed yet. Run supabase_migration_37_dine_in_menu_and_bill_it.sql in Supabase SQL Editor.',
      menuMigrationRequired: true
    }
  };
}

function normalizeMissingWaitersMigrationResponse(corsHeaders) {
  return {
    status: 503,
    headers: corsHeaders,
    body: {
      error: 'Waiters & Kitchen-In database tables are not installed yet. Run supabase_migration_38_waiters_and_kitchen_in.sql in Supabase SQL Editor.',
      waitersMigrationRequired: true
    }
  };
}

async function resolveKotItemsAuthoritatively(sb, rawItems = []) {
  const dishIds = [...new Set(rawItems.map(i => String(i?.menuItemId ?? i?.menu_item_id ?? '').trim()).filter(Boolean))];
  const [diItemsRes, dishesRes, overridesRes] = await Promise.all([
    dishIds.length > 0 ? sb.from('dine_in_menu_items').select('*').in('id', dishIds) : Promise.resolve({ data: [], error: null }),
    dishIds.length > 0 ? sb.from('dishes').select('*').in('id', dishIds) : Promise.resolve({ data: [], error: null }),
    dishIds.length > 0 ? sb.from('dine_in_menu_overrides').select('*').in('menu_item_id', dishIds) : Promise.resolve({ data: [], error: null })
  ]);
  if (diItemsRes.error && !isMissingDineInTableError(diItemsRes.error)) throw diItemsRes.error;
  if (dishesRes.error) throw dishesRes.error;
  if (overridesRes.error) throw overridesRes.error;

  const diItemsById = new Map((diItemsRes.data || []).map(d => [String(d.id), d]));
  const dishesById = new Map((dishesRes.data || []).map(d => [String(d.id), d]));
  const overridesById = new Map((overridesRes.data || []).map(o => [String(o.menu_item_id), o]));

  const normalizedItems = [];
  for (const rawIt of rawItems) {
    const menuItemId = String(rawIt?.menuItemId ?? rawIt?.menu_item_id ?? '').trim();
    const qty = Math.max(1, Math.min(99, Math.round(Number(rawIt?.qty ?? rawIt?.quantity ?? 1) || 1)));
    const notes = String(rawIt?.notes || '').trim().slice(0, 140);
    const portionKey = rawIt?.portionKey ? String(rawIt.portionKey).trim() : null;
    const portionLabel = rawIt?.portionLabel ? String(rawIt.portionLabel).trim() : '';
    const variantLabel = rawIt?.variantLabel ? String(rawIt.variantLabel).trim() : '';

    const diItem = menuItemId ? diItemsById.get(menuItemId) : null;
    const legacyDish = !diItem && menuItemId ? dishesById.get(menuItemId) : null;
    const override = !diItem && menuItemId ? overridesById.get(menuItemId) : null;

    if (diItem && !resolveEffectiveMenuItemAvailability(diItem)) {
      throw Object.assign(new Error(`${diItem.name} is currently disabled for Dine-In`), { statusCode: 409 });
    }
    if (override && override.is_available_dine_in === false) {
      throw Object.assign(new Error(`${legacyDish?.name || rawIt?.itemName || 'Item'} is currently disabled for Dine-In`), { statusCode: 409 });
    }

    let unitPrice = 0;
    if (diItem) {
      unitPrice = resolveDineInDishPrice(diItem, null, portionKey, variantLabel || portionLabel);
    } else if (legacyDish) {
      unitPrice = resolveDineInDishPrice(legacyDish, override, portionKey, variantLabel || portionLabel);
    } else {
      unitPrice = round2(Math.max(0, Number(rawIt?.unitPrice ?? rawIt?.unit_price ?? 0) || 0));
    }

    const baseName = diItem?.name || legacyDish?.name || String(rawIt?.itemName ?? rawIt?.item_name ?? 'Dish').trim();
    const subLabel = portionLabel || variantLabel;
    const itemName = (subLabel && !baseName.toLowerCase().includes(subLabel.toLowerCase()))
      ? `${baseName} (${subLabel})`
      : baseName;

    const station = normalizeKotStation(
      diItem?.kot_station || override?.kot_station || rawIt?.station || rawIt?.kot_station || 'Main Kitchen'
    );

    normalizedItems.push({
      menu_item_id: diItem ? String(diItem.id) : (legacyDish ? String(legacyDish.id) : (menuItemId || null)),
      item_name: itemName.slice(0, 120),
      unit_price: unitPrice,
      qty,
      notes,
      station
    });
  }

  return { normalizedItems, overridesById };
}

async function fetchTodayWaiterStatsBatches(sb, sessionIds = []) {
  if (!Array.isArray(sessionIds) || sessionIds.length === 0) return [];
  const { data, error } = await sb
    .from('dine_in_kot_batches')
    .select('id, session_id, waiter_id, waiter_name, round_number, station, created_at')
    .in('session_id', sessionIds);
  if (error) {
    if (isMissingDineInTableError(error) || isMissingRpcOrColumnError(error)) return [];
    throw error;
  }
  return Array.isArray(data) ? data : [];
}

async function fetchChargeSettings(sb) {
  const { data, error } = await sb
    .from('dine_in_charge_settings')
    .select('*')
    .eq('id', 1)
    .maybeSingle();
  if (error) {
    if (isMissingDineInTableError(error)) {
      return { migrationRequired: true, settings: { ...DEFAULT_DINE_IN_CHARGE_SETTINGS } };
    }
    throw error;
  }
  return {
    migrationRequired: false,
    settings: sanitizeDineInChargeSettings(data || DEFAULT_DINE_IN_CHARGE_SETTINGS)
  };
}

async function recomputeSessionTotals(sb, session, chargeSettings) {
  const { data: items, error: itemsErr } = await sb
    .from('dine_in_kot_items')
    .select('*')
    .eq('session_id', session.id);
  if (itemsErr) throw itemsErr;

  const bill = calculateDineInBill(items || [], chargeSettings, {
    serviceChargeWaived: Boolean(session.service_charge_removed || session.service_charge_waived),
    discountAmount: Number(session.discount_amount || 0)
  });

  const patch = {
    subtotal: bill.subtotal,
    service_charge: bill.serviceCharge,
    extra_charges_total: bill.extraChargesTotal,
    cgst: bill.cgst,
    sgst: bill.sgst,
    round_off: bill.roundOff,
    grand_total: bill.grandTotal
  };

  const { data: updated, error: updErr } = await sb
    .from('dine_in_sessions')
    .update({ ...patch, last_kot_at: new Date().toISOString() })
    .eq('id', session.id)
    .select('*')
    .single();
  if (updErr) throw updErr;

  return { session: updated || { ...session, ...patch }, bill, items: items || [] };
}

async function generateNextInvoiceNumber(sb, prefix) {
  const cleanPrefix = String(prefix || 'SMM-DIN-').trim() || 'SMM-DIN-';
  const { count, error } = await sb
    .from('dine_in_sessions')
    .select('id', { count: 'exact', head: true })
    .not('invoice_number', 'is', null);
  if (error && !isMissingDineInTableError(error)) {
    return `${cleanPrefix}${String(Date.now()).slice(-6)}`;
  }
  const nextSeq = (Number(count) || 0) + 1;
  return formatDineInInvoiceNumber(cleanPrefix, nextSeq);
}

async function fetchSettledSessionsInBounds(sb, bounds) {
  let q = sb
    .from('dine_in_sessions')
    .select('*')
    .eq('status', 'settled')
    .order('settled_at', { ascending: false });
  if (typeof q.gte === 'function') q = q.gte('settled_at', bounds.startIso);
  if (typeof q.lte === 'function') q = q.lte('settled_at', bounds.endIso);
  if (typeof q.limit === 'function') q = q.limit(500);

  const { data, error } = await q;
  if (error) {
    if (isMissingDineInTableError(error)) return [];
    throw error;
  }

  return (Array.isArray(data) ? data : []).filter(ses => {
    const ts = ses.settled_at || ses.created_at;
    if (!ts) return false;
    const ms = new Date(ts).getTime();
    return Number.isFinite(ms) && ms >= new Date(bounds.startIso).getTime() && ms <= new Date(bounds.endIso).getTime();
  });
}

async function fetchItemsGroupedBySessionIds(sb, sessionIds = []) {
  const grouped = {};
  if (!Array.isArray(sessionIds) || sessionIds.length === 0) return grouped;
  const uniqueIds = Array.from(new Set(sessionIds.map(id => String(id || '').trim()).filter(Boolean)));
  for (let i = 0; i < uniqueIds.length; i += 150) {
    const chunk = uniqueIds.slice(i, i + 150);
    const { data, error } = await sb
      .from('dine_in_kot_items')
      .select('*')
      .in('session_id', chunk);
    if (error) throw error;
    for (const it of data || []) {
      const sid = String(it.session_id || '');
      if (!sid) continue;
      if (!grouped[sid]) grouped[sid] = [];
      grouped[sid].push(it);
    }
  }
  return grouped;
}

function parseDineInAuditBounds(upperMethod, requestUrl, body) {
  let rawAllTime = body?.allTime ?? body?.all_time;
  let rawStart = body?.startIso ?? body?.start_iso;
  let rawEnd = body?.endIso ?? body?.end_iso;
  if (upperMethod === 'GET') {
    try {
      const parsed = new URL(requestUrl || 'http://localhost/api/dine-in');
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

async function fetchSettledSessionsForAudit(sb, bounds) {
  let q = sb
    .from('dine_in_sessions')
    .select('*')
    .eq('status', 'settled')
    .order('settled_at', { ascending: false });
  if (!bounds.allTime && bounds.startIso && typeof q.gte === 'function') q = q.gte('settled_at', bounds.startIso);
  if (!bounds.allTime && bounds.endIso && typeof q.lte === 'function') q = q.lte('settled_at', bounds.endIso);
  if (typeof q.limit === 'function') q = q.limit(bounds.allTime ? 2000 : 1000);

  const { data, error } = await q;
  if (error) {
    if (isMissingDineInTableError(error)) {
      return { migrationRequired: true, sessions: [], itemsBySession: {} };
    }
    throw error;
  }

  const sessions = (Array.isArray(data) ? data : []).filter(ses => {
    if (!ses || String(ses.status || '').toLowerCase() !== 'settled') return false;
    if (bounds.allTime) return true;
    const ts = ses.settled_at || ses.created_at;
    if (!ts) return false;
    const ms = new Date(ts).getTime();
    return Number.isFinite(ms) && ms >= bounds.startMs && ms <= bounds.endMs;
  });

  const sessionIds = sessions.map(s => s.id).filter(Boolean);
  let itemsBySession = {};
  try {
    itemsBySession = await fetchItemsGroupedBySessionIds(sb, sessionIds);
  } catch (err) {
    if (!isMissingDineInTableError(err)) throw err;
  }

  return { migrationRequired: false, sessions, itemsBySession };
}

async function loadDineInBootstrap(sb) {
  const todayBounds = getIstDayBoundsIso('today');

  const [secRes, tblRes, sesRes, ovRes, cfgRes, diCatRes, diItemRes, settledTodaySessions, waitersRes] = await Promise.all([
    sb.from('dine_in_sections').select('*').order('sort_order', { ascending: true }).order('created_at', { ascending: true }),
    sb.from('dine_in_tables').select('*').order('sort_order', { ascending: true }).order('table_number', { ascending: true }),
    sb.from('dine_in_sessions').select('*').in('status', ['open', 'billed']).order('created_at', { ascending: true }),
    sb.from('dine_in_menu_overrides').select('*'),
    sb.from('dine_in_charge_settings').select('*').eq('id', 1).maybeSingle(),
    sb.from('dine_in_categories').select('*').order('sort_order', { ascending: true }).order('created_at', { ascending: true }),
    sb.from('dine_in_menu_items').select('*').order('sort_order', { ascending: true }).order('created_at', { ascending: true }),
    fetchSettledSessionsInBounds(sb, todayBounds),
    sb.from('dine_in_waiters').select('*').order('created_at', { ascending: true })
  ]);

  const anyErr = secRes.error || tblRes.error || sesRes.error || ovRes.error || cfgRes.error;
  if (anyErr) {
    if (isMissingDineInTableError(anyErr)) {
      return {
        success: true,
        migrationRequired: true,
        menuMigrationRequired: true,
        waitersMigrationRequired: true,
        sections: [],
        tables: [],
        sessions: [],
        kotBatches: [],
        kotItems: [],
        menuOverrides: [],
        dineInCategories: [],
        dineInMenuItems: [],
        waiters: [],
        settledTodayBatches: [],
        settledTodaySessions: [],
        settledTodayItemsBySession: {},
        chargeSettings: { ...DEFAULT_DINE_IN_CHARGE_SETTINGS }
      };
    }
    throw anyErr;
  }

  let menuMigrationRequired = false;
  let dineInCategories = [];
  let dineInMenuItems = [];
  const menuErr = diCatRes.error || diItemRes.error;
  if (menuErr) {
    if (isMissingDineInTableError(menuErr)) {
      menuMigrationRequired = true;
    } else {
      throw menuErr;
    }
  } else {
    dineInCategories = Array.isArray(diCatRes.data) ? diCatRes.data : [];
    dineInMenuItems = (Array.isArray(diItemRes.data) ? diItemRes.data : []).map(r => applyEffectiveMenuStockToRow(r));
  }

  let waitersMigrationRequired = false;
  let waiters = [];
  if (waitersRes.error) {
    if (isMissingDineInTableError(waitersRes.error)) {
      waitersMigrationRequired = true;
    } else {
      throw waitersRes.error;
    }
  } else {
    waiters = Array.isArray(waitersRes.data) ? waitersRes.data : [];
  }

  const sessions = Array.isArray(sesRes.data) ? sesRes.data : [];
  const sessionIds = sessions.map(s => s.id).filter(Boolean);
  const settledIds = settledTodaySessions.map(s => s.id).filter(Boolean);
  let kotBatches = [];
  let kotItems = [];
  let settledTodayItemsBySession = {};
  let settledTodayBatches = [];

  if (sessionIds.length > 0 || settledIds.length > 0) {
    const [bRes, iRes, settledItemsGrouped, settledBatchesRows] = await Promise.all([
      sessionIds.length > 0
        ? sb.from('dine_in_kot_batches').select('*').in('session_id', sessionIds).order('kot_number', { ascending: true }).order('created_at', { ascending: true })
        : Promise.resolve({ data: [], error: null }),
      sessionIds.length > 0
        ? sb.from('dine_in_kot_items').select('*').in('session_id', sessionIds)
        : Promise.resolve({ data: [], error: null }),
      settledIds.length > 0
        ? fetchItemsGroupedBySessionIds(sb, settledIds)
        : Promise.resolve({}),
      settledIds.length > 0
        ? fetchTodayWaiterStatsBatches(sb, settledIds)
        : Promise.resolve([])
    ]);
    if (bRes.error) throw bRes.error;
    if (iRes.error) throw iRes.error;
    kotBatches = Array.isArray(bRes.data) ? bRes.data : [];
    kotItems = Array.isArray(iRes.data) ? iRes.data : [];
    settledTodayItemsBySession = settledItemsGrouped;
    settledTodayBatches = settledBatchesRows;
  }

  return {
    success: true,
    migrationRequired: false,
    menuMigrationRequired,
    waitersMigrationRequired,
    sections: Array.isArray(secRes.data) ? secRes.data : [],
    tables: Array.isArray(tblRes.data) ? tblRes.data : [],
    sessions,
    kotBatches,
    kotItems,
    menuOverrides: Array.isArray(ovRes.data) ? ovRes.data : [],
    dineInCategories,
    dineInMenuItems,
    waiters,
    settledTodayBatches,
    settledTodaySessions,
    settledTodayItemsBySession,
    chargeSettings: sanitizeDineInChargeSettings(cfgRes.data || DEFAULT_DINE_IN_CHARGE_SETTINGS)
  };
}

function slugifyName(name = '') {
  return String(name || '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 64);
}

function sanitizeDineInCategoryPayload(raw = {}) {
  const name = String(raw?.name || '').trim().slice(0, 80);
  if (!name) throw new Error('Category name is required');
  const slug = String(raw?.slug || '').trim().slice(0, 64) || slugifyName(name);
  const emoji = String(raw?.emoji || raw?.icon || '🍽️').trim().slice(0, 24) || '🍽️';
  const icon = String(raw?.icon || raw?.emoji || emoji).trim().slice(0, 24) || emoji;
  const subtitle = String(raw?.subtitle || '').trim().slice(0, 140);
  const image = String(raw?.image || '').trim();
  const tint = String(raw?.tint || '#F4EAE6').trim().slice(0, 32) || '#F4EAE6';
  const sortOrder = Number.isFinite(Number(raw?.sort_order ?? raw?.sortOrder))
    ? Math.max(0, Math.round(Number(raw.sort_order ?? raw.sortOrder)))
    : 0;
  const isActive = (raw?.is_active ?? raw?.isActive) !== false;
  return { name, slug, emoji, icon, subtitle, image, tint, sort_order: sortOrder, is_active: isActive };
}

function sanitizeDineInItemPayload(raw = {}) {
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
  const diet = rawDiet ? (rawDiet.toLowerCase() === 'non-veg' ? 'Non-Veg' : (isVeg ? 'Veg' : rawDiet)) : (isVeg ? 'Veg' : 'Non-Veg');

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

async function resolveDiscountAndWaiver(activeItems, settings, body = {}, ses = {}) {
  const removeSc = body?.removeServiceCharge !== undefined || body?.serviceChargeWaived !== undefined
    ? Boolean(body?.removeServiceCharge ?? body?.serviceChargeWaived) && settings.service_charge_removable
    : Boolean(ses?.service_charge_removed || ses?.service_charge_waived) && settings.service_charge_removable;

  let discountAmount = Number(ses?.discount_amount || 0);
  if (body?.discountType === 'percent') {
    const pre = calculateDineInBill(activeItems, settings, {
      discountType: 'percent',
      discountValue: Number(body?.discountValue ?? 0) || 0,
      serviceChargeWaived: removeSc
    });
    discountAmount = pre.discountAmount;
  } else if (body?.discountAmount !== undefined || body?.discountValue !== undefined) {
    discountAmount = round2(Math.max(0, Number(body?.discountAmount ?? body?.discountValue ?? 0) || 0));
  }

  const discountReason = body?.discountReason !== undefined
    ? (String(body.discountReason || '').trim().slice(0, 120) || null)
    : (ses?.discount_reason || null);

  return { removeSc, discountAmount, discountReason };
}

async function runGenerateBillFallback(sb, ses, settings, { discountAmount, discountReason, removeSc }) {
  const { data: sesItems, error: iErr } = await sb
    .from('dine_in_kot_items')
    .select('*')
    .eq('session_id', ses.id);
  if (iErr) throw iErr;
  const activeItems = (sesItems || []).filter(i => !i.is_voided);
  if (activeItems.length === 0) {
    throw Object.assign(new Error('Fire at least one KOT item before generating a bill'), { statusCode: 400 });
  }

  const bill = calculateDineInBill(activeItems, settings, {
    serviceChargeWaived: removeSc,
    discountAmount
  });
  const invoiceNumber = ses.invoice_number || await generateNextInvoiceNumber(sb, settings.invoice_prefix);
  const nowIso = new Date().toISOString();

  const { data: updatedSession, error: uErr } = await sb
    .from('dine_in_sessions')
    .update({
      status: 'billed',
      invoice_number: invoiceNumber,
      billed_at: ses.billed_at || nowIso,
      discount_amount: bill.discountAmount,
      discount_reason: discountReason,
      service_charge_removed: removeSc,
      service_charge_waived: removeSc,
      subtotal: bill.subtotal,
      service_charge: bill.serviceCharge,
      extra_charges_total: bill.extraChargesTotal,
      cgst: bill.cgst,
      sgst: bill.sgst,
      round_off: bill.roundOff,
      grand_total: bill.grandTotal
    })
    .eq('id', ses.id)
    .select('*')
    .single();
  if (uErr) throw uErr;

  let updatedTable = null;
  if (ses.table_id) {
    const { data: tRow } = await sb
      .from('dine_in_tables')
      .update({ status: 'billed', active_session_id: ses.id })
      .eq('id', ses.table_id)
      .select('*')
      .single();
    updatedTable = tRow || null;
  }

  return { session: updatedSession, table: updatedTable, bill, items: activeItems };
}

async function runSettleSessionFallback(sb, ses, tableId, settings, {
  paymentMode,
  paymentSplit,
  discountAmount,
  discountReason,
  removeSc
}) {
  const { data: sesItems, error: iErr } = await sb
    .from('dine_in_kot_items')
    .select('*')
    .eq('session_id', ses.id);
  if (iErr) throw iErr;

  const activeItems = (sesItems || []).filter(i => !i.is_voided);
  const bill = calculateDineInBill(activeItems, settings, {
    serviceChargeWaived: removeSc,
    discountAmount
  });

  if (paymentMode === 'split') {
    const totalPaid = round2((paymentSplit?.cash || 0) + (paymentSplit?.upi || 0));
    if (Math.abs(totalPaid - bill.grandTotal) > 0.01) {
      throw Object.assign(
        new Error(`Split amounts (₹${totalPaid.toFixed(2)}) must equal Grand Total (₹${bill.grandTotal.toFixed(2)})`),
        { statusCode: 400 }
      );
    }
  }

  const invoiceNumber = ses.invoice_number || await generateNextInvoiceNumber(sb, settings.invoice_prefix);
  const nowIso = new Date().toISOString();
  const splitPayload = paymentMode === 'split'
    ? {
        cash: round2(paymentSplit.cash || 0),
        upi: round2(paymentSplit.upi || 0),
        cashAmount: round2(paymentSplit.cash || 0),
        upiAmount: round2(paymentSplit.upi || 0)
      }
    : null;

  const { data: updatedSession, error: uErr } = await sb
    .from('dine_in_sessions')
    .update({
      status: 'settled',
      invoice_number: invoiceNumber,
      billed_at: ses.billed_at || nowIso,
      discount_amount: bill.discountAmount,
      discount_reason: discountReason,
      service_charge_removed: removeSc,
      service_charge_waived: removeSc,
      payment_mode: paymentMode,
      payment_split: splitPayload,
      payment_details: splitPayload || {},
      subtotal: bill.subtotal,
      service_charge: bill.serviceCharge,
      extra_charges_total: bill.extraChargesTotal,
      cgst: bill.cgst,
      sgst: bill.sgst,
      round_off: bill.roundOff,
      grand_total: bill.grandTotal,
      settled_at: nowIso
    })
    .eq('id', ses.id)
    .select('*')
    .single();
  if (uErr) throw uErr;

  let updatedTable = null;
  const targetTableId = ses.table_id || tableId;
  if (targetTableId) {
    const { data: tRow } = await sb
      .from('dine_in_tables')
      .update({ status: 'free', active_session_id: null })
      .eq('id', targetTableId)
      .select('*')
      .single();
    updatedTable = tRow || null;
  }

  return { session: updatedSession, table: updatedTable, bill, items: activeItems };
}

export async function handleDineInRequest({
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
    return { status: 200, headers: corsHeaders, body: null };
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
      const parsed = new URL(requestUrl || 'http://localhost/api/dine-in');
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

  let sb = injectedSb;
  if (!sb) {
    const supabaseUrl = env?.VITE_SUPABASE_URL || env?.SUPABASE_URL ||
      (typeof process !== 'undefined' && process.env && (process.env.VITE_SUPABASE_URL || process.env.SUPABASE_URL));
    const serviceKey = env?.SUPABASE_SERVICE_ROLE_KEY || env?.SUPABASE_SERVICE_KEY ||
      (typeof process !== 'undefined' && process.env && (process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.SUPABASE_SERVICE_KEY));

    if (!supabaseUrl || !serviceKey) {
      return {
        status: 503,
        headers: corsHeaders,
        body: { error: 'Supabase service credentials not configured' }
      };
    }
    sb = createClient(supabaseUrl, serviceKey);
  }

  // Waiter 4-digit PIN authentication (strictly server-verified via RPC/service_role, zero PIN exposure)
  if (action === 'waiter_login') {
    if (upperMethod !== 'POST') {
      return { status: 405, headers: corsHeaders, body: { error: 'POST required for waiter_login' } };
    }
    const clientIp = getClientIpFromHeaders(headers);
    const now = Date.now();
    let rec = WAITER_LOGIN_ATTEMPTS.get(clientIp);
    if (rec && now - rec.firstAttempt > WAITER_LOCKOUT_MS) {
      WAITER_LOGIN_ATTEMPTS.delete(clientIp);
      rec = null;
    }
    if (rec && ((rec.lockedUntil && now < rec.lockedUntil) || rec.count >= WAITER_MAX_ATTEMPTS)) {
      const waitSecs = Math.max(1, Math.ceil(((rec.lockedUntil || rec.firstAttempt + WAITER_LOCKOUT_MS) - now) / 1000));
      return {
        status: 429,
        headers: { ...corsHeaders, 'Retry-After': String(waitSecs) },
        body: { error: `Too many invalid Waiter PIN attempts. Try again in ${Math.ceil(waitSecs / 60)} min.`, retryAfterSeconds: waitSecs }
      };
    }

    const pin = String(body?.pin || '').trim();
    if (!isValidWaiterPin(pin)) {
      return { status: 400, headers: corsHeaders, body: { error: 'Enter a valid 4-digit numeric PIN' } };
    }

    let waiter = null;
    if (typeof sb.rpc === 'function') {
      const { data: rpcWaiter, error: rpcErr } = await sb.rpc('verify_waiter_pin', { p_pin: pin });
      if (rpcErr && !isMissingRpcOrColumnError(rpcErr)) {
        if (isMissingDineInTableError(rpcErr)) return normalizeMissingWaitersMigrationResponse(corsHeaders);
        throw rpcErr;
      }
      if (!rpcErr && rpcWaiter) waiter = rpcWaiter;
    }
    if (!waiter) {
      const { data: row, error: wErr } = await sb
        .from('dine_in_waiters')
        .select('id, name, assigned_section_id, is_active')
        .eq('pin_code', pin)
        .eq('is_active', true)
        .maybeSingle();
      if (wErr) {
        if (isMissingDineInTableError(wErr)) return normalizeMissingWaitersMigrationResponse(corsHeaders);
        throw wErr;
      }
      if (row) {
        waiter = { id: row.id, name: row.name, assigned_section_id: row.assigned_section_id || null };
      }
    }

    if (!waiter || !waiter.id) {
      const count = (rec?.count || 0) + 1;
      WAITER_LOGIN_ATTEMPTS.set(clientIp, {
        count,
        firstAttempt: rec?.firstAttempt || now,
        lockedUntil: count >= WAITER_MAX_ATTEMPTS ? now + WAITER_LOCKOUT_MS : 0
      });
      return { status: 401, headers: corsHeaders, body: { error: 'Invalid 4-digit PIN or inactive waiter' } };
    }

    WAITER_LOGIN_ATTEMPTS.delete(clientIp);
    const token = createAdminToken(undefined, 'waiter', env, {
      waiterId: String(waiter.id),
      waiterName: String(waiter.name),
      assignedSectionId: waiter.assigned_section_id ? String(waiter.assigned_section_id) : null
    });
    return {
      status: 200,
      headers: corsHeaders,
      body: {
        success: true,
        token,
        waiter: {
          id: String(waiter.id),
          name: String(waiter.name),
          assigned_section_id: waiter.assigned_section_id || null
        }
      }
    };
  }

  const requestLike = req && req.headers
    ? req
    : { headers: { get: (k) => getHeader(headers, k) } };

  const allowedRoles = WAITER_ALLOWED_ACTIONS.has(action)
    ? ['waiter', 'admin', 'owner']
    : ['admin', 'owner'];
  const auth = verifyAdminToken(requestLike, env, allowedRoles);
  if (!auth || !auth.valid) {
    return {
      status: 401,
      headers: corsHeaders,
      body: { error: auth?.error || 'Unauthorized session token' }
    };
  }

  try {
    switch (action) {
      case 'bootstrap':
      case 'get_state': {
        const state = await loadDineInBootstrap(sb);
        return { status: 200, headers: corsHeaders, body: state };
      }

      case 'save_section': {
        const raw = body?.section && typeof body.section === 'object' ? body.section : body;
        const id = raw?.id ? String(raw.id).trim() : null;
        const name = String(raw?.name || '').trim().slice(0, 60);
        if (!name) {
          return { status: 400, headers: corsHeaders, body: { error: 'Section name is required' } };
        }
        const description = raw?.description !== undefined && raw?.description !== null
          ? String(raw.description).trim().slice(0, 200)
          : null;
        const sortOrder = Number.isFinite(Number(raw?.sort_order ?? raw?.sortOrder))
          ? Math.max(0, Math.round(Number(raw.sort_order ?? raw.sortOrder)))
          : 0;
        const isActive = (raw?.is_active ?? raw?.isActive) !== false;

        let res;
        if (id) {
          res = await sb
            .from('dine_in_sections')
            .update({ name, description, sort_order: sortOrder, is_active: isActive })
            .eq('id', id)
            .select('*')
            .single();
        } else {
          res = await sb
            .from('dine_in_sections')
            .insert([{ name, description, sort_order: sortOrder, is_active: isActive }])
            .select('*')
            .single();
        }
        if (res.error) {
          if (isMissingDineInTableError(res.error)) return normalizeMissingTableResponse(corsHeaders);
          if (res.error.code === '23505') {
            return { status: 409, headers: corsHeaders, body: { error: `Section "${name}" already exists` } };
          }
          throw res.error;
        }
        return { status: 200, headers: corsHeaders, body: { success: true, section: res.data } };
      }

      case 'delete_section': {
        const id = String(body?.id || '').trim();
        if (!id) {
          return { status: 400, headers: corsHeaders, body: { error: 'Section ID is required' } };
        }
        const { data: sectionTables, error: tErr } = await sb
          .from('dine_in_tables')
          .select('id, status')
          .eq('section_id', id);
        if (tErr) {
          if (isMissingDineInTableError(tErr)) return normalizeMissingTableResponse(corsHeaders);
          throw tErr;
        }
        const busy = (sectionTables || []).some(t => t.status === 'occupied' || t.status === 'billed');
        if (busy) {
          return { status: 409, headers: corsHeaders, body: { error: 'Settle or clear all active tables in this section before deleting it' } };
        }
        const { error: delErr } = await sb.from('dine_in_sections').delete().eq('id', id);
        if (delErr) throw delErr;
        return { status: 200, headers: corsHeaders, body: { success: true, id } };
      }

      case 'save_table': {
        const raw = body?.table && typeof body.table === 'object' ? body.table : body;
        const id = raw?.id ? String(raw.id).trim() : null;
        const sectionId = String(raw?.section_id ?? raw?.sectionId ?? '').trim();
        const tableNumber = String(raw?.table_number ?? raw?.tableNumber ?? '').trim().slice(0, 24);
        const capacity = Math.max(1, Math.min(40, Math.round(Number(raw?.capacity) || 4)));
        const sortOrder = Number.isFinite(Number(raw?.sort_order ?? raw?.sortOrder))
          ? Math.max(0, Math.round(Number(raw.sort_order ?? raw.sortOrder)))
          : 0;
        const isActive = (raw?.is_active ?? raw?.isActive) !== false;

        if (!sectionId) {
          return { status: 400, headers: corsHeaders, body: { error: 'Floor section is required' } };
        }
        if (!tableNumber) {
          return { status: 400, headers: corsHeaders, body: { error: 'Table number / label is required' } };
        }

        if (id) {
          const { data: existingTbl, error: lookupErr } = await sb
            .from('dine_in_tables')
            .select('*')
            .eq('id', id)
            .maybeSingle();
          if (lookupErr) {
            if (isMissingDineInTableError(lookupErr)) return normalizeMissingTableResponse(corsHeaders);
            throw lookupErr;
          }
          if (!existingTbl) {
            return { status: 404, headers: corsHeaders, body: { error: 'Table not found' } };
          }
          if ((existingTbl.status === 'occupied' || existingTbl.status === 'billed') && !isActive) {
            return { status: 409, headers: corsHeaders, body: { error: 'Cannot disable an occupied or billed table' } };
          }
          const { data: updated, error: updErr } = await sb
            .from('dine_in_tables')
            .update({
              section_id: sectionId,
              table_number: tableNumber,
              capacity,
              sort_order: sortOrder,
              is_active: isActive
            })
            .eq('id', id)
            .select('*')
            .single();
          if (updErr) {
            if (updErr.code === '23505') {
              return { status: 409, headers: corsHeaders, body: { error: `Table "${tableNumber}" already exists` } };
            }
            throw updErr;
          }
          if (existingTbl.active_session_id && existingTbl.table_number !== tableNumber) {
            await sb.from('dine_in_sessions').update({ table_label: tableNumber }).eq('id', existingTbl.active_session_id);
          }
          return { status: 200, headers: corsHeaders, body: { success: true, table: updated } };
        }

        const { data: inserted, error: insErr } = await sb
          .from('dine_in_tables')
          .insert([{
            section_id: sectionId,
            table_number: tableNumber,
            capacity,
            status: 'free',
            sort_order: sortOrder,
            is_active: isActive
          }])
          .select('*')
          .single();
        if (insErr) {
          if (isMissingDineInTableError(insErr)) return normalizeMissingTableResponse(corsHeaders);
          if (insErr.code === '23505') {
            return { status: 409, headers: corsHeaders, body: { error: `Table "${tableNumber}" already exists` } };
          }
          throw insErr;
        }
        return { status: 200, headers: corsHeaders, body: { success: true, table: inserted } };
      }

      case 'delete_table': {
        const id = String(body?.id || '').trim();
        if (!id) {
          return { status: 400, headers: corsHeaders, body: { error: 'Table ID is required' } };
        }
        const { data: existingTbl, error: lookupErr } = await sb
          .from('dine_in_tables')
          .select('id, status, active_session_id')
          .eq('id', id)
          .maybeSingle();
        if (lookupErr) {
          if (isMissingDineInTableError(lookupErr)) return normalizeMissingTableResponse(corsHeaders);
          throw lookupErr;
        }
        if (!existingTbl) {
          return { status: 404, headers: corsHeaders, body: { error: 'Table not found' } };
        }
        if (existingTbl.status !== 'free' || existingTbl.active_session_id) {
          return { status: 409, headers: corsHeaders, body: { error: 'Cannot delete an occupied or billed table' } };
        }
        const { error: delErr } = await sb.from('dine_in_tables').delete().eq('id', id);
        if (delErr) throw delErr;
        return { status: 200, headers: corsHeaders, body: { success: true, id } };
      }

      // ------------------------------------------------------------------
      // Phase 1.5: Standalone Dine-In Categories & Menu Items + Copy Engine
      // ------------------------------------------------------------------
      case 'save_dinein_category': {
        const raw = body?.category && typeof body.category === 'object' ? body.category : body;
        const id = raw?.id ? String(raw.id).trim() : null;
        let payload;
        try {
          payload = sanitizeDineInCategoryPayload(raw);
        } catch (err) {
          return { status: 400, headers: corsHeaders, body: { error: err.message } };
        }
        const nowIso = new Date().toISOString();
        const res = id
          ? await sb.from('dine_in_categories').update({ ...payload, updated_at: nowIso }).eq('id', id).select('*').single()
          : await sb.from('dine_in_categories').insert([{ ...payload, source_delivery_category_id: null, created_at: nowIso, updated_at: nowIso }]).select('*').single();

        if (res.error) {
          if (isMissingDineInTableError(res.error)) return normalizeMissingMenuMigrationResponse(corsHeaders);
          throw res.error;
        }
        return { status: 200, headers: corsHeaders, body: { success: true, category: res.data } };
      }

      case 'delete_dinein_category': {
        const id = String(body?.id || '').trim();
        if (!id) {
          return { status: 400, headers: corsHeaders, body: { error: 'Category ID is required' } };
        }
        const nowIso = new Date().toISOString();
        const { error: unlinkErr } = await sb
          .from('dine_in_menu_items')
          .update({ category_id: null, updated_at: nowIso })
          .eq('category_id', id);
        if (unlinkErr) {
          if (isMissingDineInTableError(unlinkErr)) return normalizeMissingMenuMigrationResponse(corsHeaders);
          throw unlinkErr;
        }
        const { error: delErr } = await sb.from('dine_in_categories').delete().eq('id', id);
        if (delErr) throw delErr;
        return { status: 200, headers: corsHeaders, body: { success: true, id } };
      }

      case 'reorder_dinein_categories': {
        const items = Array.isArray(body?.items)
          ? body.items
          : (Array.isArray(body?.orderedIds) ? body.orderedIds.map((id, i) => ({ id, sort_order: i + 1 })) : []);
        const nowIso = new Date().toISOString();
        let updatedCount = 0;
        for (let i = 0; i < items.length; i++) {
          const entry = items[i];
          const id = String(entry?.id || '').trim();
          if (!id) continue;
          const sortOrder = Number.isFinite(Number(entry?.sort_order ?? entry?.sortOrder))
            ? Math.max(0, Math.round(Number(entry.sort_order ?? entry.sortOrder)))
            : i + 1;
          const { error } = await sb
            .from('dine_in_categories')
            .update({ sort_order: sortOrder, updated_at: nowIso })
            .eq('id', id);
          if (error) {
            if (isMissingDineInTableError(error)) return normalizeMissingMenuMigrationResponse(corsHeaders);
            throw error;
          }
          updatedCount += 1;
        }
        return { status: 200, headers: corsHeaders, body: { success: true, updatedCount } };
      }

      case 'save_dinein_item': {
        const raw = body?.item && typeof body.item === 'object' ? body.item : body;
        const id = raw?.id ? String(raw.id).trim() : null;
        let payload;
        try {
          payload = sanitizeDineInItemPayload(raw);
        } catch (err) {
          return { status: 400, headers: corsHeaders, body: { error: err.message } };
        }
        const nowIso = new Date().toISOString();
        const itemPayload = { ...payload, updated_at: nowIso };
        if (itemPayload.is_available !== false) {
          itemPayload.stock_out_date = null;
          itemPayload.stock_out_mode = null;
        }
        let res = id
          ? await sb.from('dine_in_menu_items').update(itemPayload).eq('id', id).select('*').single()
          : await sb.from('dine_in_menu_items').insert([{ ...itemPayload, source_delivery_item_id: null, source_delivery_price: null, created_at: nowIso }]).select('*').single();
        if (res.error && isMissingRpcOrColumnError(res.error)) {
          delete itemPayload.stock_out_date;
          delete itemPayload.stock_out_mode;
          res = id
            ? await sb.from('dine_in_menu_items').update(itemPayload).eq('id', id).select('*').single()
            : await sb.from('dine_in_menu_items').insert([{ ...itemPayload, source_delivery_item_id: null, source_delivery_price: null, created_at: nowIso }]).select('*').single();
        }

        if (res.error) {
          if (isMissingDineInTableError(res.error)) return normalizeMissingMenuMigrationResponse(corsHeaders);
          throw res.error;
        }
        return { status: 200, headers: corsHeaders, body: { success: true, item: res.data } };
      }

      case 'delete_dinein_item': {
        const id = String(body?.id || '').trim();
        if (!id) {
          return { status: 400, headers: corsHeaders, body: { error: 'Dish ID is required' } };
        }
        const { error } = await sb.from('dine_in_menu_items').delete().eq('id', id);
        if (error) {
          if (isMissingDineInTableError(error)) return normalizeMissingMenuMigrationResponse(corsHeaders);
          throw error;
        }
        return { status: 200, headers: corsHeaders, body: { success: true, id } };
      }

      case 'reorder_dinein_items': {
        const items = Array.isArray(body?.items)
          ? body.items
          : (Array.isArray(body?.orderedIds) ? body.orderedIds.map((id, i) => ({ id, sort_order: i + 1 })) : []);
        const nowIso = new Date().toISOString();
        let updatedCount = 0;
        for (let i = 0; i < items.length; i++) {
          const entry = items[i];
          const id = String(entry?.id || '').trim();
          if (!id) continue;
          const sortOrder = Number.isFinite(Number(entry?.sort_order ?? entry?.sortOrder))
            ? Math.max(0, Math.round(Number(entry.sort_order ?? entry.sortOrder)))
            : i + 1;
          const { error } = await sb
            .from('dine_in_menu_items')
            .update({ sort_order: sortOrder, updated_at: nowIso })
            .eq('id', id);
          if (error) {
            if (isMissingDineInTableError(error)) return normalizeMissingMenuMigrationResponse(corsHeaders);
            throw error;
          }
          updatedCount += 1;
        }
        return { status: 200, headers: corsHeaders, body: { success: true, updatedCount } };
      }

      case 'copy_menu_from_delivery': {
        const mode = String(body?.mode || 'merge').trim().toLowerCase() === 'replace' ? 'replace' : 'merge';
        const source = String(body?.source || 'delivery').trim().toLowerCase();
        if (source !== 'delivery') {
          return { status: 400, headers: corsHeaders, body: { error: `Unsupported copy source: ${source}` } };
        }

        const [srcCatRes, srcDishRes, exCatRes, exItemRes, ovRes] = await Promise.all([
          sb.from('categories').select('*').order('sort_order', { ascending: true }),
          sb.from('dishes').select('*').order('sort_order', { ascending: true }),
          sb.from('dine_in_categories').select('*').order('sort_order', { ascending: true }),
          sb.from('dine_in_menu_items').select('*').order('sort_order', { ascending: true }),
          sb.from('dine_in_menu_overrides').select('*')
        ]);

        const diErr = exCatRes.error || exItemRes.error;
        if (diErr) {
          if (isMissingDineInTableError(diErr)) return normalizeMissingMenuMigrationResponse(corsHeaders);
          throw diErr;
        }
        if (srcCatRes.error) throw srcCatRes.error;
        if (srcDishRes.error) throw srcDishRes.error;

        const overridesByDishId = new Map(
          (Array.isArray(ovRes.data) ? ovRes.data : []).map(o => [String(o.menu_item_id), o])
        );

        const plan = buildMenuClonePlan({
          sourceCategories: Array.isArray(srcCatRes.data) ? srcCatRes.data : [],
          sourceItems: Array.isArray(srcDishRes.data) ? srcDishRes.data : [],
          existingCategories: Array.isArray(exCatRes.data) ? exCatRes.data : [],
          existingItems: Array.isArray(exItemRes.data) ? exItemRes.data : [],
          mode,
          sourceType: 'delivery',
          overridesByDishId
        });

        if (plan.clearExisting) {
          const { error: clrItemErr } = await sb.from('dine_in_menu_items').delete().not('id', 'is', null);
          if (clrItemErr) throw clrItemErr;
          const { error: clrCatErr } = await sb.from('dine_in_categories').delete().not('id', 'is', null);
          if (clrCatErr) throw clrCatErr;
        }

        const catBySourceKey = new Map(plan.existingCategoryBySourceKey);
        const nowIso = new Date().toISOString();
        let categoriesAdded = 0;

        if (plan.categoriesToInsert.length > 0) {
          const catPayloads = plan.categoriesToInsert.map(({ _tempSourceKeys, ...row }) => ({
            ...row,
            created_at: nowIso,
            updated_at: nowIso
          }));
          const { data: insertedCats, error: insCatErr } = await sb
            .from('dine_in_categories')
            .insert(catPayloads)
            .select('*');
          if (insCatErr) throw insCatErr;

          const insertedList = Array.isArray(insertedCats) ? insertedCats : [];
          categoriesAdded = insertedList.length;
          for (let i = 0; i < plan.categoriesToInsert.length; i++) {
            const createdRow = insertedList[i];
            if (!createdRow) continue;
            for (const key of plan.categoriesToInsert[i]._tempSourceKeys || []) {
              catBySourceKey.set(key, createdRow);
            }
          }
        }

        let itemsAdded = 0;
        if (plan.itemsToInsert.length > 0) {
          const itemPayloads = plan.itemsToInsert.map(({ _sourceCategoryKey, ...row }) => {
            const matchedCat = _sourceCategoryKey ? catBySourceKey.get(_sourceCategoryKey) : null;
            return {
              ...row,
              category_id: matchedCat?.id || null,
              created_at: nowIso,
              updated_at: nowIso
            };
          });
          for (let i = 0; i < itemPayloads.length; i += 100) {
            const chunk = itemPayloads.slice(i, i + 100);
            const { data: insChunk, error: insItemErr } = await sb
              .from('dine_in_menu_items')
              .insert(chunk)
              .select('*');
            if (insItemErr) throw insItemErr;
            itemsAdded += Array.isArray(insChunk) ? insChunk.length : chunk.length;
          }
        }

        const [freshCatsRes, freshItemsRes] = await Promise.all([
          sb.from('dine_in_categories').select('*').order('sort_order', { ascending: true }).order('created_at', { ascending: true }),
          sb.from('dine_in_menu_items').select('*').order('sort_order', { ascending: true }).order('created_at', { ascending: true })
        ]);
        if (freshCatsRes.error) throw freshCatsRes.error;
        if (freshItemsRes.error) throw freshItemsRes.error;

        return {
          status: 200,
          headers: corsHeaders,
          body: {
            success: true,
            mode: plan.mode,
            categoriesAdded,
            itemsAdded,
            itemsSkipped: plan.skippedItems,
            dineInCategories: Array.isArray(freshCatsRes.data) ? freshCatsRes.data : [],
            dineInMenuItems: Array.isArray(freshItemsRes.data) ? freshItemsRes.data : []
          }
        };
      }

      // Legacy Phase 1 override actions preserved for backward compatibility
      case 'save_menu_override': {
        const raw = body?.override && typeof body.override === 'object' ? body.override : body;
        const menuItemId = String(raw?.menu_item_id ?? raw?.menuItemId ?? '').trim();
        if (!menuItemId) {
          return { status: 400, headers: corsHeaders, body: { error: 'menu_item_id is required' } };
        }
        const rawPrice = raw?.dine_in_price ?? raw?.dineInPrice;
        let dineInPrice = null;
        if (rawPrice !== null && rawPrice !== undefined && String(rawPrice).trim() !== '') {
          const parsed = Number(rawPrice);
          if (!Number.isFinite(parsed) || parsed < 0) {
            return { status: 400, headers: corsHeaders, body: { error: 'Dine-In price must be a non-negative number' } };
          }
          dineInPrice = round2(parsed);
        }
        const isAvailable = (raw?.is_available_dine_in ?? raw?.isAvailableDineIn) !== false;
        const kotStation = normalizeKotStation(raw?.kot_station ?? raw?.kotStation);
        const nowIso = new Date().toISOString();

        const { data, error } = await sb
          .from('dine_in_menu_overrides')
          .upsert([{
            menu_item_id: menuItemId,
            dine_in_price: dineInPrice,
            is_available_dine_in: isAvailable,
            kot_station: kotStation,
            updated_at: nowIso
          }], { onConflict: 'menu_item_id' })
          .select('*')
          .single();
        if (error) {
          if (isMissingDineInTableError(error)) return normalizeMissingTableResponse(corsHeaders);
          throw error;
        }
        return { status: 200, headers: corsHeaders, body: { success: true, override: data } };
      }

      case 'sync_all_prices_from_delivery': {
        const nowIso = new Date().toISOString();
        const { data, error } = await sb
          .from('dine_in_menu_overrides')
          .update({ dine_in_price: null, updated_at: nowIso })
          .not('dine_in_price', 'is', null)
          .select('*');
        if (error) {
          if (isMissingDineInTableError(error)) return normalizeMissingTableResponse(corsHeaders);
          throw error;
        }
        return {
          status: 200,
          headers: corsHeaders,
          body: { success: true, updatedCount: Array.isArray(data) ? data.length : 0 }
        };
      }

      case 'save_charge_settings': {
        const rawSettings = body?.settings && typeof body.settings === 'object' ? body.settings : body;
        const cleanSettings = sanitizeDineInChargeSettings(rawSettings);
        const payload = {
          ...cleanSettings,
          id: 1,
          updated_at: new Date().toISOString()
        };
        const { data, error } = await sb
          .from('dine_in_charge_settings')
          .upsert([payload], { onConflict: 'id' })
          .select('*')
          .single();
        if (error) {
          if (isMissingDineInTableError(error)) return normalizeMissingTableResponse(corsHeaders);
          throw error;
        }
        const savedSettings = sanitizeDineInChargeSettings(data || payload);

        const { data: openSessions } = await sb
          .from('dine_in_sessions')
          .select('*')
          .eq('status', 'open');
        if (Array.isArray(openSessions) && openSessions.length > 0) {
          for (const ses of openSessions) {
            try {
              await recomputeSessionTotals(sb, ses, savedSettings);
            } catch {}
          }
        }

        return { status: 200, headers: corsHeaders, body: { success: true, settings: savedSettings } };
      }

      case 'fire_kot': {
        const tableId = String(body?.tableId ?? body?.table_id ?? '').trim();
        const rawItems = Array.isArray(body?.items) ? body.items : [];
        if (!tableId || rawItems.length === 0) {
          return { status: 400, headers: corsHeaders, body: { error: 'Table ID and at least one order item are required' } };
        }

        const { data: table, error: tErr } = await sb
          .from('dine_in_tables')
          .select('*')
          .eq('id', tableId)
          .maybeSingle();
        if (tErr) {
          if (isMissingDineInTableError(tErr)) return normalizeMissingTableResponse(corsHeaders);
          throw tErr;
        }
        if (!table) {
          return { status: 404, headers: corsHeaders, body: { error: 'Table not found' } };
        }
        if (table.is_active === false) {
          return { status: 409, headers: corsHeaders, body: { error: 'Table is currently disabled' } };
        }

        const cfgRes = await fetchChargeSettings(sb);
        if (cfgRes.migrationRequired) return normalizeMissingTableResponse(corsHeaders);
        const chargeSettings = cfgRes.settings;

        const { normalizedItems, overridesById } = await resolveKotItemsAuthoritatively(sb, rawItems);

        let session = null;
        if (table.active_session_id) {
          const { data: existingSes, error: sErr } = await sb
            .from('dine_in_sessions')
            .select('*')
            .eq('id', table.active_session_id)
            .maybeSingle();
          if (sErr) throw sErr;
          if (existingSes && (existingSes.status === 'open' || existingSes.status === 'billed')) {
            session = existingSes;
            const nextRound = Math.max(0, Number(existingSes.current_round || 0)) + 1;
            const { error: updSesErr } = await sb
              .from('dine_in_sessions')
              .update({ status: 'open', current_round: nextRound, last_kot_at: new Date().toISOString() })
              .eq('id', existingSes.id);
            if (!updSesErr) {
              session = { ...existingSes, status: 'open', current_round: nextRound };
            } else if (existingSes.status === 'billed') {
              await sb.from('dine_in_sessions').update({ status: 'open' }).eq('id', existingSes.id);
              session = { ...existingSes, status: 'open' };
            }
          }
        }

        if (!session) {
          const waiveOnOpen = Boolean(body?.serviceChargeWaived) && chargeSettings.service_charge_removable;
          const { data: createdSes, error: cErr } = await sb
            .from('dine_in_sessions')
            .insert([{
              table_id: table.id,
              table_label: table.table_number,
              status: 'open',
              service_charge_waived: waiveOnOpen,
              service_charge_removed: waiveOnOpen
            }])
            .select('*')
            .single();
          if (cErr) throw cErr;
          session = createdSes;
        }

        const roundNum = Math.max(1, Number(session.current_round || 1));
        const grouped = groupKotItemsByStation(normalizedItems, overridesById);
        const createdBatches = [];
        const createdItems = [];

        for (const [station, stationItems] of grouped.entries()) {
          const { data: batchRow, error: bErr } = await sb
            .from('dine_in_kot_batches')
            .insert([{
              session_id: session.id,
              station: DINE_IN_STATIONS.includes(station) ? station : 'Main Kitchen',
              batch_type: 'new',
              status: 'pending'
            }])
            .select('*')
            .single();
          if (bErr) throw bErr;
          createdBatches.push(batchRow);

          const baseItemRows = stationItems.map(it => ({
            kot_batch_id: batchRow.id,
            session_id: session.id,
            menu_item_id: it.menu_item_id,
            item_name: it.item_name,
            unit_price: it.unit_price,
            qty: it.qty,
            notes: it.notes,
            is_voided: false
          }));
          const kdsItemRows = baseItemRows.map((row, idx) => ({
            ...row,
            kot_station: stationItems[idx].station,
            round_number: roundNum,
            item_status: 'pending'
          }));

          let insRes = await sb.from('dine_in_kot_items').insert(kdsItemRows).select('*');
          if (insRes.error && isMissingRpcOrColumnError(insRes.error)) {
            insRes = await sb.from('dine_in_kot_items').insert(baseItemRows).select('*');
          }
          if (insRes.error) throw insRes.error;
          createdItems.push(...(insRes.data || []));
        }

        const { session: updatedSession, bill, items: allSessionItems } = await recomputeSessionTotals(sb, session, chargeSettings);

        const { data: updatedTable, error: updTblErr } = await sb
          .from('dine_in_tables')
          .update({ status: 'occupied', active_session_id: session.id })
          .eq('id', table.id)
          .select('*')
          .single();
        if (updTblErr) throw updTblErr;

        return {
          status: 200,
          headers: corsHeaders,
          body: {
            success: true,
            table: updatedTable,
            session: updatedSession,
            bill,
            createdBatches,
            createdItems,
            allItems: allSessionItems
          }
        };
      }

      case 'void_kot_item': {
        const itemId = String(body?.itemId ?? body?.item_id ?? '').trim();
        const sessionId = String(body?.sessionId ?? body?.session_id ?? '').trim();
        if (!itemId || !sessionId) {
          return { status: 400, headers: corsHeaders, body: { error: 'itemId and sessionId are required' } };
        }
        const { data: ses, error: sErr } = await sb
          .from('dine_in_sessions')
          .select('*')
          .eq('id', sessionId)
          .maybeSingle();
        if (sErr) throw sErr;
        if (!ses || !['open', 'billed'].includes(ses.status)) {
          return { status: 409, headers: corsHeaders, body: { error: 'Active session not found' } };
        }
        const { error: vErr } = await sb
          .from('dine_in_kot_items')
          .update({ is_voided: true })
          .eq('id', itemId)
          .eq('session_id', sessionId);
        if (vErr) throw vErr;

        const cfgRes = await fetchChargeSettings(sb);
        const { session: updatedSession, bill, items } = await recomputeSessionTotals(sb, ses, cfgRes.settings);
        return { status: 200, headers: corsHeaders, body: { success: true, session: updatedSession, bill, items } };
      }

      case 'toggle_service_charge': {
        const sessionId = String(body?.sessionId ?? body?.session_id ?? '').trim();
        if (!sessionId) {
          return { status: 400, headers: corsHeaders, body: { error: 'sessionId is required' } };
        }
        const cfgRes = await fetchChargeSettings(sb);
        if (!cfgRes.settings.service_charge_removable) {
          return { status: 403, headers: corsHeaders, body: { error: 'Service Charge removal is locked in GST & Charges settings' } };
        }
        const { data: ses, error: sErr } = await sb
          .from('dine_in_sessions')
          .select('*')
          .eq('id', sessionId)
          .maybeSingle();
        if (sErr) throw sErr;
        if (!ses || !['open', 'billed'].includes(ses.status)) {
          return { status: 404, headers: corsHeaders, body: { error: 'Active session not found' } };
        }
        const waived = body?.waived !== undefined
          ? Boolean(body.waived)
          : !Boolean(ses.service_charge_removed || ses.service_charge_waived);
        const { data: patchedSes, error: pErr } = await sb
          .from('dine_in_sessions')
          .update({ service_charge_waived: waived, service_charge_removed: waived })
          .eq('id', sessionId)
          .select('*')
          .single();
        if (pErr) throw pErr;
        const { session: updatedSession, bill } = await recomputeSessionTotals(
          sb,
          patchedSes || { ...ses, service_charge_waived: waived, service_charge_removed: waived },
          cfgRes.settings
        );
        return { status: 200, headers: corsHeaders, body: { success: true, session: updatedSession, bill } };
      }

      case 'generate_bill': {
        const sessionId = String(body?.sessionId ?? body?.session_id ?? '').trim();
        const tableId = String(body?.tableId ?? body?.table_id ?? '').trim();
        if (!sessionId && !tableId) {
          return { status: 400, headers: corsHeaders, body: { error: 'sessionId or tableId is required' } };
        }
        const sesQuery = sessionId
          ? sb.from('dine_in_sessions').select('*').eq('id', sessionId).maybeSingle()
          : sb.from('dine_in_sessions').select('*').eq('table_id', tableId).in('status', ['open', 'billed']).maybeSingle();
        const { data: ses, error: sErr } = await sesQuery;
        if (sErr) {
          if (isMissingDineInTableError(sErr)) return normalizeMissingTableResponse(corsHeaders);
          throw sErr;
        }
        if (!ses || !['open', 'billed'].includes(ses.status)) {
          return { status: 404, headers: corsHeaders, body: { error: 'No active table session to bill' } };
        }

        const cfgRes = await fetchChargeSettings(sb);
        const { data: sesItems, error: iErr } = await sb
          .from('dine_in_kot_items')
          .select('*')
          .eq('session_id', ses.id);
        if (iErr) throw iErr;
        const activeItems = (sesItems || []).filter(i => !i.is_voided && normalizeKotItemStatus(i.item_status) !== 'cancelled');
        if (activeItems.length === 0) {
          return { status: 400, headers: corsHeaders, body: { error: 'Fire at least one KOT item before generating a bill' } };
        }

        const resolved = await resolveDiscountAndWaiver(activeItems, cfgRes.settings, body, ses);

        if (typeof sb.rpc === 'function') {
          const { data: rpcData, error: rpcErr } = await sb.rpc('generate_dine_in_bill', {
            p_session_id: ses.id,
            p_discount_amount: resolved.discountAmount,
            p_discount_reason: resolved.discountReason,
            p_remove_service_charge: resolved.removeSc
          });
          if (!rpcErr && rpcData?.session) {
            const bill = calculateDineInBill(activeItems, cfgRes.settings, {
              serviceChargeWaived: resolved.removeSc,
              discountAmount: resolved.discountAmount
            });
            let updatedTable = null;
            if (rpcData.session.table_id) {
              const { data: tRow } = await sb
                .from('dine_in_tables')
                .select('*')
                .eq('id', rpcData.session.table_id)
                .maybeSingle();
              updatedTable = tRow || null;
            }
            return {
              status: 200,
              headers: corsHeaders,
              body: {
                success: true,
                session: rpcData.session,
                table: updatedTable,
                bill,
                items: Array.isArray(rpcData.items) ? rpcData.items : activeItems
              }
            };
          }
          if (rpcErr && !isMissingRpcOrColumnError(rpcErr)) {
            throw rpcErr;
          }
        }

        const fallback = await runGenerateBillFallback(sb, ses, cfgRes.settings, resolved);
        return {
          status: 200,
          headers: corsHeaders,
          body: { success: true, ...fallback }
        };
      }

      case 'settle_session': {
        const sessionId = String(body?.sessionId ?? body?.session_id ?? '').trim();
        const tableId = String(body?.tableId ?? body?.table_id ?? '').trim();
        const paymentMode = String(body?.paymentMode ?? body?.payment_mode ?? 'cash').trim().toLowerCase();
        if (!['cash', 'upi', 'split', 'card'].includes(paymentMode)) {
          return { status: 400, headers: corsHeaders, body: { error: 'Valid paymentMode (cash, upi, split, card) is required' } };
        }

        const sesQuery = sessionId
          ? sb.from('dine_in_sessions').select('*').eq('id', sessionId).maybeSingle()
          : sb.from('dine_in_sessions').select('*').eq('table_id', tableId).in('status', ['open', 'billed']).maybeSingle();
        const { data: ses, error: sErr } = await sesQuery;
        if (sErr) {
          if (isMissingDineInTableError(sErr)) return normalizeMissingTableResponse(corsHeaders);
          throw sErr;
        }
        if (!ses || !['open', 'billed'].includes(ses.status)) {
          return { status: 404, headers: corsHeaders, body: { error: 'No active table session to settle' } };
        }

        const cfgRes = await fetchChargeSettings(sb);
        const { data: sesItems, error: iErr } = await sb
          .from('dine_in_kot_items')
          .select('*')
          .eq('session_id', ses.id);
        if (iErr) throw iErr;
        const activeItems = (sesItems || []).filter(i => !i.is_voided && normalizeKotItemStatus(i.item_status) !== 'cancelled');
        const resolved = await resolveDiscountAndWaiver(activeItems, cfgRes.settings, body, ses);

        const bill = calculateDineInBill(activeItems, cfgRes.settings, {
          serviceChargeWaived: resolved.removeSc,
          discountAmount: resolved.discountAmount
        });

        let paymentSplit = null;
        if (paymentMode === 'split') {
          const rawSplit = body?.paymentSplit || body?.paymentDetails || body;
          const cashAmt = round2(Math.max(0, Number(rawSplit?.cash ?? rawSplit?.cashAmount ?? 0) || 0));
          const hasExplicitUpi = rawSplit?.upi !== undefined || rawSplit?.upiAmount !== undefined;
          const upiAmt = hasExplicitUpi
            ? round2(Math.max(0, Number(rawSplit?.upi ?? rawSplit?.upiAmount ?? 0) || 0))
            : round2(Math.max(0, bill.grandTotal - cashAmt));
          if (Math.abs(round2(cashAmt + upiAmt) - bill.grandTotal) > 0.01) {
            return {
              status: 400,
              headers: corsHeaders,
              body: {
                error: `Split amounts (Cash ₹${cashAmt.toFixed(2)} + UPI ₹${upiAmt.toFixed(2)}) must equal Grand Total (₹${bill.grandTotal.toFixed(2)})`
              }
            };
          }
          paymentSplit = { cash: cashAmt, upi: upiAmt, cashAmount: cashAmt, upiAmount: upiAmt };
        }

        if (typeof sb.rpc === 'function') {
          // Ensure latest cashier discount/waiver is reflected on session before RPC settles
          const hasCustomBillAdjustments =
            body?.discountAmount !== undefined ||
            body?.discountType !== undefined ||
            body?.removeServiceCharge !== undefined ||
            body?.serviceChargeWaived !== undefined;

          if (hasCustomBillAdjustments) {
            const { error: genErr } = await sb.rpc('generate_dine_in_bill', {
              p_session_id: ses.id,
              p_discount_amount: resolved.discountAmount,
              p_discount_reason: resolved.discountReason,
              p_remove_service_charge: resolved.removeSc
            });
            if (genErr && !isMissingRpcOrColumnError(genErr)) throw genErr;
          }

          const { data: rpcData, error: rpcErr } = await sb.rpc('settle_dine_in_bill', {
            p_session_id: ses.id,
            p_payment_mode: paymentMode,
            p_payment_split: paymentSplit
          });
          if (!rpcErr && rpcData?.session) {
            return {
              status: 200,
              headers: corsHeaders,
              body: {
                success: true,
                session: rpcData.session,
                table: rpcData.table || null,
                bill,
                items: activeItems
              }
            };
          }
          if (rpcErr && !isMissingRpcOrColumnError(rpcErr)) {
            throw rpcErr;
          }
        }

        const fallback = await runSettleSessionFallback(sb, ses, tableId, cfgRes.settings, {
          paymentMode,
          paymentSplit,
          ...resolved
        });
        return {
          status: 200,
          headers: corsHeaders,
          body: { success: true, ...fallback }
        };
      }

      case 'list_settled_bills': {
        const dateFilter = String(body?.dateFilter || 'today').trim().toLowerCase();
        const customDate = String(body?.customDate || '').trim();
        const bounds = getIstDayBoundsIso(dateFilter, customDate);
        const sessions = await fetchSettledSessionsInBounds(sb, bounds);
        const sessionIds = sessions.map(s => s.id).filter(Boolean);
        const itemsBySession = await fetchItemsGroupedBySessionIds(sb, sessionIds);
        return {
          status: 200,
          headers: corsHeaders,
          body: {
            success: true,
            dateKey: bounds.dateKey,
            sessions,
            itemsBySession
          }
        };
      }

      case 'owner_report_audit': {
        const bounds = parseDineInAuditBounds(upperMethod, requestUrl, body);
        const audit = await fetchSettledSessionsForAudit(sb, bounds);
        return {
          status: 200,
          headers: corsHeaders,
          body: {
            success: true,
            readOnly: true,
            channel: 'dine_in',
            migrationRequired: audit.migrationRequired,
            allTime: bounds.allTime,
            startIso: bounds.startIso,
            endIso: bounds.endIso,
            sessions: audit.sessions,
            itemsBySession: audit.itemsBySession
          }
        };
      }

      case 'get_session_receipt': {
        const sessionId = String(body?.sessionId ?? body?.session_id ?? '').trim();
        if (!sessionId) {
          return { status: 400, headers: corsHeaders, body: { error: 'sessionId is required' } };
        }
        const [{ data: ses, error: sErr }, cfgRes, { data: sesItems, error: iErr }] = await Promise.all([
          sb.from('dine_in_sessions').select('*').eq('id', sessionId).maybeSingle(),
          fetchChargeSettings(sb),
          sb.from('dine_in_kot_items').select('*').eq('session_id', sessionId)
        ]);
        if (sErr) throw sErr;
        if (iErr) throw iErr;
        if (!ses) {
          return { status: 404, headers: corsHeaders, body: { error: 'Session not found' } };
        }
        const activeItems = (sesItems || []).filter(i => !i.is_voided && normalizeKotItemStatus(i.item_status) !== 'cancelled');
        const bill = calculateDineInBill(activeItems, cfgRes.settings, {
          serviceChargeWaived: Boolean(ses.service_charge_removed || ses.service_charge_waived),
          discountAmount: Number(ses.discount_amount || 0)
        });
        return {
          status: 200,
          headers: corsHeaders,
          body: {
            success: true,
            session: ses,
            items: activeItems,
            bill,
            chargeSettings: cfgRes.settings
          }
        };
      }

      // ------------------------------------------------------------------
      // Phase 2: Waiters CRUD (Admin), Waiter Floor Portal, & Kitchen-In KDS
      // ------------------------------------------------------------------
      case 'save_waiter': {
        const raw = body?.waiter && typeof body.waiter === 'object' ? body.waiter : body;
        const id = raw?.id ? String(raw.id).trim() : null;
        const name = String(raw?.name || '').trim().slice(0, 60);
        const pinCode = String(raw?.pin_code ?? raw?.pinCode ?? '').trim();
        const phone = raw?.phone ? String(raw.phone).trim().slice(0, 24) : null;
        const assignedSectionId = raw?.assigned_section_id ?? raw?.assignedSectionId ?? null;
        const cleanSectionId = assignedSectionId && String(assignedSectionId).trim() ? String(assignedSectionId).trim() : null;
        const isActive = (raw?.is_active ?? raw?.isActive) !== false;

        if (!name) {
          return { status: 400, headers: corsHeaders, body: { error: 'Waiter name is required' } };
        }
        if (!isValidWaiterPin(pinCode)) {
          return { status: 400, headers: corsHeaders, body: { error: 'Waiter PIN must be exactly 4 digits' } };
        }

        const payload = {
          name,
          pin_code: pinCode,
          phone,
          assigned_section_id: cleanSectionId,
          is_active: isActive
        };

        const res = id
          ? await sb.from('dine_in_waiters').update(payload).eq('id', id).select('*').single()
          : await sb.from('dine_in_waiters').insert([payload]).select('*').single();

        if (res.error) {
          if (isMissingDineInTableError(res.error)) return normalizeMissingWaitersMigrationResponse(corsHeaders);
          if (res.error.code === '23505') {
            return { status: 409, headers: corsHeaders, body: { error: `PIN ${pinCode} is already assigned to another waiter` } };
          }
          throw res.error;
        }
        return { status: 200, headers: corsHeaders, body: { success: true, waiter: res.data } };
      }

      case 'delete_waiter': {
        const id = String(body?.id || '').trim();
        if (!id) {
          return { status: 400, headers: corsHeaders, body: { error: 'Waiter ID is required' } };
        }
        const { error } = await sb.from('dine_in_waiters').delete().eq('id', id);
        if (error) {
          if (isMissingDineInTableError(error)) return normalizeMissingWaitersMigrationResponse(corsHeaders);
          throw error;
        }
        return { status: 200, headers: corsHeaders, body: { success: true, id } };
      }

      case 'waiter_bootstrap': {
        const isWaiterRole = auth.payload?.role === 'waiter';
        const waiterId = isWaiterRole ? String(auth.payload.waiterId || '').trim() : String(body?.waiterId || '').trim();

        if (isWaiterRole) {
          if (!waiterId) {
            return { status: 401, headers: corsHeaders, body: { error: 'Invalid waiter session token' } };
          }
          const { data: waiterRow, error: wErr } = await sb
            .from('dine_in_waiters')
            .select('id, name, assigned_section_id, is_active')
            .eq('id', waiterId)
            .maybeSingle();
          if (wErr) {
            if (isMissingDineInTableError(wErr)) return normalizeMissingWaitersMigrationResponse(corsHeaders);
            throw wErr;
          }
          if (!waiterRow || waiterRow.is_active === false) {
            return { status: 403, headers: corsHeaders, body: { error: 'Your Waiter account has been deactivated by Admin.' } };
          }
        }

        const knownMenuVersion = String(body?.knownMenuVersion || '').trim();
        const [secRes, tblRes, sesRes, diCatRes, diItemRes] = await Promise.all([
          sb.from('dine_in_sections').select('*').order('sort_order', { ascending: true }).order('created_at', { ascending: true }),
          sb.from('dine_in_tables').select('*').order('sort_order', { ascending: true }).order('table_number', { ascending: true }),
          sb.from('dine_in_sessions').select('*').in('status', ['open', 'billed']).order('created_at', { ascending: true }),
          sb.from('dine_in_categories').select('*').order('sort_order', { ascending: true }).order('created_at', { ascending: true }),
          sb.from('dine_in_menu_items').select('*').order('sort_order', { ascending: true }).order('created_at', { ascending: true })
        ]);
        if (secRes.error) throw secRes.error;
        if (tblRes.error) throw tblRes.error;
        if (sesRes.error) throw sesRes.error;

        const diCategories = diCatRes.error ? [] : (diCatRes.data || []).filter(c => c && c.is_active !== false);
        const diMenuItems = diItemRes.error ? [] : (diItemRes.data || []).filter(Boolean).map(r => applyEffectiveMenuStockToRow(r));
        const menuVersion = buildMenuVersionToken(diCategories, diMenuItems);
        const menuChanged = !knownMenuVersion || knownMenuVersion !== menuVersion;

        const sessions = Array.isArray(sesRes.data) ? sesRes.data : [];
        const sessionIds = sessions.map(s => s.id).filter(Boolean);
        let kotBatches = [];
        let kotItems = [];
        if (sessionIds.length > 0) {
          const [bRes, iRes] = await Promise.all([
            sb.from('dine_in_kot_batches').select('*').in('session_id', sessionIds).order('kot_number', { ascending: true }),
            sb.from('dine_in_kot_items').select('*').in('session_id', sessionIds)
          ]);
          if (bRes.error) throw bRes.error;
          if (iRes.error) throw iRes.error;
          kotBatches = (bRes.data || []);
          kotItems = (iRes.data || []).filter(i => !i.is_voided || i.item_status === 'cancelled');
        }

        return {
          status: 200,
          headers: corsHeaders,
          body: {
            success: true,
            sections: (secRes.data || []).filter(s => s && s.is_active !== false),
            tables: (tblRes.data || []).filter(t => t && t.is_active !== false),
            sessions,
            kotBatches,
            kotItems,
            menuVersion,
            menuChanged,
            ...(menuChanged ? { dineInCategories: diCategories, dineInMenuItems: diMenuItems } : {})
          }
        };
      }

      case 'fire_waiter_kot': {
        const tableId = String(body?.tableId ?? body?.table_id ?? '').trim();
        const waiterId = auth.payload?.role === 'waiter'
          ? String(auth.payload.waiterId || '').trim()
          : String(body?.waiterId ?? body?.waiter_id ?? '').trim();
        const rawItems = Array.isArray(body?.items) ? body.items : [];

        if (!tableId || !waiterId || rawItems.length === 0) {
          return { status: 400, headers: corsHeaders, body: { error: 'tableId, waiterId, and at least one item are required' } };
        }

        const cfgRes = await fetchChargeSettings(sb);
        const chargeSettings = cfgRes.settings;
        const { normalizedItems } = await resolveKotItemsAuthoritatively(sb, rawItems);
        const rpcItemsPayload = normalizedItems.map(it => ({
          menu_item_id: it.menu_item_id,
          item_name: it.item_name,
          unit_price: it.unit_price,
          qty: it.qty,
          notes: it.notes,
          kot_station: it.station
        }));

        let rpcOut = null;
        if (typeof sb.rpc === 'function') {
          const { data: rpcData, error: rpcErr } = await sb.rpc('fire_waiter_kot', {
            p_table_id: tableId,
            p_waiter_id: waiterId,
            p_items_json: rpcItemsPayload
          });
          if (!rpcErr && rpcData?.session_id) {
            rpcOut = rpcData;
          } else if (rpcErr && !isMissingRpcOrColumnError(rpcErr)) {
            if (isMissingDineInTableError(rpcErr)) return normalizeMissingWaitersMigrationResponse(corsHeaders);
            const msg = String(rpcErr.message || '');
            const status = /inactive|not found|disabled/i.test(msg) ? 403 : 400;
            return { status, headers: corsHeaders, body: { error: msg || 'Could not fire waiter KOT' } };
          }
        }

        if (!rpcOut) {
          const [{ data: waiterRow, error: wErr }, { data: tblRow, error: tErr }] = await Promise.all([
            sb.from('dine_in_waiters').select('*').eq('id', waiterId).eq('is_active', true).maybeSingle(),
            sb.from('dine_in_tables').select('*').eq('id', tableId).maybeSingle()
          ]);
          if (wErr) {
            if (isMissingDineInTableError(wErr)) return normalizeMissingWaitersMigrationResponse(corsHeaders);
            throw wErr;
          }
          if (!waiterRow) {
            return { status: 403, headers: corsHeaders, body: { error: 'Waiter account is inactive or not found' } };
          }
          if (tErr) throw tErr;
          if (!tblRow || tblRow.is_active === false) {
            return { status: 404, headers: corsHeaders, body: { error: 'Table not found or disabled' } };
          }

          let ses = null;
          if (tblRow.active_session_id) {
            const { data: exSes } = await sb
              .from('dine_in_sessions')
              .select('*')
              .eq('id', tblRow.active_session_id)
              .in('status', ['open', 'billed'])
              .maybeSingle();
            if (exSes) ses = exSes;
          }

          let roundNum = 1;
          const nowIso = new Date().toISOString();
          if (!ses) {
            const { data: insSes, error: cErr } = await sb
              .from('dine_in_sessions')
              .insert([{
                table_id: tblRow.id,
                table_label: tblRow.table_number,
                status: 'open',
                waiter_id: waiterRow.id,
                waiter_name: waiterRow.name,
                current_round: 1,
                last_kot_at: nowIso
              }])
              .select('*')
              .single();
            if (cErr) throw cErr;
            ses = insSes;
            await sb.from('dine_in_tables').update({ status: 'occupied', active_session_id: ses.id }).eq('id', tblRow.id);
          } else {
            roundNum = Math.max(0, Number(ses.current_round || 0)) + 1;
            const { data: updSes, error: uErr } = await sb
              .from('dine_in_sessions')
              .update({
                status: 'open',
                waiter_id: ses.waiter_id || waiterRow.id,
                waiter_name: ses.waiter_name || waiterRow.name,
                current_round: roundNum,
                last_kot_at: nowIso
              })
              .eq('id', ses.id)
              .select('*')
              .single();
            if (uErr) throw uErr;
            ses = updSes || ses;
            await sb.from('dine_in_tables').update({ status: 'occupied', active_session_id: ses.id }).eq('id', tblRow.id);
          }

          const { data: batchRow, error: bErr } = await sb
            .from('dine_in_kot_batches')
            .insert([{
              session_id: ses.id,
              station: normalizedItems[0]?.station || 'Main Kitchen',
              batch_type: 'new',
              status: 'pending',
              waiter_id: waiterRow.id,
              waiter_name: waiterRow.name,
              round_number: roundNum
            }])
            .select('*')
            .single();
          if (bErr) throw bErr;

          const itemRows = normalizedItems.map(it => ({
            kot_batch_id: batchRow.id,
            session_id: ses.id,
            menu_item_id: it.menu_item_id,
            item_name: it.item_name,
            unit_price: it.unit_price,
            qty: it.qty,
            notes: it.notes,
            is_voided: false,
            waiter_id: waiterRow.id,
            waiter_name: waiterRow.name,
            kot_station: it.station,
            round_number: roundNum,
            item_status: 'pending'
          }));
          const { error: iErr } = await sb.from('dine_in_kot_items').insert(itemRows).select('*');
          if (iErr) throw iErr;

          rpcOut = {
            session_id: ses.id,
            kot_batch_id: batchRow.id,
            round_number: roundNum,
            table_label: tblRow.table_number
          };
        }

        const { data: freshSes } = await sb
          .from('dine_in_sessions')
          .select('*')
          .eq('id', rpcOut.session_id)
          .single();
        const { session: updatedSession, items: allSesItems } = await recomputeSessionTotals(sb, freshSes, chargeSettings);
        const [{ data: updatedTable }, { data: createdBatch }] = await Promise.all([
          sb.from('dine_in_tables').select('*').eq('id', tableId).maybeSingle(),
          sb.from('dine_in_kot_batches').select('*').eq('id', rpcOut.kot_batch_id).maybeSingle()
        ]);
        const createdItems = (allSesItems || []).filter(it => it.kot_batch_id === rpcOut.kot_batch_id);

        return {
          status: 200,
          headers: corsHeaders,
          body: {
            success: true,
            roundNumber: rpcOut.round_number,
            table: updatedTable || null,
            session: updatedSession,
            createdBatch: createdBatch || null,
            createdItems
          }
        };
      }

      case 'update_kot_item_status': {
        const itemId = String(body?.itemId ?? body?.item_id ?? '').trim();
        const rawStatus = String(body?.newStatus ?? body?.status ?? body?.itemStatus ?? '').trim().toLowerCase();
        if (!itemId || !['pending', 'preparing', 'ready', 'served'].includes(rawStatus)) {
          return { status: 400, headers: corsHeaders, body: { error: 'Valid itemId and status (pending, preparing, ready, served) are required' } };
        }

        const { data: existingItem, error: fErr } = await sb
          .from('dine_in_kot_items')
          .select('*')
          .eq('id', itemId)
          .maybeSingle();
        if (fErr) {
          if (isMissingDineInTableError(fErr)) return normalizeMissingWaitersMigrationResponse(corsHeaders);
          throw fErr;
        }
        if (!existingItem) {
          return { status: 404, headers: corsHeaders, body: { error: 'KOT item not found' } };
        }

        if (auth.payload?.role === 'waiter') {
          if (rawStatus !== 'served') {
            return { status: 403, headers: corsHeaders, body: { error: 'Waiters can only mark Ready items as Served' } };
          }
          const actorWaiterId = String(auth.payload.waiterId || '').trim();
          let ownsItem = existingItem.waiter_id && String(existingItem.waiter_id) === actorWaiterId;
          if (!ownsItem && existingItem.session_id) {
            const { data: ses } = await sb.from('dine_in_sessions').select('waiter_id').eq('id', existingItem.session_id).maybeSingle();
            ownsItem = Boolean(ses?.waiter_id && String(ses.waiter_id) === actorWaiterId);
          }
          if (!ownsItem) {
            return { status: 403, headers: corsHeaders, body: { error: 'This item belongs to another waiter. Take over the table first.' } };
          }
        }

        let updatedItem = null;
        if (typeof sb.rpc === 'function') {
          const { data: rpcItem, error: rpcErr } = await sb.rpc('update_kot_item_status', {
            p_item_id: itemId,
            p_new_status: rawStatus
          });
          if (!rpcErr && rpcItem) {
            updatedItem = rpcItem;
          } else if (rpcErr && !isMissingRpcOrColumnError(rpcErr)) {
            throw rpcErr;
          }
        }

        if (!updatedItem) {
          const nowIso = new Date().toISOString();
          const patch = { item_status: normalizeKotItemStatus(rawStatus) };
          if (patch.item_status === 'preparing') patch.preparing_at = existingItem.preparing_at || nowIso;
          if (patch.item_status === 'ready') patch.ready_at = existingItem.ready_at || nowIso;
          if (patch.item_status === 'served') patch.served_at = existingItem.served_at || nowIso;
          const { data: upd, error: uErr } = await sb
            .from('dine_in_kot_items')
            .update(patch)
            .eq('id', itemId)
            .select('*')
            .single();
          if (uErr) throw uErr;
          updatedItem = upd;
        }

        return { status: 200, headers: corsHeaders, body: { success: true, item: updatedItem } };
      }

      case 'cancel_dine_in_kot_item': {
        const itemId = String(body?.itemId ?? body?.item_id ?? '').trim();
        if (!itemId) {
          return { status: 400, headers: corsHeaders, body: { error: 'itemId is required' } };
        }
        const actorRole = auth.payload?.role === 'waiter' ? 'waiter' : 'admin';
        const actorName = actorRole === 'waiter'
          ? String(auth.payload?.waiterName || body?.actorName || 'Waiter').trim().slice(0, 60)
          : String(body?.actorName || (auth.payload?.role === 'owner' ? 'Owner / Cashier' : 'Cashier / Admin')).trim().slice(0, 60);
        const rawReason = String(body?.reason ?? body?.cancelReason ?? '').trim().slice(0, 140);
        if (actorRole === 'admin' && !rawReason) {
          return { status: 400, headers: corsHeaders, body: { error: 'Cancellation reason is required for Cashier/Admin void' } };
        }
        const cleanReason = rawReason || 'Cancelled by Waiter';

        const { data: existingItem, error: fErr } = await sb
          .from('dine_in_kot_items')
          .select('*')
          .eq('id', itemId)
          .maybeSingle();
        if (fErr) {
          if (isMissingDineInTableError(fErr)) return normalizeMissingTableResponse(corsHeaders);
          throw fErr;
        }
        if (!existingItem) {
          return { status: 404, headers: corsHeaders, body: { error: 'KOT item not found' } };
        }
        if (existingItem.is_voided || normalizeKotItemStatus(existingItem.item_status) === 'cancelled') {
          return { status: 409, headers: corsHeaders, body: { error: 'This item has already been cancelled' } };
        }

        const { data: ses, error: sErr } = await sb
          .from('dine_in_sessions')
          .select('*')
          .eq('id', existingItem.session_id)
          .maybeSingle();
        if (sErr) throw sErr;
        if (!ses || !['open', 'billed'].includes(ses.status)) {
          return { status: 409, headers: corsHeaders, body: { error: 'Cannot cancel items on a settled or voided session' } };
        }

        const currentStatus = normalizeKotItemStatus(existingItem.item_status);
        if (actorRole === 'waiter' && (currentStatus === 'ready' || currentStatus === 'served')) {
          return {
            status: 403,
            headers: corsHeaders,
            body: { error: 'Already Ready/Served — Ask Cashier to Void' }
          };
        }

        const maxQty = Math.max(1, Math.round(Number(existingItem.qty) || 1));
        const cancelQty = Math.max(1, Math.min(maxQty, Math.round(Number(body?.cancelQty ?? body?.cancel_qty ?? maxQty) || maxQty)));

        let cancelledItem = null;
        let remainingItem = null;
        let wasPartial = false;

        if (typeof sb.rpc === 'function') {
          const { data: rpcOut, error: rpcErr } = await sb.rpc('cancel_dine_in_kot_item', {
            p_item_id: itemId,
            p_cancel_qty: cancelQty,
            p_reason: cleanReason,
            p_actor_role: actorRole,
            p_actor_name: actorName
          });
          if (!rpcErr && rpcOut?.item) {
            cancelledItem = rpcOut.item;
            remainingItem = rpcOut.remaining_item || null;
            wasPartial = Boolean(rpcOut.was_partial);
          } else if (rpcErr && !isMissingRpcOrColumnError(rpcErr)) {
            throw rpcErr;
          }
        }

        if (!cancelledItem) {
          const nowIso = new Date().toISOString();
          const wasPreparing = currentStatus === 'preparing';
          const metaPatch = {
            item_status: 'cancelled',
            is_voided: true,
            cancelled_at: nowIso,
            cancelled_by_role: actorRole,
            cancelled_by_name: actorName,
            cancel_reason: cleanReason,
            was_preparing_on_cancel: wasPreparing,
            cancel_acknowledged_at: null
          };

          if (cancelQty >= maxQty) {
            let updRes = await sb.from('dine_in_kot_items').update(metaPatch).eq('id', itemId).select('*').single();
            if (updRes.error && isMissingRpcOrColumnError(updRes.error)) {
              updRes = await sb.from('dine_in_kot_items').update({ is_voided: true }).eq('id', itemId).select('*').single();
            }
            if (updRes.error) throw updRes.error;
            cancelledItem = updRes.data;
          } else {
            wasPartial = true;
            const { data: remRow, error: decErr } = await sb
              .from('dine_in_kot_items')
              .update({ qty: maxQty - cancelQty })
              .eq('id', itemId)
              .select('*')
              .single();
            if (decErr) throw decErr;
            remainingItem = remRow;

            const siblingRow = {
              kot_batch_id: existingItem.kot_batch_id,
              session_id: existingItem.session_id,
              menu_item_id: existingItem.menu_item_id || null,
              item_name: existingItem.item_name,
              unit_price: existingItem.unit_price,
              qty: cancelQty,
              notes: existingItem.notes || '',
              waiter_id: existingItem.waiter_id || null,
              waiter_name: existingItem.waiter_name || null,
              kot_station: existingItem.kot_station || 'Main Kitchen',
              round_number: existingItem.round_number || 1,
              preparing_at: existingItem.preparing_at || null,
              ready_at: existingItem.ready_at || null,
              served_at: existingItem.served_at || null,
              ...metaPatch
            };
            let insRes = await sb.from('dine_in_kot_items').insert([siblingRow]).select('*').single();
            if (insRes.error && isMissingRpcOrColumnError(insRes.error)) {
              insRes = await sb.from('dine_in_kot_items').insert([{
                kot_batch_id: existingItem.kot_batch_id,
                session_id: existingItem.session_id,
                menu_item_id: existingItem.menu_item_id || null,
                item_name: existingItem.item_name,
                unit_price: existingItem.unit_price,
                qty: cancelQty,
                notes: existingItem.notes || '',
                is_voided: true
              }]).select('*').single();
            }
            if (insRes.error) throw insRes.error;
            cancelledItem = insRes.data;
          }
        }

        const cfgRes = await fetchChargeSettings(sb);
        const { session: updatedSession, bill, items: allSesItems } = await recomputeSessionTotals(sb, ses, cfgRes.settings);

        return {
          status: 200,
          headers: corsHeaders,
          body: {
            success: true,
            cancelledItem,
            remainingItem,
            wasPartial,
            session: updatedSession,
            bill,
            items: allSesItems
          }
        };
      }

      case 'acknowledge_cancelled_kot_item': {
        const itemId = String(body?.itemId ?? body?.item_id ?? '').trim();
        if (!itemId) {
          return { status: 400, headers: corsHeaders, body: { error: 'itemId is required' } };
        }

        let ackedItem = null;
        if (typeof sb.rpc === 'function') {
          const { data: rpcItem, error: rpcErr } = await sb.rpc('acknowledge_cancelled_kot_item', {
            p_item_id: itemId
          });
          if (!rpcErr && rpcItem) {
            ackedItem = rpcItem;
          } else if (rpcErr && !isMissingRpcOrColumnError(rpcErr)) {
            throw rpcErr;
          }
        }

        if (!ackedItem) {
          const nowIso = new Date().toISOString();
          const { data: upd, error: uErr } = await sb
            .from('dine_in_kot_items')
            .update({ cancel_acknowledged_at: nowIso })
            .eq('id', itemId)
            .select('*')
            .single();
          if (uErr) throw uErr;
          ackedItem = upd;
        }

        return { status: 200, headers: corsHeaders, body: { success: true, item: ackedItem } };
      }

      case 'takeover_dine_in_table': {
        const sessionId = String(body?.sessionId ?? body?.session_id ?? '').trim();
        const newWaiterId = auth.payload?.role === 'waiter'
          ? String(auth.payload.waiterId || '').trim()
          : String(body?.waiterId ?? body?.newWaiterId ?? '').trim();
        if (!sessionId || !newWaiterId) {
          return { status: 400, headers: corsHeaders, body: { error: 'sessionId and waiterId are required' } };
        }

        if (typeof sb.rpc === 'function') {
          const { data: rpcRes, error: rpcErr } = await sb.rpc('takeover_dine_in_table', {
            p_session_id: sessionId,
            p_new_waiter_id: newWaiterId
          });
          if (!rpcErr && rpcRes?.session) {
            return {
              status: 200,
              headers: corsHeaders,
              body: {
                success: true,
                session: rpcRes.session,
                reassignedItems: Number(rpcRes.reassigned_items || 0)
              }
            };
          }
          if (rpcErr && !isMissingRpcOrColumnError(rpcErr)) {
            if (isMissingDineInTableError(rpcErr)) return normalizeMissingWaitersMigrationResponse(corsHeaders);
            throw rpcErr;
          }
        }

        const { data: targetWaiter, error: wErr } = await sb
          .from('dine_in_waiters')
          .select('id, name, is_active')
          .eq('id', newWaiterId)
          .eq('is_active', true)
          .maybeSingle();
        if (wErr) {
          if (isMissingDineInTableError(wErr)) return normalizeMissingWaitersMigrationResponse(corsHeaders);
          throw wErr;
        }
        if (!targetWaiter) {
          return { status: 403, headers: corsHeaders, body: { error: 'Target waiter is inactive or not found' } };
        }

        const { data: updSes, error: sErr } = await sb
          .from('dine_in_sessions')
          .update({ waiter_id: targetWaiter.id, waiter_name: targetWaiter.name })
          .eq('id', sessionId)
          .in('status', ['open', 'billed'])
          .select('*')
          .maybeSingle();
        if (sErr) throw sErr;
        if (!updSes) {
          return { status: 404, headers: corsHeaders, body: { error: 'Active table session not found' } };
        }

        await sb.from('dine_in_kot_batches').update({ waiter_id: targetWaiter.id, waiter_name: targetWaiter.name }).eq('session_id', sessionId);
        const { data: unservedItems } = await sb
          .from('dine_in_kot_items')
          .update({ waiter_id: targetWaiter.id, waiter_name: targetWaiter.name })
          .eq('session_id', sessionId)
          .in('item_status', ['pending', 'preparing', 'ready'])
          .select('id');

        return {
          status: 200,
          headers: corsHeaders,
          body: {
            success: true,
            session: updSes,
            reassignedItems: Array.isArray(unservedItems) ? unservedItems.length : 0
          }
        };
      }

      case 'kitchen_in_bootstrap': {
        const [secRes, tblRes, initialSesRes, ordRes, prcRes] = await Promise.all([
          sb.from('dine_in_sections').select('*').order('sort_order', { ascending: true }),
          sb.from('dine_in_tables').select('*').order('sort_order', { ascending: true }),
          sb.from('dine_in_sessions').select('*').in('status', ['open', 'billed']).order('last_kot_at', { ascending: false }),
          sb.from('orders')
            .select('id, created_at, status, status_label, customer_name, items, items_summary, address_details, order_scope, pickup_location_type')
            .in('status', ['accepted', 'cooking'])
            .order('created_at', { ascending: true }),
          sb.from('parcel_orders')
            .select('id, token_number, order_code, customer_name, status, preparing_at, ready_at, created_at')
            .in('status', ['pending', 'preparing', 'ready'])
            .order('created_at', { ascending: true })
        ]);
        if (secRes.error) {
          if (isMissingDineInTableError(secRes.error)) return normalizeMissingTableResponse(corsHeaders);
          throw secRes.error;
        }
        if (tblRes.error) throw tblRes.error;
        let sesRes = initialSesRes;
        if (sesRes.error && isMissingRpcOrColumnError(sesRes.error)) {
          sesRes = await sb.from('dine_in_sessions').select('*').in('status', ['open', 'billed']).order('created_at', { ascending: false });
        }
        if (sesRes.error) throw sesRes.error;

        const deliveryOrders = ordRes.error
          ? (isMissingDineInTableError(ordRes.error) ? [] : (() => { throw ordRes.error; })())
          : (ordRes.data || []);

        const sessions = Array.isArray(sesRes.data) ? sesRes.data : [];
        const sessionIds = sessions.map(s => s.id).filter(Boolean);
        let kotBatches = [];
        let kotItems = [];
        if (sessionIds.length > 0) {
          const [bRes, iRes] = await Promise.all([
            sb.from('dine_in_kot_batches').select('*').in('session_id', sessionIds).order('created_at', { ascending: true }),
            sb.from('dine_in_kot_items').select('*').in('session_id', sessionIds)
          ]);
          if (bRes.error) throw bRes.error;
          if (iRes.error) throw iRes.error;
          kotBatches = bRes.data || [];
          kotItems = (iRes.data || []).filter(i => !i.is_voided || i.item_status === 'cancelled');
        }

        let parcelOrders = [];
        if (!prcRes.error && Array.isArray(prcRes.data) && prcRes.data.length > 0) {
          const parcelIds = prcRes.data.map(p => p.id).filter(Boolean);
          const { data: prcItems, error: prcItemErr } = await sb
            .from('parcel_order_items')
            .select('id, parcel_order_id, menu_item_id, item_name, qty, notes, kot_station, item_status, created_at')
            .in('parcel_order_id', parcelIds)
            .order('created_at', { ascending: true });
          if (prcItemErr && !isMissingDineInTableError(prcItemErr)) throw prcItemErr;
          const itemsByParcel = new Map();
          for (const it of prcItems || []) {
            if (!it || it.item_status === 'rejected') continue;
            const k = String(it.parcel_order_id);
            if (!itemsByParcel.has(k)) itemsByParcel.set(k, []);
            itemsByParcel.get(k).push(it);
          }
          parcelOrders = prcRes.data.map(p => ({
            ...p,
            token: p.order_code || `PRC-${String(p.token_number || 1).padStart(3, '0')}`,
            items: itemsByParcel.get(String(p.id)) || []
          }));
        } else if (prcRes.error && !isMissingDineInTableError(prcRes.error)) {
          throw prcRes.error;
        }

        return {
          status: 200,
          headers: corsHeaders,
          body: {
            success: true,
            sections: secRes.data || [],
            tables: tblRes.data || [],
            sessions,
            kotBatches,
            kotItems,
            deliveryOrders,
            parcelOrders
          }
        };
      }

      case 'kitchen_stock_bootstrap': {
        const [delCatRes, delDishRes, diCatRes, rawDiItemRes, prcCatRes, rawPrcItemRes] = await Promise.all([
          sb.from('categories').select('id, name, slug'),
          sb.from('dishes').select('id, name, category, image, in_stock, stock_out_date, stock_out_mode, sort_order').order('sort_order', { ascending: true }),
          sb.from('dine_in_categories').select('id, name'),
          sb.from('dine_in_menu_items').select('id, name, category_id, image_url, kot_station, is_available, stock_out_date, stock_out_mode, source_delivery_item_id, sort_order').order('sort_order', { ascending: true }),
          sb.from('parcel_categories').select('id, name'),
          sb.from('parcel_menu_items').select('id, name, category_id, image_url, kot_station, is_available, stock_out_date, stock_out_mode, source_item_id, source_channel, sort_order').order('sort_order', { ascending: true })
        ]);
        let diItemRes = rawDiItemRes;
        if (diItemRes.error && isMissingRpcOrColumnError(diItemRes.error)) {
          diItemRes = await sb.from('dine_in_menu_items').select('id, name, category_id, image_url, kot_station, is_available, source_delivery_item_id, sort_order').order('sort_order', { ascending: true });
        }
        let prcItemRes = rawPrcItemRes;
        if (prcItemRes.error && isMissingRpcOrColumnError(prcItemRes.error)) {
          prcItemRes = await sb.from('parcel_menu_items').select('id, name, category_id, image_url, kot_station, is_available, source_item_id, source_channel, sort_order').order('sort_order', { ascending: true });
        }

        const delCatMap = new Map();
        for (const c of delCatRes.data || []) {
          if (c?.id) delCatMap.set(String(c.id), c.name);
          if (c?.slug) delCatMap.set(String(c.slug), c.name);
        }
        const diCatMap = new Map((diCatRes.data || []).map(c => [String(c.id), c.name]));
        const prcCatMap = new Map((prcCatRes.data || []).map(c => [String(c.id), c.name]));
        const nowMs = Date.now();

        const deliveryItems = (!delDishRes.error ? (delDishRes.data || []) : []).map(d => {
          const eff = resolveEffectiveMenuItemAvailability({
            is_available: d.in_stock !== false,
            stock_out_mode: d.stock_out_mode,
            stock_out_date: d.stock_out_date
          }, nowMs);
          const mode = eff ? null : (normalizeMenuStockOutMode(d.stock_out_mode) || 'manual');
          return {
            id: String(d.id),
            name: String(d.name || 'Item').trim(),
            categoryName: delCatMap.get(String(d.category || '')) || String(d.category || 'Delivery'),
            image_url: String(d.image || '').trim(),
            kot_station: normalizeKotStation(inferKotStationFromDish(d.name, d.category)),
            is_available: eff,
            stock_out_mode: mode,
            stock_out_date: !eff && mode === 'today' ? (d.stock_out_date || null) : null
          };
        });

        const dineInItems = (!diItemRes.error ? (diItemRes.data || []) : []).map(d => {
          const eff = resolveEffectiveMenuItemAvailability(d, nowMs);
          const mode = eff ? null : (normalizeMenuStockOutMode(d.stock_out_mode) || 'manual');
          return {
            id: String(d.id),
            name: String(d.name || 'Item').trim(),
            categoryName: diCatMap.get(String(d.category_id || '')) || 'Dine-In',
            image_url: String(d.image_url || '').trim(),
            kot_station: normalizeKotStation(d.kot_station || inferKotStationFromDish(d.name)),
            is_available: eff,
            stock_out_mode: mode,
            stock_out_date: !eff && mode === 'today' ? (d.stock_out_date || null) : null,
            source_delivery_item_id: d.source_delivery_item_id || null
          };
        });

        const parcelItems = (!prcItemRes.error ? (prcItemRes.data || []) : []).map(d => {
          const eff = resolveEffectiveMenuItemAvailability(d, nowMs);
          const mode = eff ? null : (normalizeMenuStockOutMode(d.stock_out_mode) || 'manual');
          return {
            id: String(d.id),
            name: String(d.name || 'Item').trim(),
            categoryName: prcCatMap.get(String(d.category_id || '')) || 'Parcel',
            image_url: String(d.image_url || '').trim(),
            kot_station: normalizeKotStation(d.kot_station || inferKotStationFromDish(d.name)),
            is_available: eff,
            stock_out_mode: mode,
            stock_out_date: !eff && mode === 'today' ? (d.stock_out_date || null) : null,
            source_item_id: d.source_item_id || null,
            source_channel: d.source_channel || null
          };
        });

        return {
          status: 200,
          headers: corsHeaders,
          body: { success: true, deliveryItems, dineInItems, parcelItems }
        };
      }

      case 'kitchen_toggle_item_stock': {
        const channel = String(body?.channel || 'delivery').trim().toLowerCase();
        const itemId = String(body?.itemId ?? body?.item_id ?? '').trim();
        const rawItemName = String(body?.itemName ?? body?.item_name ?? '').trim();
        const newAvailable = Boolean(body?.newAvailable ?? body?.isAvailable ?? body?.is_available);
        const syncAll = (body?.syncAllChannels ?? body?.sync_all_channels) !== false;
        const requestedMode = normalizeMenuStockOutMode(body?.stockOutMode ?? body?.stock_out_mode);
        const stockOutMode = newAvailable ? null : (requestedMode || 'manual');
        const stockOutDate = (!newAvailable && stockOutMode === 'today') ? getOperationalMenuDayKey() : null;

        if (!['delivery', 'dine_in', 'parcel'].includes(channel)) {
          return { status: 400, headers: corsHeaders, body: { error: 'Valid channel (delivery | dine_in | parcel) is required' } };
        }
        if (!itemId && !rawItemName) {
          return { status: 400, headers: corsHeaders, body: { error: 'itemId or itemName is required' } };
        }

        let resultPayload = null;
        if (typeof sb.rpc === 'function') {
          const { data: rpcOut, error: rpcErr } = await sb.rpc('kitchen_toggle_item_stock', {
            p_channel: channel,
            p_item_id: itemId,
            p_item_name: rawItemName,
            p_new_available: newAvailable,
            p_sync_all_channels: syncAll,
            p_stock_out_mode: stockOutMode || 'manual'
          });
          if (!rpcErr && rpcOut) {
            const rpcAvail = Boolean(rpcOut.is_available ?? newAvailable);
            const rpcMode = rpcAvail ? null : (normalizeMenuStockOutMode(rpcOut.stock_out_mode) || stockOutMode || 'manual');
            const rpcDate = rpcAvail ? null : (rpcMode === 'today' ? (rpcOut.stock_out_date || stockOutDate) : null);
            resultPayload = {
              is_available: rpcAvail,
              stock_out_mode: rpcMode,
              stock_out_date: rpcDate,
              updated_delivery_ids: Array.isArray(rpcOut.updated_delivery_ids) ? rpcOut.updated_delivery_ids.map(String) : [],
              updated_dine_in_ids: Array.isArray(rpcOut.updated_dine_in_ids) ? rpcOut.updated_dine_in_ids.map(String) : [],
              updated_parcel_ids: Array.isArray(rpcOut.updated_parcel_ids) ? rpcOut.updated_parcel_ids.map(String) : []
            };
          } else if (rpcErr && !isMissingRpcOrColumnError(rpcErr)) {
            throw rpcErr;
          }
        }

        if (!resultPayload) {
          // Non-RPC fallback across Delivery, Dine-In & Parcel tables (only stock fields touched!)
          const nowIso = new Date().toISOString();
          const [delAll, diAll, prcAll] = await Promise.all([
            sb.from('dishes').select('id, name, in_stock'),
            sb.from('dine_in_menu_items').select('id, name, is_available, source_delivery_item_id'),
            sb.from('parcel_menu_items').select('id, name, is_available, source_item_id, source_channel')
          ]);
          const delRows = !delAll.error ? (delAll.data || []) : [];
          const diRows = !diAll.error ? (diAll.data || []) : [];
          const prcRows = !prcAll.error ? (prcAll.data || []) : [];

          let targetName = rawItemName.toLowerCase();
          let linkedDelId = channel === 'delivery' ? itemId : null;
          let linkedDiId = channel === 'dine_in' ? itemId : null;
          if (channel === 'delivery') {
            const match = delRows.find(r => String(r.id) === itemId);
            if (match && !targetName) targetName = String(match.name || '').trim().toLowerCase();
          } else if (channel === 'dine_in') {
            const match = diRows.find(r => String(r.id) === itemId);
            if (match) {
              if (!targetName) targetName = String(match.name || '').trim().toLowerCase();
              if (match.source_delivery_item_id) linkedDelId = String(match.source_delivery_item_id);
            }
          } else if (channel === 'parcel') {
            const match = prcRows.find(r => String(r.id) === itemId);
            if (match) {
              if (!targetName) targetName = String(match.name || '').trim().toLowerCase();
              if (match.source_item_id) {
                if (match.source_channel === 'dine-in') linkedDiId = String(match.source_item_id);
                else linkedDelId = String(match.source_item_id);
              }
            }
          }

          const delIds = [];
          const diIds = [];
          const prcIds = [];

          if (!syncAll) {
            if (channel === 'delivery' && itemId) delIds.push(itemId);
            if (channel === 'dine_in' && itemId) diIds.push(itemId);
            if (channel === 'parcel' && itemId) prcIds.push(itemId);
          } else {
            for (const r of delRows) {
              if ((channel === 'delivery' && String(r.id) === itemId) || (linkedDelId && String(r.id) === linkedDelId) || (targetName && String(r.name || '').trim().toLowerCase() === targetName)) {
                delIds.push(String(r.id));
              }
            }
            const delSet = new Set(delIds);
            for (const r of diRows) {
              if ((channel === 'dine_in' && String(r.id) === itemId) || (linkedDiId && String(r.id) === linkedDiId) || (r.source_delivery_item_id && (delSet.has(String(r.source_delivery_item_id)) || String(r.source_delivery_item_id) === linkedDelId)) || (targetName && String(r.name || '').trim().toLowerCase() === targetName)) {
                diIds.push(String(r.id));
              }
            }
            const linkSet = new Set([...delIds, ...diIds]);
            for (const r of prcRows) {
              if ((channel === 'parcel' && String(r.id) === itemId) || (r.source_item_id && linkSet.has(String(r.source_item_id))) || (targetName && String(r.name || '').trim().toLowerCase() === targetName)) {
                prcIds.push(String(r.id));
              }
            }
          }

          const safeUpdateWithMode = async (table, ids, fullPatch, minPatch) => {
            if (ids.length === 0) return;
            const r = await sb.from(table).update(fullPatch).in('id', ids);
            if (r?.error && isMissingRpcOrColumnError(r.error)) {
              await sb.from(table).update(minPatch).in('id', ids);
            }
          };

          await Promise.all([
            safeUpdateWithMode(
              'dishes',
              delIds,
              { in_stock: newAvailable, stock_out_date: stockOutDate, stock_out_mode: stockOutMode },
              { in_stock: newAvailable }
            ),
            !diAll.error ? safeUpdateWithMode(
              'dine_in_menu_items',
              diIds,
              { is_available: newAvailable, stock_out_date: stockOutDate, stock_out_mode: stockOutMode, updated_at: nowIso },
              { is_available: newAvailable, updated_at: nowIso }
            ) : Promise.resolve(),
            !prcAll.error ? safeUpdateWithMode(
              'parcel_menu_items',
              prcIds,
              { is_available: newAvailable, stock_out_date: stockOutDate, stock_out_mode: stockOutMode, updated_at: nowIso },
              { is_available: newAvailable, updated_at: nowIso }
            ) : Promise.resolve()
          ]);

          resultPayload = {
            is_available: newAvailable,
            stock_out_mode: stockOutMode,
            stock_out_date: stockOutDate,
            updated_delivery_ids: delIds,
            updated_dine_in_ids: diIds,
            updated_parcel_ids: prcIds
          };
        }

        if (resultPayload.updated_delivery_ids.length > 0) {
          try { invalidatePublicMenuCache?.(); } catch {}
        }

        return {
          status: 200,
          headers: corsHeaders,
          body: {
            success: true,
            item_name: rawItemName,
            ...resultPayload
          }
        };
      }

      case 'kitchen_mark_all_in_stock': {
        const scope = String(body?.scope || body?.channel || 'all').trim().toLowerCase();
        if (!['all', 'delivery', 'dine_in', 'parcel'].includes(scope)) {
          return { status: 400, headers: corsHeaders, body: { error: 'Invalid stock reset scope' } };
        }

        let resultPayload = null;
        if (typeof sb.rpc === 'function') {
          const { data: rpcOut, error: rpcErr } = await sb.rpc('kitchen_mark_all_in_stock', { p_channel: scope });
          if (!rpcErr && rpcOut) {
            resultPayload = {
              is_available: true,
              updated_delivery_ids: Array.isArray(rpcOut.updated_delivery_ids) ? rpcOut.updated_delivery_ids.map(String) : [],
              updated_dine_in_ids: Array.isArray(rpcOut.updated_dine_in_ids) ? rpcOut.updated_dine_in_ids.map(String) : [],
              updated_parcel_ids: Array.isArray(rpcOut.updated_parcel_ids) ? rpcOut.updated_parcel_ids.map(String) : []
            };
          } else if (rpcErr && !isMissingRpcOrColumnError(rpcErr)) {
            throw rpcErr;
          }
        }

        if (!resultPayload) {
          const nowIso = new Date().toISOString();
          let delIds = [];
          let diIds = [];
          let prcIds = [];

          if (scope === 'all' || scope === 'delivery') {
            const { data } = await sb.from('dishes').select('id').eq('in_stock', false);
            delIds = (data || []).map(r => String(r.id));
            if (delIds.length > 0) {
              await sb.from('dishes').update({ in_stock: true, stock_out_date: null, stock_out_mode: null }).in('id', delIds);
            }
          }
          if (scope === 'all' || scope === 'dine_in') {
            const { data, error } = await sb.from('dine_in_menu_items').select('id').eq('is_available', false);
            if (!error) {
              diIds = (data || []).map(r => String(r.id));
              if (diIds.length > 0) {
                const r = await sb.from('dine_in_menu_items').update({ is_available: true, stock_out_date: null, stock_out_mode: null, updated_at: nowIso }).in('id', diIds);
                if (r?.error && isMissingRpcOrColumnError(r.error)) {
                  await sb.from('dine_in_menu_items').update({ is_available: true, updated_at: nowIso }).in('id', diIds);
                }
              }
            }
          }
          if (scope === 'all' || scope === 'parcel') {
            const { data, error } = await sb.from('parcel_menu_items').select('id').eq('is_available', false);
            if (!error) {
              prcIds = (data || []).map(r => String(r.id));
              if (prcIds.length > 0) {
                const r = await sb.from('parcel_menu_items').update({ is_available: true, stock_out_date: null, stock_out_mode: null, updated_at: nowIso }).in('id', prcIds);
                if (r?.error && isMissingRpcOrColumnError(r.error)) {
                  await sb.from('parcel_menu_items').update({ is_available: true, updated_at: nowIso }).in('id', prcIds);
                }
              }
            }
          }
          resultPayload = {
            is_available: true,
            stock_out_mode: null,
            stock_out_date: null,
            updated_delivery_ids: delIds,
            updated_dine_in_ids: diIds,
            updated_parcel_ids: prcIds
          };
        }

        if (resultPayload.updated_delivery_ids.length > 0) {
          try { invalidatePublicMenuCache?.(); } catch {}
        }

        return {
          status: 200,
          headers: corsHeaders,
          body: {
            success: true,
            item_name: 'All Out-of-Stock Dishes',
            ...resultPayload
          }
        };
      }

      case 'void_session': {
        const sessionId = String(body?.sessionId ?? body?.session_id ?? '').trim();
        const tableId = String(body?.tableId ?? body?.table_id ?? '').trim();
        if (!sessionId && !tableId) {
          return { status: 400, headers: corsHeaders, body: { error: 'sessionId or tableId is required' } };
        }
        const sesQuery = sessionId
          ? sb.from('dine_in_sessions').select('*').eq('id', sessionId).maybeSingle()
          : sb.from('dine_in_sessions').select('*').eq('table_id', tableId).in('status', ['open', 'billed']).maybeSingle();
        const { data: ses, error: sErr } = await sesQuery;
        if (sErr) throw sErr;
        if (ses && ['open', 'billed'].includes(ses.status)) {
          await sb
            .from('dine_in_sessions')
            .update({ status: 'voided', settled_at: new Date().toISOString() })
            .eq('id', ses.id);
        }
        const targetTableId = ses?.table_id || tableId;
        let updatedTable = null;
        if (targetTableId) {
          const { data: tRow } = await sb
            .from('dine_in_tables')
            .update({ status: 'free', active_session_id: null })
            .eq('id', targetTableId)
            .select('*')
            .single();
          updatedTable = tRow || null;
        }
        return { status: 200, headers: corsHeaders, body: { success: true, table: updatedTable } };
      }

      default:
        return { status: 400, headers: corsHeaders, body: { error: `Unknown dine-in action: ${action}` } };
    }
  } catch (err) {
    if (isMissingDineInTableError(err)) {
      return normalizeMissingTableResponse(corsHeaders);
    }
    if (err?.statusCode) {
      return { status: err.statusCode, headers: corsHeaders, body: { error: err.message } };
    }
    return {
      status: 500,
      headers: corsHeaders,
      body: { error: err?.message || 'Dine-In API failure' }
    };
  }
}
