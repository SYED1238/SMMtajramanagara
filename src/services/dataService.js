import { buildAuthHeaders, clearAuthSession } from './authService.js';
import { resolveMediaUrl, supabase } from './supabaseClient.js';
import {
  RESTAURANT_ANCHOR,
  getOperationalDayKey,
  resolveEffectiveDishInStock,
  computeRoadDistanceKm,
  evaluateCornerAwareCheckout,
  simulateCornerPaymentBreakdown,
  computeBagPrepTimeRange,
  formatPrepTimeLabels,
  computeExtendedDistanceSurcharge,
  normalizeKitchenDistanceRules,
  resolveOrderDistanceAndRules,
  resolveOrderDistanceAndRulesAsync,
  fetchLiveRoadRoute,
  getCachedRoadRoute,
  clearRoadRouteCache,
  normalizeCornerRecord,
  applyCornerDistanceConfigsMap,
  normalizeKitchenPrepRange,
  resolveCornerPrepTimeRange,
  applyCornerPrepTimesMap
} from '../../functions/api/_corners.js';
import {
  normalizePortionVariants,
  getDishPortions,
  resolveDishPortion,
  resolveDishDefaultPrice,
  resolveEffectivePortionsInStock,
  formatDishNameWithPortion,
  stripHalfFullFromDishName,
  detectHalfFullDishPairs,
  buildMergedHalfFullDish,
  restoreLegacyHalfFullPair
} from '../../functions/api/_portions.js';
import {
  parseCaloriesNumber,
  formatCaloriesValue,
  classifyDishProfile,
  estimateDishCalories,
  getDefaultDetailPresetForDish,
  normalizeDetailOptions,
  resolveDishDetailPresentation
} from '../../functions/api/_dishDetails.js';
import {
  MAINTENANCE_WINDOW,
  getMaintenanceState
} from '../../functions/api/_maintenance.js';

export {
  MAINTENANCE_WINDOW,
  getMaintenanceState,
  RESTAURANT_ANCHOR,
  getOperationalDayKey,
  resolveEffectiveDishInStock,
  computeRoadDistanceKm,
  evaluateCornerAwareCheckout,
  simulateCornerPaymentBreakdown,
  computeBagPrepTimeRange,
  formatPrepTimeLabels,
  computeExtendedDistanceSurcharge,
  normalizeKitchenDistanceRules,
  resolveOrderDistanceAndRules,
  resolveOrderDistanceAndRulesAsync,
  fetchLiveRoadRoute,
  getCachedRoadRoute,
  clearRoadRouteCache,
  normalizeCornerRecord,
  applyCornerDistanceConfigsMap,
  normalizeKitchenPrepRange,
  resolveCornerPrepTimeRange,
  applyCornerPrepTimesMap,
  normalizePortionVariants,
  getDishPortions,
  resolveDishPortion,
  resolveDishDefaultPrice,
  resolveEffectivePortionsInStock,
  formatDishNameWithPortion,
  stripHalfFullFromDishName,
  detectHalfFullDishPairs,
  buildMergedHalfFullDish,
  restoreLegacyHalfFullPair,
  parseCaloriesNumber,
  formatCaloriesValue,
  classifyDishProfile,
  estimateDishCalories,
  getDefaultDetailPresetForDish,
  normalizeDetailOptions,
  resolveDishDetailPresentation
};

const TRACKED_ORDERS_KEY = 'smm-taj-tracked-orders-v1';
const SAVED_ADDRESSES_PREFIX = 'smm-taj-addresses-v1_';

function parseJsonArray(val, fallback = []) {
  if (Array.isArray(val)) return val;
  if (typeof val === 'string' && val.trim().startsWith('[')) {
    try {
      const parsed = JSON.parse(val);
      return Array.isArray(parsed) ? parsed : fallback;
    } catch {
      return fallback;
    }
  }
  return fallback;
}

function parseInstructionsList(val) {
  if (Array.isArray(val)) {
    return val.map((s) => String(s || '').trim()).filter(Boolean);
  }
  if (typeof val === 'string') {
    const trimmed = val.trim();
    if (!trimmed) return [];
    if (trimmed.startsWith('[')) {
      return parseJsonArray(trimmed, []).map((s) => String(s || '').trim()).filter(Boolean);
    }
    return [trimmed];
  }
  return [];
}

function formatOrderTimestampLabel(createdMs) {
  const d = new Date(createdMs);
  const timeStr = d.toLocaleTimeString('en-IN', {
    hour: '2-digit',
    minute: '2-digit',
    timeZone: 'Asia/Kolkata'
  });
  const nowDay = getOperationalDayKey(Date.now());
  const orderDay = getOperationalDayKey(createdMs);
  if (orderDay === nowDay) return `Today • ${timeStr}`;
  const yesterdayDay = getOperationalDayKey(Date.now() - 24 * 60 * 60 * 1000);
  if (orderDay === yesterdayDay) return `Yesterday • ${timeStr}`;
  const dateStr = d.toLocaleDateString('en-IN', {
    day: 'numeric',
    month: 'short',
    timeZone: 'Asia/Kolkata'
  });
  return `${dateStr} • ${timeStr}`;
}

export function normalizeDishFromDb(row) {
  if (!row || typeof row !== 'object') return null;
  const price = Number(row.price) || 0;
  const orig = row.original_price ?? row.originalPrice;
  const desc = String(row.description || '').trim();
  const shortDesc = String(row.short_desc || row.shortDesc || '').trim() ||
    (desc ? (desc.length > 72 ? `${desc.slice(0, 69)}...` : desc) : '');
  const rawDiet = String(row.diet || 'Non-Veg').trim();
  const isVeg = rawDiet.toLowerCase() === 'veg';

  return {
    id: String(row.id),
    name: String(row.name || 'Dish'),
    category: String(row.category || 'specials'),
    categoryName: String(row.category_name || row.categoryName || row.category || 'Specials'),
    price,
    originalPrice: (orig !== null && orig !== undefined && Number(orig) > price) ? Number(orig) : undefined,
    rating: String(row.rating || '4.9'),
    time: String(row.time || '15–20 Min'),
    calories: String(row.calories || '').trim(),
    carbs: String(row.carbs || '').trim(),
    protein: String(row.protein || '').trim(),
    fats: String(row.fats || '').trim(),
    prepTime: String(row.time || '15–20 Min'),
    diet: rawDiet,
    dietary: isVeg ? 'Veg' : 'Non-Veg',
    badge: String(row.badge || '').trim() || undefined,
    tint: String(row.tint || '#FBF4EC'),
    shortDesc,
    description: desc || shortDesc,
    image: resolveMediaUrl(row.image, ''),
    r2Key: row.r2_key || row.r2Key || null,
    portions: parseJsonArray(row.portions, []),
    portionVariants: normalizePortionVariants(row.portion_variants ?? row.portionVariants),
    portion_variants: normalizePortionVariants(row.portion_variants ?? row.portionVariants),
    detailOptions: normalizeDetailOptions(row.detail_options ?? row.detailOptions),
    detail_options: normalizeDetailOptions(row.detail_options ?? row.detailOptions),
    spiceLevels: parseJsonArray(row.spice_levels ?? row.spiceLevels, []),
    ingredients: parseJsonArray(row.ingredients, []),
    instructions: parseInstructionsList(row.instructions),
    inStock: row.in_stock !== undefined ? Boolean(row.in_stock) : (row.inStock !== false),
    in_stock: row.in_stock !== undefined ? Boolean(row.in_stock) : (row.inStock !== false),
    stockOutMode: row.stock_out_mode || row.stockOutMode || null,
    stock_out_mode: row.stock_out_mode || row.stockOutMode || null,
    stockOutDate: row.stock_out_date || row.stockOutDate || null,
    stock_out_date: row.stock_out_date || row.stockOutDate || null,
    isCombo: Boolean(row.is_combo ?? row.isCombo),
    comboItems: parseJsonArray(row.combo_items ?? row.comboItems, []),
    sortOrder: normalizeSortOrder(row.sort_order ?? row.sortOrder),
    cornerId: row.corner_id ?? row.cornerId ?? null,
    corner_id: row.corner_id ?? row.cornerId ?? null,
    cornerPrice: row.corner_price ?? row.cornerPrice ?? null,
    ownerMarkup: row.owner_markup ?? row.ownerMarkup ?? 0,
    availableDays: parseJsonArray(row.available_days ?? row.availableDays, []),
    timeRestricted: Boolean(row.time_restricted ?? row.timeRestricted),
    availableFrom: row.available_from ?? row.availableFrom ?? null,
    availableTo: row.available_to ?? row.availableTo ?? null,
    prepMinMins: row.prep_min_mins ?? row.prepMinMins ?? null,
    prepMaxMins: row.prep_max_mins ?? row.prepMaxMins ?? null
  };
}

export function normalizeSortOrder(val) {
  if (val === null || val === undefined || val === '') return null;
  const num = Number(val);
  if (!Number.isFinite(num) || num < 1) return null;
  return Math.min(Math.round(num), 9999);
}

export function isComboCategory(cat) {
  if (!cat) return false;
  if (typeof cat === 'string') {
    const val = cat.trim().toLowerCase();
    return val === 'combos' || val === 'combo' || val === 'cat-combos' || /\bcombos?\b/i.test(val);
  }
  const id = String(cat.id || '').trim().toLowerCase();
  const slug = String(cat.slug || '').trim().toLowerCase();
  const name = String(cat.name || '').trim().toLowerCase();
  return (
    id === 'cat-combos' ||
    id === 'cat-combo' ||
    slug === 'combos' ||
    slug === 'combo' ||
    /\bcombos?\b/i.test(slug) ||
    /\bcombos?\b/i.test(name)
  );
}

export function getCornerCategoryKeysSet(categories = []) {
  const keys = new Set();
  if (!Array.isArray(categories)) return keys;
  for (const cat of categories) {
    if (!cat || !String(cat.cornerId || cat.corner_id || '').trim()) continue;
    const rawKeys = [cat.id, cat.dbId, cat.slug, cat.name];
    for (const raw of rawKeys) {
      const clean = String(raw || '').trim().toLowerCase();
      if (clean) keys.add(clean);
    }
  }
  return keys;
}

export function isCornerOwnedCategory(cat) {
  return Boolean(cat && String(cat.cornerId || cat.corner_id || '').trim());
}

export function isCornerOwnedDish(dish, cornerCatKeys = null) {
  if (!dish || typeof dish !== 'object') return false;
  if (String(dish.cornerId || dish.corner_id || '').trim()) return true;
  if (!(cornerCatKeys instanceof Set) || cornerCatKeys.size === 0) return false;
  const catKey = String(dish.category || '').trim().toLowerCase();
  const catNameKey = String(dish.categoryName || '').trim().toLowerCase();
  const catSlugKey = catNameKey ? catNameKey.replace(/[^a-z0-9]/g, '-') : '';
  return Boolean(
    (catKey && cornerCatKeys.has(catKey)) ||
    (catNameKey && cornerCatKeys.has(catNameKey)) ||
    (catSlugKey && cornerCatKeys.has(catSlugKey))
  );
}

export function isTransparentCategoryCutoutUrl(url) {
  const raw = String(url || '').trim();
  if (!raw) return false;
  if (/^data:image\/(png|webp|gif|svg\+xml)/i.test(raw)) return true;
  if (/^data:image\/jpe?g/i.test(raw)) return false;
  let target = raw;
  if (raw.includes('key=')) {
    try {
      target = decodeURIComponent(raw.split('key=')[1].split('&')[0]);
    } catch {
      target = raw;
    }
  } else {
    target = raw.split('?')[0].split('#')[0];
  }
  return /\.(png|webp|gif|svg)$/i.test(target.trim());
}

export function normalizeCategoryFromDb(row, categoryImages = {}) {
  if (!row || typeof row !== 'object') return null;
  const slug = String(row.slug || row.id || '').trim();
  const palette = ['#FBF4EC', '#FBECE9', '#EFF5EF', '#F8EFE3', '#F5EBF2', '#EAF2F6', '#FDF5EC'];
  const idx = Math.abs(Number(row.sort_order) || 0) % palette.length;
  const rawImg = row.image || categoryImages?.[slug] || categoryImages?.[String(row.id)] || '';
  return {
    id: slug || String(row.id),
    dbId: String(row.id),
    name: String(row.name || 'Category'),
    label: String(row.name || 'Category'),
    subtitle: String(row.subtitle || ''),
    tint: String(row.tint || palette[idx]),
    emoji: String(row.emoji || '🍽️'),
    slug: slug || String(row.id),
    image: resolveMediaUrl(rawImg, ''),
    sortOrder: normalizeSortOrder(row.sort_order ?? row.sortOrder),
    cornerId: row.corner_id ?? row.cornerId ?? null,
    corner_id: row.corner_id ?? row.cornerId ?? null
  };
}

function sortCategoriesBySortOrder(list) {
  return [...list]
    .map((item, idx) => ({ item, idx }))
    .toSorted((a, b) => {
      const sa = a.item.sortOrder ?? Number.MAX_SAFE_INTEGER;
      const sb = b.item.sortOrder ?? Number.MAX_SAFE_INTEGER;
      if (sa !== sb) return sa - sb;
      const ac = isComboCategory(a.item);
      const bc = isComboCategory(b.item);
      if (ac && !bc) return -1;
      if (!ac && bc) return 1;
      return a.idx - b.idx;
    })
    .map(({ item }) => item);
}

function sortBySortOrder(list) {
  return [...list]
    .map((item, idx) => ({ item, idx }))
    .toSorted((a, b) => {
      const sa = a.item.sortOrder ?? Number.MAX_SAFE_INTEGER;
      const sb = b.item.sortOrder ?? Number.MAX_SAFE_INTEGER;
      if (sa !== sb) return sa - sb;
      return a.idx - b.idx;
    })
    .map(({ item }) => item);
}

export function applyImageFallback(event, fallbackUrl = '/images/taj-logo.png') {
  const img = event?.currentTarget;
  if (!img || img.dataset.fbApplied === '1') return;
  img.dataset.fbApplied = '1';
  img.src = fallbackUrl;
}

export function computeDishAvailability(dish, settings = null, cornersMap = null, now = new Date()) {
  if (!dish) return { inStockNow: false, reason: 'Unavailable' };
  const baseInStock = resolveEffectiveDishInStock(dish, settings, now.getTime());
  if (!resolveEffectivePortionsInStock(dish, baseInStock)) {
    return { inStockNow: false, reason: 'Sold Out' };
  }

  const cornerId = dish.cornerId ? String(dish.cornerId).trim().toLowerCase() : null;
  if (cornerId && cornersMap instanceof Map) {
    const corner = cornersMap.get(cornerId);
    if (!corner && cornersMap.size > 0) {
      return { inStockNow: false, reason: 'Unavailable' };
    }
    if (corner && corner.isEnabledByKitchen === false) {
      return { inStockNow: false, reason: `${corner.name} Unavailable` };
    }
    if (corner && !corner.isOpenByCorner) {
      return { inStockNow: false, reason: `${corner.name} Closed` };
    }
  }

  const istString = now.toLocaleString('en-US', { timeZone: 'Asia/Kolkata' });
  const istNow = new Date(istString);
  const DAY_NAMES = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];
  const currentDay = istNow.getDay();
  const currentDayCode = DAY_NAMES[currentDay];
  const availableDays = dish.availableDays ?? dish.available_days;

  if (Array.isArray(availableDays) && availableDays.length > 0 && availableDays.length < 7) {
    const normalizedDays = availableDays.map((d) =>
      typeof d === 'number' ? DAY_NAMES[d] : String(d).toLowerCase().trim()
    );
    if (!normalizedDays.includes(currentDayCode) && !availableDays.includes(currentDay)) {
      return { inStockNow: false, reason: 'Not Served Today' };
    }
  }

  const timeRestricted = Boolean(dish.timeRestricted ?? dish.time_restricted);
  const availableFrom = dish.availableFrom ?? dish.available_from;
  const availableTo = dish.availableTo ?? dish.available_to;
  if (timeRestricted && availableFrom && availableTo) {
    const [fromH, fromM] = String(availableFrom).split(':').map(Number);
    const [toH, toM] = String(availableTo).split(':').map(Number);

    const startTime = new Date(istNow);
    startTime.setHours(fromH || 0, fromM || 0, 0, 0);

    const endTime = new Date(istNow);
    endTime.setHours(toH || 0, toM || 0, 0, 0);

    if (endTime <= startTime) {
      if (istNow.getHours() < toH || (istNow.getHours() === toH && istNow.getMinutes() < toM)) {
        startTime.setDate(startTime.getDate() - 1);
      } else {
        endTime.setDate(endTime.getDate() + 1);
      }
    }

    const currentMillis = istNow.getTime();
    if (currentMillis < startTime.getTime() || currentMillis > endTime.getTime()) {
      return { inStockNow: false, reason: `Available ${availableFrom}–${availableTo}` };
    }
  }

  return { inStockNow: true, reason: null };
}

export function normalizeOrderFromDb(row) {
  if (!row || typeof row !== 'object') return null;
  const numericTotal = typeof row.total === 'number'
    ? row.total
    : (parseFloat(String(row.total || '0').replace(/[^0-9.]/g, '')) || 0);
  const addrDetails = (row.address_details && typeof row.address_details === 'object') ? row.address_details : {};
  const createdMs = typeof row.created_at === 'number'
    ? row.created_at
    : (Date.parse(row.created_at || '') || Date.now());
  const rawItems = parseJsonArray(row.items, []);
  const formattedItemLines = rawItems.map((it) => {
    if (typeof it === 'string') return it;
    const qty = Number(it?.quantity ?? it?.qty ?? 1) || 1;
    const portion = it?.portionLabel ? ` (${it.portionLabel})` : '';
    return `${it?.name || 'Dish'}${portion} ×${qty}`;
  });
  const rawStatus = String(row.status || 'accepted').toLowerCase();
  const statusDisplayMap = {
    pending_payment: 'Pending Payment',
    pending: 'Pending Confirmation',
    accepted: 'Accepted',
    cooking: 'Kitchen Prep',
    ready_for_pickup: 'Ready for Pickup',
    on_the_way: 'Out for Delivery',
    delivered: 'Delivered',
    undelivered: 'Undelivered',
    cancelled: 'Cancelled'
  };
  const stageByStatus = {
    pending_payment: 0,
    pending: 0,
    accepted: 0,
    cooking: 1,
    ready_for_pickup: 2,
    on_the_way: 3,
    delivered: 4
  };
  const displayId = String(row.id || '').replace(/^#/, '');
  const stepIdx = typeof row.step_index === 'number'
    ? row.step_index
    : (stageByStatus[rawStatus] ?? (Number(row.stepIndex) || 0));

  return {
    id: displayId,
    rawId: String(row.id),
    date: formatOrderTimestampLabel(createdMs),
    createdAt: createdMs,
    created_at: createdMs,
    createdAtLabel: new Date(createdMs).toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' }),
    rawStatus,
    status: statusDisplayMap[rawStatus] || String(row.status_label || row.statusLabel || 'Accepted'),
    statusLabel: String(row.status_label || row.statusLabel || statusDisplayMap[rawStatus] || 'Accepted'),
    stepIndex: stepIdx,
    total: numericTotal,
    totalFormatted: `₹${Math.round(numericTotal)}`,
    numericTotal,
    subtotal: Number(addrDetails.subtotal) || numericTotal,
    discount: Number(addrDetails.discount) || 0,
    deliveryFee: Number(addrDetails.deliveryFee) || 0,
    platformFee: Number(addrDetails.platformFee) || 0,
    items: formattedItemLines.length > 0 ? formattedItemLines : [String(row.items_summary || row.itemsSummary || 'SMM Taj Order')],
    rawItems,
    itemIds: rawItems.map((i) => i?.id).filter(Boolean),
    itemsSummary: String(row.items_summary || row.itemsSummary || ''),
    eta: String(row.eta || '20 - 28 Minutes'),
    pickupCode: String(row.pickup_code || row.pickupCode || ''),
    trackingToken: row.tracking_token || row.trackingToken || null,
    tracking_token: row.tracking_token || row.trackingToken || null,
    paymentMethod: String(row.payment_method || row.paymentMethod || 'Cash on Delivery (COD)'),
    paymentStatus: String(row.payment_status || row.paymentStatus || 'Cash on Delivery'),
    isPaidOnline: Boolean(row.is_paid_online ?? row.isPaidOnline),
    doorstepUpi: Boolean(row.doorstep_upi ?? row.doorstepUpi),
    cashCollected: Number(row.cash_collected ?? row.cashCollected) || 0,
    cfPaymentId: row.cf_payment_id || row.cfPaymentId || null,
    cfPaymentStatus: row.cf_payment_status || row.cfPaymentStatus || null,
    paidMidDelivery: Boolean(addrDetails.paidMidDelivery || row.paidMidDelivery || String(row.cf_order_id || row.cfOrderId || '').startsWith('midpay_')),
    deliveredAt: row.delivered_at ?? row.deliveredAt ?? null,
    cancellationReason: row.cancellation_reason || row.cancellationReason || null,
    refundStatus: addrDetails.refund_status || null,
    refundMessage: addrDetails.refund_message || null,
    customerName: String(row.customer_name || row.customerName || 'Guest'),
    customerPhone: String(row.customer_phone || row.customerPhone || ''),
    customerEmail: String(row.customer_email || row.customerEmail || ''),
    userId: row.user_id || row.userId || null,
    address: String(row.delivery_address || row.address || ''),
    addressDetails: addrDetails,
    address_details: addrDetails,
    assignedRiderPin: row.assigned_rider_pin ?? row.assignedRiderPin ?? null,
    assignedRiderName: row.assigned_rider_name ?? row.assignedRiderName ?? null,
    rider: row.assigned_rider_name || row.assignedRiderName || null,
    assignedRiderPhone: row.assigned_rider_phone ?? row.assignedRiderPhone ?? null,
    assignedRiderVehicle: row.assigned_rider_vehicle ?? row.assignedRiderVehicle ?? null,
    orderScope: row.order_scope || addrDetails.orderScope || 'main_only',
    cornerStatuses: row.corner_statuses || addrDetails.cornerStatuses || null,
    pickupLocationType: row.pickup_location_type || addrDetails.pickupLocationType || 'smm_main',
    pickupCornerId: row.pickup_corner_id || addrDetails.pickupCornerId || null,
    settledCorners: row.settled_corners || {},
    cfOrderId: row.cf_order_id || row.cfOrderId || null,
    branch: addrDetails.branch || 'branch-ramanagara',
    stageIndex: Math.max(0, Math.min(4, stepIdx)),
    canCancel: ['pending', 'accepted'].includes(rawStatus) && (Date.now() - createdMs) <= 135000
  };
}

export function resolveStoreBranch(settings = null) {
  const s = (settings && typeof settings === 'object') ? settings : {};
  const minPrep = Number(s.kitchenPrepMinMins) || 15;
  const maxPrep = Number(s.kitchenPrepMaxMins) || 20;
  const fullAddr = String(
    s.address ||
    s.restaurantAddress ||
    'Opposite Railway Station, Old B.M. Road, Ramanagara - 562159'
  ).trim();
  const shortLabel = String(
    s.restaurantAddress ||
    s.address ||
    'Opposite Railway Station, Old B.M. Road, Ramanagara - 562159'
  ).trim();
  const phone = String(s.restaurantPhone || s.phone || s.helpline || '+91 78297 42661').trim();
  const lat = Number(s.storeLat ?? s.restaurantLat);
  const lng = Number(s.storeLng ?? s.restaurantLng);
  return {
    id: 'branch-ramanagara',
    name: String(s.restaurantName || 'SMM Taj Imperia').trim(),
    restaurantType: String(s.restaurantType || 'Multi-Cuisine Restaurant').trim(),
    label: shortLabel,
    fullAddress: fullAddr,
    branch: String(s.branch || 'SMM Taj Imperia • Multi-Cuisine Restaurant').trim(),
    eta: `${minPrep + 5}–${maxPrep + 8} mins`,
    distance: 'Opposite Railway Station',
    phone,
    supportEmail: String(s.supportEmail || 'support@smmtajimperia.foodbliz.in').trim(),
    mapUrl: String(s.restaurantMapsUrl || 'https://maps.app.goo.gl/uNRbdsH6PcHLvGSU6').trim(),
    lat: Number.isFinite(lat) ? lat : RESTAURANT_ANCHOR.lat,
    lng: Number.isFinite(lng) ? lng : RESTAURANT_ANCHOR.lng,
    deliveryRadiusKm: Number(s.deliveryRadiusKm) || 7,
    deliveryBaseRadiusKm: Number(s.deliveryBaseRadiusKm ?? s.deliveryRadiusKm) || 7,
    deliveryExtraPerKmFee: Number(s.deliveryExtraPerKmFee) || 0,
    codDistanceLimitEnabled: Boolean(s.codDistanceLimitEnabled),
    codMaxDistanceKm: Number(s.codMaxDistanceKm) || 3,
    openTime: String(s.openTime || s.storeOpenTime || '11:00 AM').trim(),
    closeTime: String(s.closeTime || s.storeCloseTime || '11:30 PM').trim(),
    mainCornerImage: resolveMediaUrl(s.mainCornerImage || '/images/taj-logo.png', '/images/taj-logo.png'),
    menuPolicies: Array.isArray(s.menuPolicies) ? s.menuPolicies : []
  };
}

export function computeLoyaltyPoints(orders = []) {
  if (!Array.isArray(orders)) return 0;
  return orders
    .filter((o) => o && (o.rawStatus === 'delivered' || o.status === 'Delivered'))
    .reduce((sum, o) => sum + Math.round((Number(o.numericTotal ?? o.total) || 0) / 5), 0);
}

function parseHourMinute(str, fallback) {
  if (!str) return fallback;
  const m = String(str).trim().match(/^(\d{1,2})(?::(\d{2}))?\s*(AM|PM)?$/i);
  if (!m) return fallback;
  let h = parseInt(m[1], 10);
  const min = parseInt(m[2] || '0', 10);
  const mod = (m[3] || '').toUpperCase();
  if (mod === 'PM' && h < 12) h += 12;
  if (mod === 'AM' && h === 12) h = 0;
  if (!Number.isFinite(h) || !Number.isFinite(min) || h < 0 || h > 23 || min < 0 || min > 59) {
    return fallback;
  }
  return h * 60 + min;
}

export function isUnderMaintenance(nowInput = null, options = {}) {
  return Boolean(getMaintenanceState(nowInput, options).active);
}

/**
 * Computes effective kitchen status mode ('open', 'rush', 'closed') and IST schedule state.
 */
export function resolveStoreStatusMode(settings = null, nowInput = null) {
  if (getMaintenanceState(nowInput).active) return 'closed';
  if (!settings || typeof settings !== 'object') return 'open';
  if (settings.storeOpen === false) return 'closed';

  const now = nowInput instanceof Date
    ? nowInput
    : (typeof nowInput === 'number' ? new Date(nowInput) : new Date());
  const istDate = new Date(now.toLocaleString('en-US', { timeZone: 'Asia/Kolkata' }));
  const minsNow = istDate.getHours() * 60 + istDate.getMinutes();

  const rawOpen = settings.openTime ?? settings.storeOpenTime ?? '11:00 AM';
  const rawClose = settings.closeTime ?? settings.storeCloseTime ?? '11:30 PM';
  const openMins = parseHourMinute(rawOpen, 11 * 60);
  const closeMins = parseHourMinute(rawClose, 23 * 60 + 30);

  if (openMins < closeMins) {
    if (minsNow < openMins || minsNow >= closeMins) return 'closed';
  } else if (openMins > closeMins) {
    if (minsNow < openMins && minsNow >= closeMins) return 'closed';
  }

  const pauseUntil = Number(settings.pauseUntil || 0);
  if (settings.isRushPaused && pauseUntil > Date.now()) return 'rush';
  if (settings.kitchenBusyMode || settings.statusMode === 'busy') return 'rush';
  return 'open';
}

function formatTime12hLabel(str, fallback = '11:00 AM') {
  const raw = String(str || '').trim();
  if (!raw) return fallback;
  if (/am|pm/i.test(raw)) return raw;
  const parts = raw.split(':');
  if (parts.length < 2) return raw;
  const h = parseInt(parts[0], 10);
  const m = parseInt(parts[1], 10);
  if (!Number.isFinite(h) || !Number.isFinite(m)) return raw;
  const period = h >= 12 ? 'PM' : 'AM';
  const hour12 = h % 12 || 12;
  return `${hour12}:${String(m).padStart(2, '0')} ${period}`;
}

/**
 * Computes rich closed-state metadata for Hero showcase & Menu notice strip in IST.
 */
export function getStoreClosedDisplayInfo(settings = null, nowInput = null) {
  const s = (settings && typeof settings === 'object') ? settings : {};
  const activeMaint = getMaintenanceState(nowInput);
  if (activeMaint && activeMaint.active) {
    const untilLabel = activeMaint.untilLabel || '12:30 PM';
    const humanStr = activeMaint.humanStr || '0m 0s';
    const humanShort = activeMaint.humanShort || '0m';
    const clockStr = activeMaint.clockStr || untilLabel;
    const rawClose = s.closeTime ?? s.storeCloseTime ?? '11:30 PM';
    return {
      closedMode: 'maintenance',
      headline: activeMaint.headline || 'We Are Under Maintenance',
      pillLead: 'Under Maintenance',
      pillCountdown: `Resumes ${untilLabel} (${humanStr})`,
      heroTitleLine1: activeMaint.heroTitleLine1 || 'We Are Under',
      heroTitleLine2: activeMaint.heroTitleLine2 || 'Maintenance',
      heroHoursText: activeMaint.shortNotice || `Do not order till ${untilLabel}`,
      heroHintText: activeMaint.subtext || `You can browse our menu freely. Ordering resumes automatically at ${untilLabel} IST.`,
      menuStripSub: `${activeMaint.shortNotice || `Do not order till ${untilLabel}`} • Save items to your basket`,
      menuBadgeText: `Opens ${untilLabel} (${humanShort})`,
      buttonText: `🛠️ Maintenance — Do Not Order Till ${untilLabel}`,
      toastText: `🛠️ ${activeMaint.message || `We are under maintenance. Please do not order till ${untilLabel}.`}`,
      openTimeStr: untilLabel,
      closeTimeStr: formatTime12hLabel(rawClose, '11:30 PM'),
      hasTimer: activeMaint.remainingSeconds > 0,
      remainingSeconds: activeMaint.remainingSeconds,
      clockStr,
      humanStr,
      humanShort,
      maintenanceInfo: activeMaint,
    };
  }

  const now = nowInput instanceof Date ? nowInput : new Date();
  const istDate = new Date(now.toLocaleString('en-US', { timeZone: 'Asia/Kolkata' }));
  const hoursNow = istDate.getHours();
  const minsPartNow = istDate.getMinutes();
  const secsNow = istDate.getSeconds();
  const minsNow = hoursNow * 60 + minsPartNow;

  const rawOpen = s.openTime ?? s.storeOpenTime ?? '11:00 AM';
  const rawClose = s.closeTime ?? s.storeCloseTime ?? '11:30 PM';
  const openMins = parseHourMinute(rawOpen, 11 * 60);
  const closeMins = parseHourMinute(rawClose, 23 * 60 + 30);
  const openTimeStr = formatTime12hLabel(rawOpen, '11:00 AM');
  const closeTimeStr = formatTime12hLabel(rawClose, '11:30 PM');

  let isClockClosed = false;
  if (openMins < closeMins) {
    isClockClosed = minsNow < openMins || minsNow >= closeMins;
  } else if (openMins > closeMins) {
    isClockClosed = minsNow < openMins && minsNow >= closeMins;
  }

  let remainingSeconds = 0;
  if (isClockClosed) {
    if (minsNow < openMins) {
      remainingSeconds = Math.max(1, (openMins - minsNow) * 60 - secsNow);
    } else {
      remainingSeconds = Math.max(1, ((24 * 60 - minsNow) + openMins) * 60 - secsNow);
    }
  }

  const hrs = Math.floor(remainingSeconds / 3600);
  const remMins = Math.floor((remainingSeconds % 3600) / 60);
  const remSecs = remainingSeconds % 60;
  const humanStr = hrs > 0
    ? `${hrs}h ${remMins}m`
    : (remMins > 0 ? `${remMins}m ${String(remSecs).padStart(2, '0')}s` : `${remSecs}s`);
  const humanShort = hrs > 0
    ? `${hrs}h ${remMins}m`
    : (remMins > 0 ? `${remMins}m` : `${remSecs}s`);

  const hoursRangeText = `Open from ${openTimeStr} to ${closeTimeStr}`;
  const rawClosedReason = String(s.storeClosedReason || '').trim();

  let closedMode = 'closed_night';
  let headline = 'Kitchen Closed';
  let pillLead = 'Kitchen Closed';
  let pillCountdown = `Opens ${openTimeStr}`;
  let heroTitleLine1 = 'Kitchen is';
  let heroTitleLine2 = 'Closed Now';
  let heroHoursText = hoursRangeText;
  let heroHintText = 'Browse dishes & save your basket';
  let menuStripSub = `${hoursRangeText} • Save items to your basket`;
  let menuBadgeText = `Opens ${openTimeStr}`;
  let buttonText = `Opens ${openTimeStr}`;
  let toastText = `🌙 The kitchen is currently closed (${hoursRangeText}). Your basket stays saved!`;
  let hasTimer = false;

  if (isClockClosed && minsNow < openMins && (openMins < closeMins || minsNow >= closeMins)) {
    closedMode = 'opening_soon';
    headline = 'Kitchen Opening Soon';
    pillLead = 'Opening Soon';
    pillCountdown = `Reopens in ${humanStr}`;
    heroTitleLine1 = 'Kitchen Opens';
    heroTitleLine2 = `at ${openTimeStr}`;
    heroHintText = 'Browse dishes & save your basket for opening time';
    menuBadgeText = `Opens in ${humanStr}`;
    buttonText = `Opens in ${humanStr} (${openTimeStr})`;
    toastText = `⏳ The kitchen opens today at ${openTimeStr} (in ${humanShort}). Your items will stay saved in your basket!`;
    hasTimer = true;
  } else if (isClockClosed) {
    closedMode = 'closed_night';
    headline = 'Kitchen Closed for the Night';
    pillLead = 'Closed Tonight';
    pillCountdown = `Opens ${openTimeStr} (${humanShort})`;
    heroTitleLine1 = 'Closed for';
    heroTitleLine2 = 'the Night';
    heroHintText = `Reopens tomorrow at ${openTimeStr} • Save dishes to basket`;
    menuBadgeText = `Opens ${openTimeStr}`;
    buttonText = `Reopens Tomorrow at ${openTimeStr} (${humanShort})`;
    toastText = `🌙 The kitchen reopens tomorrow at ${openTimeStr} (in ${humanShort}). You can customize your basket!`;
    hasTimer = true;
  } else if (s.storeOpen === false) {
    closedMode = 'manual_paused';
    headline = 'Kitchen Temporarily Closed';
    pillLead = 'Kitchen Paused';
    pillCountdown = 'Resuming Shortly';
    heroTitleLine1 = 'Temporarily';
    heroTitleLine2 = 'Closed Now';
    heroHintText = 'Browse our menu • Ordering resumes shortly';
    menuBadgeText = 'Resuming Shortly';
    buttonText = 'Orders Temporarily Paused';
    toastText = rawClosedReason || 'Orders are temporarily paused. Our kitchen will resume taking orders shortly!';
    hasTimer = false;
  }

  if (rawClosedReason) {
    heroHoursText = rawClosedReason;
    heroHintText = hoursRangeText;
    menuStripSub = rawClosedReason.includes(openTimeStr) && rawClosedReason.includes(closeTimeStr)
      ? rawClosedReason
      : `${rawClosedReason} • ${hoursRangeText}`;
  }

  return {
    closedMode,
    headline,
    pillLead,
    pillCountdown,
    heroTitleLine1,
    heroTitleLine2,
    heroHoursText,
    heroHintText,
    menuStripSub,
    menuBadgeText,
    buttonText,
    toastText,
    openTimeStr,
    closeTimeStr,
    hasTimer,
    remainingSeconds
  };
}

async function apiRequest(url, { method = 'GET', body = undefined, role = null, headers = {}, cache = undefined } = {}) {
  const reqHeaders = role ? buildAuthHeaders(role, headers) : { ...headers };
  let fetchBody;
  if (body !== undefined) {
    if (body instanceof ArrayBuffer || body instanceof Uint8Array || body instanceof Blob) {
      fetchBody = body;
    } else {
      reqHeaders['Content-Type'] = reqHeaders['Content-Type'] || 'application/json';
      fetchBody = JSON.stringify(body);
    }
  }
  const res = await fetch(url, {
    method,
    headers: reqHeaders,
    body: fetchBody,
    ...(cache ? { cache } : {})
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    if (res.status === 401 && role) {
      clearAuthSession(role);
    }
    const err = new Error(data?.message || data?.error || `Request failed (${res.status})`);
    err.status = res.status;
    err.code = data?.code || null;
    err.payload = data;
    throw err;
  }
  return data;
}

export async function fetchPublicMenu({ bypassCache = false } = {}) {
  const qs = bypassCache ? `&fresh=1&_t=${Date.now()}` : '';
  const fetchOpts = bypassCache ? { cache: 'no-store' } : {};
  const [menuRes, settingsRes, cornersRes] = await Promise.all([
    apiRequest(`/api/admin-store?action=public_menu${qs}`, fetchOpts),
    fetchStoreSettings({ bypassCache }).catch(() => ({})),
    fetchPublicCorners({ bypassCache }).catch(() => ({ corners: [] }))
  ]);
  const catImages = menuRes?.categoryImages || {};
  const categories = sortCategoriesBySortOrder(
    (Array.isArray(menuRes?.categories) ? menuRes.categories : [])
      .map((row) => normalizeCategoryFromDb(row, catImages))
      .filter(Boolean)
  );
  const dishes = sortBySortOrder(
    (Array.isArray(menuRes?.dishes) ? menuRes.dishes : [])
      .map(normalizeDishFromDb)
      .filter(Boolean)
  );
  const mainImg = resolveMediaUrl(cornersRes?.mainCornerImage || '/images/taj-logo.png', '/images/taj-logo.png');
  const rawCorners = Array.isArray(cornersRes?.corners) ? cornersRes.corners : [];
  const withDistance = applyCornerDistanceConfigsMap(rawCorners, settingsRes?.cornerDistanceConfigs);
  const hydratedCorners = applyCornerPrepTimesMap(withDistance, settingsRes?.cornerPrepTimes);
  const corners = hydratedCorners
    .map((c) => normalizeCornerRecord(c))
    .filter((c) => c && c.id)
    .map((c) => ({
      ...c,
      image: resolveMediaUrl(c.image || '', mainImg)
    }));
  return {
    categories,
    dishes,
    categoryImages: catImages,
    corners,
    mainCornerImage: mainImg,
    settings: settingsRes || {}
  };
}

export async function fetchStoreSettings({ bypassCache = false } = {}) {
  const qs = bypassCache ? `&fresh=1&_t=${Date.now()}` : '';
  const data = await apiRequest(`/api/admin-store?action=get_settings${qs}`, bypassCache ? { cache: 'no-store' } : {});
  return data?.settings || {};
}

export async function fetchPublicCorners({ bypassCache = false } = {}) {
  const qs = bypassCache ? `&fresh=1&_t=${Date.now()}` : '';
  return apiRequest(`/api/admin-store?action=public_corners${qs}`, bypassCache ? { cache: 'no-store' } : {});
}

export async function verifyCheckoutCart(payload) {
  return apiRequest('/api/checkout', { method: 'POST', body: payload });
}

export function isCodEnabled(settings = null) {
  return Boolean(!settings || settings.codEnabled !== false);
}

export async function checkCodEligibility({ phone, userId, lat = null, lng = null, items = [] } = {}) {
  const numLat = (lat === null || lat === undefined || lat === '') ? NaN : Number(lat);
  const numLng = (lng === null || lng === undefined || lng === '') ? NaN : Number(lng);
  const hasCoords = Number.isFinite(numLat) && Number.isFinite(numLng) && (numLat !== 0 || numLng !== 0);
  const cleanItems = Array.isArray(items) && items.length > 0
    ? items.map((it) => ({
        id: it?.id || it?.dish?.id || null,
        name: it?.name || it?.dish?.name || '',
        ...((it?.cornerId ?? it?.corner_id ?? it?.dish?.cornerId)
          ? { cornerId: String(it?.cornerId ?? it?.corner_id ?? it?.dish?.cornerId).trim().toLowerCase() }
          : {}),
      }))
    : [];
  const res = await apiRequest('/api/order-action', {
    method: 'POST',
    body: {
      action: 'check_cod_eligibility',
      ...(phone ? { phone, customerPhone: phone } : {}),
      ...(userId ? { userId } : {}),
      ...(hasCoords ? { lat: numLat, lng: numLng } : {}),
      ...(cleanItems.length > 0 ? { items: cleanItems } : {}),
    }
  });
  const serverCodEnabled = res?.codEnabled !== false && res?.codDisabledGlobal !== true;
  return {
    ...res,
    codEnabled: serverCodEnabled,
    codDisabledGlobal: Boolean(res?.codDisabledGlobal || !serverCodEnabled),
    codBlocked: Boolean(res?.codBlocked),
    codDisabledByDistance: Boolean(res?.codDisabledByDistance),
    codMaxDistanceKm: res?.codMaxDistanceKm ?? null,
    codDistanceKm: res?.codDistanceKm ?? null,
    codDistanceOriginType: res?.codDistanceOriginType || 'kitchen',
    codDistanceOriginName: res?.codDistanceOriginName || 'SMM Taj Main Kitchen',
    codDistanceReason: res?.codDistanceReason || null,
  };
}

export async function getCashfreeStatus() {
  try {
    const res = await fetch('/api/cashfree-create-order', { method: 'GET' });
    const data = await res.json().catch(() => ({}));
    return { configured: Boolean(data?.configured), env: data?.env || 'TEST' };
  } catch {
    return { configured: false, env: 'TEST' };
  }
}

export async function createCashfreeOrder(payload) {
  const headers = await getCustomerAuthHeaders();
  return apiRequest('/api/cashfree-create-order', {
    method: 'POST',
    headers,
    body: { action: 'create', ...payload }
  });
}

async function getCustomerAuthHeaders() {
  try {
    if (supabase && supabase.auth && typeof supabase.auth.getSession === 'function') {
      const { data } = await supabase.auth.getSession();
      const token = data?.session?.access_token;
      if (token) return { Authorization: `Bearer ${token}` };
    }
  } catch {}
  return {};
}

export async function verifyCashfreePayment(payload) {
  const headers = await getCustomerAuthHeaders();
  return apiRequest('/api/cashfree-create-order', {
    method: 'POST',
    headers,
    body: { action: 'verify_payment', ...payload }
  });
}

export async function createMidDeliveryCashfreeOrder(payload) {
  const headers = await getCustomerAuthHeaders();
  return apiRequest('/api/cashfree-create-order', {
    method: 'POST',
    headers,
    body: { action: 'create_mid_delivery_pg', ...payload }
  });
}

export function isOrderPaidOnline(order) {
  if (!order) return false;
  const method = String(order.paymentMethod || order.payment_method || '').toLowerCase();
  const status = String(order.paymentStatus || order.payment_status || '').toLowerCase();
  const cfStatus = String(order.cfPaymentStatus || order.cf_payment_status || '').toLowerCase();
  const addr = (order.address_details && typeof order.address_details === 'object')
    ? order.address_details
    : ((order.addressDetails && typeof order.addressDetails === 'object') ? order.addressDetails : {});
  const cashVal = Number(order.cash_collected ?? order.cashCollected ?? 0);
  const isCodOrCashSettled = Boolean(
    (method.includes('cod') || method.includes('cash')) &&
    order.is_paid_online !== true &&
    order.isPaidOnline !== true &&
    cfStatus !== 'success' &&
    !addr.paidMidDelivery
  );
  return Boolean(
    order.is_paid_online ||
    order.isPaidOnline ||
    addr.paidMidDelivery ||
    order.paidMidDelivery ||
    (status === 'paid' && !isCodOrCashSettled && !(cashVal > 0)) ||
    cfStatus === 'success' ||
    cfStatus === 'refund_initiated' ||
    cfStatus === 'refunded' ||
    method.includes('online') ||
    method.includes('upi') ||
    method.includes('card') ||
    method.includes('prepaid')
  );
}

export function isOrderPaidMidDelivery(order) {
  if (!order || !isOrderPaidOnline(order)) return false;
  const addr = (order.address_details && typeof order.address_details === 'object')
    ? order.address_details
    : ((order.addressDetails && typeof order.addressDetails === 'object') ? order.addressDetails : {});
  const cfId = String(order.cfOrderId || order.cf_order_id || '');
  return Boolean(order.paidMidDelivery || addr.paidMidDelivery || cfId.startsWith('midpay_') || cfId.includes('_midpay_'));
}

export function isTakeawayOrderRecord(order) {
  if (!order) return false;
  const addr = (order.address_details && typeof order.address_details === 'object')
    ? order.address_details
    : ((order.addressDetails && typeof order.addressDetails === 'object') ? order.addressDetails : {});
  const tag = String(addr.tag || addr.fulfillmentType || order.orderType || order.fulfillmentType || order.deliveryMode || '').toLowerCase();
  const fullAddr = String(order.deliveryAddress || order.delivery_address || order.address || '').toLowerCase();
  const payMethod = String(order.paymentMethod || order.payment_method || '').toLowerCase();
  return Boolean(
    tag.includes('takeaway') ||
    tag.includes('pickup') ||
    fullAddr.includes('takeaway') ||
    fullAddr.includes('self pickup') ||
    fullAddr.includes('self-pickup') ||
    fullAddr.includes('counter pickup') ||
    payMethod.includes('takeaway')
  );
}

export function getOrderNumericTotal(order) {
  if (!order) return 0;
  const addr = (order.address_details && typeof order.address_details === 'object')
    ? order.address_details
    : ((order.addressDetails && typeof order.addressDetails === 'object') ? order.addressDetails : {});
  if (typeof addr.numericTotal === 'number' && Number.isFinite(addr.numericTotal) && addr.numericTotal > 0) {
    return Math.round(addr.numericTotal);
  }
  if (typeof order.numericTotal === 'number' && Number.isFinite(order.numericTotal) && order.numericTotal > 0) {
    return Math.round(order.numericTotal);
  }
  if (typeof order.numeric_total === 'number' && Number.isFinite(order.numeric_total) && order.numeric_total > 0) {
    return Math.round(order.numeric_total);
  }
  const parsed = parseFloat(String(order.total || order.rawTotal || '0').replace(/[^0-9.]/g, '')) || 0;
  return Math.round(parsed);
}

export function canPayOrderMidDelivery(order) {
  if (!order) return false;
  const rawStatus = String(order.rawStatus || order.status || '').toLowerCase().replace(/\s+/g, '_');
  const allowed = ['pending', 'accepted', 'cooking', 'preparing', 'ready_for_pickup', 'on_the_way'];
  if (!allowed.includes(rawStatus)) return false;
  if (isOrderPaidOnline(order)) return false;
  return getOrderNumericTotal(order) > 0;
}

export function applyMidDeliveryPaymentToOrderList(prevOrders, serverOrder, fallbackOrderId = null) {
  const list = Array.isArray(prevOrders) ? [...prevOrders] : [];
  const rawId = serverOrder?.id || fallbackOrderId;
  if (!rawId) return list;
  const cleanTarget = String(rawId).trim().replace(/^#/, '');
  const normalizedIncoming = serverOrder ? normalizeOrderFromDb(serverOrder) : null;
  const idx = list.findIndex((o) => o && String(o.id || '').trim().replace(/^#/, '') === cleanTarget);
  if (idx === -1) {
    return normalizedIncoming ? [normalizedIncoming, ...list] : list;
  }
  const existing = list[idx];
  const existingAddr = existing.addressDetails || existing.address_details;
  const incomingAddr = normalizedIncoming?.addressDetails || serverOrder?.address_details;
  const mergedAddr = {
    ...(existingAddr && typeof existingAddr === 'object' ? existingAddr : null),
    ...(incomingAddr && typeof incomingAddr === 'object' ? incomingAddr : null),
    paidMidDelivery: true,
    paidMidDeliveryAt: normalizedIncoming?.addressDetails?.paidMidDeliveryAt || Date.now()
  };
  list[idx] = {
    ...existing,
    ...(normalizedIncoming && typeof normalizedIncoming === 'object' ? normalizedIncoming : null),
    id: existing.id || normalizedIncoming?.id || cleanTarget,
    paymentMethod: normalizedIncoming?.paymentMethod || serverOrder?.payment_method || 'Online',
    paymentStatus: normalizedIncoming?.paymentStatus || serverOrder?.payment_status || 'Paid',
    isPaidOnline: true,
    doorstepUpi: Boolean(normalizedIncoming?.doorstepUpi ?? serverOrder?.doorstep_upi ?? false),
    cashCollected: 0,
    cfOrderId: normalizedIncoming?.cfOrderId || serverOrder?.cf_order_id || existing.cfOrderId || null,
    cfPaymentId: normalizedIncoming?.cfPaymentId || serverOrder?.cf_payment_id || existing.cfPaymentId || null,
    cfPaymentStatus: 'SUCCESS',
    paidMidDelivery: true,
    addressDetails: mergedAddr,
    address_details: mergedAddr
  };
  return list;
}

let cashfreeSdkPromise = null;
function loadCashfreeSdk() {
  if (typeof window === 'undefined') return Promise.resolve(null);
  if (typeof window.Cashfree === 'function') return Promise.resolve(window.Cashfree);
  if (cashfreeSdkPromise) return cashfreeSdkPromise;
  cashfreeSdkPromise = new Promise((resolve) => {
    const script = document.createElement('script');
    script.src = 'https://sdk.cashfree.com/js/v3/cashfree.js';
    script.async = true;
    script.addEventListener('load', () => resolve(window.Cashfree || null), { once: true });
    script.addEventListener('error', () => resolve(null), { once: true });
    document.head.appendChild(script);
  });
  return cashfreeSdkPromise;
}

export const PENDING_ONLINE_ORDER_KEY = 'smm_pending_online_order';

export function loadPendingOnlineOrderDraft() {
  if (typeof window === 'undefined') return null;
  try {
    const raw =
      window.sessionStorage.getItem(PENDING_ONLINE_ORDER_KEY) ||
      window.localStorage.getItem(PENDING_ONLINE_ORDER_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!parsed || !parsed.cfOrderId) return null;
    const ageMs = parsed.createdAt ? (Date.now() - Number(parsed.createdAt)) : 0;
    if (ageMs > 2 * 60 * 60 * 1000) {
      clearPendingOnlineOrderDraft();
      return null;
    }
    return { draft: parsed, ageMs };
  } catch {
    return null;
  }
}

export function savePendingOnlineOrderDraft(draft) {
  if (typeof window === 'undefined' || !draft) return;
  try {
    const serialized = JSON.stringify(draft);
    window.sessionStorage.setItem(PENDING_ONLINE_ORDER_KEY, serialized);
    window.localStorage.setItem(PENDING_ONLINE_ORDER_KEY, serialized);
  } catch {}
}

export function clearPendingOnlineOrderDraft() {
  if (typeof window === 'undefined') return;
  try {
    window.sessionStorage.removeItem(PENDING_ONLINE_ORDER_KEY);
    window.localStorage.removeItem(PENDING_ONLINE_ORDER_KEY);
  } catch {}
}

export function resetTurnstileChallenge() {
  if (typeof window === 'undefined') return;
  try {
    if (window.turnstile && typeof window.turnstile.reset === 'function') {
      window.turnstile.reset();
    }
  } catch {}
}

export async function launchCashfreeCheckout({ paymentSessionId, env = 'TEST', paymentUrl = null }) {
  if (!paymentSessionId && !paymentUrl) {
    throw new Error('Missing Cashfree payment session.');
  }
  const CashfreeFn = await loadCashfreeSdk();
  if (typeof CashfreeFn === 'function' && paymentSessionId) {
    const mode = String(env || '').toUpperCase() === 'PRODUCTION' ? 'production' : 'sandbox';
    const cf = CashfreeFn({ mode });
    return await cf.checkout({ paymentSessionId, redirectTarget: '_self' });
  }
  if (paymentUrl) {
    window.location.href = paymentUrl;
    return { redirect: true };
  }
  throw new Error('Unable to load Cashfree payment SDK. Please check your connection or use COD.');
}

export async function launchCashfreeMidDeliveryCheckout({ paymentSessionId, cashfreeMode = 'production', env = 'PRODUCTION' }) {
  if (!paymentSessionId) {
    throw new Error('Missing Cashfree payment session.');
  }
  const CashfreeFn = await loadCashfreeSdk();
  if (typeof CashfreeFn !== 'function') {
    throw new Error('Payment gateway is still loading. Please try again in a moment.');
  }
  const mode = cashfreeMode || (String(env || '').toUpperCase() === 'PRODUCTION' ? 'production' : 'sandbox');
  const cashfree = CashfreeFn({ mode });
  return await cashfree.checkout({
    paymentSessionId,
    redirectTarget: '_modal',
    mode
  });
}

export async function placeCustomerOrder({ order, checkoutToken, turnstileToken = null }, role = null) {
  const headers = role ? {} : await getCustomerAuthHeaders();
  return apiRequest('/api/order-action', {
    method: 'POST',
    role,
    headers,
    body: {
      action: 'create_order',
      order,
      checkoutToken,
      ...(turnstileToken ? { turnstileToken } : {})
    }
  });
}

export async function trackGuestOrders(lookups = []) {
  if (!Array.isArray(lookups) || lookups.length === 0) return [];
  const orderIds = [];
  const trackingTokens = {};
  for (const item of lookups) {
    if (!item?.orderId || !item?.trackingToken) continue;
    orderIds.push(item.orderId);
    trackingTokens[item.orderId] = item.trackingToken;
  }
  if (orderIds.length === 0) return [];
  const res = await apiRequest('/api/order-action', {
    method: 'POST',
    body: { action: 'track_orders', orderIds, trackingTokens }
  });
  return (Array.isArray(res?.orders) ? res.orders : []).map(normalizeOrderFromDb).filter(Boolean);
}

async function getAuthenticatedCustomerSession() {
  if (!supabase?.auth || typeof supabase.auth.getSession !== 'function') return null;
  try {
    const res = await supabase.auth.getSession();
    const session = res?.data?.session || null;
    if (session?.access_token && session?.user?.id) {
      return session;
    }
  } catch {}
  return null;
}

export async function fetchAuthenticatedCustomerOrders(user) {
  if (!user?.id && !user?.email) return [];
  const session = await getAuthenticatedCustomerSession();
  if (!session?.access_token) return [];
  try {
    const res = await apiRequest('/api/order-action', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${session.access_token}`
      },
      body: { action: 'track_orders', orderIds: [] }
    });
    return (Array.isArray(res?.orders) ? res.orders : []).map(normalizeOrderFromDb).filter(Boolean);
  } catch {
    return [];
  }
}

export async function syncCustomerOrders({ user = null, lookups = [] } = {}) {
  const [guestOrders, authOrders] = await Promise.all([
    lookups.length > 0 ? trackGuestOrders(lookups).catch(() => []) : Promise.resolve([]),
    user ? fetchAuthenticatedCustomerOrders(user).catch(() => []) : Promise.resolve([])
  ]);

  const byId = new Map();
  for (const ord of [...guestOrders, ...authOrders]) {
    if (!ord || ord.rawStatus === 'pending_payment') continue;
    const key = String(ord.id || '').replace(/^#/, '');
    if (!key) continue;
    const existing = byId.get(key);
    if (!existing) {
      byId.set(key, ord);
    } else {
      byId.set(key, {
        ...existing,
        ...ord,
        trackingToken: ord.trackingToken || existing.trackingToken
      });
    }
  }
  return Array.from(byId.values()).toSorted((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
}

export async function cancelGuestOrder({ orderId, trackingToken, reason = 'Cancelled by customer' }) {
  return apiRequest('/api/order-action', {
    method: 'POST',
    body: { action: 'cancel_order', orderId, trackingToken, reason }
  });
}

export async function olaAutocomplete(input, anchor = RESTAURANT_ANCHOR) {
  const cleanInput = String(input || '').trim();
  if (cleanInput.length < 2) return [];

  try {
    const data = await apiRequest(`/api/ola-maps?action=autocomplete&input=${encodeURIComponent(cleanInput)}`);
    const preds = Array.isArray(data?.predictions) ? data.predictions : [];
    const mapped = preds
      .map((p, idx) => {
        const lat = Number(p?.geometry?.location?.lat);
        const lng = Number(p?.geometry?.location?.lng);
        const title = String(p?.structured_formatting?.main_text || p?.description || 'Location').trim();
        const subtitle = String(p?.structured_formatting?.secondary_text || '').trim();
        return {
          ...p,
          place_id: p?.place_id || `ola_${idx}`,
          title,
          subtitle,
          description: String(p?.description || [title, subtitle].filter(Boolean).join(', ')).trim(),
          geometry: { location: { lat, lng } },
          source: 'ola'
        };
      })
      .filter((item) => Number.isFinite(item.geometry.location.lat) && Number.isFinite(item.geometry.location.lng));
    if (mapped.length > 0) return mapped;
  } catch {}

  // Fallback to Photon/Komoot geocoder anchored around the kitchen
  try {
    const anchorLat = Number(anchor?.lat) || RESTAURANT_ANCHOR.lat;
    const anchorLng = Number(anchor?.lng) || RESTAURANT_ANCHOR.lng;
    const res = await fetch(
      `https://photon.komoot.io/api/?q=${encodeURIComponent(cleanInput)}&lat=${encodeURIComponent(anchorLat)}&lon=${encodeURIComponent(anchorLng)}&limit=5`,
      { signal: (typeof AbortSignal !== 'undefined' && AbortSignal.timeout) ? AbortSignal.timeout(5000) : undefined }
    );
    if (!res.ok) return [];
    const data = await res.json();
    const features = Array.isArray(data?.features) ? data.features : [];
    return features
      .map((item, idx) => {
        const p = item?.properties || {};
        const coords = Array.isArray(item?.geometry?.coordinates) ? item.geometry.coordinates : [];
        const lng = Number(coords[0]);
        const lat = Number(coords[1]);
        const title = String(p.name || p.street || p.district || p.city || 'Location').trim();
        const subtitle = [p.street !== title ? p.street : '', p.district, p.city, p.state, p.postcode]
          .filter(Boolean)
          .join(', ');
        const description = [title, p.street !== title ? p.street : '', p.district, p.city, p.postcode]
          .filter(Boolean)
          .join(', ');
        return {
          place_id: `photon_${idx}_${lat}_${lng}`,
          title,
          subtitle,
          description: description || title,
          structured_formatting: { main_text: title, secondary_text: subtitle },
          geometry: { location: { lat, lng } },
          source: 'photon'
        };
      })
      .filter((item) => Number.isFinite(item.geometry.location.lat) && Number.isFinite(item.geometry.location.lng));
  } catch {
    return [];
  }
}

export async function olaReverseGeocode(lat, lng, { signal = undefined } = {}) {
  const numLat = Number(lat);
  const numLng = Number(lng);
  if (!Number.isFinite(numLat) || !Number.isFinite(numLng)) {
    return {
      formattedAddress: 'Ramanagara',
      flatNo: 'Pinned Doorstep',
      area: 'Ramanagara',
      city: 'Ramanagara',
      pincode: '',
      name: '',
      lat: RESTAURANT_ANCHOR.lat,
      lng: RESTAURANT_ANCHOR.lng,
      source: 'fallback'
    };
  }

  // 1. Primary: Secure Serverless Ola Maps Proxy
  try {
    const res = await fetch(
      `/api/ola-maps?action=reverse&lat=${encodeURIComponent(numLat)}&lng=${encodeURIComponent(numLng)}`,
      {
        headers: { Accept: 'application/json' },
        signal: signal || ((typeof AbortSignal !== 'undefined' && AbortSignal.timeout) ? AbortSignal.timeout(6000) : undefined)
      }
    );
    if (res.ok) {
      const data = await res.json();
      if (data && data.status === 'ok' && Array.isArray(data.results) && data.results.length > 0) {
        const first = data.results[0];
        const comps = Array.isArray(first?.address_components) ? first.address_components : [];
        let locality = '';
        let district = '';
        let sublocality = '';
        let neighborhood = '';
        let postalCode = '';
        let streetAddress = '';

        for (const c of comps) {
          const types = Array.isArray(c?.types) ? c.types : [];
          if (types.includes('postal_code')) postalCode = c.long_name || c.short_name || postalCode;
          else if (types.includes('neighborhood')) neighborhood = c.long_name || neighborhood;
          else if (types.includes('sublocality') || types.includes('sublocality_level_1')) sublocality = c.long_name || sublocality;
          else if (types.includes('locality')) locality = c.long_name || locality;
          else if (types.includes('administrative_area_level_2')) district = c.long_name || district;
          else if (types.includes('street_address') || types.includes('route')) streetAddress = c.long_name || streetAddress;
        }

        const premiseName = (first?.name && first.name !== locality && first.name !== district) ? String(first.name).trim() : '';
        const areaParts = [...new Set([streetAddress, neighborhood, sublocality].filter(Boolean))];
        const areaText = areaParts.length > 0 ? areaParts.join(', ') : (neighborhood || sublocality || premiseName || 'Ramanagara');
        const cityText = locality || district || 'Ramanagara';
        let formattedAddress = String(first?.formatted_address || [premiseName, areaText, cityText, postalCode].filter(Boolean).join(', ')).trim();
        formattedAddress = formattedAddress.replace(/, India$/i, '').trim();

        return {
          ...data,
          formattedAddress,
          flatNo: premiseName || 'Pinned Doorstep',
          name: premiseName,
          area: areaText,
          city: cityText,
          pincode: postalCode,
          lat: numLat,
          lng: numLng,
          source: 'ola'
        };
      }
    }
  } catch (err) {
    if (signal?.aborted) throw err;
  }

  if (signal?.aborted) {
    throw new DOMException('Aborted', 'AbortError');
  }

  // 2. Secondary: OpenStreetMap Nominatim high-precision fallback
  try {
    const res = await fetch(
      `https://nominatim.openstreetmap.org/reverse?format=json&lat=${encodeURIComponent(numLat)}&lon=${encodeURIComponent(numLng)}&zoom=18&addressdetails=1`,
      {
        headers: { 'Accept-Language': 'en' },
        signal: signal || ((typeof AbortSignal !== 'undefined' && AbortSignal.timeout) ? AbortSignal.timeout(5500) : undefined)
      }
    );
    if (res.ok) {
      const data = await res.json();
      if (data && data.address) {
        const addr = data.address;
        const houseNo = addr.house_number || addr.building || '';
        const road = addr.road || addr.residential || addr.street || '';
        const suburb = addr.suburb || addr.neighbourhood || addr.quarter || addr.subdistrict || '';
        const city = addr.city || addr.town || addr.municipality || addr.village || addr.county || 'Ramanagara';
        const pincode = addr.postcode || '';
        const areaParts = [...new Set([houseNo, road, suburb].filter(Boolean))];
        const areaText = areaParts.length > 0 ? areaParts.join(', ') : (suburb || road || 'Doorstep Area');
        const formattedAddress = [areaText, city, pincode].filter(Boolean).join(', ');
        return {
          formattedAddress,
          flatNo: houseNo ? `House #${houseNo}` : 'Pinned Doorstep',
          name: road || suburb || '',
          area: areaText,
          city,
          pincode,
          lat: numLat,
          lng: numLng,
          source: 'nominatim'
        };
      }
    }
  } catch (err) {
    if (signal?.aborted) throw err;
  }

  if (signal?.aborted) {
    throw new DOMException('Aborted', 'AbortError');
  }

  // 3. Tertiary: BigDataCloud client reverse geocoding
  try {
    const res = await fetch(
      `https://api.bigdatacloud.net/data/reverse-geocode-client?latitude=${encodeURIComponent(numLat)}&longitude=${encodeURIComponent(numLng)}&localityLanguage=en`,
      { signal }
    );
    if (res.ok) {
      const bdc = await res.json();
      const locality = bdc?.locality || bdc?.principalSubdivision || '';
      const city = bdc?.city || bdc?.locality || 'Ramanagara';
      const pincode = bdc?.postcode || '';
      const formattedAddress = [locality, city, pincode].filter(Boolean).join(', ');
      if (formattedAddress) {
        return {
          formattedAddress,
          flatNo: 'Pinned Doorstep',
          name: locality,
          area: locality || 'Doorstep Area',
          city,
          pincode,
          lat: numLat,
          lng: numLng,
          source: 'bigdatacloud'
        };
      }
    }
  } catch (err) {
    if (signal?.aborted) throw err;
  }

  return {
    formattedAddress: `Pinned Doorstep (${numLat.toFixed(5)}, ${numLng.toFixed(5)})`,
    flatNo: 'Pinned Doorstep',
    name: 'Ramanagara',
    area: 'Ramanagara',
    city: 'Ramanagara',
    pincode: '',
    lat: numLat,
    lng: numLng,
    source: 'fallback'
  };
}

export async function adminStoreAction(action, payload = {}, role = 'admin') {
  return apiRequest('/api/admin-store', {
    method: 'POST',
    role,
    body: { action, ...payload }
  });
}

export async function orderAction(action, payload = {}, role = 'admin') {
  return apiRequest('/api/order-action', {
    method: 'POST',
    role,
    body: { action, ...payload }
  });
}

export async function kitchenPollOrders({ mode = 'active' } = {}, role = 'admin') {
  const qs = mode ? `&mode=${encodeURIComponent(mode)}` : '';
  const data = await apiRequest(`/api/order-action?action=kitchen_poll${qs}`, { method: 'GET', role });
  const rows = Array.isArray(data) ? data : (Array.isArray(data?.orders) ? data.orders : []);
  return rows.map(normalizeOrderFromDb).filter(Boolean);
}

export async function cornerPollOrders(cornerId, role = 'corner') {
  const qs = cornerId ? `&corner_id=${encodeURIComponent(cornerId)}` : '';
  const data = await apiRequest(`/api/order-action?action=corner_poll${qs}`, { method: 'GET', role });
  return Array.isArray(data) ? data : (Array.isArray(data?.orders) ? data.orders : []);
}

export async function syncAllOrders(mode = 'full', role = 'admin') {
  const data = await apiRequest('/api/order-action', {
    method: 'POST',
    role,
    body: { action: 'sync_orders', mode }
  });
  return (Array.isArray(data?.orders) ? data.orders : []).map(normalizeOrderFromDb).filter(Boolean);
}

export async function uploadR2Image(file, keyHint = null, role = 'admin') {
  const buffer = await file.arrayBuffer();
  const safeName = String(file.name || `upload_${Date.now()}.jpg`).replace(/[^a-zA-Z0-9._-]/g, '_');
  const key = keyHint || `dishes/${Date.now()}_${safeName}`;
  return apiRequest('/api/r2-upload', {
    method: 'POST',
    role,
    headers: {
      'Content-Type': file.type || 'image/jpeg',
      'x-key': key
    },
    body: buffer
  });
}

export async function listR2Media(prefix = '', role = 'admin') {
  const qs = prefix ? `?prefix=${encodeURIComponent(prefix)}` : '';
  return apiRequest(`/api/r2-list${qs}`, { method: 'GET', role });
}

export async function deleteR2Media(key, role = 'admin') {
  return apiRequest('/api/r2-delete', {
    method: 'POST',
    role,
    body: { key }
  });
}

export async function generateDoorstepQr({ orderId, amount, customerName }, role = 'rider') {
  return apiRequest('/api/cashfree-generate-qr', {
    method: 'POST',
    role,
    body: { orderId, amount, customerName }
  });
}

export async function triggerRiderPayout(payload) {
  return apiRequest('/api/cashfree-payout', {
    method: 'POST',
    role: 'owner',
    body: payload
  });
}

// Guest Order Tracking Token persistence
export function loadTrackedOrderLookups() {
  if (typeof window === 'undefined') return [];
  try {
    const raw = window.localStorage.getItem(TRACKED_ORDERS_KEY);
    const parsed = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed.filter((x) => x?.orderId && x?.trackingToken) : [];
  } catch {
    return [];
  }
}

export function saveTrackedOrderLookup(orderId, trackingToken) {
  if (typeof window === 'undefined' || !orderId || !trackingToken) return;
  const cleanId = String(orderId).trim();
  const existing = loadTrackedOrderLookups().filter(
    (x) => x.orderId !== cleanId && x.orderId.replace(/^#/, '') !== cleanId.replace(/^#/, '')
  );
  const next = [{ orderId: cleanId, trackingToken, savedAt: Date.now() }, ...existing].slice(0, 25);
  try {
    window.localStorage.setItem(TRACKED_ORDERS_KEY, JSON.stringify(next));
  } catch {}
}

export function removeTrackedOrderLookup(orderId) {
  if (typeof window === 'undefined' || !orderId) return;
  const cleanId = String(orderId).trim().replace(/^#/, '');
  const next = loadTrackedOrderLookups().filter((x) => x.orderId.replace(/^#/, '') !== cleanId);
  try {
    window.localStorage.setItem(TRACKED_ORDERS_KEY, JSON.stringify(next));
  } catch {}
}

// Customer saved delivery addresses (Supabase user_addresses when logged in + localStorage mirror)
function getAddressBucketKey(user, phone) {
  if (user?.id) return `uid_${String(user.id).replace(/[^a-zA-Z0-9_-]/g, '')}`;
  const digits = String(phone || 'guest').replace(/\D/g, '').slice(-10);
  return digits || 'guest';
}

export function composeFullAddress({ houseNo = '', area = '', city = '', pincode = '', fullText = '' } = {}) {
  const cleanHouse = String(houseNo || '').trim();
  const effectiveHouse = cleanHouse && cleanHouse.toLowerCase() !== 'pinned doorstep' ? cleanHouse : '';
  const cleanFull = String(fullText || '').trim();
  if (cleanFull) {
    if (effectiveHouse && !cleanFull.toLowerCase().startsWith(effectiveHouse.toLowerCase())) {
      return `${effectiveHouse}, ${cleanFull}`.slice(0, 240);
    }
    return cleanFull.slice(0, 240);
  }
  const parts = [];
  for (const part of [effectiveHouse, area, city, pincode]) {
    const trimmed = String(part || '').trim();
    if (!trimmed) continue;
    if (!parts.some((existing) => existing.toLowerCase().includes(trimmed.toLowerCase()))) {
      parts.push(trimmed);
    }
  }
  return (parts.join(', ') || 'Ramanagara').slice(0, 240);
}

export function formatAddressTagLabel(tag) {
  const raw = String(tag || 'Home').trim();
  const lower = raw.toLowerCase();
  if (lower === 'home') return 'House';
  if (lower === 'work') return 'Office';
  return raw || 'House';
}

export function formatShortAddressDisplay(addr) {
  if (!addr || typeof addr !== 'object') return '';
  const house = String(addr.houseNo || addr.street || addr.flatNo || '').trim();
  const cleanHouse = house.toLowerCase() === 'pinned doorstep' ? '' : house;
  const areaRaw = String(addr.area || addr.landmark || '').trim();
  const isGenericArea = !areaRaw || areaRaw.toLowerCase() === 'doorstep area';

  if (cleanHouse && areaRaw && !isGenericArea) {
    if (cleanHouse.toLowerCase().includes(areaRaw.toLowerCase())) {
      return cleanHouse;
    }
    if (areaRaw.toLowerCase().startsWith(cleanHouse.toLowerCase())) {
      return areaRaw;
    }
    return `${cleanHouse}, ${areaRaw}`;
  }
  if (cleanHouse) return cleanHouse;
  if (areaRaw && !isGenericArea) return areaRaw;
  return String(addr.address || 'Saved Address').trim();
}

export function loadSavedAddresses(phone = 'guest', user = null) {
  if (typeof window === 'undefined') return [];
  const key = getAddressBucketKey(user, phone);
  try {
    const raw = window.localStorage.getItem(`${SAVED_ADDRESSES_PREFIX}${key}`);
    const parsed = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

export function saveCustomerAddress(phone = 'guest', addrObj, user = null) {
  if (typeof window === 'undefined' || !addrObj) return [];
  const key = getAddressBucketKey(user, phone);
  const existing = loadSavedAddresses(phone, user).filter((a) => a.id !== addrObj.id);
  const lat = Number(addrObj.lat);
  const lng = Number(addrObj.lng);
  const hasCoords = Number.isFinite(lat) && Number.isFinite(lng) && (lat !== 0 || lng !== 0);
  const anchorLat = Number.isFinite(Number(addrObj.storeLat)) ? Number(addrObj.storeLat) : RESTAURANT_ANCHOR.lat;
  const anchorLng = Number.isFinite(Number(addrObj.storeLng)) ? Number(addrObj.storeLng) : RESTAURANT_ANCHOR.lng;
  const tagVal = String(addrObj.tag || addrObj.label || 'Home').trim().slice(0, 30) || 'Home';
  const houseNo = String(addrObj.houseNo || addrObj.street || addrObj.flatNo || '').trim().slice(0, 100);
  const area = String(addrObj.area || addrObj.landmark || '').trim().slice(0, 160);
  const city = String(addrObj.city || 'Ramanagara').trim().slice(0, 80);
  const pincode = String(addrObj.pincode || '').trim().slice(0, 20);
  const fullAddress = composeFullAddress({
    houseNo,
    area,
    city,
    pincode,
    fullText: addrObj.address || addrObj.fullText || ''
  });

  const clean = {
    id: addrObj.id || `addr-${Date.now()}`,
    label: tagVal,
    tag: tagVal,
    houseNo,
    street: houseNo,
    area,
    landmark: area || fullAddress,
    city,
    pincode,
    instructions: String(addrObj.instructions || '').trim().slice(0, 180),
    address: fullAddress,
    name: String(addrObj.name || '').trim().slice(0, 80),
    phone: String(addrObj.phone || phone || '').replace(/\D/g, '').slice(-10),
    lat: hasCoords ? lat : null,
    lng: hasCoords ? lng : null,
    distanceKm: addrObj.distanceKm !== undefined && addrObj.distanceKm !== null && Number.isFinite(Number(addrObj.distanceKm))
      ? Number(addrObj.distanceKm)
      : (hasCoords ? computeRoadDistanceKm(anchorLat, anchorLng, lat, lng) : null),
    isDefault: Boolean(addrObj.isDefault),
    updatedAt: Date.now()
  };
  const next = [clean, ...existing.map((a) => (clean.isDefault ? { ...a, isDefault: false } : a))].slice(0, 8);
  try {
    window.localStorage.setItem(`${SAVED_ADDRESSES_PREFIX}${key}`, JSON.stringify(next));
  } catch {}
  return next;
}

function normalizeDbAddressRow(row) {
  if (!row || typeof row !== 'object') return null;
  const lat = Number(row.lat);
  const lng = Number(row.lng);
  const hasCoords = Number.isFinite(lat) && Number.isFinite(lng) && (lat !== 0 || lng !== 0);
  const flatRaw = String(row.flat_no || '').trim();
  const houseNo = flatRaw === 'Pinned Doorstep' ? '' : flatRaw;
  const areaRaw = String(row.area || '').trim();
  const city = String(row.city || 'Ramanagara').trim();
  const pincode = String(row.pincode || '').trim();
  const areaClean = (houseNo && areaRaw.toLowerCase() === houseNo.toLowerCase()) ? city : areaRaw;
  const full = composeFullAddress({
    houseNo,
    area: areaClean,
    city,
    pincode
  });
  return {
    id: String(row.id),
    label: String(row.tag || 'Home'),
    tag: String(row.tag || 'Home'),
    houseNo,
    street: houseNo,
    area: areaClean,
    landmark: areaClean,
    city,
    pincode,
    instructions: '',
    address: full,
    name: String(row.name || ''),
    phone: String(row.phone || ''),
    lat: hasCoords ? lat : null,
    lng: hasCoords ? lng : null,
    distanceKm: row.distance_km !== null && row.distance_km !== undefined
      ? Number(row.distance_km)
      : (hasCoords ? computeRoadDistanceKm(RESTAURANT_ANCHOR.lat, RESTAURANT_ANCHOR.lng, lat, lng) : null),
    isDefault: Boolean(row.is_default),
    updatedAt: row.created_at ? Date.parse(row.created_at) : Date.now()
  };
}

export async function loadCustomerAddresses({ user = null, phone = 'guest' } = {}) {
  const local = loadSavedAddresses(phone, user);
  const session = await getAuthenticatedCustomerSession();
  if (!supabase || !session?.user?.id) return local;
  const authUserId = String(session.user.id).replace(/[^a-zA-Z0-9_-]/g, '');
  if (!authUserId) return local;

  const filters = [`user_id.eq.${authUserId}`];
  const sessionEmail = session.user.email ? String(session.user.email).trim().toLowerCase().replace(/[^\w@.+%-]/g, '') : '';
  if (sessionEmail) {
    filters.push(`user_email.eq.${sessionEmail}`);
  }

  try {
    const { data, error } = await supabase
      .from('user_addresses')
      .select('*')
      .or(filters.join(','))
      .order('is_default', { ascending: false })
      .order('created_at', { ascending: false });
    if (error || !Array.isArray(data)) return local;
    const localById = new Map(local.map((l) => [l.id, l]));
    const remote = data.map(normalizeDbAddressRow).filter(Boolean);
    const byId = new Map();
    for (const r of remote) {
      const localMatch = localById.get(r.id);
      byId.set(r.id, {
        ...r,
        instructions: localMatch?.instructions || r.instructions || '',
        city: r.city || localMatch?.city || 'Ramanagara',
        pincode: r.pincode || localMatch?.pincode || ''
      });
    }
    for (const l of local) {
      if (!byId.has(l.id)) byId.set(l.id, l);
    }
    const merged = Array.from(byId.values()).slice(0, 8);
    try {
      const key = getAddressBucketKey(user, phone);
      window.localStorage.setItem(`${SAVED_ADDRESSES_PREFIX}${key}`, JSON.stringify(merged));
    } catch {}
    return merged;
  } catch {
    return local;
  }
}

export async function saveCustomerAddressRecord({ user = null, phone = 'guest', addrObj }) {
  if (!addrObj) return loadSavedAddresses(phone, user);
  const existing = await loadCustomerAddresses({ user, phone });
  const isFirst = existing.length === 0;
  const id = addrObj.id || `addr_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
  const normalizedObj = {
    ...addrObj,
    id,
    isDefault: addrObj.isDefault !== undefined ? Boolean(addrObj.isDefault) : isFirst
  };
  const updatedLocal = saveCustomerAddress(phone, normalizedObj, user);

  const session = await getAuthenticatedCustomerSession();
  if (supabase && session?.user?.id) {
    try {
      const authUserId = String(session.user.id);
      const authEmail = session.user.email ? String(session.user.email).trim().toLowerCase() : null;
      const savedItem = updatedLocal.find((a) => a.id === id) || normalizedObj;
      if (savedItem.isDefault) {
        await supabase.from('user_addresses').update({ is_default: false }).eq('user_id', authUserId);
      }
      const row = {
        id: savedItem.id,
        user_id: authUserId,
        user_email: authEmail,
        name: savedItem.name || session.user.user_metadata?.full_name || 'Customer',
        phone: savedItem.phone || String(phone || '').replace(/\D/g, '').slice(-10) || '',
        tag: savedItem.label || savedItem.tag || 'Home',
        flat_no: (savedItem.houseNo || 'Pinned Doorstep').slice(0, 100),
        area: (savedItem.area || savedItem.landmark || savedItem.address || 'Ramanagara').slice(0, 240),
        city: (savedItem.city || 'Ramanagara').slice(0, 80),
        pincode: (savedItem.pincode || '').slice(0, 20),
        lat: savedItem.lat ?? null,
        lng: savedItem.lng ?? null,
        distance_km: savedItem.distanceKm ?? null,
        is_default: Boolean(savedItem.isDefault)
      };
      await supabase.from('user_addresses').upsert([row], { onConflict: 'id' });
    } catch {}
  }
  return updatedLocal;
}

export async function deleteCustomerAddressRecord({ user = null, phone = 'guest', addressId }) {
  const key = getAddressBucketKey(user, phone);
  const current = loadSavedAddresses(phone, user);
  const next = current.filter((a) => a.id !== addressId);
  if (next.length > 0 && !next.some((a) => a.isDefault)) {
    next[0] = { ...next[0], isDefault: true };
  }
  try {
    window.localStorage.setItem(`${SAVED_ADDRESSES_PREFIX}${key}`, JSON.stringify(next));
  } catch {}

  const session = await getAuthenticatedCustomerSession();
  if (supabase && session?.user?.id) {
    try {
      const authUserId = String(session.user.id);
      await supabase.from('user_addresses').delete().eq('id', addressId).eq('user_id', authUserId);
      if (next[0]?.isDefault) {
        await supabase.from('user_addresses').update({ is_default: true }).eq('id', next[0].id).eq('user_id', authUserId);
      }
    } catch {}
  }
  return next;
}

export async function setDefaultCustomerAddressRecord({ user = null, phone = 'guest', addressId }) {
  const key = getAddressBucketKey(user, phone);
  const current = loadSavedAddresses(phone, user);
  const next = current.map((a) => ({ ...a, isDefault: a.id === addressId }));
  try {
    window.localStorage.setItem(`${SAVED_ADDRESSES_PREFIX}${key}`, JSON.stringify(next));
  } catch {}

  const session = await getAuthenticatedCustomerSession();
  if (supabase && session?.user?.id) {
    try {
      const authUserId = String(session.user.id);
      await supabase.from('user_addresses').update({ is_default: false }).eq('user_id', authUserId);
      await supabase.from('user_addresses').update({ is_default: true }).eq('id', addressId).eq('user_id', authUserId);
    } catch {}
  }
  return next;
}

export async function healCustomerAddressesRoadDistances({
  user = null,
  phone = 'guest',
  addresses = [],
  anchorLat = RESTAURANT_ANCHOR.lat,
  anchorLng = RESTAURANT_ANCHOR.lng,
} = {}) {
  if (!Array.isArray(addresses) || addresses.length === 0) {
    return { updated: false, addresses: Array.isArray(addresses) ? addresses : [] };
  }
  let changed = false;
  const session = await getAuthenticatedCustomerSession();
  const authUserId = session?.user?.id ? String(session.user.id) : '';
  const nextList = await Promise.all(
    addresses.map(async (addr) => {
      const lat = Number(addr?.lat);
      const lng = Number(addr?.lng);
      if (!Number.isFinite(lat) || !Number.isFinite(lng) || (lat === 0 && lng === 0)) {
        return addr;
      }
      const route = await fetchLiveRoadRoute(anchorLat, anchorLng, lat, lng).catch(() => null);
      if (!route || route.source !== 'osrm_live_road') return addr;
      const liveKm = Math.round(Number(route.distanceKm) * 100) / 100;
      const prevKm = Number(addr.distanceKm);
      if (Number.isFinite(prevKm) && Math.abs(prevKm - liveKm) < 0.05) {
        return addr;
      }
      changed = true;
      const healed = { ...addr, distanceKm: liveKm };
      if (supabase && authUserId && healed.id) {
        supabase
          .from('user_addresses')
          .update({ distance_km: liveKm })
          .eq('id', healed.id)
          .eq('user_id', authUserId)
          .then(() => {})
          .catch(() => {});
      }
      return healed;
    })
  );

  if (changed && typeof window !== 'undefined') {
    try {
      const key = getAddressBucketKey(user, phone);
      window.localStorage.setItem(`${SAVED_ADDRESSES_PREFIX}${key}`, JSON.stringify(nextList));
    } catch {}
  }
  return { updated: changed, addresses: nextList };
}

let turnstileScriptPromise = null;
function loadTurnstileScript() {
  if (typeof window === 'undefined') return Promise.resolve(null);
  if (window.turnstile) return Promise.resolve(window.turnstile);
  if (turnstileScriptPromise) return turnstileScriptPromise;
  turnstileScriptPromise = new Promise((resolve) => {
    const script = document.createElement('script');
    script.src = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';
    script.async = true;
    script.defer = true;
    script.addEventListener('load', () => resolve(window.turnstile || null), { once: true });
    script.addEventListener('error', () => resolve(null), { once: true });
    document.head.appendChild(script);
  });
  return turnstileScriptPromise;
}

/**
 * Executes an invisible Cloudflare Turnstile verification challenge when needed.
 */
export async function executeTurnstileToken() {
  const siteKey = String((typeof import.meta !== 'undefined' && import.meta.env?.VITE_TURNSTILE_SITE_KEY) || '').trim();
  if (!siteKey || typeof document === 'undefined') return null;
  const turnstile = await loadTurnstileScript();
  if (!turnstile || typeof turnstile.render !== 'function') return null;

  return new Promise((resolve) => {
    const container = document.createElement('div');
    container.style.position = 'fixed';
    container.style.left = '-9999px';
    document.body.appendChild(container);
    let settled = false;
    const finish = (tok) => {
      if (settled) return;
      settled = true;
      setTimeout(() => container.remove(), 300);
      resolve(tok || null);
    };
    const timer = setTimeout(() => finish(null), 10000);
    try {
      const widgetId = turnstile.render(container, {
        sitekey: siteKey,
        appearance: 'interaction-only',
        callback: (token) => { clearTimeout(timer); finish(token); },
        'error-callback': () => { clearTimeout(timer); finish(null); },
        'expired-callback': () => { clearTimeout(timer); finish(null); }
      });
      if (typeof turnstile.execute === 'function') {
        turnstile.execute(widgetId);
      }
    } catch {
      clearTimeout(timer);
      finish(null);
    }
  });
}

const CUSTOMER_PII_LOCAL_PREFIXES = [
  'smm-taj-customer-',
  'smm-taj-avatar-',
  'smm-taj-prefs-',
  'smm-taj-favs-',
  'smm-taj-cart-',
  'smm-taj-pending-',
  'smm-taj-tracked-orders-',
  'smm-taj-addresses-',
  'sb-',
  'supabase.auth.'
];

const CUSTOMER_SESSION_PREFIXES = [
  'smm_cf_tok_',
  'sb-',
  'smm-taj-customer-'
];

/**
 * Clears user-specific PII, saved addresses, active auth tokens, and local session caches
 * while preserving non-PII preferences such as theme (`smm-taj-theme`) and public menu data.
 */
export function clearCustomerLocalState() {
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      const keys = [];
      for (let i = 0; i < window.localStorage.length; i += 1) {
        const k = window.localStorage.key(i);
        if (!k || k === 'smm-taj-theme') continue;
        if (CUSTOMER_PII_LOCAL_PREFIXES.some((prefix) => k.startsWith(prefix))) {
          keys.push(k);
        }
      }
      keys.forEach((k) => {
        try { window.localStorage.removeItem(k); } catch {}
      });
    }
  } catch {}

  try {
    if (typeof window !== 'undefined' && window.sessionStorage) {
      const keys = [];
      for (let i = 0; i < window.sessionStorage.length; i += 1) {
        const k = window.sessionStorage.key(i);
        if (k && CUSTOMER_SESSION_PREFIXES.some((prefix) => k.startsWith(prefix))) {
          keys.push(k);
        }
      }
      keys.forEach((k) => {
        try { window.sessionStorage.removeItem(k); } catch {}
      });
    }
  } catch {}
}

/**
 * Permanently deletes the signed-in customer account via authenticated POST /api/delete-account.
 * Never swallows server failures; throws with server error message so UI preserves session cleanly.
 */
export async function deleteCustomerAccount({ accessToken, reason = '', confirm = true } = {}) {
  if (!accessToken || typeof accessToken !== 'string') {
    throw new Error('Active login session required. Please sign in again before deleting your account.');
  }

  const res = await fetch('/api/delete-account', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${accessToken}`
    },
    body: JSON.stringify({
      action: 'delete_authenticated',
      confirm: confirm === true,
      reason: String(reason || '').trim()
    })
  });

  let data = {};
  try {
    data = await res.json();
  } catch {
    data = {};
  }

  if (!res.ok || !data?.success) {
    throw new Error(data?.error || `Account deletion failed (HTTP ${res.status}). Your account remains active.`);
  }

  return data;
}

/**
 * Formats a corner or kitchen prep time range into a crisp chip label for the storefront explorer.
 */
export function formatCornerPrepChipText(cornerPrep) {
  if (!cornerPrep || cornerPrep.minMins === null || cornerPrep.minMins === undefined) {
    return '⏱ Prep ~15-20 mins';
  }
  const min = Math.max(0, Math.round(Number(cornerPrep.minMins) || 0));
  const max = Math.max(min, Math.round(Number(cornerPrep.maxMins ?? min) || min));
  if (min === 0 && max === 0) return '⚡ Instant / Pre-cooked';
  const label = min === max ? `${min} mins` : `${min}-${max} mins`;
  if (cornerPrep.source === 'corner') return `⏱ Prep ${label}`;
  return `⏱ Est. ${label}`;
}

/**
 * Formats an outlet corner's distance/location label relative to SMM Taj Main Kitchen.
 */
export function formatCornerDistanceLabel(corner, anchor = RESTAURANT_ANCHOR) {
  if (!corner) return 'Inside SMM Taj Main';
  const rawType = String(corner.cornerType || corner.corner_type || 'outside').trim().toLowerCase();
  if (rawType === 'personal') {
    return corner.locationLabel || 'Inside SMM Taj Main';
  }
  const lat = Number(corner.lat ?? corner.latitude);
  const lng = Number(corner.lng ?? corner.longitude);
  const anchorLat = Number(anchor?.lat ?? RESTAURANT_ANCHOR.lat);
  const anchorLng = Number(anchor?.lng ?? RESTAURANT_ANCHOR.lng);
  if (Number.isFinite(lat) && Number.isFinite(lng) && Number.isFinite(anchorLat) && Number.isFinite(anchorLng)) {
    const km = computeRoadDistanceKm(anchorLat, anchorLng, lat, lng);
    if (Number.isFinite(km) && km > 0) {
      return `${km.toFixed(1)} km from SMM Taj`;
    }
  }
  return corner.addressLabel || corner.locationLabel || 'Outside Partner Outlet';
}

/**
 * Summarizes corner-only delivery mode into a concise chip label when configured.
 */
export function getCornerDeliveryBadgeText(corner) {
  if (!corner || typeof corner !== 'object') return '';
  const mode = String(corner.cornerOnlyDeliveryMode || corner.corner_only_delivery_mode || 'free').trim().toLowerCase();
  const fee = Math.max(0, Number(corner.cornerOnlyDeliveryFee ?? corner.corner_only_delivery_fee ?? 0) || 0);
  if (mode === 'free') return 'Free Corner Delivery';
  if (mode === 'fixed' && fee > 0) return `₹${Math.round(fee)} Delivery`;
  if (mode === 'rider_distance') return 'Rider Distance Fee';
  return '';
}
