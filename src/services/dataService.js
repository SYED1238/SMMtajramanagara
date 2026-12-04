import { buildAuthHeaders, clearAuthSession } from './authService.js';
import { resolveMediaUrl } from './supabaseClient.js';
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

export function normalizeDishFromDb(row) {
  if (!row || typeof row !== 'object') return null;
  const price = Number(row.price) || 0;
  const orig = row.original_price ?? row.originalPrice;
  const desc = String(row.description || '').trim();
  const shortDesc = String(row.short_desc || row.shortDesc || '').trim() ||
    (desc ? (desc.length > 72 ? `${desc.slice(0, 69)}...` : desc) : 'Crafted fresh in SMM Taj Imperia kitchen.');

  return {
    id: String(row.id),
    name: String(row.name || 'Dish'),
    category: String(row.category || 'specials'),
    categoryName: String(row.category_name || row.categoryName || row.category || 'Specials'),
    price,
    originalPrice: (orig !== null && orig !== undefined && Number(orig) > price) ? Number(orig) : undefined,
    rating: Number(row.rating) || 4.8,
    time: String(row.time || '18-24 min'),
    calories: String(row.calories || '420 kcal'),
    carbs: String(row.carbs || '40g'),
    protein: String(row.protein || '24g'),
    fats: String(row.fats || '14g'),
    prepTime: String(row.time || '18-24 min'),
    diet: String(row.diet || 'non-veg'),
    dietary: String(row.diet || '').toLowerCase() === 'veg' ? 'Veg' : 'Non-Veg',
    badge: String(row.badge || '').trim() || undefined,
    tint: String(row.tint || '#FBF4EC'),
    shortDesc,
    description: desc || shortDesc,
    image: resolveMediaUrl(row.image, '/images/nizami-biryani.jpg'),
    r2Key: row.r2_key || row.r2Key || null,
    portions: parseJsonArray(row.portions, []),
    spiceLevels: parseJsonArray(row.spice_levels ?? row.spiceLevels, ['Mild', 'Classic', 'Spicy']),
    ingredients: parseJsonArray(row.ingredients, []),
    instructions: row.instructions !== false,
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

export function normalizeCategoryFromDb(row) {
  if (!row || typeof row !== 'object') return null;
  const slug = String(row.slug || row.id || '').trim();
  const palette = ['#FBF4EC', '#FBECE9', '#EFF5EF', '#F8EFE3', '#F5EBF2', '#EAF2F6', '#FDF5EC'];
  const idx = Math.abs(Number(row.sort_order) || 0) % palette.length;
  return {
    id: slug || String(row.id),
    dbId: String(row.id),
    name: String(row.name || 'Category'),
    label: String(row.name || 'Category'),
    subtitle: String(row.subtitle || 'Kitchen Special'),
    tint: String(row.tint || palette[idx]),
    emoji: String(row.emoji || '🍽️'),
    slug: slug || String(row.id),
    image: resolveMediaUrl(row.image, '/images/nizami-biryani.jpg'),
    sortOrder: Number(row.sort_order ?? row.sortOrder) || 0,
    cornerId: row.corner_id ?? row.cornerId ?? null
  };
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
    date: new Date(createdMs).toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' }),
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
    items: formattedItemLines.length > 0 ? formattedItemLines : [String(row.items_summary || row.itemsSummary || 'SMM Taj Order')],
    rawItems,
    itemIds: rawItems.map(i => i?.id).filter(Boolean),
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
    customerName: String(row.customer_name || row.customerName || 'Guest'),
    customerPhone: String(row.customer_phone || row.customerPhone || ''),
    address: String(row.address || ''),
    addressDetails: addrDetails,
    address_details: addrDetails,
    assignedRiderPin: row.assigned_rider_pin ?? row.assignedRiderPin ?? null,
    assignedRiderName: row.assigned_rider_name ?? row.assignedRiderName ?? null,
    rider: row.assigned_rider_name || row.assignedRiderName || 'Assigned Soon',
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
  const qs = bypassCache ? '&nocache=1' : '';
  const [menuRes, settingsRes, cornersRes] = await Promise.all([
    apiRequest(`/api/admin-store?action=public_menu${qs}`),
    fetchStoreSettings({ bypassCache }).catch(() => ({})),
    fetchPublicCorners({ bypassCache }).catch(() => ({ corners: [] }))
  ]);
  return {
    categories: (Array.isArray(menuRes?.categories) ? menuRes.categories : []).map(normalizeCategoryFromDb).filter(Boolean),
    dishes: (Array.isArray(menuRes?.dishes) ? menuRes.dishes : []).map(normalizeDishFromDb).filter(Boolean),
    categoryImages: menuRes?.categoryImages || {},
    corners: Array.isArray(cornersRes?.corners) ? cornersRes.corners : [],
    mainCornerImage: cornersRes?.mainCornerImage || '/images/taj-logo.png',
    settings: settingsRes || {}
  };
}

export async function fetchStoreSettings({ bypassCache = false } = {}) {
  const qs = bypassCache ? '&nocache=1' : '';
  const data = await apiRequest(`/api/admin-store?action=get_settings${qs}`);
  return data?.settings || {};
}

export async function fetchPublicCorners({ bypassCache = false } = {}) {
  const qs = bypassCache ? '&nocache=1' : '';
  return apiRequest(`/api/admin-store?action=public_corners${qs}`);
}

export async function verifyCheckoutCart(payload) {
  return apiRequest('/api/checkout', { method: 'POST', body: payload });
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
  return apiRequest(`/api/ola-maps?action=reverse&lat=${encodeURIComponent(lat)}&lng=${encodeURIComponent(lng)}`);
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
    return Array.isArray(parsed) ? parsed.filter(x => x?.orderId && x?.trackingToken) : [];
  } catch {
    return [];
  }
}

export function saveTrackedOrderLookup(orderId, trackingToken) {
  if (typeof window === 'undefined' || !orderId || !trackingToken) return;
  const cleanId = String(orderId).trim();
  const existing = loadTrackedOrderLookups().filter(
    x => x.orderId !== cleanId && x.orderId.replace(/^#/, '') !== cleanId.replace(/^#/, '')
  );
  const next = [{ orderId: cleanId, trackingToken, savedAt: Date.now() }, ...existing].slice(0, 25);
  try {
    window.localStorage.setItem(TRACKED_ORDERS_KEY, JSON.stringify(next));
  } catch {}
}

// Customer saved delivery addresses (phone-keyed local persistence)
export function loadSavedAddresses(phone = 'guest') {
  if (typeof window === 'undefined') return [];
  const key = String(phone || 'guest').replace(/\D/g, '').slice(-10) || 'guest';
  try {
    const raw = window.localStorage.getItem(`${SAVED_ADDRESSES_PREFIX}${key}`);
    const parsed = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

export function saveCustomerAddress(phone = 'guest', addrObj) {
  if (typeof window === 'undefined' || !addrObj) return [];
  const key = String(phone || 'guest').replace(/\D/g, '').slice(-10) || 'guest';
  const existing = loadSavedAddresses(key).filter(a => a.id !== addrObj.id);
  const clean = {
    id: addrObj.id || `addr-${Date.now()}`,
    label: String(addrObj.label || 'Home').trim().slice(0, 30),
    houseNo: String(addrObj.houseNo || '').trim().slice(0, 80),
    landmark: String(addrObj.landmark || '').trim().slice(0, 100),
    address: String(addrObj.address || '').trim().slice(0, 240),
    lat: Number(addrObj.lat),
    lng: Number(addrObj.lng),
    updatedAt: Date.now()
  };
  const next = [clean, ...existing].slice(0, 8);
  try {
    window.localStorage.setItem(`${SAVED_ADDRESSES_PREFIX}${key}`, JSON.stringify(next));
  } catch {}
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
  const siteKey = String(import.meta.env.VITE_TURNSTILE_SITE_KEY || '').trim();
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
