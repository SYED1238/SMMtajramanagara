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
  formatPrepTimeLabels
} from '../../functions/api/_corners.js';

export {
  RESTAURANT_ANCHOR,
  getOperationalDayKey,
  resolveEffectiveDishInStock,
  computeRoadDistanceKm,
  evaluateCornerAwareCheckout,
  simulateCornerPaymentBreakdown,
  computeBagPrepTimeRange,
  formatPrepTimeLabels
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
    sortOrder: Number(row.sort_order ?? row.sortOrder) || 0,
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
    sortOrder: Number(row.sort_order ?? row.sortOrder) || 0,
    cornerId: row.corner_id ?? row.cornerId ?? null
  };
}

function sortBySortOrder(list) {
  return [...list].toSorted((a, b) => {
    const sa = Number(a.sortOrder) > 0 ? Number(a.sortOrder) : 999999;
    const sb = Number(b.sortOrder) > 0 ? Number(b.sortOrder) : 999999;
    if (sa !== sb) return sa - sb;
    return 0;
  });
}

export function applyImageFallback(event, fallbackUrl = '/images/taj-logo.png') {
  const img = event?.currentTarget;
  if (!img || img.dataset.fbApplied === '1') return;
  img.dataset.fbApplied = '1';
  img.src = fallbackUrl;
}

export function computeDishAvailability(dish, settings = null, cornersMap = null, now = new Date()) {
  if (!dish) return { inStockNow: false, reason: 'Unavailable' };
  if (!resolveEffectiveDishInStock(dish, settings, now.getTime())) {
    return { inStockNow: false, reason: 'Sold Out' };
  }

  const cornerId = dish.cornerId ? String(dish.cornerId).trim().toLowerCase() : null;
  if (cornerId && cornersMap instanceof Map) {
    const corner = cornersMap.get(cornerId);
    if (corner && (!corner.isEnabledByKitchen || !corner.isOpenByCorner)) {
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

/**
 * Computes effective kitchen status mode ('open', 'rush', 'closed') and IST schedule state.
 */
export function resolveStoreStatusMode(settings = null) {
  if (!settings || typeof settings !== 'object') return 'open';
  if (settings.storeOpen === false) return 'closed';

  const now = new Date();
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

async function apiRequest(url, { method = 'GET', body = undefined, role = null, headers = {} } = {}) {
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
    body: fetchBody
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
  const [menuRes, settingsRes, cornersRes] = await Promise.all([
    apiRequest(`/api/admin-store?action=public_menu${qs}`),
    fetchStoreSettings({ bypassCache }).catch(() => ({})),
    fetchPublicCorners({ bypassCache }).catch(() => ({ corners: [] }))
  ]);
  const catImages = menuRes?.categoryImages || {};
  const categories = sortBySortOrder(
    (Array.isArray(menuRes?.categories) ? menuRes.categories : [])
      .map((row) => normalizeCategoryFromDb(row, catImages))
      .filter(Boolean)
  );
  const dishes = sortBySortOrder(
    (Array.isArray(menuRes?.dishes) ? menuRes.dishes : [])
      .map(normalizeDishFromDb)
      .filter(Boolean)
  );
  return {
    categories,
    dishes,
    categoryImages: catImages,
    corners: Array.isArray(cornersRes?.corners) ? cornersRes.corners : [],
    mainCornerImage: resolveMediaUrl(cornersRes?.mainCornerImage || '/images/taj-logo.png', '/images/taj-logo.png'),
    settings: settingsRes || {}
  };
}

export async function fetchStoreSettings({ bypassCache = false } = {}) {
  const qs = bypassCache ? `&fresh=1&_t=${Date.now()}` : '';
  const data = await apiRequest(`/api/admin-store?action=get_settings${qs}`);
  return data?.settings || {};
}

export async function fetchPublicCorners({ bypassCache = false } = {}) {
  const qs = bypassCache ? `&fresh=1&_t=${Date.now()}` : '';
  return apiRequest(`/api/admin-store?action=public_corners${qs}`);
}

export async function verifyCheckoutCart(payload) {
  return apiRequest('/api/checkout', { method: 'POST', body: payload });
}

export async function checkCodEligibility({ phone, userId } = {}) {
  return apiRequest('/api/order-action', {
    method: 'POST',
    body: {
      action: 'check_cod_eligibility',
      ...(phone ? { phone, customerPhone: phone } : {}),
      ...(userId ? { userId } : {})
    }
  });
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
  return apiRequest('/api/cashfree-create-order', {
    method: 'POST',
    body: { action: 'create', ...payload }
  });
}

export async function verifyCashfreePayment(payload) {
  return apiRequest('/api/cashfree-create-order', {
    method: 'POST',
    body: { action: 'verify_payment', ...payload }
  });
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

export async function launchCashfreeCheckout({ paymentSessionId, env = 'TEST', paymentUrl = null }) {
  if (!paymentSessionId && !paymentUrl) {
    throw new Error('Missing Cashfree payment session.');
  }
  const CashfreeFn = await loadCashfreeSdk();
  if (typeof CashfreeFn === 'function' && paymentSessionId) {
    const mode = String(env || '').toUpperCase() === 'PRODUCTION' ? 'production' : 'sandbox';
    const cf = CashfreeFn({ mode });
    await cf.checkout({ paymentSessionId, redirectTarget: '_self' });
    return;
  }
  if (paymentUrl) {
    window.location.href = paymentUrl;
    return;
  }
  throw new Error('Unable to load Cashfree payment SDK. Please check your connection or use COD.');
}

export async function placeCustomerOrder({ order, checkoutToken, turnstileToken = null }, role = null) {
  return apiRequest('/api/order-action', {
    method: 'POST',
    role,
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

export async function fetchAuthenticatedCustomerOrders(user) {
  if (!supabase || (!user?.id && !user?.email)) return [];
  const filters = [];
  if (user.id) {
    const safeId = String(user.id).replace(/[^a-zA-Z0-9_-]/g, '');
    if (safeId) filters.push(`user_id.eq.${safeId}`);
  }
  if (user.email) {
    const safeEmail = String(user.email).trim().toLowerCase().replace(/[^\w@.+%-]/g, '');
    if (safeEmail) filters.push(`customer_email.eq.${safeEmail}`);
  }
  if (filters.length === 0) return [];
  try {
    const { data, error } = await supabase
      .from('orders')
      .select('*')
      .neq('status', 'pending_payment')
      .or(filters.join(','))
      .order('created_at', { ascending: false })
      .limit(50);
    if (error || !Array.isArray(data)) return [];
    return data.map(normalizeOrderFromDb).filter(Boolean);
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

export async function olaAutocomplete(input) {
  if (!input || String(input).trim().length < 2) return [];
  const data = await apiRequest(`/api/ola-maps?action=autocomplete&input=${encodeURIComponent(String(input).trim())}`);
  return Array.isArray(data?.predictions) ? data.predictions : [];
}

export async function olaReverseGeocode(lat, lng) {
  const data = await apiRequest(`/api/ola-maps?action=reverse&lat=${encodeURIComponent(lat)}&lng=${encodeURIComponent(lng)}`);
  const first = Array.isArray(data?.results) ? data.results[0] : null;
  const formattedAddress = String(first?.formatted_address || data?.formattedAddress || '').trim();
  const name = String(first?.name || '').trim();
  const comps = Array.isArray(first?.address_components) ? first.address_components : [];
  let pincode = '';
  let city = '';
  let area = '';
  for (const c of comps) {
    const types = Array.isArray(c?.types) ? c.types : [];
    if (!pincode && types.includes('postal_code')) pincode = c.long_name || c.short_name || '';
    if (!city && (types.includes('locality') || types.includes('administrative_area_level_2'))) city = c.long_name || '';
    if (!area && (types.includes('sublocality') || types.includes('sublocality_level_1') || types.includes('neighborhood'))) area = c.long_name || '';
  }
  return {
    ...data,
    formattedAddress,
    name,
    pincode,
    city: city || 'Ramanagara',
    area: area || name || '',
    lat: Number(lat),
    lng: Number(lng)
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
  const clean = {
    id: addrObj.id || `addr-${Date.now()}`,
    label: String(addrObj.label || addrObj.tag || 'Home').trim().slice(0, 30),
    tag: String(addrObj.tag || addrObj.label || 'Home').trim().slice(0, 30),
    houseNo: String(addrObj.houseNo || addrObj.flatNo || '').trim().slice(0, 80),
    landmark: String(addrObj.landmark || addrObj.area || '').trim().slice(0, 100),
    address: String(addrObj.address || '').trim().slice(0, 240),
    name: String(addrObj.name || '').trim().slice(0, 80),
    phone: String(addrObj.phone || phone || '').replace(/\D/g, '').slice(-10),
    lat: hasCoords ? lat : null,
    lng: hasCoords ? lng : null,
    distanceKm: hasCoords ? computeRoadDistanceKm(RESTAURANT_ANCHOR.lat, RESTAURANT_ANCHOR.lng, lat, lng) : null,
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
  const flat = String(row.flat_no || '').trim();
  const area = String(row.area || '').trim();
  const full = [flat && flat !== 'Pinned Doorstep' ? flat : '', area].filter(Boolean).join(', ') || area || flat;
  return {
    id: String(row.id),
    label: String(row.tag || 'Home'),
    tag: String(row.tag || 'Home'),
    houseNo: flat === 'Pinned Doorstep' ? '' : flat,
    landmark: area,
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
  if (!supabase || (!user?.id && !user?.email)) return local;

  const filters = [];
  if (user.id) {
    const safeId = String(user.id).replace(/[^a-zA-Z0-9_-]/g, '');
    if (safeId) filters.push(`user_id.eq.${safeId}`);
  }
  if (user.email) {
    const safeEmail = String(user.email).trim().toLowerCase().replace(/[^\w@.+%-]/g, '');
    if (safeEmail) filters.push(`user_email.eq.${safeEmail}`);
  }
  if (filters.length === 0) return local;

  try {
    const { data, error } = await supabase
      .from('user_addresses')
      .select('*')
      .or(filters.join(','))
      .order('is_default', { ascending: false })
      .order('created_at', { ascending: false });
    if (error || !Array.isArray(data)) return local;
    const remote = data.map(normalizeDbAddressRow).filter(Boolean);
    const byId = new Map();
    for (const r of remote) byId.set(r.id, r);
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

  if (supabase && (user?.id || user?.email)) {
    try {
      const savedItem = updatedLocal.find((a) => a.id === id) || normalizedObj;
      if (savedItem.isDefault) {
        const filters = [];
        if (user.id) filters.push(`user_id.eq.${String(user.id).replace(/[^a-zA-Z0-9_-]/g, '')}`);
        if (user.email) filters.push(`user_email.eq.${String(user.email).trim().toLowerCase()}`);
        if (filters.length > 0) {
          await supabase.from('user_addresses').update({ is_default: false }).or(filters.join(','));
        }
      }
      const row = {
        id: savedItem.id,
        user_id: user.id ? String(user.id) : null,
        user_email: user.email ? String(user.email).trim().toLowerCase() : null,
        name: savedItem.name || user.user_metadata?.full_name || 'Customer',
        phone: savedItem.phone || String(phone || '').replace(/\D/g, '').slice(-10) || '',
        tag: savedItem.label || savedItem.tag || 'Home',
        flat_no: (savedItem.houseNo || 'Pinned Doorstep').slice(0, 100),
        area: (savedItem.address || savedItem.landmark || 'Ramanagara').slice(0, 240),
        city: 'Ramanagara',
        pincode: '',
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

  if (supabase && (user?.id || user?.email)) {
    try {
      await supabase.from('user_addresses').delete().eq('id', addressId);
      if (next[0]?.isDefault) {
        await supabase.from('user_addresses').update({ is_default: true }).eq('id', next[0].id);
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

  if (supabase && (user?.id || user?.email)) {
    try {
      const filters = [];
      if (user.id) filters.push(`user_id.eq.${String(user.id).replace(/[^a-zA-Z0-9_-]/g, '')}`);
      if (user.email) filters.push(`user_email.eq.${String(user.email).trim().toLowerCase()}`);
      if (filters.length > 0) {
        await supabase.from('user_addresses').update({ is_default: false }).or(filters.join(','));
      }
      await supabase.from('user_addresses').update({ is_default: true }).eq('id', addressId);
    } catch {}
  }
  return next;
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
