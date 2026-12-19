// ==============================================================
// SMM TAJ IMPERIA — OWNER EXECUTIVE PORTAL JAVASCRIPT
// Read-Only Live Analytics, Financial Audits, Fleet KMs & Payouts
// ==============================================================

import { dataService, extractPhoneFromOrder, cleanDeliveryAddress, formatDisplayOrderId, DEFAULT_PAYOUT_CONFIG, normalizeComboItems, getDishPortions } from './dataService.js';
import {
  normalizeReportChannel,
  computeDeliveryChannelReport,
  computeDineInChannelReport,
  computeParcelChannelReport,
  computeAllChannelsCombinedReport
} from './ownerReportCalculations.js';
import {
  escapeHtml,
  sanitizePhone,
  isStaffSessionActive,
  setStaffSessionActive,
  clearStaffSession,
  ensureAdminToken,
  markPortalAppBooted
} from './securityUtils.js';
import {
  showSamsungToast,
  playNotificationSound,
  sendSystemNotification,
  flashTabTitle,
  triggerDeviceVibration,
  requestSystemNotificationPermission,
  getSystemNotificationPermission,
  isSoundEnabled,
  setSoundEnabled
} from './notificationService.js';
import { createBackNavigationManager } from './navigationBackService.js';
import QRCode from 'qrcode';

function showToast(message, type = 'info') {
  const container = document.getElementById('toast-container');
  return showSamsungToast(message, type, {
    container,
    appName: 'Owner Portal',
    duration: 3800
  });
}

async function ensureLiveSettingsSyncedForSave() {
  if (dataService._hasSyncedLiveSettings === true) return true;
  try {
    await dataService.syncSettingsFromSupabase(true);
  } catch {}
  if (dataService._hasSyncedLiveSettings !== true) {
    showToast('Loading latest store settings — please try saving again', 'warning');
    return false;
  }
  return true;
}

function assertOwnerCloudSettingsSynced(res) {
  if (res && (res._localOnly || res._syncedToCloud === false)) {
    throw new Error(res._preSyncBlocked ? (res._error || 'Loading latest store settings — please try saving again') : (res._error || 'Could not sync settings to cloud. Please check your connection or re-login.'));
  }
}

export function parseOrderTimestampMs(val) {
  if (!val && val !== 0) return 0;
  if (typeof val === 'number') return Number.isFinite(val) ? val : 0;
  const str = String(val).trim();
  if (!str) return 0;
  if (/^-?\d+(\.\d+)?$/.test(str)) {
    const num = Number(str);
    return Number.isFinite(num) ? num : 0;
  }
  const parsed = Date.parse(str);
  if (!isNaN(parsed)) return parsed;
  const num = Number(str);
  return Number.isFinite(num) ? num : 0;
}

export function getOrderAuditTimestampMs(o) {
  if (!o) return 0;
  const createdMs = parseOrderTimestampMs(o.createdAt || o.created_at);
  const deliveredMs = parseOrderTimestampMs(o.deliveredAt || o.delivered_at);
  const updatedMs = parseOrderTimestampMs(o.updatedAt || o.updated_at);
  const isDelivered = String(o.status || '').toLowerCase() === 'delivered';
  return (isDelivered && deliveredMs > 0) ? deliveredMs : (createdMs || updatedMs || 0);
}

export function formatInr(val) {
  const n = Number(val);
  return isNaN(n) ? '0' : n.toLocaleString('en-IN');
}

export function getRiderInitial(name) {
  if (!name || typeof name === 'object') return 'R';
  const str = String(name).trim();
  const first = str.charAt(0).toUpperCase();
  return /^[A-Z0-9]$/i.test(first) ? first : 'R';
}

export function getRiderDutyMeta(rider) {
  if (rider && rider.isRegistered === false) {
    return { status: 'unregistered', isOnline: false, label: 'Archived / Removed', shortLabel: 'Archived', cssClass: 'inactive' };
  }
  const raw = String(rider?.status || 'online').trim().toLowerCase();
  if (raw === 'inactive') {
    return { status: 'inactive', isOnline: false, label: 'Deactivated', shortLabel: 'Inactive', cssClass: 'inactive' };
  }
  if (raw === 'offline') {
    return { status: 'offline', isOnline: false, label: 'Off Duty • On Break', shortLabel: 'Off Duty', cssClass: 'offline' };
  }
  return { status: 'online', isOnline: true, label: 'On Duty • Online', shortLabel: 'On Duty', cssClass: 'online' };
}

export function computeFleetDutyCounts(riders) {
  const list = Array.isArray(riders) ? riders.filter(r => r && typeof r === 'object') : [];
  let onDutyCount = 0;
  let offDutyCount = 0;
  let inactiveCount = 0;
  list.forEach(r => {
    const meta = getRiderDutyMeta(r);
    if (meta.status === 'inactive') inactiveCount++;
    else if (meta.isOnline) onDutyCount++;
    else offDutyCount++;
  });
  const activeCount = onDutyCount + offDutyCount;
  return { totalCount: list.length, activeCount, onDutyCount, offDutyCount, inactiveCount };
}

// --- STATE MANAGEMENT ---
const ownerBackNav = (typeof window !== 'undefined') ? createBackNavigationManager('owner') : {
  pushStep: () => {},
  removeStep: () => {},
  removeStepDirect: () => {},
  registerFallbackChecker: () => {}
};
let currentPeriod = 'today'; // 'today' | 'yesterday' | 'week' | 'month' | 'all' | 'custom'
let customStartDate = null;
let customEndDate = null;
let orderStatusFilter = 'all'; // 'all' | 'active' | 'delivered' | 'cash' | 'online' | 'cancelled'
let searchQuery = '';
let riderPayoutRate = 35; // ₹35 default per delivered order
let enteredPin = '';
let isOwnerAuthenticated = false;
let activeView = 'view-overview'; // 'view-overview' | 'view-orders' | 'view-cash' | 'view-payouts' | 'view-fleet' | 'view-reports'
let ownerOrdersPage = 1;
const OWNER_ORDERS_PER_PAGE = 25;
let isPayoutSettingsOpen = false;
let lastFleetTabSyncAt = 0;
let ownerHistoryLoaded = false;
let ownerHistoryLoadPromise = null;
let ownerSettlementsLoaded = false;
let ownerSettlementsLoadPromise = null;
let activeModalOrder = null;
let activeOwnerReturnOrderId = null;
let selectedOwnerReturnReason = 'Rider called: Customer did not answer calls';
let isSubmittingOwnerReturn = false;
let activeOwnerCodBlockTarget = null;
let selectedOwnerCodBlockReason = 'Customer refused COD order at doorstep';
let isSubmittingOwnerCodBlock = false;
let isOwnerCodControlsWired = false;
let ownerCornerLedgerCache = null;

const OWNER_HISTORICAL_PERIODS = new Set(['week', 'month', 'all', 'custom']);

async function ensureOwnerHistoricalOrdersLoaded(force = false) {
  if (ownerHistoryLoaded && !force) return true;
  if (typeof dataService.loadOrderHistory !== 'function') return false;
  if (ownerHistoryLoadPromise) return ownerHistoryLoadPromise;
  ownerHistoryLoadPromise = (async () => {
    try {
      const periodLabelEl = document.getElementById('period-text-display');
      if (periodLabelEl) {
        periodLabelEl.textContent = '⏳ Loading full order history from cloud...';
      }
      await dataService.loadOrderHistory(true);
      const hasTrackableFlag = '_hasLoadedFullOrderHistory' in dataService;
      const actuallyLoaded = hasTrackableFlag ? Boolean(dataService._hasLoadedFullOrderHistory) : true;
      ownerHistoryLoaded = actuallyLoaded;
      if (!actuallyLoaded) {
        const periodLabelEl = document.getElementById('period-text-display');
        if (periodLabelEl) {
          const bounds = getPeriodDateBounds(currentPeriod);
          periodLabelEl.textContent = `Showing: ${bounds.label}`;
        }
      }
      return actuallyLoaded;
    } catch (err) {
      console.warn('[Owner] On-demand history sync failed:', err?.message || err);
      const periodLabelEl = document.getElementById('period-text-display');
      if (periodLabelEl) {
        const bounds = getPeriodDateBounds(currentPeriod);
        periodLabelEl.textContent = `Showing: ${bounds.label}`;
      }
      return false;
    } finally {
      ownerHistoryLoadPromise = null;
    }
  })();
  return ownerHistoryLoadPromise;
}

async function ensureOwnerSettlementOrdersLoaded(force = false) {
  if ((ownerSettlementsLoaded || ownerHistoryLoaded) && !force) return true;
  if (ownerSettlementsLoadPromise) return ownerSettlementsLoadPromise;
  ownerSettlementsLoadPromise = (async () => {
    try {
      if (typeof dataService.syncUnsettledSettlementOrders === 'function') {
        await dataService.syncUnsettledSettlementOrders(true, { bypassCache: Boolean(force) });
        const hasFlag = '_hasLoadedUnsettledSettlements' in dataService;
        const ok = hasFlag ? Boolean(dataService._hasLoadedUnsettledSettlements) : true;
        ownerSettlementsLoaded = ok;
        return ok;
      }
      return ensureOwnerHistoricalOrdersLoaded(force);
    } catch (err) {
      console.warn('[Owner] Targeted unsettled settlement sync failed:', err?.message || err);
      return false;
    } finally {
      ownerSettlementsLoadPromise = null;
    }
  })();
  return ownerSettlementsLoadPromise;
}

// --- CALENDAR & HISTORICAL AUDIT STATE ---
let calCurrentYear = new Date().getFullYear();
let calCurrentMonth = new Date().getMonth(); // 0 - 11
let calMode = 'single'; // 'single' | 'range'
let calSelectedDate = new Date();
let calRangeStart = new Date();
let calRangeEnd = new Date();
let reportOrderSearchQuery = '';
let reportStatusFilter = 'all';
let reportChannelFilter = 'all'; // 'all' | 'delivery' | 'dine_in' | 'parcel'
let calIsAllTimePreset = false;
const reportChannelAuditCache = {
  rangeKey: '',
  loading: false,
  dineInSessions: [],
  dineInItemsBySession: {},
  parcelOrders: [],
  parcelItemsByOrder: {},
  dineInMigrationRequired: false,
  parcelMigrationRequired: false,
  lastError: null,
  lastFetchedAt: 0
};
let reportAuditFetchSeq = 0;

// ==============================================================
// In-flight payout lock tracking to prevent race conditions during 15s polls
const activeInFlightPayoutPins = new Set();
const inFlightCornerPayoutIds = new Set();
const pendingCashfreeTransferRetryNonce = new Map();
let activeDirectUpiPayout = null;
const expandedCashPins = new Set();
const expandedPayoutPins = new Set();

export function buildDirectUpiPaymentUri({ upiVpa, riderName, amount, note }) {
  const cleanVpa = String(upiVpa || '').trim().replace(/\s+/g, '');
  const numericAmount = Number(amount);
  if (!/^[a-zA-Z0-9._-]{2,}@[a-zA-Z0-9.-]{2,}$/.test(cleanVpa) || !Number.isFinite(numericAmount) || numericAmount <= 0) {
    return '';
  }
  const cleanName = String(riderName || 'Delivery Partner')
    .replace(/[^\w\s.-]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 60) || 'Delivery Partner';
  const cleanNote = String(note || `SMM Payout ${cleanName}`)
    .replace(/[^\w\s.-]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 80) || 'SMM Rider Payout';
  const formattedAmt = (Math.round(numericAmount * 100) / 100).toFixed(2);
  return `upi://pay?pa=${cleanVpa}&pn=${encodeURIComponent(cleanName)}&am=${formattedAmt}&cu=INR&tn=${encodeURIComponent(cleanNote)}`;
}

export function computePeriodPayoutDrawerSplit(payoutOrders, registeredRiders, payoutConfig, periodBounds = null) {
  const riders = Array.isArray(registeredRiders) ? registeredRiders : [];
  const ordersByRider = new Map();
  if (Array.isArray(payoutOrders)) {
    payoutOrders.forEach(o => {
      let rPin = String(o.assignedRiderPin || o.assigned_rider_pin || '').trim();
      const rName = String(o.assignedRiderName || o.assigned_rider_name || '').trim().toLowerCase();
      if (!rPin && rName) {
        const matched = riders.find(r => r && r.name && String(r.name).trim().toLowerCase() === rName);
        if (matched && matched.pin) rPin = String(matched.pin).trim();
      }
      const key = rPin || rName;
      if (!key) return; // Skip unassigned orders
      if (!ordersByRider.has(key)) ordersByRider.set(key, []);
      ordersByRider.get(key).push(o);
    });
  }

  let auditEntries = [];
  try {
    if (typeof localStorage !== 'undefined') {
      const parsed = JSON.parse(localStorage.getItem('quickbite_drawer_audit') || '[]');
      if (Array.isArray(parsed)) auditEntries = parsed;
    }
  } catch {}

  const boundStartMs = periodBounds?.start ? periodBounds.start.getTime() : 0;
  const boundEndMs = periodBounds?.end ? periodBounds.end.getTime() : Number.MAX_SAFE_INTEGER;
  const isMultiDayRange = Boolean(
    boundStartMs > 0 &&
    boundEndMs < Number.MAX_SAFE_INTEGER &&
    (boundEndMs - boundStartMs > 24 * 3600 * 1000 + 60000)
  );
  // Allow overnight shift wrap-up (up to noon next day) on live/single-day reports
  const effectiveBoundEndMs = (boundEndMs === Number.MAX_SAFE_INTEGER || isMultiDayRange)
    ? boundEndMs
    : boundEndMs + 12 * 3600 * 1000;
  const shiftStartMs = (typeof dataService !== 'undefined' && typeof dataService.getShiftStartTimeMs === 'function')
    ? dataService.getShiftStartTimeMs()
    : 0;
  const rangeStartMs = boundStartMs || shiftStartMs || 0;

  let totalPayouts = 0;
  let upiPayouts = 0;

  ordersByRider.forEach((rOrders, rKey) => {
    const payoutResult = dataService.calculateRiderPayout(rOrders, payoutConfig);
    const riderPayoutAmt = Math.round((payoutResult.exactPayout || payoutResult.totalPayout || 0) * 100) / 100;
    totalPayouts = Math.round((totalPayouts + riderPayoutAmt) * 100) / 100;

    const matchedRider = riders.find(r => {
      if (!r) return false;
      const pin = String(r.pin || '').trim();
      const nm = String(r.name || '').trim().toLowerCase();
      return (pin && pin === rKey) || (nm && nm === String(rKey).toLowerCase());
    });
    const riderPin = matchedRider ? String(matchedRider.pin || '').trim() : String(rKey).trim();

    const maxOrderTs = rOrders.reduce((mx, o) => {
      const ts = parseOrderTimestampMs(
        o?.deliveredAt || o?.delivered_at || o?.undeliveredAt || o?.undelivered_at ||
        o?.updatedAt || o?.updated_at || o?.claimedAt || o?.claimed_at || o?.createdAt || o?.created_at || o?.ts
      );
      return ts > mx ? ts : mx;
    }, 0);

    const matchingAuditPayouts = auditEntries.filter(entry => {
      if (!entry || !entry.method) return false;
      const ePin = String(entry.riderPin || '').trim();
      const ts = Number(entry.timestamp) || 0;
      const inRange = ts >= rangeStartMs && ts <= effectiveBoundEndMs;
      return ePin && ePin === riderPin && inRange && (entry.type === 'PAYOUT_CASH' || entry.type === 'PAYOUT_UPI_DIRECT' || entry.type === 'PAYOUT_CASHFREE_UPI');
    });

    if (matchingAuditPayouts.length > 0) {
      const upiSum = matchingAuditPayouts
        .filter(e => e.deductsCashDrawer === false || e.method === 'upi_direct' || e.method === 'upi' || e.method === 'cashfree_upi')
        .reduce((s, e) => s + (Number(e.amount) || 0), 0);
      upiPayouts = Math.round((upiPayouts + Math.min(riderPayoutAmt, upiSum)) * 100) / 100;
    } else if (matchedRider) {
      const paidTs = parseOrderTimestampMs(matchedRider.payoutPaidAt ?? matchedRider.payout_paid_at);
      const method = String(matchedRider.lastPayoutMethod || matchedRider.payoutMethodPref || matchedRider.payout_method_pref || 'cash').toLowerCase();
      const isUpiMethod = method === 'upi_direct' || method === 'upi' || method === 'cashfree_upi';
      if (isUpiMethod && paidTs >= rangeStartMs && paidTs <= effectiveBoundEndMs) {
        const recordedAmt = Number(matchedRider.payoutAmountPaid ?? matchedRider.payout_amount_paid) || 0;
        const settledViaUpi = recordedAmt > 0
          ? Math.min(riderPayoutAmt, recordedAmt)
          : ((!maxOrderTs || paidTs >= maxOrderTs) ? riderPayoutAmt : 0);
        upiPayouts = Math.round((upiPayouts + settledViaUpi) * 100) / 100;
      }
    }
  });

  const cashDrawerPayouts = Math.round(Math.max(0, totalPayouts - upiPayouts) * 100) / 100;
  return {
    ordersByRider,
    totalPayouts,
    upiPayouts,
    cashDrawerPayouts
  };
}

function buildDeterministicPayoutTransferId(pin, lastPaidAt, amount, upiVpa, retryNonce = 0) {
  const cleanPin = String(pin || '').replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 12) || 'rider';
  const dateKey = new Date().toISOString().slice(0, 10).replace(/-/g, '');
  const seed = `${Number(lastPaidAt) || 0}_${Math.round((Number(amount) || 0) * 100)}_${String(upiVpa || '').trim().toLowerCase()}`;
  let h = 2166136261;
  for (let i = 0; i < seed.length; i++) {
    h ^= seed.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  const digest = (h >>> 0).toString(16).padStart(8, '0');
  const suffix = retryNonce > 0 ? `_r${retryNonce}` : '';
  return `payout_${cleanPin}_${dateKey}_${digest}${suffix}`;
}

function wireCollapsibleRiderCards(container, expandedSet) {
  if (!container) return;
  container.querySelectorAll('.oc-summary-bar[data-card-pin]').forEach(bar => {
    const toggle = (e) => {
      if (e.target.closest('a, button:not(.btn-card-expand-toggle)')) return;
      const pin = bar.getAttribute('data-card-pin');
      const card = bar.closest('.owner-collapsible-card');
      const body = card?.querySelector('.oc-collapsible-body');
      const chevronBtn = card?.querySelector('.btn-card-expand-toggle');
      if (!pin || !card || !body) return;
      const nextExpanded = !expandedSet.has(pin);
      if (nextExpanded) expandedSet.add(pin);
      else expandedSet.delete(pin);
      card.classList.toggle('is-expanded', nextExpanded);
      body.hidden = !nextExpanded;
      bar.setAttribute('aria-expanded', String(nextExpanded));
      if (chevronBtn) chevronBtn.setAttribute('aria-expanded', String(nextExpanded));
    };
    bar.addEventListener('click', toggle);
    bar.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        toggle(e);
      }
    });
  });
}

/**
 * Wires a Cards/Table view toggle button group and keeps its active pill synced across viewport breakpoints.
 */
export function wireResponsiveViewToggle(toggleEl, cardsId, tableId) {
  if (!toggleEl) return;
  const syncActiveBtn = () => {
    if (toggleEl.dataset.userToggled === '1') return;
    const isDesktop = typeof window !== 'undefined' && window.innerWidth > 768;
    toggleEl.querySelectorAll('.btn-view-toggle').forEach(b => {
      b.classList.toggle('active', b.getAttribute('data-view') === (isDesktop ? 'table' : 'cards'));
    });
  };
  syncActiveBtn();
  if (typeof window !== 'undefined' && typeof window.matchMedia === 'function') {
    window.matchMedia('(min-width: 769px)').addEventListener?.('change', syncActiveBtn);
  }
  toggleEl.addEventListener('click', (e) => {
    const btn = e.target.closest('.btn-view-toggle');
    if (!btn) return;
    toggleEl.dataset.userToggled = '1';
    const view = btn.getAttribute('data-view');
    toggleEl.querySelectorAll('.btn-view-toggle').forEach(b => b.classList.remove('active'));
    btn.classList.add('active');

    const cards = document.getElementById(cardsId);
    const table = document.getElementById(tableId);
    if (view === 'table') {
      if (cards) cards.style.display = 'none';
      if (table) table.style.display = 'block';
    } else {
      if (cards) cards.style.display = 'grid';
      if (table) table.style.display = 'none';
    }
  });
}

// Client-side brute-force lockout tracking for Owner PIN keypad
let ownerFailedAttempts = 0;
let ownerLockoutUntil = 0;

/**
 * Standardized predicate to determine whether an order is paid online
 * across all Owner views (Overview, Fleet, Orders, Invoices, CSV, Payouts).
 */
export function isOnlineOrderPayment(order) {
  if (!order) return false;
  if (order.doorstepUpi === true || order.doorstep_upi === true) return true;
  if (order.isPaidOnline === true || order.is_paid_online === true) return true;
  if (String(order.cfPaymentStatus || order.cf_payment_status || '').trim().toUpperCase() === 'SUCCESS') return true;
  if (order.addressDetails?.paidMidDelivery === true || order.address_details?.paidMidDelivery === true) return true;
  const pm = String(order.paymentMethod || order.payment_method || '').toLowerCase();
  return pm.includes('online') || pm.includes('upi') || pm.includes('card') || pm.includes('prepaid');
}

/**
 * Validates whether an active owner session exists with a cryptographically valid token.
 */
function isOwnerSessionValid() {
  if (!isStaffSessionActive('owner')) return false;
  if (typeof sessionStorage === 'undefined') return false;
  const token = sessionStorage.getItem('quickbite_owner_token') || sessionStorage.getItem('quickbite_admin_token');
  if (!token || !token.includes('.')) return false;
  try {
    const parts = token.split('.');
    if (parts.length === 2) {
      const base64 = parts[0].replace(/-/g, '+').replace(/_/g, '/');
      const json = decodeURIComponent(atob(base64).split('').map(c => '%' + ('00' + c.charCodeAt(0).toString(16)).slice(-2)).join(''));
      const payload = JSON.parse(json);
      if (payload.role === 'owner' && payload.exp && (payload.exp - Date.now() > 0)) {
        return true;
      }
    }
  } catch {}
  return false;
}

// 1. DOM INITIALIZATION
// ==============================================================
if (typeof document !== 'undefined') {
  const initOwnerApp = async () => {
  initClock();
  initPasscodeLock();
  initPeriodFilters();
  initOrdersFilterControls();
  initNavigation();
  initActions();
  initCalendarReportsView();

  // Check existing session using cryptographic token and expiry validation
  if (isOwnerSessionValid()) {
    unlockOwnerPortal();
  } else {
    showPasscodeLock();
  }

  // Wire Owner COD Block & Return to Kitchen Controls
  initOwnerCodAndReturnControls();

  // Realtime listeners (DataService heartbeat provides graceful 60s fallback without slamming Supabase)
  if (typeof dataService.on === 'function') {
    dataService.on('orders', () => renderDashboard());
    dataService.on('riders', () => renderDashboard());
    dataService.on('cash_settled', () => renderDashboard());
    dataService.on('cod_blocks', () => renderDashboard());
    dataService.on('corners', () => {
      if (activeView === 'view-owner-corners') renderOwnerCornersView();
    });
  }

  // Fallback checkers for Hardware Back / Gesture Navigation
  ownerBackNav.registerFallbackChecker({
    isOpen: () => {
      const modal = document.getElementById('owner-return-kitchen-modal');
      return modal && modal.style.display === 'flex';
    },
    close: () => closeOwnerReturnKitchenModal()
  });
  ownerBackNav.registerFallbackChecker({
    isOpen: () => {
      const modal = document.getElementById('owner-cod-block-modal');
      return modal && modal.style.display === 'flex';
    },
    close: () => closeOwnerCodBlockModal()
  });
  ownerBackNav.registerFallbackChecker({
    isOpen: () => {
      const modal = document.getElementById('owner-invoice-modal');
      return modal && modal.style.display === 'flex';
    },
    close: () => closeInvoiceModal()
  });
  ownerBackNav.registerFallbackChecker({
    isOpen: () => {
      const modal = document.getElementById('owner-rider-modal');
      return modal && modal.style.display === 'flex';
    },
    close: () => closeOwnerRiderModal()
  });
  ownerBackNav.registerFallbackChecker({
    isOpen: () => {
      const menu = document.getElementById('owner-menu-dropdown');
      return menu && menu.style.display === 'block';
    },
    close: () => {
      const menu = document.getElementById('owner-menu-dropdown');
      const backdrop = document.getElementById('owner-menu-backdrop');
      const btn = document.getElementById('btn-owner-menu-toggle');
      const icon = document.getElementById('owner-menu-icon');
      if (menu) menu.style.display = 'none';
      if (backdrop) backdrop.style.display = 'none';
      if (btn) btn.classList.remove('active');
      if (icon) { icon.classList.remove('fa-xmark'); icon.classList.add('fa-bars'); }
    }
  });
  ownerBackNav.registerFallbackChecker({
    isOpen: () => {
      const wrapper = document.getElementById('owner-calendar-collapsible-wrapper');
      return wrapper && wrapper.style.display === 'block';
    },
    close: () => {
      const wrapper = document.getElementById('owner-calendar-collapsible-wrapper');
      const bar = document.getElementById('calendar-compact-bar');
      if (wrapper) wrapper.style.display = 'none';
      if (bar) bar.classList.remove('is-open');
    }
  });
  ownerBackNav.registerFallbackChecker({
    isOpen: () => activeView && activeView !== 'view-overview',
    close: () => switchOwnerView('view-overview', false)
  });
  markPortalAppBooted();
  };

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', initOwnerApp);
  } else {
    initOwnerApp();
  }
}

// ==============================================================
// 2. PASSCODE LOCK & AUTHENTICATION
// ==============================================================
function initPasscodeLock() {
  const lockOverlay = document.getElementById('owner-lock-overlay');
  const keypad = document.getElementById('owner-keypad');

  if (keypad) {
    keypad.addEventListener('click', (e) => {
      const btn = e.target.closest('.keypad-btn');
      if (!btn) return;

      const key = btn.getAttribute('data-key');
      handlePinInput(key);
    });
  }

  // Keyboard support
  window.addEventListener('keydown', (e) => {
    if (isOwnerAuthenticated) return;

    if (e.key >= '0' && e.key <= '9') {
      handlePinInput(e.key);
    } else if (e.key === 'Backspace') {
      handlePinInput('backspace');
    } else if (e.key === 'Escape' || e.key.toLowerCase() === 'c') {
      handlePinInput('clear');
    }
  });
}

function handlePinInput(key) {
  if (ownerLockoutUntil > Date.now()) {
    const remainingSecs = Math.ceil((ownerLockoutUntil - Date.now()) / 1000);
    const errorEl = document.getElementById('owner-lock-error');
    if (errorEl) {
      errorEl.style.display = 'block';
      errorEl.textContent = `⏳ Security Lockout: Too many failed attempts. Please wait ${remainingSecs}s.`;
    }
    return;
  }

  const errorEl = document.getElementById('owner-lock-error');
  if (errorEl) errorEl.style.display = 'none';

  if (key === 'clear') {
    enteredPin = '';
  } else if (key === 'backspace') {
    enteredPin = enteredPin.slice(0, -1);
  } else if (/^\d$/.test(key)) {
    if (enteredPin.length < 4) {
      enteredPin += key;
    }
  }

  updatePinDots();

  if (enteredPin.length === 4) {
    verifyOwnerPin(enteredPin);
  }
}

function updatePinDots() {
  const dots = document.querySelectorAll('#owner-pin-display .lock-pin-dot');
  dots.forEach((dot, idx) => {
    if (idx < enteredPin.length) {
      dot.classList.add('filled');
    } else {
      dot.classList.remove('filled');
    }
  });
}

async function verifyOwnerPin(pin) {
  const cleanPin = String(pin || '').trim();
  if (!cleanPin) return;

  let isValid = false;

  // Authenticate strictly with server /api/admin-auth to verify OWNER_PIN and obtain signed JWT
  if (typeof fetch !== 'undefined') {
    try {
      const authRes = await fetch('/api/admin-auth', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({ pin: cleanPin })
      });
      if (authRes.ok) {
        const authData = await authRes.json();
        if (authData?.token && authData.role === 'owner') {
          sessionStorage.setItem('quickbite_admin_token', authData.token);
          sessionStorage.setItem('quickbite_owner_token', authData.token);
          isValid = true;
        }
      }
    } catch (e) {
      console.warn('[OwnerAuth] Server verification network error:', e);
      isValid = false;
    }
  }

  if (isValid) {
    ownerFailedAttempts = 0;
    ownerLockoutUntil = 0;

    setStaffSessionActive('owner');
    unlockOwnerPortal();
  } else {
    ownerFailedAttempts += 1;
    const isLocked = ownerFailedAttempts >= 5;
    if (isLocked) {
      ownerLockoutUntil = Date.now() + 30000;
    }
    const errorEl = document.getElementById('owner-lock-error');
    if (errorEl) {
      errorEl.style.display = 'block';
      errorEl.textContent = isLocked
        ? '⏳ Security Lockout: Too many failed attempts. Please wait 30s.'
        : `❌ Incorrect Owner PIN. (${Math.max(0, 5 - ownerFailedAttempts)} attempts remaining)`;
    }
    const pinDisplay = document.getElementById('owner-pin-display');
    if (pinDisplay) {
      pinDisplay.classList.add('shake');
      setTimeout(() => pinDisplay.classList.remove('shake'), 450);
    }
    setTimeout(() => {
      enteredPin = '';
      updatePinDots();
    }, 450);
  }
}

function unlockOwnerPortal() {
  isOwnerAuthenticated = true;
  const lockOverlay = document.getElementById('owner-lock-overlay');
  const dashboard = document.getElementById('owner-dashboard');

  if (lockOverlay) lockOverlay.style.display = 'none';
  if (dashboard) dashboard.style.display = 'flex';

  // Initial Sync & Render with immediate reactivity
  renderDashboard();
  Promise.allSettled([
    dataService.syncOrdersFromSupabase(true),
    dataService.syncRidersFromSupabase(true),
    typeof dataService.syncSettingsFromSupabase === 'function' ? dataService.syncSettingsFromSupabase(true) : Promise.resolve(null),
    typeof dataService.syncCodBlocksFromSupabase === 'function' ? dataService.syncCodBlocksFromSupabase(true) : Promise.resolve([]),
    typeof dataService.listCorners === 'function' ? dataService.listCorners(true) : Promise.resolve([])
  ]).then(() => {
    renderDashboard();
    const needsSettlementHist = typeof dataService.needsRiderSettlementHistory === 'function' &&
      dataService.needsRiderSettlementHistory(dataService.getRiders());
    const ridersSnapshot = dataService.getRiders() || [];
    const hasUnsettledInactiveRider = ridersSnapshot.some((r) => {
      if (!r || String(r.status || '').toLowerCase() !== 'inactive') return false;
      const cutoff = Date.now() - 46 * 60 * 60 * 1000;
      const cTs = parseOrderTimestampMs(r.cashSettledAt ?? r.cash_settled_at ?? r.cashTakenAt);
      const pTs = parseOrderTimestampMs(r.payoutPaidAt ?? r.payout_paid_at);
      return !cTs || cTs < cutoff || !pTs || pTs < cutoff;
    });
    const isSettlementTab = activeView === 'view-fleet' || activeView === 'view-cash' || activeView === 'view-payouts';
    if (!ownerHistoryLoaded && activeView === 'view-reports') {
      ensureOwnerHistoricalOrdersLoaded().then((loaded) => {
        if (loaded) renderDashboard();
      });
    } else if (
      !ownerSettlementsLoaded &&
      !ownerHistoryLoaded &&
      (needsSettlementHist || hasUnsettledInactiveRider || isSettlementTab)
    ) {
      ensureOwnerSettlementOrdersLoaded().then((loaded) => {
        if (loaded) renderDashboard();
      });
    }
  }).catch(() => {});
}

function showPasscodeLock() {
  isOwnerAuthenticated = false;
  enteredPin = '';
  updatePinDots();
  clearStaffSession('owner');

  const lockOverlay = document.getElementById('owner-lock-overlay');
  const dashboard = document.getElementById('owner-dashboard');

  if (lockOverlay) lockOverlay.style.display = 'flex';
  if (dashboard) dashboard.style.display = 'none';
}

// ==============================================================
// 3. CLOCK & HEADER
// ==============================================================
function initClock() {
  const clockEl = document.getElementById('owner-live-clock');
  function update() {
    if (!clockEl) return;
    const now = new Date();
    clockEl.textContent = now.toLocaleDateString('en-IN', {
      weekday: 'short',
      day: 'numeric',
      month: 'short',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hour12: true
    });
  }
  update();
  setInterval(update, 1000);
}

// ==============================================================
// 4. PERIOD & TIME HORIZON FILTERS
// ==============================================================
function initPeriodFilters() {
  const pillsContainer = document.getElementById('owner-period-pills');
  if (pillsContainer) {
    pillsContainer.addEventListener('click', (e) => {
      const btn = e.target.closest('.period-pill');
      if (!btn) return;

      const period = btn.getAttribute('data-period');
      if (period === 'calendar' || btn.id === 'btn-period-calendar') {
        switchOwnerView('view-reports');
        return;
      }
      if (period === 'custom') {
        toggleCustomRangeCard();
        return;
      }

      pillsContainer.querySelectorAll('.period-pill').forEach(p => p.classList.remove('active'));
      btn.classList.add('active');

      const customCard = document.getElementById('custom-range-card');
      if (customCard) customCard.style.display = 'none';

      currentPeriod = period;
      renderDashboard();
      if (OWNER_HISTORICAL_PERIODS.has(period)) {
        ensureOwnerHistoricalOrdersLoaded().then((loaded) => {
          if (loaded) renderDashboard();
        });
      }
    });
  }

  // Custom date range controls
  const btnApplyCustom = document.getElementById('btn-apply-custom-range');
  const btnCloseCustom = document.getElementById('btn-close-custom-range');
  const customStart = document.getElementById('custom-start-date');
  const customEnd = document.getElementById('custom-end-date');

  // Set default dates
  const todayStr = new Date().toISOString().split('T')[0];
  if (customStart) customStart.value = todayStr;
  if (customEnd) customEnd.value = todayStr;

  if (btnApplyCustom) {
    btnApplyCustom.addEventListener('click', () => {
      if (customStart && customEnd && customStart.value && customEnd.value) {
        customStartDate = new Date(customStart.value + 'T00:00:00');
        customEndDate = new Date(customEnd.value + 'T23:59:59');

        pillsContainer.querySelectorAll('.period-pill').forEach(p => p.classList.remove('active'));
        const customPill = document.getElementById('btn-period-custom');
        if (customPill) customPill.classList.add('active');

        currentPeriod = 'custom';
        const customCard = document.getElementById('custom-range-card');
        if (customCard) customCard.style.display = 'none';

        renderDashboard();
        const needsHistory = customStartDate.getTime() < (Date.now() - 46 * 60 * 60 * 1000);
        if (needsHistory) {
          ensureOwnerHistoricalOrdersLoaded().then((loaded) => {
            if (loaded) renderDashboard();
          });
        }
      }
    });
  }

  if (btnCloseCustom) {
    btnCloseCustom.addEventListener('click', () => {
      const customCard = document.getElementById('custom-range-card');
      if (customCard) customCard.style.display = 'none';
    });
  }

  const btnOpenCalCard = document.getElementById('btn-open-calendar-from-card');
  if (btnOpenCalCard) {
    btnOpenCalCard.addEventListener('click', () => {
      const customCard = document.getElementById('custom-range-card');
      if (customCard) customCard.style.display = 'none';
      switchOwnerView('view-reports');
    });
  }

  const btnOwnerHeaderCal = document.getElementById('btn-owner-calendar');
  if (btnOwnerHeaderCal) {
    btnOwnerHeaderCal.addEventListener('click', () => {
      switchOwnerView('view-reports');
    });
  }

  // Rider Payout Rate input
  const inputRate = document.getElementById('input-rider-rate');
  if (inputRate) {
    inputRate.addEventListener('input', (e) => {
      const val = Number(e.target.value);
      if (!isNaN(val) && val >= 0) {
        riderPayoutRate = val;
        renderRiderFleetTable(getFilteredOrders());
      }
    });
  }
}

function toggleCustomRangeCard() {
  const customCard = document.getElementById('custom-range-card');
  if (customCard) {
    const isShown = customCard.style.display === 'block';
    customCard.style.display = isShown ? 'none' : 'block';
  }
}

// ==============================================================
// 5. DATE RANGE FILTERING LOGIC
// ==============================================================
function getPeriodDateBounds(period) {
  const now = new Date();

  if (period === 'today') {
    const midnightMs = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 0, 0, 0, 0).getTime();
    const shiftStartMs = (typeof dataService !== 'undefined' && typeof dataService.getShiftStartTimeMs === 'function')
      ? dataService.getShiftStartTimeMs(now.getTime())
      : midnightMs;
    const start = new Date(Math.min(midnightMs, shiftStartMs));
    const end = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 23, 59, 59, 999);
    return { start, end, label: `Today, ${start.toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' })} (Live)` };
  }

  if (period === 'yesterday') {
    const yest = new Date(now);
    yest.setDate(yest.getDate() - 1);
    const start = new Date(yest.getFullYear(), yest.getMonth(), yest.getDate(), 0, 0, 0, 0);
    const end = new Date(yest.getFullYear(), yest.getMonth(), yest.getDate(), 23, 59, 59, 999);
    return { start, end, label: `Yesterday, ${start.toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' })}` };
  }

  if (period === 'week') {
    // 7 days including today (today + 6 past days = 7 days)
    const start = new Date(now.getTime() - 6 * 24 * 60 * 60 * 1000);
    start.setHours(0, 0, 0, 0);
    const end = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 23, 59, 59, 999);
    return { start, end, label: `Last 7 Days (${start.toLocaleDateString('en-IN', { day: 'numeric', month: 'short' })} – ${end.toLocaleDateString('en-IN', { day: 'numeric', month: 'short' })})` };
  }

  if (period === 'month') {
    // 30 days including today (today + 29 past days = 30 days)
    const start = new Date(now.getTime() - 29 * 24 * 60 * 60 * 1000);
    start.setHours(0, 0, 0, 0);
    const end = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 23, 59, 59, 999);
    return { start, end, label: `Last 30 Days (${start.toLocaleDateString('en-IN', { day: 'numeric', month: 'short' })} – ${end.toLocaleDateString('en-IN', { day: 'numeric', month: 'short' })})` };
  }

  if (period === 'custom' && customStartDate && customEndDate) {
    return {
      start: customStartDate,
      end: customEndDate,
      label: `Custom Range (${customStartDate.toLocaleDateString('en-IN', { day: 'numeric', month: 'short' })} – ${customEndDate.toLocaleDateString('en-IN', { day: 'numeric', month: 'short' })})`
    };
  }

  // 'all'
  return { start: new Date(0), end: new Date(8640000000000000), label: 'All-Time Historical Performance' };
}

function getFilteredOrders() {
  const allOrders = dataService.getOrders();
  const bounds = getPeriodDateBounds(currentPeriod);

  const parseTs = (val) => {
    if (!val) return 0;
    if (typeof val === 'number') return val;
    const parsed = Date.parse(val);
    return isNaN(parsed) ? (Number(val) || 0) : parsed;
  };

  return allOrders.filter(o => {
    if (!o) return false;
    const orderCreatedAt = parseTs(o.createdAt || o.created_at);
    const orderDeliveredAt = parseTs(o.deliveredAt || o.delivered_at);
    const orderUpdatedAt = parseTs(o.updatedAt || o.updated_at);

    // For completed deliveries, if deliveredAt falls in period window, include it in that period!
    const isDelivered = String(o.status || '').toLowerCase() === 'delivered';
    const orderTimestamp = (isDelivered && orderDeliveredAt > 0)
      ? orderDeliveredAt
      : (orderCreatedAt || orderUpdatedAt || 0);

    if (!orderTimestamp) return currentPeriod === 'all';
    return orderTimestamp >= bounds.start.getTime() && orderTimestamp <= bounds.end.getTime();
  });
}

// ==============================================================
/**
 * Unconditionally updates the Shift Inflow & Payout Reconciliation card on the Overview Tab
 * (#owner-drawer-summary-card: #drawer-inflow-total, #drawer-cod-total, #drawer-online-total,
 * #drawer-payout-total, #drawer-net-total, #drawer-net-sub-total, #drawer-net-formula-hint)
 * based on period-matched Cash + Online food inflow vs. period-matched rider delivery payouts.
 */
export function updateCounterCashDrawerSummary(orders, codRevenue, onlineRevenue, periodBounds = null) {
  const hasDom = typeof document !== 'undefined';
  const drawerInflowEl = hasDom ? document.getElementById('drawer-inflow-total') : null;
  const drawerCodEl = hasDom ? document.getElementById('drawer-cod-total') : null;
  const drawerOnlineEl = hasDom ? document.getElementById('drawer-online-total') : null;
  const drawerPayoutEl = hasDom ? document.getElementById('drawer-payout-total') : null;
  const drawerNetEl = hasDom ? document.getElementById('drawer-net-total') : null;
  const drawerNetSubEl = hasDom ? document.getElementById('drawer-net-sub-total') : null;
  const drawerNetHintEl = hasDom ? document.getElementById('drawer-net-formula-hint') : null;

  const deliveredOrders = (orders || []).filter(o => o && String(o.status || '').toLowerCase() === 'delivered');
  const payoutOrders = (orders || []).filter(o => o && (String(o.status || '').toLowerCase() === 'delivered' || String(o.status || '').toLowerCase() === 'undelivered'));
  const codOrders = deliveredOrders.filter(o => !isOnlineOrderPayment(o));
  const onlineOrders = deliveredOrders.filter(o => isOnlineOrderPayment(o));

  const parseOrderAmount = (o) => Number(String(o?.total || '0').replace(/[^0-9.]/g, '')) || 0;

  const periodCodTotal = (typeof codRevenue === 'number' && Number.isFinite(codRevenue))
    ? Math.round(codRevenue * 100) / 100
    : codOrders.reduce((sum, o) => {
        const cash = (typeof o.cashCollected === 'number' && o.cashCollected > 0)
          ? o.cashCollected
          : parseOrderAmount(o);
        return Math.round((sum + cash) * 100) / 100;
      }, 0);

  const periodOnlineTotal = (typeof onlineRevenue === 'number' && Number.isFinite(onlineRevenue))
    ? Math.round(onlineRevenue * 100) / 100
    : onlineOrders.reduce((sum, o) => {
        const onlineAmt = parseOrderAmount(o);
        return Math.round((sum + onlineAmt) * 100) / 100;
      }, 0);

  const periodInflowTotal = Math.round((periodCodTotal + periodOnlineTotal) * 100) / 100;

  // Group delivered and undelivered orders by rider to calculate period payouts accurately
  const payoutConfig = dataService.getPayoutConfig();
  const registeredRiders = (typeof dataService !== 'undefined' && dataService.getRiders) ? (dataService.getRiders() || []) : [];
  const {
    totalPayouts: periodPayoutTotal,
    upiPayouts
  } = computePeriodPayoutDrawerSplit(payoutOrders, registeredRiders, payoutConfig, periodBounds);

  const periodNetTotal = Math.round((periodInflowTotal - periodPayoutTotal) * 100) / 100;

  if (drawerInflowEl) drawerInflowEl.textContent = `₹${periodInflowTotal.toLocaleString('en-IN')}`;
  if (drawerCodEl) drawerCodEl.textContent = `₹${periodCodTotal.toLocaleString('en-IN')}`;
  if (drawerOnlineEl) drawerOnlineEl.textContent = `₹${periodOnlineTotal.toLocaleString('en-IN')}`;
  if (drawerPayoutEl) drawerPayoutEl.textContent = `₹${periodPayoutTotal.toLocaleString('en-IN')}`;
  if (drawerNetEl) {
    if (periodNetTotal >= 0) {
      drawerNetEl.textContent = `₹${periodNetTotal.toLocaleString('en-IN')}`;
      drawerNetEl.className = 'drawer-headline-amount num-emerald';
    } else {
      drawerNetEl.textContent = `−₹${Math.abs(periodNetTotal).toLocaleString('en-IN')}`;
      drawerNetEl.className = 'drawer-headline-amount num-amber';
    }
  }
  if (drawerNetSubEl) {
    drawerNetSubEl.textContent = periodNetTotal >= 0
      ? `₹${periodNetTotal.toLocaleString('en-IN')}`
      : `−₹${Math.abs(periodNetTotal).toLocaleString('en-IN')}`;
    drawerNetSubEl.className = periodNetTotal >= 0 ? 'math-val num-emerald' : 'math-val num-amber';
  }
  if (drawerNetHintEl) {
    drawerNetHintEl.textContent = upiPayouts > 0
      ? `(₹${periodCodTotal.toLocaleString('en-IN')} Cash + ₹${periodOnlineTotal.toLocaleString('en-IN')} Online) − ₹${periodPayoutTotal.toLocaleString('en-IN')} Payouts (₹${upiPayouts.toLocaleString('en-IN')} via UPI)`
      : `(₹${periodCodTotal.toLocaleString('en-IN')} Cash + ₹${periodOnlineTotal.toLocaleString('en-IN')} Online) − ₹${periodPayoutTotal.toLocaleString('en-IN')} Payouts`;
  }

  return {
    periodCodTotal,
    periodOnlineTotal,
    periodInflowTotal,
    periodPayoutTotal,
    periodNetTotal
  };
}

// 6. DASHBOARD MASTER RENDERER
// ==============================================================
function renderDashboard() {
  const bounds = getPeriodDateBounds(currentPeriod);
  const periodLabelEl = document.getElementById('period-text-display');
  if (periodLabelEl) periodLabelEl.textContent = `Showing: ${bounds.label}`;

  const orders = getFilteredOrders();

  // 1. Render Financial & Operations KPIs (Always calculated for KPI cards and header)
  renderKPICards(orders);

  // 2. Unconditionally sync Cash Drawer Summary on Overview Tab
  updateCounterCashDrawerSummary(orders, undefined, undefined, bounds);

  // 3. Selective View Rendering: only render DOM elements for the currently active tab
  try {
    if (activeView === 'view-fleet') {
      renderRiderFleetTable(orders);
    } else if (activeView === 'view-orders') {
      renderOrdersTable(orders);
    } else if (activeView === 'view-cash') {
      renderCashSettlementsView(orders);
    } else if (activeView === 'view-payouts') {
      renderKmPayoutsView(orders);
    } else if (activeView === 'view-reports') {
      renderReportsView();
    } else if (activeView === 'view-owner-corners') {
      renderOwnerCornersView();
    } else if (activeView === 'view-overview' || !activeView) {
      // Overview tab is active; renderKPICards & updateCounterCashDrawerSummary populated the cards
    }
  } catch (viewErr) {
    console.error(`[Owner] Error rendering active view ${activeView}:`, viewErr);
  }

  // 4. Live Reactivity: If invoice receipt modal is open, refresh with fresh order data
  if (activeModalOrder && document.getElementById('owner-invoice-modal')?.style.display === 'flex') {
    const freshOrder = orders.find(o => o && (o.id === activeModalOrder.id || o.cleanId === activeModalOrder.cleanId));
    if (freshOrder) openInvoiceModal(freshOrder);
  }

  // 5. Update Navigation Badges
  updateNavigationBadges(orders);
}

// ==============================================================
// 7. KPI CARDS & FINANCIAL CALCULATIONS
// ==============================================================
export function splitOrderMainVsCornerAmount(order) {
  const rawTotal = Number(String(order?.total || '0').replace(/[^0-9.]/g, '')) || 0;
  const scope = String(order?.orderScope || order?.order_scope || 'main_only');
  const acct = order?.cornerAccounting || order?.corner_accounting || null;
  if (!acct || (scope !== 'outside_only' && scope !== 'mixed')) {
    return { rawTotal, mainShare: rawTotal, outsidePassThrough: 0, ownerMarkup: 0 };
  }
  const cornersObj = (acct.corners && typeof acct.corners === 'object') ? acct.corners : acct;
  const cornerStatuses = order?.cornerStatuses || order?.corner_statuses || order?.addressDetails?.cornerStatuses || order?.address_details?.cornerStatuses || {};
  let outsidePassThrough = 0;
  let ownerMarkup = Number(acct.ownerMarkupTotal ?? acct.owner_markup_total ?? 0) || 0;
  Object.entries(cornersObj).forEach(([cid, entry]) => {
    if (!entry || typeof entry !== 'object' || entry.cornerType === 'personal') return;
    if (String(cornerStatuses?.[cid]?.status || '').toLowerCase() === 'rejected') return;
    const netShare = Number(
      entry.netCornerShare ??
      entry.cornerNetShare ??
      Math.max(0, (Number(entry.cornerSubtotal ?? entry.cornerBaseTotal ?? entry.baseSales ?? 0) || 0) - (Number(entry.couponCornerBearerShare ?? entry.couponBearerShare ?? entry.cornerDeduction ?? 0) || 0))
    ) || 0;
    outsidePassThrough += Math.max(0, netShare);
    if (!acct.ownerMarkupTotal && !acct.owner_markup_total) {
      ownerMarkup += Number(entry.ownerMarkupTotal ?? entry.ownerMarkup ?? 0) || 0;
    }
  });
  outsidePassThrough = Math.round(outsidePassThrough * 100) / 100;
  const mainShare = Math.max(0, Math.round((rawTotal - outsidePassThrough) * 100) / 100);
  return { rawTotal, mainShare, outsidePassThrough, ownerMarkup: Math.round(ownerMarkup * 100) / 100 };
}

function renderKPICards(orders) {
  let totalRevenue = 0;
  let codRevenue = 0;
  let onlineRevenue = 0;
  let doorstepUpiRevenue = 0;
  let storefrontPrepaidRevenue = 0;
  let subtotalRevenue = 0;
  let deliveryFeeRevenue = 0;
  let discountTotal = 0;
  let codCount = 0;
  let onlineCount = 0;
  let doorstepUpiCount = 0;
  let storefrontPrepaidCount = 0;
  let deliveredCount = 0;
  let activeLiveCount = 0;
  let activeLiveRevenue = 0;
  let activeCodCount = 0;
  let activeCodRevenue = 0;
  let activeOnlineCount = 0;
  let activeOnlineRevenue = 0;
  let cancelledCount = 0;
  let undeliveredCount = 0;
  let totalFleetKms = 0;

  orders.forEach(o => {
    const status = String(o.status || '').toLowerCase();
    const { mainShare: rawTotal } = splitOrderMainVsCornerAmount(o);
    const subtotal = Number(o.subtotal || o.subTotal || 0) || (Array.isArray(o.items) ? o.items.reduce((s, it) => s + (Number(it.price || 0) * (it.quantity || 1)), 0) : rawTotal);
    const delFee = Number(o.deliveryFee || o.delivery_fee || 0);
    const disc = Number(o.discount || o.discountAmount || 0);
    const isOnline = isOnlineOrderPayment(o);
    const isDoorstep = Boolean(o.doorstepUpi || o.doorstep_upi || String(o.paymentMethod || o.payment_method || '').toLowerCase().includes('doorstep'));

    if (status === 'delivered') {
      deliveredCount++;
      totalRevenue = Math.round((totalRevenue + rawTotal) * 100) / 100;
      subtotalRevenue = Math.round((subtotalRevenue + subtotal) * 100) / 100;
      deliveryFeeRevenue = Math.round((deliveryFeeRevenue + delFee) * 100) / 100;
      discountTotal = Math.round((discountTotal + disc) * 100) / 100;

      if (isOnline) {
        onlineRevenue = Math.round((onlineRevenue + rawTotal) * 100) / 100;
        onlineCount++;
        if (isDoorstep) {
          doorstepUpiRevenue = Math.round((doorstepUpiRevenue + rawTotal) * 100) / 100;
          doorstepUpiCount++;
        } else {
          storefrontPrepaidRevenue = Math.round((storefrontPrepaidRevenue + rawTotal) * 100) / 100;
          storefrontPrepaidCount++;
        }
      } else {
        codRevenue = Math.round((codRevenue + rawTotal) * 100) / 100;
        codCount++;
      }

      // Distance
      const dist = Number(o.addressDetails?.distanceKm || o.distance_km || o.distanceKm || 0);
      totalFleetKms += dist;
    } else if (['pending', 'accepted', 'cooking', 'ready', 'ready_for_pickup', 'on_the_way'].includes(status)) {
      activeLiveCount++;
      activeLiveRevenue = Math.round((activeLiveRevenue + rawTotal) * 100) / 100;
      if (isOnline) {
        activeOnlineCount++;
        activeOnlineRevenue = Math.round((activeOnlineRevenue + rawTotal) * 100) / 100;
      } else {
        activeCodCount++;
        activeCodRevenue = Math.round((activeCodRevenue + rawTotal) * 100) / 100;
      }
    } else if (status === 'cancelled') {
      cancelledCount++;
    } else if (status === 'undelivered') {
      undeliveredCount++;
    }
  });

  const aov = deliveredCount > 0 ? Math.round(totalRevenue / deliveredCount) : (activeLiveCount > 0 ? Math.round(activeLiveRevenue / activeLiveCount) : 0);
  const avgKm = deliveredCount > 0 ? Math.round((totalFleetKms / deliveredCount) * 10) / 10 : 0;

  // Display revenue: if delivered orders exist show delivered sales; if only in-flight/active orders exist, show active revenue pipeline
  const displayTotalRevenue = deliveredCount > 0 ? totalRevenue : activeLiveRevenue;
  const displayCodRevenue = deliveredCount > 0 ? codRevenue : activeCodRevenue;
  const displayOnlineRevenue = deliveredCount > 0 ? onlineRevenue : activeOnlineRevenue;

  const effectiveTotal = displayTotalRevenue > 0 ? displayTotalRevenue : (totalRevenue + activeLiveRevenue);
  const codPercent = effectiveTotal > 0 ? Math.round((displayCodRevenue / effectiveTotal) * 100) : 0;
  const onlinePercent = effectiveTotal > 0 ? (100 - codPercent) : 0;

  // DOM Injections
  const kpiTotalRev = document.getElementById('kpi-total-revenue');
  const kpiDeliveredCount = document.getElementById('kpi-delivered-count');
  const kpiDeliveredTag = document.getElementById('kpi-delivered-revenue-tag');
  const kpiAov = document.getElementById('kpi-aov');

  if (kpiTotalRev) kpiTotalRev.textContent = `₹${displayTotalRevenue.toLocaleString('en-IN')}`;
  if (kpiDeliveredTag) {
    kpiDeliveredTag.textContent = deliveredCount > 0 ? 'Delivered Orders' : (activeLiveCount > 0 ? 'Live in Prep' : 'Delivered Orders');
  }
  if (kpiDeliveredCount) {
    if (deliveredCount > 0) {
      kpiDeliveredCount.textContent = activeLiveCount > 0 ? `${deliveredCount} delivered (${activeLiveCount} live)` : `${deliveredCount} delivered`;
    } else {
      kpiDeliveredCount.textContent = activeLiveCount > 0 ? `0 delivered (${activeLiveCount} live in prep)` : '0 orders delivered';
    }
  }
  if (kpiAov) {
    kpiAov.textContent = deliveredCount > 0 ? `AOV: ₹${aov}` : (activeLiveCount > 0 ? `Live AOV: ₹${aov}` : 'AOV: ₹0');
  }

  const kpiCodRev = document.getElementById('kpi-cod-revenue');
  const kpiCodPercent = document.getElementById('kpi-cod-percent');
  const kpiCodOrdersCount = document.getElementById('kpi-cod-orders-count');

  if (kpiCodRev) kpiCodRev.textContent = `₹${displayCodRevenue.toLocaleString('en-IN')}`;
  if (kpiCodPercent) {
    kpiCodPercent.textContent = deliveredCount > 0 ? `${codPercent}% of Total` : (activeCodCount > 0 ? `${activeCodCount} Live Cash` : '0% of Total');
  }
  if (kpiCodOrdersCount) {
    if (deliveredCount > 0) {
      kpiCodOrdersCount.textContent = activeCodCount > 0 ? `${codCount} cash (${activeCodCount} in transit)` : `${codCount} cash orders`;
    } else {
      kpiCodOrdersCount.textContent = activeCodCount > 0 ? `${activeCodCount} cash orders in prep` : '0 cash orders';
    }
  }

  const kpiOnlineRev = document.getElementById('kpi-online-revenue');
  const kpiOnlinePercent = document.getElementById('kpi-online-percent');
  const kpiOnlineOrdersCount = document.getElementById('kpi-online-orders-count');

  if (kpiOnlineRev) kpiOnlineRev.textContent = `₹${displayOnlineRevenue.toLocaleString('en-IN')}`;
  if (kpiOnlinePercent) {
    kpiOnlinePercent.textContent = deliveredCount > 0 ? `${onlinePercent}% of Total` : (activeOnlineCount > 0 ? `${activeOnlineCount} Live Online` : '0% of Total');
  }
  if (kpiOnlineOrdersCount) {
    if (deliveredCount > 0) {
      const activeText = activeOnlineCount > 0 ? ` (${activeOnlineCount} in transit)` : '';
      kpiOnlineOrdersCount.textContent = doorstepUpiCount > 0 ? `${onlineCount} prepaid (${doorstepUpiCount} Doorstep UPI)${activeText}` : `${onlineCount} prepaid orders${activeText}`;
    } else {
      kpiOnlineOrdersCount.textContent = activeOnlineCount > 0 ? `${activeOnlineCount} prepaid in prep` : '0 prepaid orders';
    }
  }

  const kpiFleetKms = document.getElementById('kpi-fleet-kms');
  const kpiAvgKmTag = document.getElementById('kpi-avg-km-tag');
  const kpiActiveRiders = document.getElementById('kpi-active-riders-count');

  const allRiders = dataService.getRiders();
  const dutyCounts = computeFleetDutyCounts(allRiders);
  if (kpiFleetKms) kpiFleetKms.textContent = `${totalFleetKms.toFixed(1)} km`;
  if (kpiAvgKmTag) kpiAvgKmTag.textContent = `${avgKm} km / order`;
  if (kpiActiveRiders) {
    if (dutyCounts.activeCount === 0) {
      kpiActiveRiders.textContent = `${allRiders.length} registered riders`;
    } else if (dutyCounts.offDutyCount > 0) {
      kpiActiveRiders.textContent = `${dutyCounts.onDutyCount}/${dutyCounts.activeCount} on duty (${dutyCounts.offDutyCount} off)`;
    } else {
      kpiActiveRiders.textContent = `${dutyCounts.onDutyCount}/${dutyCounts.activeCount} on duty`;
    }
  }

  const kpiTotalOrders = document.getElementById('kpi-total-orders');
  const kpiActiveLiveTag = document.getElementById('kpi-active-live-tag');
  const kpiCancelledCount = document.getElementById('kpi-cancelled-count');
  const kpiSuccessRate = document.getElementById('kpi-success-rate');

  const totalAttempted = deliveredCount + cancelledCount + undeliveredCount;
  const successRate = totalAttempted > 0 ? Math.round((deliveredCount / totalAttempted) * 100) : (activeLiveCount > 0 ? 100 : 0);

  if (kpiTotalOrders) kpiTotalOrders.textContent = orders.length;
  if (kpiActiveLiveTag) {
    kpiActiveLiveTag.textContent = activeLiveRevenue > 0 ? `${activeLiveCount} Live (₹${activeLiveRevenue.toLocaleString('en-IN')})` : `${activeLiveCount} Live Right Now`;
  }
  const failureText = undeliveredCount > 0 ? `${cancelledCount} cancelled • ${undeliveredCount} undelivered` : `${cancelledCount} cancelled`;
  if (kpiCancelledCount) kpiCancelledCount.textContent = failureText;
  if (kpiSuccessRate) kpiSuccessRate.textContent = deliveredCount > 0 ? `${successRate}% completion` : (activeLiveCount > 0 ? 'In Preparation' : '0% completion');

  // Ratio Bar
  const barCash = document.getElementById('bar-segment-cash');
  const barOnline = document.getElementById('bar-segment-online');
  if (barCash && barOnline) {
    barCash.style.width = `${codPercent}%`;
    barOnline.style.width = `${onlinePercent}%`;
  }
}

// ==============================================================
// 8. DELIVERY BOYS PERFORMANCE, KMS & CASH PAYOUTS
// ==============================================================
function renderRiderFleetTable(orders) {
  const tbody = document.getElementById('rider-table-body');
  const tfoot = document.getElementById('rider-table-footer');
  if (!tbody) return;

  const riders = dataService.getRiders();
  const fleetDutyCounts = computeFleetDutyCounts(riders);
  const elCountOnline = document.getElementById('fleet-count-online');
  const elCountOffline = document.getElementById('fleet-count-offline');
  const elChipInactive = document.getElementById('fleet-chip-inactive');
  const elCountInactive = document.getElementById('fleet-count-inactive');
  if (elCountOnline) elCountOnline.textContent = String(fleetDutyCounts.onDutyCount);
  if (elCountOffline) elCountOffline.textContent = String(fleetDutyCounts.offDutyCount);
  if (elCountInactive) elCountInactive.textContent = String(fleetDutyCounts.inactiveCount);
  if (elChipInactive) elChipInactive.style.display = fleetDutyCounts.inactiveCount > 0 ? 'inline-flex' : 'none';

  const deliveredOrders = orders.filter(o => o && (String(o.status).toLowerCase() === 'delivered' || String(o.status).toLowerCase() === 'undelivered'));

  // Map delivered orders to riders
  const riderStatsMap = new Map();

  // Initialize registered riders
  riders.forEach(r => {
    if (!r) return;
    const rKey = String(r.pin || r.id || '').trim();
    if (!rKey) return;
    riderStatsMap.set(rKey, {
      pin: r.pin || '',
      id: r.id || (r.pin ? `rider-${r.pin}` : rKey),
      name: r.name || 'Unnamed Rider',
      phone: r.phone || '',
      vehicle: r.vehicle || '🏍️ Bike',
      status: r.status || 'online',
      isRegistered: true,
      upiVpa: r.upiVpa || r.upi_vpa || '',
      maxActiveOrders: Math.max(1, Math.min(5, Number(r.maxActiveOrders ?? r.max_active_orders ?? 1) || 1)),
      deliveredOrders: [],
      totalKms: 0,
      cashInHand: 0,
      onlineOrdersCount: 0
    });
  });

  // Tally delivered orders
  deliveredOrders.forEach(o => {
    let riderPin = String(o.assignedRiderPin || o.assigned_rider_pin || '').trim();
    const riderName = o.assignedRiderName || o.assigned_rider_name;
    if (!riderPin && riderName) {
      const matched = riders.find(r => r.name && r.name.trim().toLowerCase() === String(riderName).trim().toLowerCase());
      if (matched) riderPin = String(matched.pin).trim();
    }
    if (!riderPin) return;

    if (!riderStatsMap.has(riderPin)) {
      riderStatsMap.set(riderPin, {
        pin: riderPin,
        name: o.assignedRiderName || `Rider (${riderPin})`,
        phone: '',
        vehicle: '🏍️ Bike',
        status: 'offline',
        isRegistered: false,
        deliveredOrders: [],
        totalKms: 0,
        cashInHand: 0,
        onlineOrdersCount: 0
      });
    }

    const stat = riderStatsMap.get(riderPin);
    stat.deliveredOrders.push(o);

    const isCompletedDelivery = String(o.status || '').toLowerCase() === 'delivered';
    if (!isCompletedDelivery) return;

    const dist = Number(o.addressDetails?.distanceKm || o.distance_km || o.distanceKm || 0);
    stat.totalKms += dist;

    const rawTotal = (typeof o.cashCollected === 'number' && o.cashCollected > 0)
      ? o.cashCollected
      : (Number(String(o.total || '0').replace(/[^0-9.]/g, '')) || 0);
    const isOnline = isOnlineOrderPayment(o);

    if (isOnline) {
      stat.onlineOrdersCount++;
    } else {
      const riderRecord = riders.find(r => (riderPin && String(r.pin) === String(riderPin)) || (r.name || '').toLowerCase() === (o.assignedRiderName || '').toLowerCase());
      const settledAtMs = parseOrderTimestampMs(riderRecord?.cashSettledAt ?? riderRecord?.cash_settled_at ?? riderRecord?.cashTakenAt);
      const rawDeliveredAt = o.deliveredAt || o.delivered_at || o.updatedAt || o.updated_at || o.claimedAt || o.claimed_at || o.createdAt || o.created_at || 0;
      const deliveredAtMs = parseOrderTimestampMs(rawDeliveredAt);
      if (!settledAtMs || deliveredAtMs > settledAtMs) {
        stat.cashInHand = Math.round((stat.cashInHand + rawTotal) * 100) / 100;
      }
    }
  });

  const statsList = Array.from(riderStatsMap.values());

  if (statsList.length === 0) {
    tbody.innerHTML = `
      <tr>
        <td colspan="11" style="text-align: center; padding: 32px 16px; color: var(--owner-text-muted);">
          <i class="fa-solid fa-person-biking" style="font-size: 1.8rem; margin-bottom: 8px; display: block; color: var(--owner-text-dim);"></i>
          No delivery boys or deliveries recorded in this period.
        </td>
      </tr>
    `;
    if (tfoot) tfoot.style.display = 'none';
    return;
  }

  // Totals for Footer
  let grandDeliveries = 0;
  let grandKms = 0;
  let grandCash = 0;
  let grandOnline = 0;
  let grandPayouts = 0;
  let grandNetDeposit = 0;

  tbody.innerHTML = statsList.map(st => {
    const deliveryCount = st.deliveredOrders.filter(o => String(o.status).toLowerCase() === 'delivered').length;
    const kms = Math.round(st.totalKms * 10) / 10;
    const avgKmPerOrder = deliveryCount > 0 ? (kms / deliveryCount).toFixed(1) : '0.0';
    const liveCashSummary = currentPeriod === 'today' ? dataService.getRiderCashSummary(st.pin) : null;
    const cash = currentPeriod === 'today' ? Math.max(st.cashInHand, Number(liveCashSummary?.cashInHand) || 0) : st.cashInHand;
    const online = st.onlineOrdersCount;

    // Payout Calculation: Based on owner active compensation model (including unpaid carry-forward on Today)
    const payoutConfig = dataService.getPayoutConfig();
    const payoutObj = dataService.calculateRiderPayout(st.deliveredOrders, payoutConfig);
    const baseRiderPayout = payoutObj.exactPayout || payoutObj.totalPayout || 0;
    const livePayoutSummary = (currentPeriod === 'today' && typeof dataService.getRiderPayoutSummary === 'function')
      ? dataService.getRiderPayoutSummary(st.pin)
      : null;
    const riderPayout = (livePayoutSummary && livePayoutSummary.hasUnpaidPriorShift)
      ? (livePayoutSummary.exactEarnings ?? livePayoutSummary.totalEarnings ?? baseRiderPayout)
      : baseRiderPayout;

    // Net Settlement Balance:
    // If Rider collected Cash, they must deposit (Cash - Payout) into the drawer.
    // If Rider collected no cash (all online), restaurant pays rider their payout.
    const netDeposit = cash - riderPayout;

    grandDeliveries += deliveryCount;
    grandKms += kms;
    grandCash += cash;
    grandOnline += online;
    grandPayouts += riderPayout;
    grandNetDeposit += netDeposit;

    let netBadgeHtml = '';
    if (cash > 0) {
      netBadgeHtml = `<span class="settle-badge deposit"><i class="fa-solid fa-arrow-down-long"></i> COD: ₹${formatInr(cash)} | Fee: ₹${formatInr(riderPayout)}</span>`;
    } else if (riderPayout > 0) {
      netBadgeHtml = `<span class="settle-badge pay"><i class="fa-solid fa-arrow-up-long"></i> Pay Fee ₹${formatInr(riderPayout)}</span>`;
    } else {
      netBadgeHtml = `<span class="settle-badge balanced"><i class="fa-solid fa-check"></i> Settled (₹0)</span>`;
    }

    const dutyMeta = getRiderDutyMeta(st);

    return `
      <tr class="${dutyMeta.isOnline ? '' : 'rider-row-off-duty'}">
        <td>
          <div class="rider-cell-meta">
            <div class="rider-avatar-bubble">${escapeHtml(getRiderInitial(st.name))}</div>
            <div class="rider-name-box">
              <div class="rider-name-row">
                <span class="rider-name">${escapeHtml(st.name || 'Delivery Partner')}</span>
                <span class="rider-duty-badge ${dutyMeta.cssClass}" title="Live Rider Duty Status">
                  <span class="duty-dot"></span> ${escapeHtml(dutyMeta.shortLabel)}
                </span>
              </div>
              ${st.phone ? `<a href="tel:${sanitizePhone(st.phone)}" class="rider-phone-link"><i class="fa-solid fa-phone"></i> ${escapeHtml(st.phone)}</a>` : '<span style="font-size:0.74rem;color:#64748b;">No phone</span>'}
              ${st.upiVpa ? `<span class="rider-upi-vpa"><i class="fa-solid fa-bolt"></i> ${escapeHtml(st.upiVpa)}</span>` : ''}
            </div>
          </div>
        </td>
        <td>
          <span style="font-size: 0.8rem; color: var(--owner-text-muted);">${escapeHtml(st.vehicle || '🏍️ Bike')}</span>
          <div style="font-size: 0.7rem; color: #2563EB; font-weight: 600; margin-top: 2px;">Max ${st.maxActiveOrders || 1} order${(st.maxActiveOrders || 1) > 1 ? 's' : ''}/trip</div>
        </td>
        <td>
          <span class="badge-rider-pin-table" title="Secret Login PIN">${escapeHtml(st.pin || '----')}</span>
        </td>
        <td class="text-center font-bold" style="font-size: 0.95rem;">
          ${deliveryCount}
        </td>
        <td class="text-center" style="font-weight: 700; color: var(--owner-purple);">
          <span class="owner-km-chip"><i class="fa-solid fa-route" style="font-size: 0.75rem;"></i> ${kms} km</span>
        </td>
        <td class="text-center owner-km-chip" style="color: var(--owner-text-muted);">
          ${avgKmPerOrder} km
        </td>
        <td class="text-right num-amber owner-money-cell" style="font-weight: 700; font-size: 0.92rem;">
          ₹${formatInr(cash)}
        </td>
        <td class="text-right owner-money-cell" style="color: var(--owner-teal); font-weight: 600;">
          ${online} orders
        </td>
        <td class="text-right num-purple owner-money-cell" style="font-weight: 700;">
          ₹${formatInr(riderPayout)}
        </td>
        <td class="text-right">
          ${netBadgeHtml}
        </td>
        <td class="text-center">
          <div class="rc-action-btn-group" style="justify-content: center;">
            <button type="button" class="btn-owner-edit-rider" data-pin="${escapeHtml(st.pin)}" title="Edit Delivery Boy">
              <i class="fa-solid fa-pen-to-square"></i> Edit
            </button>
            <button type="button" class="btn-owner-delete-rider" data-pin="${escapeHtml(st.pin)}" title="Delete Delivery Boy">
              <i class="fa-solid fa-trash"></i>
            </button>
          </div>
        </td>
      </tr>
    `;
  }).join('');

  // Update Footer Totals
  if (tfoot) {
    tfoot.style.display = 'table-footer-group';
    document.getElementById('foot-total-deliveries').textContent = grandDeliveries;
    document.getElementById('foot-total-kms').textContent = `${grandKms.toFixed(1)} km`;
    document.getElementById('foot-avg-km').textContent = grandDeliveries > 0 ? `${(grandKms / grandDeliveries).toFixed(1)} km` : '0.0 km';
    document.getElementById('foot-total-cash').textContent = `₹${grandCash.toLocaleString('en-IN')}`;
    document.getElementById('foot-total-online').textContent = `${grandOnline} orders`;
    document.getElementById('foot-total-payouts').textContent = `₹${grandPayouts.toLocaleString('en-IN')}`;

    const footNetEl = document.getElementById('foot-total-net-deposit');
    if (footNetEl) {
      if (grandNetDeposit >= 0) {
        footNetEl.textContent = `₹${grandNetDeposit.toLocaleString('en-IN')} (to drawer)`;
        footNetEl.className = 'text-right num-emerald';
      } else {
        footNetEl.textContent = `₹${Math.abs(grandNetDeposit).toLocaleString('en-IN')} (payout owed)`;
        footNetEl.className = 'text-right num-amber';
      }
    }
  }

  // Update Mobile Delivery Boy Cards (Clean & easy to understand)
  const riderCardsContainer = document.getElementById('rider-cards-container');
  if (riderCardsContainer) {
    if (statsList.length === 0) {
      riderCardsContainer.innerHTML = `
        <div class="owner-empty-card">
          <i class="fa-solid fa-person-biking"></i>
          <p>No delivery boys or deliveries recorded in this period.</p>
        </div>
      `;
    } else {
      riderCardsContainer.innerHTML = statsList.map(st => {
        const deliveryCount = st.deliveredOrders.filter(o => String(o?.status || '').toLowerCase() === 'delivered').length;
        const kms = Math.round(st.totalKms * 10) / 10;
        const liveCashSummary = currentPeriod === 'today' ? dataService.getRiderCashSummary(st.pin) : null;
        const cash = currentPeriod === 'today' ? Math.max(st.cashInHand, Number(liveCashSummary?.cashInHand) || 0) : st.cashInHand;
        const online = st.onlineOrdersCount;
        const payoutConfig = dataService.getPayoutConfig();
        const payoutObj = dataService.calculateRiderPayout(st.deliveredOrders, payoutConfig);
        const baseRiderPayout = payoutObj.exactPayout || payoutObj.totalPayout || 0;
        const livePayoutSummary = (currentPeriod === 'today' && typeof dataService.getRiderPayoutSummary === 'function')
          ? dataService.getRiderPayoutSummary(st.pin)
          : null;
        const riderPayout = (livePayoutSummary && livePayoutSummary.hasUnpaidPriorShift)
          ? (livePayoutSummary.exactEarnings ?? livePayoutSummary.totalEarnings ?? baseRiderPayout)
          : baseRiderPayout;
        const netDeposit = cash - riderPayout;

        let statusClass = 'idle';
        let statusTitle = 'NO DELIVERIES IN PERIOD';
        let statusText = '0 Deliveries';
        let statusFormula = 'No cash collected or earnings owed';

        if (cash > 0) {
          statusClass = 'deposit';
          statusTitle = 'COD CASH TO DEPOSIT';
          statusText = `₹${cash.toLocaleString('en-IN')}`;
          statusFormula = `100% COD to Drawer • Rider Fee: ₹${riderPayout.toLocaleString('en-IN')}`;
        } else if (riderPayout > 0) {
          statusClass = 'pay';
          statusTitle = 'PAY RIDER FROM DRAWER';
          statusText = `Pay ₹${riderPayout.toLocaleString('en-IN')}`;
          statusFormula = online > 0
            ? `Delivered ${online} online orders • Rider Fee: ₹${riderPayout.toLocaleString('en-IN')}`
            : `COD Handed Over • Rider Fee: ₹${riderPayout.toLocaleString('en-IN')}`;
        } else if (deliveryCount > 0) {
          statusClass = 'balanced';
          statusTitle = 'ALL BALANCED & SETTLED';
          statusText = '₹0 Balance';
          statusFormula = 'All COD cash & delivery earnings settled';
        }

        const dutyMeta = getRiderDutyMeta(st);

        return `
          <div class="rider-card-mobile ${statusClass}${dutyMeta.isOnline ? '' : ' is-off-duty'}">
            <div class="rc-header">
              <div class="rc-profile">
                <div class="rider-avatar-bubble">${escapeHtml(getRiderInitial(st.name))}</div>
                <div>
                  <h4 class="rc-name">${escapeHtml(st.name || 'Delivery Partner')}</h4>
                  <span class="rc-vehicle">${escapeHtml(st.vehicle || '🏍️ Bike')} • Max ${st.maxActiveOrders || 1} order${(st.maxActiveOrders || 1) > 1 ? 's' : ''}</span>
                  <span class="rider-duty-badge ${dutyMeta.cssClass}" style="margin-top: 4px;" title="Live Rider Duty Status">
                    <span class="duty-dot"></span> ${escapeHtml(dutyMeta.label)}
                  </span>
                  ${st.upiVpa ? `<div style="font-size:0.72rem; color:#2563EB; font-weight:600; margin-top:2px;"><i class="fa-solid fa-bolt"></i> UPI: ${escapeHtml(st.upiVpa)}</div>` : ''}
                </div>
              </div>
              ${st.phone ? `<a href="tel:${sanitizePhone(st.phone)}" class="rc-call-btn" title="Call ${escapeHtml(st.name)}"><i class="fa-solid fa-phone"></i> Call</a>` : ''}
            </div>

            <!-- Prominent Cash Settlement Box -->
            <div class="rc-settle-box">
              <div class="rc-settle-meta">
                <span class="rc-settle-title">${statusTitle}</span>
                <span class="rc-settle-formula">${statusFormula}</span>
              </div>
              <div class="rc-settle-amount">${statusText}</div>
            </div>

            <!-- 4 Quick Stats -->
            <div class="rc-metrics-grid">
              <div class="rc-metric">
                <span class="rc-val">${deliveryCount}</span>
                <span class="rc-lbl">Delivered</span>
              </div>
              <div class="rc-metric">
                <span class="rc-val">${kms} km</span>
                <span class="rc-lbl">Road Run</span>
              </div>
              <div class="rc-metric">
                <span class="rc-val num-amber">₹${cash.toLocaleString('en-IN')}</span>
                <span class="rc-lbl">Cash Collected</span>
              </div>
              <div class="rc-metric">
                <span class="rc-val num-purple">₹${riderPayout.toLocaleString('en-IN')}</span>
                <span class="rc-lbl">Rider Payout</span>
              </div>
            </div>

            <!-- Credentials & Owner Action Bar -->
            <div class="rc-actions-bar">
              <span class="badge-rider-pin" title="Secret Login PIN"><i class="fa-solid fa-key"></i> PIN: <strong>${escapeHtml(st.pin)}</strong></span>
              <div class="rc-action-btn-group">
                <button type="button" class="btn-owner-edit-rider" data-pin="${escapeHtml(st.pin)}" title="Edit Delivery Boy">
                  <i class="fa-solid fa-pen-to-square"></i> Edit
                </button>
                <button type="button" class="btn-owner-delete-rider" data-pin="${escapeHtml(st.pin)}" title="Delete Delivery Boy">
                  <i class="fa-solid fa-trash"></i> Delete
                </button>
              </div>
            </div>
          </div>
        `;
      }).join('');
    }
  }

  // Attach Edit and Delete Listeners to Fleet Action Buttons
  document.querySelectorAll('.btn-owner-edit-rider').forEach(btn => {
    btn.onclick = (e) => {
      e.stopPropagation();
      const pin = btn.getAttribute('data-pin');
      if (pin) openOwnerRiderModal(pin);
    };
  });

  document.querySelectorAll('.btn-owner-delete-rider').forEach(btn => {
    btn.onclick = (e) => {
      e.stopPropagation();
      const pin = btn.getAttribute('data-pin');
      if (pin) deleteOwnerRider(pin);
    };
  });
}

// ==============================================================
// 9. ORDERS AUDIT STREAM & SEARCH
// ==============================================================
function initOrdersFilterControls() {
  const pillsContainer = document.getElementById('order-status-filter-pills');
  if (pillsContainer) {
    pillsContainer.addEventListener('click', (e) => {
      const btn = e.target.closest('.order-filter-pill');
      if (!btn) return;

      pillsContainer.querySelectorAll('.order-filter-pill').forEach(p => p.classList.remove('active'));
      btn.classList.add('active');

      orderStatusFilter = btn.getAttribute('data-status');
      ownerOrdersPage = 1;
      renderOrdersTable(getFilteredOrders());
    });
  }

  const searchInput = document.getElementById('order-search-input');
  const btnClearSearch = document.getElementById('btn-clear-order-search');
  if (searchInput) {
    const syncClearSearchBtn = () => {
      if (btnClearSearch) {
        btnClearSearch.style.display = (searchInput.value || '').length > 0 ? 'inline-flex' : 'none';
      }
    };
    searchInput.addEventListener('input', (e) => {
      searchQuery = (e.target.value || '').toLowerCase().trim();
      ownerOrdersPage = 1;
      syncClearSearchBtn();
      renderOrdersTable(getFilteredOrders());
    });
    if (btnClearSearch) {
      btnClearSearch.addEventListener('click', () => {
        searchInput.value = '';
        searchQuery = '';
        ownerOrdersPage = 1;
        syncClearSearchBtn();
        renderOrdersTable(getFilteredOrders());
        searchInput.focus();
      });
    }
  }

  // Orders View Toggle (Cards vs Table)
  wireResponsiveViewToggle(document.getElementById('orders-view-toggle'), 'orders-cards-container', 'orders-table-wrapper');
}

function renderOrdersTable(orders) {
  const tbody = document.getElementById('orders-table-body');
  if (!tbody) return;

  // Stale unresolved or refund review check
  const now = Date.now();
  const shiftStartMs = typeof dataService.getShiftStartTimeMs === 'function' ? dataService.getShiftStartTimeMs(new Date()) : (now - 14 * 3600 * 1000);
  const staleOrders = (orders || []).filter(o => {
    if (!o) return false;
    const s = String(o.status || '').toLowerCase();
    const isUnresolved = ['pending', 'accepted', 'cooking', 'ready', 'ready_for_pickup', 'on_the_way'].includes(s);
    const createdMs = parseOrderTimestampMs(o.createdAt || o.created_at);
    const isPriorShift = createdMs > 0 && createdMs < shiftStartMs;
    const isRefundRequired = Boolean(
      (s === 'cancelled' || s === 'undelivered') &&
      isOnlineOrderPayment(o) &&
      (o.cf_payment_status === 'FAILED' || o.address_details?.refund_status === 'FAILED' || o.address_details?.refund_status === 'PENDING_REVIEW')
    );
    return (isUnresolved && isPriorShift) || isRefundRequired;
  });

  const staleBanner = document.getElementById('owner-stale-alert-banner');
  const staleTitle = document.getElementById('owner-stale-banner-title');
  const staleDesc = document.getElementById('owner-stale-banner-desc');
  const btnOwnerFilterStale = document.getElementById('btn-owner-filter-stale');

  if (staleBanner) {
    if (staleOrders.length > 0) {
      staleBanner.style.display = 'flex';
      if (staleTitle) staleTitle.textContent = `⚠️ ${staleOrders.length} Order(s) Require Owner Attention`;
      if (staleDesc) staleDesc.textContent = `Prior shift unresolved orders or pending refunds detected.`;
      if (btnOwnerFilterStale) {
        btnOwnerFilterStale.dataset.firstStaleId = String(staleOrders[0]?.id || '').replace(/\D/g, '').slice(-4);
        if (!btnOwnerFilterStale.dataset.bound) {
          btnOwnerFilterStale.dataset.bound = '1';
          btnOwnerFilterStale.addEventListener('click', () => {
            const staleId = btnOwnerFilterStale.dataset.firstStaleId;
            if (staleId) {
              const input = document.getElementById('order-search-input');
              if (input) {
                input.value = staleId;
                searchQuery = staleId.toLowerCase().trim();
                ownerOrdersPage = 1;
                const clearBtn = document.getElementById('btn-clear-order-search');
                if (clearBtn) clearBtn.style.display = 'inline-flex';
                const freshOrders = typeof dataService.getOrders === 'function' ? dataService.getOrders() : orders;
                renderOrdersTable(freshOrders);
              }
            }
          });
        }
      }
    } else {
      staleBanner.style.display = 'none';
    }
  }

  // Update Status Pill Counts
  let countActive = 0;
  let countDelivered = 0;
  let countCancelled = 0;

  orders.forEach(o => {
    const s = String(o.status || '').toLowerCase();
    if (s === 'delivered') countDelivered++;
    else if (['pending', 'accepted', 'cooking', 'ready', 'ready_for_pickup', 'on_the_way'].includes(s)) countActive++;
    else if (s === 'cancelled' || s === 'undelivered') countCancelled++;
  });

  const countAllEl = document.getElementById('count-all');
  const countActiveEl = document.getElementById('count-active');
  const countDeliveredEl = document.getElementById('count-delivered');
  const countCancelledEl = document.getElementById('count-cancelled');
  const countCodBlockedEl = document.getElementById('count-cod-blocked');

  const activeCodBlocks = (typeof dataService.getCodBlocks === 'function' ? dataService.getCodBlocks() : [])
    .filter(b => b && b.isActive !== false);

  if (countAllEl) countAllEl.textContent = orders.length;
  if (countActiveEl) countActiveEl.textContent = countActive;
  if (countDeliveredEl) countDeliveredEl.textContent = countDelivered;
  if (countCancelledEl) countCancelledEl.textContent = countCancelled;
  if (countCodBlockedEl) countCodBlockedEl.textContent = activeCodBlocks.length;

  renderOwnerCodBlockedPanel(activeCodBlocks);

  // Filter by status & search
  let displayedOrders = orders.filter(o => {
    if (!o) return false;
    const status = String(o.status || '').toLowerCase();
    const isOnline = isOnlineOrderPayment(o);

    if (orderStatusFilter === 'active') {
      if (!['pending', 'accepted', 'cooking', 'ready', 'ready_for_pickup', 'on_the_way'].includes(status)) return false;
    } else if (orderStatusFilter === 'delivered') {
      if (status !== 'delivered') return false;
    } else if (orderStatusFilter === 'cancelled') {
      if (status !== 'cancelled' && status !== 'undelivered') return false;
    } else if (orderStatusFilter === 'cash') {
      if (isOnline) return false;
    } else if (orderStatusFilter === 'online') {
      if (!isOnline) return false;
    } else if (orderStatusFilter === 'cod_blocked') {
      if (!resolveOwnerCodBlockTarget(o).existingBlock) return false;
    }

    if (searchQuery) {
      const idMatch = String(o.id || o.cleanId || '').toLowerCase().includes(searchQuery);
      const custMatch = String(o.customerName || o.customer_name || '').toLowerCase().includes(searchQuery);
      const phoneMatch = String(extractPhoneFromOrder(o) || '').toLowerCase().includes(searchQuery);
      const riderMatch = String(o.assignedRiderName || '').toLowerCase().includes(searchQuery);
      const addrMatch = String(cleanDeliveryAddress(o.deliveryAddress || o.delivery_address || '')).toLowerCase().includes(searchQuery);

      if (!idMatch && !custMatch && !phoneMatch && !riderMatch && !addrMatch) {
        return false;
      }
    }

    return true;
  });

  // Sort descending by timestamp (newest first)
  displayedOrders.sort((a, b) => {
    const tA = a.createdAt ? new Date(a.createdAt).getTime() : 0;
    const tB = b.createdAt ? new Date(b.createdAt).getTime() : 0;
    return tB - tA;
  });

  const totalOrders = displayedOrders.length;
  const totalPages = Math.ceil(totalOrders / OWNER_ORDERS_PER_PAGE) || 1;
  if (ownerOrdersPage > totalPages) ownerOrdersPage = totalPages;
  if (ownerOrdersPage < 1) ownerOrdersPage = 1;
  const startIndex = (ownerOrdersPage - 1) * OWNER_ORDERS_PER_PAGE;
  const endIndex = Math.min(startIndex + OWNER_ORDERS_PER_PAGE, totalOrders);
  const pageOrders = displayedOrders.slice(startIndex, endIndex);

  if (totalOrders === 0) {
    tbody.innerHTML = `
      <tr>
        <td colspan="9" style="text-align: center; padding: 36px 16px; color: var(--owner-text-muted);">
          <i class="fa-solid fa-inbox" style="font-size: 1.8rem; margin-bottom: 8px; display: block; color: var(--owner-text-dim);"></i>
          No orders match your filter criteria in this period.
        </td>
      </tr>
    `;
    const oldPagination = document.getElementById('owner-orders-pagination');
    if (oldPagination) oldPagination.style.display = 'none';
    const ordersCardsContainer = document.getElementById('orders-cards-container');
    if (ordersCardsContainer) {
      ordersCardsContainer.innerHTML = `
        <div class="owner-empty-card">
          <i class="fa-solid fa-inbox"></i>
          <p>No orders match your filter criteria in this period.</p>
        </div>
      `;
    }
    return;
  }

  tbody.innerHTML = pageOrders.map(o => {
    const rawId = String(o.id || '');
    const cleanId = formatDisplayOrderId(o.id, o.pickupCode);
    const dateStr = o.createdAt ? new Date(o.createdAt).toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit', hour12: true }) : '--';

    const custName = o.customerName || o.customer_name || 'Customer';
    const phone = extractPhoneFromOrder(o);
    const address = cleanDeliveryAddress(o.deliveryAddress || o.delivery_address || '');
    const distKm = Number(o.addressDetails?.distanceKm || o.distance_km || o.distanceKm || 0);

    const items = Array.isArray(o.items) ? o.items : [];
    const itemsFormatted = items.length > 0
      ? items.map(it => `<span class="order-item-chip"><strong class="item-qty">${it.quantity || 1}×</strong> ${escapeHtml(it.name || '')}</span>`).join(' ')
      : '<span style="color:#94a3b8;">Food items</span>';

    const rawTotal = Number(String(o.total || '0').replace(/[^0-9.]/g, '')) || 0;
    const isOnline = isOnlineOrderPayment(o);

    const riderName = o.assignedRiderName
      ? `<span class="rider-assigned-name"><i class="fa-solid fa-motorcycle"></i> ${escapeHtml(o.assignedRiderName)}</span>`
      : '<span style="color:#94a3b8; font-style: italic;">Unassigned</span>';

    const status = String(o.status || 'pending').toLowerCase();
    const safeStatus = escapeHtml(status);
    const safeStatusLabel = escapeHtml(status.replace(/_/g, ' '));
    let statusBadge = status === 'undelivered'
      ? `<span class="status-badge undelivered"><i class="fa-solid fa-triangle-exclamation"></i> Undelivered</span>`
      : `<span class="status-badge ${safeStatus}">${safeStatusLabel}</span>`;

    let payBadge = isOnline
      ? `<span class="pay-badge online"><i class="fa-solid fa-bolt"></i> Online</span>`
      : `<span class="pay-badge cash"><i class="fa-solid fa-money-bill-wave"></i> Cash</span>`;

    const codTarget = resolveOwnerCodBlockTarget(o, phone);
    const codBadgeHtml = codTarget.existingBlock
      ? `<span class="owner-cod-badge" title="COD Blocked: ${escapeHtml(codTarget.existingBlock.reason || 'Blocked')}"><i class="fa-solid fa-ban"></i> COD Blocked</span>`
      : '';
    const codBtnHtml = renderOwnerCodBlockBtnHtml(codTarget, rawId);
    const returnKitchenBtnHtml = status === 'on_the_way'
      ? `<button type="button" class="btn-owner-return-kitchen" data-order-id="${escapeHtml(rawId)}" title="Rider called back? Return dispatched order to kitchen"><i class="fa-solid fa-rotate-left"></i> Return</button>`
      : '';

    return `
      <tr class="order-table-row" data-order-id="${escapeHtml(rawId)}" title="Click to view full invoice receipt">
        <td>
          <div class="order-id-cell">
            <span class="order-id-badge">${escapeHtml(cleanId)}</span>
            <span class="order-time-sub"><i class="fa-regular fa-clock"></i> ${dateStr}</span>
          </div>
        </td>
        <td>
          <div class="order-cust-name">${escapeHtml(custName)} ${codBadgeHtml}</div>
          ${phone ? `<a href="tel:${sanitizePhone(phone)}" class="order-phone-link" onclick="event.stopPropagation()"><i class="fa-solid fa-phone"></i> ${escapeHtml(phone)}</a>` : ''}
        </td>
        <td class="order-location-cell">
          <div class="order-address-text" title="${escapeHtml(address)}">${escapeHtml(address)}</div>
          ${distKm > 0 ? `<span class="order-dist-tag"><i class="fa-solid fa-route"></i> ${distKm.toFixed(1)} km</span>` : ''}
        </td>
        <td class="order-items-cell">
          <div class="order-items-wrap">${itemsFormatted}</div>
        </td>
        <td>
          ${payBadge}
        </td>
        <td>
          ${riderName}
        </td>
        <td class="text-right">
          <span class="order-total-amount">₹${rawTotal.toLocaleString('en-IN')}</span>
        </td>
        <td class="text-center">
          ${statusBadge}
        </td>
        <td class="text-center sticky-action">
          <div style="display:flex;align-items:center;justify-content:center;gap:6px;flex-wrap:wrap;">
            ${returnKitchenBtnHtml}
            ${codBtnHtml}
            <button type="button" class="btn-view-receipt" data-order-id="${escapeHtml(rawId)}" title="View invoice receipt">
              <i class="fa-regular fa-file-lines"></i> Receipt
            </button>
          </div>
        </td>
      </tr>
    `;
  }).join('');

  // Attach row click to open receipt modal
  tbody.querySelectorAll('.order-table-row').forEach(row => {
    row.addEventListener('click', (e) => {
      if (e.target.closest('a') || e.target.closest('button')) return;
      const orderId = row.getAttribute('data-order-id');
      const order = orders.find(o => String(o.id) === String(orderId));
      if (order) openInvoiceModal(order);
    });
  });

  // Attach receipt modal click handlers
  tbody.querySelectorAll('.btn-view-receipt').forEach(btn => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      const orderId = btn.getAttribute('data-order-id');
      const order = orders.find(o => String(o.id) === String(orderId));
      if (order) {
        openInvoiceModal(order);
      }
    });
  });

  // Attach COD Block / Unblock and Return to Kitchen handlers in Table
  tbody.querySelectorAll('.btn-owner-cod-block').forEach(btn => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      handleOwnerCodBlockToggleButton(btn);
    });
  });
  tbody.querySelectorAll('.btn-owner-return-kitchen').forEach(btn => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      const orderId = btn.getAttribute('data-order-id');
      if (orderId) openOwnerReturnKitchenModal(orderId);
    });
  });

  // Render Mobile Orders Cards
  const ordersCardsContainer = document.getElementById('orders-cards-container');
  if (ordersCardsContainer) {
    if (displayedOrders.length === 0) {
      ordersCardsContainer.innerHTML = `
        <div class="owner-empty-card">
          <i class="fa-solid fa-inbox"></i>
          <p>No orders match your filter criteria in this period.</p>
        </div>
      `;
    } else {
      ordersCardsContainer.innerHTML = pageOrders.map(o => {
        const rawId = String(o.id || '');
        const cleanId = formatDisplayOrderId(o.id, o.pickupCode);
        const dateStr = o.createdAt ? new Date(o.createdAt).toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit', hour12: true }) : '--';
        const custName = o.customerName || o.customer_name || 'Customer';
        const phone = extractPhoneFromOrder(o);
        const address = cleanDeliveryAddress(o.deliveryAddress || o.delivery_address || '');
        const distKm = Number(o.addressDetails?.distanceKm || o.distance_km || o.distanceKm || 0);
        const items = Array.isArray(o.items) ? o.items : [];
        const itemsFormatted = items.length > 0
          ? items.map(it => `<span class="order-item-chip"><strong class="item-qty">${it.quantity || 1}×</strong> ${escapeHtml(it.name || '')}</span>`).join(' ')
          : '<span style="color:#94a3b8;">Food items</span>';
        const rawTotal = Number(String(o.total || '0').replace(/[^0-9.]/g, '')) || 0;
        const isOnline = isOnlineOrderPayment(o);
        const riderName = o.assignedRiderName 
          ? `<span class="rider-assigned-name"><i class="fa-solid fa-motorcycle"></i> ${escapeHtml(o.assignedRiderName)}</span>`
          : '<span style="color:#94a3b8; font-style: italic;">Unassigned</span>';
        const status = String(o.status || 'pending').toLowerCase();
        const safeStatus = escapeHtml(status);
        const safeStatusLabel = escapeHtml(status.replace(/_/g, ' '));
        const codTarget = resolveOwnerCodBlockTarget(o, phone);
        const codBadgeHtml = codTarget.existingBlock
          ? `<span class="owner-cod-badge" title="COD Blocked: ${escapeHtml(codTarget.existingBlock.reason || 'Blocked')}"><i class="fa-solid fa-ban"></i> COD Blocked</span>`
          : '';
        const codBtnHtml = renderOwnerCodBlockBtnHtml(codTarget, rawId);
        const returnKitchenBtnHtml = status === 'on_the_way'
          ? `<button type="button" class="btn-owner-return-kitchen" data-order-id="${escapeHtml(rawId)}" title="Rider called back? Return dispatched order to kitchen"><i class="fa-solid fa-rotate-left"></i> Return to Kitchen</button>`
          : '';

        return `
          <div class="order-card-mobile" data-order-id="${escapeHtml(rawId)}">
            <div class="oc-top">
              <div class="oc-top-left">
                <span class="order-id-badge">${escapeHtml(cleanId)}</span>
                <span class="status-badge ${safeStatus}">${safeStatusLabel}</span>
                ${codBadgeHtml}
              </div>
              <span class="oc-time"><i class="fa-regular fa-clock"></i> ${dateStr}</span>
            </div>

            <div class="oc-customer">
              <div class="oc-cust-title">
                <strong>${escapeHtml(custName)}</strong>
                ${phone ? `<a href="tel:${sanitizePhone(phone)}" class="oc-phone-link"><i class="fa-solid fa-phone"></i> ${escapeHtml(phone)}</a>` : ''}
              </div>
              <div class="oc-address">
                <span>${escapeHtml(address)}</span>
                ${distKm > 0 ? `<span class="oc-dist-chip"><i class="fa-solid fa-route"></i> ${distKm.toFixed(1)} km</span>` : ''}
              </div>
            </div>

            <div class="oc-items">
              ${itemsFormatted}
            </div>

            <div class="oc-footer" style="flex-wrap: wrap; gap: 8px;">
              <div class="oc-footer-left">
                <span class="oc-rider-tag">${riderName}</span>
                <span class="pay-badge ${isOnline ? 'online' : 'cash'}">${isOnline ? 'Online' : 'Cash (COD)'}</span>
              </div>
              <div class="oc-footer-right" style="flex-wrap: wrap; gap: 6px;">
                <span class="oc-total">₹${rawTotal.toLocaleString('en-IN')}</span>
                ${returnKitchenBtnHtml}
                ${codBtnHtml}
                <button type="button" class="btn-view-receipt btn-receipt-mobile" data-order-id="${escapeHtml(rawId)}">
                  <i class="fa-regular fa-file-lines"></i> Receipt
                </button>
              </div>
            </div>
          </div>
        `;
      }).join('');

      // Attach click handlers to mobile card receipt, COD block & Return to Kitchen buttons
      ordersCardsContainer.querySelectorAll('.btn-view-receipt').forEach(btn => {
        btn.addEventListener('click', () => {
          const orderId = btn.getAttribute('data-order-id');
          const order = orders.find(o => String(o.id) === String(orderId));
          if (order) {
            openInvoiceModal(order);
          }
        });
      });
      ordersCardsContainer.querySelectorAll('.btn-owner-cod-block').forEach(btn => {
        btn.addEventListener('click', (e) => {
          e.stopPropagation();
          handleOwnerCodBlockToggleButton(btn);
        });
      });
      ordersCardsContainer.querySelectorAll('.btn-owner-return-kitchen').forEach(btn => {
        btn.addEventListener('click', (e) => {
          e.stopPropagation();
          const orderId = btn.getAttribute('data-order-id');
          if (orderId) openOwnerReturnKitchenModal(orderId);
        });
      });
    }
  }

  // Render pagination navigation
  renderOwnerPagination(totalOrders, totalPages, ownerOrdersPage, startIndex, endIndex);
}

function renderOwnerPagination(totalOrders, totalPages, currentPage, startIndex, endIndex) {
  let paginationEl = document.getElementById('owner-orders-pagination');
  if (!paginationEl) {
    const tableWrapper = document.getElementById('orders-table-wrapper');
    if (!tableWrapper || !tableWrapper.parentNode) return;
    paginationEl = document.createElement('div');
    paginationEl.id = 'owner-orders-pagination';
    tableWrapper.parentNode.insertBefore(paginationEl, tableWrapper.nextSibling);
  }

  if (totalPages <= 1) {
    paginationEl.innerHTML = `
      <div style="display:flex; align-items:center; justify-content:space-between; margin-top:16px; padding:10px 16px; background:#F8FAFC; border:1px solid var(--owner-border); border-radius:10px; font-size:0.82rem; color:var(--owner-text-muted);">
        <span>Showing all <strong>${totalOrders}</strong> order${totalOrders === 1 ? '' : 's'}</span>
      </div>
    `;
    paginationEl.style.display = 'block';
    return;
  }

  paginationEl.style.display = 'block';
  paginationEl.innerHTML = `
    <div style="display:flex; align-items:center; justify-content:space-between; flex-wrap:wrap; gap:12px; margin-top:16px; padding:12px 18px; background:#F8FAFC; border:1px solid var(--owner-border); border-radius:12px; font-size:0.85rem; color:var(--owner-text-muted);">
      <div>
        Showing <strong>${startIndex + 1}–${endIndex}</strong> of <strong>${totalOrders}</strong> orders
      </div>
      <div style="display:flex; align-items:center; gap:8px;">
        <button type="button" id="btn-owner-prev-page" class="btn-owner-pagination" ${currentPage <= 1 ? 'disabled style="opacity:0.4; cursor:not-allowed;"' : 'style="cursor:pointer;"'}>
          <i class="fa-solid fa-chevron-left"></i> Prev
        </button>
        <span style="font-weight:600; color:var(--owner-text); padding:0 6px;">Page ${currentPage} of ${totalPages}</span>
        <button type="button" id="btn-owner-next-page" class="btn-owner-pagination" ${currentPage >= totalPages ? 'disabled style="opacity:0.4; cursor:not-allowed;"' : 'style="cursor:pointer;"'}>
          Next <i class="fa-solid fa-chevron-right"></i>
        </button>
      </div>
    </div>
  `;

  const scrollToOrdersTop = () => {
    const target = document.getElementById('section-orders') || document.getElementById('orders-table-wrapper') || document.getElementById('orders-cards-container');
    if (target) target.scrollIntoView({ behavior: 'smooth', block: 'start' });
  };

  const btnPrev = document.getElementById('btn-owner-prev-page');
  const btnNext = document.getElementById('btn-owner-next-page');
  if (btnPrev && currentPage > 1) {
    btnPrev.addEventListener('click', () => {
      ownerOrdersPage--;
      renderOrdersTable(getFilteredOrders());
      scrollToOrdersTop();
    });
  }
  if (btnNext && currentPage < totalPages) {
    btnNext.addEventListener('click', () => {
      ownerOrdersPage++;
      renderOrdersTable(getFilteredOrders());
      scrollToOrdersTop();
    });
  }
}

// ==============================================================
// 10. READ-ONLY ORDER INVOICE MODAL
// ==============================================================
// activeModalOrder is initialized in top-level state above so sync init never hits TDZ

function openInvoiceModal(order, options = {}) {
  activeModalOrder = order;
  const modal = document.getElementById('owner-invoice-modal');
  const modalId = document.getElementById('modal-invoice-id');
  const modalTime = document.getElementById('modal-invoice-time');
  const modalBody = document.getElementById('modal-invoice-body');
  if (!modal || !modalBody) return;

  const cleanId = formatDisplayOrderId(order.id, order.pickupCode);
  const dateStr = order.createdAt ? new Date(order.createdAt).toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' }) : 'Live Order';

  if (modalId) modalId.textContent = cleanId;
  if (modalTime) modalTime.textContent = `Placed on ${dateStr}`;

  const custName = order.customerName || order.customer_name || 'Customer';
  const phone = extractPhoneFromOrder(order);
  const address = cleanDeliveryAddress(order.deliveryAddress || order.delivery_address || '');
  const distKm = Number(order.addressDetails?.distanceKm || order.distance_km || order.distanceKm || 0);

  const items = Array.isArray(order.items) ? order.items : [];
  const rawTotal = Number(String(order.total || '0').replace(/[^0-9.]/g, '')) || 0;
  const subtotal = Number(order.subtotal || order.subTotal || 0) || items.reduce((s, it) => s + (Number(it.price || 0) * (it.quantity || 1)), 0);
  const delFee = Number(order.deliveryFee || order.delivery_fee || 0);
  const disc = Number(order.discount || order.discountAmount || 0);
  const isOnline = isOnlineOrderPayment(order);
  const codTarget = resolveOwnerCodBlockTarget(order, phone);
  const codBadgeHtml = codTarget.existingBlock
    ? `<span class="owner-cod-badge" style="margin-left:6px;"><i class="fa-solid fa-ban"></i> COD Blocked</span>`
    : '';

  modalBody.innerHTML = `
    <div style="background: #F8FAFC; padding: 14px; border-radius: 10px; border: 1px solid var(--owner-border);">
      <div style="display: flex; justify-content: space-between; margin-bottom: 6px; align-items: center; gap: 8px;">
        <span style="color: var(--owner-text-muted);">Customer:</span>
        <strong style="color: var(--owner-text);">${escapeHtml(custName)} ${codBadgeHtml}</strong>
      </div>
      ${phone ? `
      <div style="display: flex; justify-content: space-between; margin-bottom: 6px;">
        <span style="color: var(--owner-text-muted);">Contact:</span>
        <a href="tel:${sanitizePhone(phone)}" style="color: #D97706; text-decoration: none; font-weight: 600;"><i class="fa-solid fa-phone"></i> ${escapeHtml(phone)}</a>
      </div>` : ''}
      <div style="display: flex; justify-content: space-between; margin-bottom: 6px;">
        <span style="color: var(--owner-text-muted);">Address:</span>
        <span style="color: var(--owner-text); text-align: right; max-width: 60%;">${escapeHtml(address)}</span>
      </div>
      ${distKm > 0 ? `
      <div style="display: flex; justify-content: space-between;">
        <span style="color: var(--owner-text-muted);">Road Distance:</span>
        <span style="color: var(--owner-purple); font-weight: 700;">${distKm.toFixed(1)} km</span>
      </div>` : ''}
    </div>

    <div style="background: #F8FAFC; padding: 14px; border-radius: 10px; border: 1px solid var(--owner-border);">
      <h4 style="margin: 0 0 10px 0; color: var(--owner-text); font-size: 0.88rem;"><i class="fa-solid fa-utensils"></i> Items Ordered</h4>
      <div style="display: flex; flex-direction: column; gap: 8px;">
        ${items.map(it => {
          const snapCombo = normalizeComboItems(it.comboItems ?? it.combo_items);
          const catDish = snapCombo.length === 0 && it.id && typeof dataService.getDishById === 'function' ? dataService.getDishById(it.id) : null;
          const comboParts = snapCombo.length > 0 ? snapCombo : normalizeComboItems(catDish?.comboItems ?? catDish?.combo_items);
          return `
            <div style="display: flex; flex-direction: column; gap: 4px;">
              <div style="display: flex; justify-content: space-between; font-size: 0.84rem;">
                <span><strong style="color: #D97706;">${it.quantity || 1}x</strong> ${escapeHtml((() => { const pl = String(it.portionLabel || it.portion_label || '').trim(); const bn = it.name || 'Item'; return pl && !bn.toLowerCase().includes('(' + pl.toLowerCase() + ')') ? bn + ' (' + pl + ')' : bn; })())}</span>
                <span style="font-weight: 600; color: var(--owner-text);">₹${Number(it.price || 0) * (it.quantity || 1)}</span>
              </div>
              ${comboParts.length > 0 ? `<div style="font-size: 0.75rem; color: #9A3412; background: #FFF7ED; border: 1px solid #FED7AA; border-radius: 6px; padding: 4px 8px;">🍱 ${comboParts.map(p => escapeHtml(p)).join(' · ')}</div>` : ''}
            </div>
          `;
        }).join('')}
      </div>
    </div>

    <div style="background: #FEF3C7; padding: 14px; border-radius: 10px; border: 1px solid #FDE68A;">
      ${subtotal > 0 && (delFee > 0 || disc > 0) ? `
      <div style="display: flex; justify-content: space-between; font-size: 0.84rem; color: #78350F; margin-bottom: 4px;">
        <span>Food Subtotal:</span>
        <span style="font-weight: 600;">₹${subtotal.toLocaleString('en-IN')}</span>
      </div>
      ${delFee > 0 ? `
      <div style="display: flex; justify-content: space-between; font-size: 0.84rem; color: #78350F; margin-bottom: 4px;">
        <span>Delivery Fee:</span>
        <span style="font-weight: 600;">+₹${delFee.toLocaleString('en-IN')}</span>
      </div>` : ''}
      ${disc > 0 ? `
      <div style="display: flex; justify-content: space-between; font-size: 0.84rem; color: #047857; margin-bottom: 6px;">
        <span>Discount Savings:</span>
        <span style="font-weight: 600;">−₹${disc.toLocaleString('en-IN')}</span>
      </div>` : ''}
      <div style="border-top: 1px dashed #FCD34D; margin: 6px 0;"></div>
      ` : ''}
      <div style="display: flex; justify-content: space-between; font-size: 1.05rem; font-weight: 800; color: var(--owner-text);">
        <span>Total Bill Amount:</span>
        <span style="color: #B45309;">₹${rawTotal.toLocaleString('en-IN')}</span>
      </div>
      <div style="display: flex; justify-content: space-between; margin-top: 8px; font-size: 0.82rem;">
        <span style="color: #78350F;">Payment Mode:</span>
        <span>${isOnline ? '<strong style="color:#0F766E;">Online Prepaid (Bank/UPI)</strong>' : '<strong style="color:#B45309;">Cash on Delivery (COD)</strong>'}</span>
      </div>
      <div style="display: flex; justify-content: space-between; margin-top: 4px; font-size: 0.82rem;">
        <span style="color: #78350F;">Assigned Delivery Boy:</span>
        <strong style="color: var(--owner-text);">${order.assignedRiderName ? escapeHtml(order.assignedRiderName) : 'Unassigned'}</strong>
      </div>
      <div style="display: flex; justify-content: space-between; margin-top: 4px; font-size: 0.82rem;">
        <span style="color: #78350F;">Order Status:</span>
        <strong style="text-transform: capitalize; color: #047857;">${escapeHtml(String(order.status || 'delivered').replace(/_/g, ' '))}</strong>
      </div>
    </div>
  `;

  updateOwnerInvoiceActionButtons(order, phone);
  if (options?.readOnly) {
    const btnCod = document.getElementById('btn-owner-modal-cod-block');
    const btnRet = document.getElementById('btn-owner-modal-return-kitchen');
    if (btnCod) btnCod.style.display = 'none';
    if (btnRet) btnRet.style.display = 'none';
  }
  modal.style.display = 'flex';
  ownerBackNav.pushStep('owner-modal-invoice', () => closeInvoiceModal());
}

function openChannelAuditBillModal(auditRow) {
  if (!auditRow) return;
  if (auditRow.channel === 'delivery' && auditRow.rawRecord) {
    openInvoiceModal(auditRow.rawRecord, { readOnly: true });
    return;
  }

  activeModalOrder = { id: auditRow.id, _readOnlyChannelAudit: true };
  const modal = document.getElementById('owner-invoice-modal');
  const modalId = document.getElementById('modal-invoice-id');
  const modalTime = document.getElementById('modal-invoice-time');
  const modalBody = document.getElementById('modal-invoice-body');
  if (!modal || !modalBody) return;

  const isDineIn = auditRow.channel === 'dine_in';
  const dateStr = auditRow.timestampMs
    ? new Date(auditRow.timestampMs).toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' })
    : 'Settled Record';

  if (modalId) modalId.textContent = `${auditRow.displayId || auditRow.id}`;
  if (modalTime) modalTime.textContent = `${isDineIn ? 'Dine-In' : 'Walk-In Parcel'} • Settled on ${dateStr}`;

  const items = Array.isArray(auditRow.items) ? auditRow.items : [];
  const split = auditRow.paymentSplit || { mode: auditRow.paymentMode || 'cash', cash: 0, upi: 0, card: 0 };
  const payLabel = split.mode === 'split'
    ? `Split (Cash ₹${formatInr(split.cash)} + Digital ₹${formatInr((split.upi || 0) + (split.card || 0))})`
    : split.mode === 'upi'
      ? 'UPI QR / App'
      : split.mode === 'card'
        ? 'Card Machine'
        : 'Counter Cash';

  modalBody.innerHTML = `
    <div style="background: #F8FAFC; padding: 14px; border-radius: 10px; border: 1px solid var(--owner-border);">
      <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:6px; gap:8px;">
        <span style="color: var(--owner-text-muted);">Channel:</span>
        <span class="rep-ch-badge ${isDineIn ? 'ch-dine-in' : 'ch-parcel'}">
          <i class="fa-solid ${isDineIn ? 'fa-utensils' : 'fa-bag-shopping'}"></i>
          ${isDineIn ? 'Dine-In Table Bill' : 'Walk-In Parcel Counter'}
        </span>
      </div>
      <div style="display:flex; justify-content:space-between; margin-bottom:6px;">
        <span style="color: var(--owner-text-muted);">${isDineIn ? 'Table / Hall:' : 'Customer / Token:'}</span>
        <strong style="color: var(--owner-text);">${escapeHtml(auditRow.customerOrTable || '--')}</strong>
      </div>
      ${auditRow.secondaryMeta ? `
      <div style="display:flex; justify-content:space-between;">
        <span style="color: var(--owner-text-muted);">${isDineIn ? 'Served By:' : 'Order Code / Phone:'}</span>
        <span style="color: var(--owner-text); font-weight: 600;">${escapeHtml(auditRow.secondaryMeta)}</span>
      </div>` : ''}
    </div>

    <div style="background: #F8FAFC; padding: 14px; border-radius: 10px; border: 1px solid var(--owner-border);">
      <h4 style="margin: 0 0 10px 0; color: var(--owner-text); font-size: 0.88rem;"><i class="fa-solid fa-utensils"></i> Billed Items</h4>
      <div style="display:flex; flex-direction:column; gap:8px;">
        ${items.length > 0 ? items.map(it => `
          <div style="display:flex; justify-content:space-between; font-size:0.84rem; gap:8px;">
            <span><strong style="color:#D97706;">${Number(it.quantity || 1)}x</strong> ${escapeHtml(it.name || 'Dish')}</span>
            <span style="font-weight:600; color: var(--owner-text);">₹${formatInr(Math.round((Number(it.price || 0) * Number(it.quantity || 1)) * 100) / 100)}</span>
          </div>
        `).join('') : '<div style="font-size:0.82rem; color:#94A3B8;">Itemized details not available</div>'}
      </div>
    </div>

    <div style="background: #FEF3C7; padding: 14px; border-radius: 10px; border: 1px solid #FDE68A;">
      <div style="display:flex; justify-content:space-between; font-size:0.84rem; color:#78350F; margin-bottom:4px;">
        <span>Item Subtotal:</span>
        <span style="font-weight:600;">₹${formatInr(auditRow.subtotal || 0)}</span>
      </div>
      ${(auditRow.cgst || 0) > 0 || (auditRow.sgst || 0) > 0 ? `
      <div style="display:flex; justify-content:space-between; font-size:0.84rem; color:#78350F; margin-bottom:4px;">
        <span>GST (CGST ₹${formatInr(auditRow.cgst || 0)} + SGST ₹${formatInr(auditRow.sgst || 0)}):</span>
        <span style="font-weight:600;">+₹${formatInr((auditRow.cgst || 0) + (auditRow.sgst || 0))}</span>
      </div>` : ''}
      ${(auditRow.serviceCharge || 0) > 0 ? `
      <div style="display:flex; justify-content:space-between; font-size:0.84rem; color:#78350F; margin-bottom:4px;">
        <span>Service Charge:</span>
        <span style="font-weight:600;">+₹${formatInr(auditRow.serviceCharge)}</span>
      </div>` : ''}
      ${(auditRow.parcelFee || 0) > 0 ? `
      <div style="display:flex; justify-content:space-between; font-size:0.84rem; color:#78350F; margin-bottom:4px;">
        <span>Parcel Packaging Fee:</span>
        <span style="font-weight:600;">+₹${formatInr(auditRow.parcelFee)}</span>
      </div>` : ''}
      ${(auditRow.extraCharges || 0) > 0 ? `
      <div style="display:flex; justify-content:space-between; font-size:0.84rem; color:#78350F; margin-bottom:4px;">
        <span>Extra Charges:</span>
        <span style="font-weight:600;">+₹${formatInr(auditRow.extraCharges)}</span>
      </div>` : ''}
      ${(auditRow.discount || 0) > 0 ? `
      <div style="display:flex; justify-content:space-between; font-size:0.84rem; color:#047857; margin-bottom:4px;">
        <span>Bill Discount:</span>
        <span style="font-weight:600;">−₹${formatInr(auditRow.discount)}</span>
      </div>` : ''}
      ${(auditRow.roundOff || 0) !== 0 ? `
      <div style="display:flex; justify-content:space-between; font-size:0.82rem; color:#78350F; margin-bottom:4px;">
        <span>Round-off:</span>
        <span style="font-weight:600;">${auditRow.roundOff > 0 ? '+' : ''}₹${auditRow.roundOff}</span>
      </div>` : ''}
      <div style="border-top: 1px dashed #FCD34D; margin: 6px 0;"></div>
      <div style="display:flex; justify-content:space-between; font-size:1.05rem; font-weight:800; color:var(--owner-text);">
        <span>Grand Total Settled:</span>
        <span style="color:#B45309;">₹${formatInr(auditRow.amount || 0)}</span>
      </div>
      <div style="display:flex; justify-content:space-between; margin-top:8px; font-size:0.82rem;">
        <span style="color:#78350F;">Payment Settlement:</span>
        <strong style="color:#0F766E;">${escapeHtml(payLabel)}</strong>
      </div>
      <div style="display:flex; justify-content:space-between; margin-top:4px; font-size:0.82rem;">
        <span style="color:#78350F;">Record Mode:</span>
        <strong style="color:#1E40AF;">🔒 100% Read-Only Verified Bill</strong>
      </div>
    </div>
  `;

  const btnCod = document.getElementById('btn-owner-modal-cod-block');
  const btnRet = document.getElementById('btn-owner-modal-return-kitchen');
  if (btnCod) btnCod.style.display = 'none';
  if (btnRet) btnRet.style.display = 'none';

  modal.style.display = 'flex';
  ownerBackNav.pushStep('owner-modal-invoice', () => closeInvoiceModal());
}

function closeInvoiceModal() {
  const modal = document.getElementById('owner-invoice-modal');
  if (modal) modal.style.display = 'none';
  activeModalOrder = null;
  ownerBackNav.removeStep('owner-modal-invoice');
}

// ==============================================================
// COD BLOCKING & RETURN TO KITCHEN CONTROLLERS (OWNER PORTAL)
// ==============================================================
// (State variables hoisted to top-level STATE MANAGEMENT block to prevent TDZ ReferenceError)

function resolveOwnerCodBlockTarget(order, preExtractedPhone = '') {
  const rawPhone = preExtractedPhone || extractPhoneFromOrder(order) || order?.customerPhone || order?.phone || '';
  const phone = (typeof dataService._normalizeCodPhone === 'function')
    ? dataService._normalizeCodPhone(rawPhone)
    : String(rawPhone || '').replace(/\D/g, '').slice(-10);
  const userId = String(order?.userId || order?.user_id || order?.addressDetails?.userId || '').trim();
  const customerName = String(order?.customerName || order?.customer_name || 'Customer').trim() || 'Customer';
  const existingBlock = (typeof dataService.isCustomerCodBlocked === 'function' && (phone || userId))
    ? dataService.isCustomerCodBlocked({ phone, userId })
    : null;
  return {
    orderId: order?.id || '',
    phone,
    userId,
    customerName,
    canBlock: Boolean(phone || userId),
    existingBlock
  };
}

function renderOwnerCodBlockBtnHtml(target, rawId) {
  if (!target || !target.canBlock) return '';
  if (target.existingBlock) {
    return `
      <button type="button" class="btn-owner-cod-block is-blocked"
        data-action="unblock"
        data-order-id="${escapeHtml(rawId)}"
        data-phone="${escapeHtml(target.phone)}"
        data-user-id="${escapeHtml(target.userId)}"
        data-customer-name="${escapeHtml(target.customerName)}"
        data-block-key="${escapeHtml(target.existingBlock.blockKey || '')}"
        title="Unblock Cash on Delivery for this customer">
        <i class="fa-solid fa-unlock"></i> Unblock COD
      </button>
    `;
  }
  return `
    <button type="button" class="btn-owner-cod-block"
      data-action="block"
      data-order-id="${escapeHtml(rawId)}"
      data-phone="${escapeHtml(target.phone)}"
      data-user-id="${escapeHtml(target.userId)}"
      data-customer-name="${escapeHtml(target.customerName)}"
      title="Block Cash on Delivery for this customer (Online UPI stays enabled)">
      <i class="fa-solid fa-ban"></i> Block COD
    </button>
  `;
}

function renderOwnerCodBlockedPanel(activeBlocks = []) {
  const panel = document.getElementById('owner-cod-blocked-panel');
  const listEl = document.getElementById('owner-cod-blocked-list');
  if (!panel || !listEl) return;

  if (orderStatusFilter !== 'cod_blocked') {
    panel.style.display = 'none';
    return;
  }

  panel.style.display = 'block';
  if (!Array.isArray(activeBlocks) || activeBlocks.length === 0) {
    listEl.innerHTML = `<div style="color:#991B1B;font-size:0.84rem;padding:8px 2px;">No customers currently blocked from Cash on Delivery.</div>`;
    return;
  }

  listEl.innerHTML = activeBlocks.map(b => {
    const phoneLabel = b.phone ? `+91 ${escapeHtml(b.phone)}` : 'Guest ID';
    const nameLabel = escapeHtml(b.customerName || 'Customer');
    const reasonLabel = escapeHtml(b.reason || 'COD Blocked');
    const metaParts = [];
    if (b.sourceOrderId) metaParts.push(`Order ${escapeHtml(b.sourceOrderId)}`);
    if (b.blockedByRole) metaParts.push(`by ${escapeHtml(b.blockedByRole)}`);
    return `
      <div class="owner-cod-blocked-item">
        <div style="min-width:0;">
          <div style="font-weight:700;color:#7F1D1D;font-size:0.88rem;">${nameLabel} • ${phoneLabel}</div>
          <div style="font-size:0.78rem;color:#B91C1C;margin-top:2px;">${reasonLabel}</div>
          ${metaParts.length > 0 ? `<div style="font-size:0.72rem;color:#991B1B;opacity:0.8;margin-top:2px;">${metaParts.join(' • ')}</div>` : ''}
        </div>
        <button type="button" class="btn-owner-cod-block is-blocked btn-owner-panel-unblock"
          data-action="unblock"
          data-phone="${escapeHtml(b.phone || '')}"
          data-user-id="${escapeHtml(b.userId || '')}"
          data-customer-name="${nameLabel}"
          data-block-key="${escapeHtml(b.blockKey || '')}">
          <i class="fa-solid fa-unlock"></i> Unblock
        </button>
      </div>
    `;
  }).join('');

  listEl.querySelectorAll('.btn-owner-panel-unblock').forEach(btn => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      handleOwnerCodBlockToggleButton(btn);
    });
  });
}

function updateOwnerInvoiceActionButtons(order, prePhone = '') {
  const btnModalCodBlock = document.getElementById('btn-owner-modal-cod-block');
  const btnModalReturn = document.getElementById('btn-owner-modal-return-kitchen');
  const status = String(order?.status || '').toLowerCase();

  if (btnModalReturn) {
    btnModalReturn.style.display = status === 'on_the_way' ? 'inline-flex' : 'none';
    btnModalReturn.setAttribute('data-order-id', order?.id || '');
  }

  if (btnModalCodBlock) {
    const target = resolveOwnerCodBlockTarget(order, prePhone);
    if (!target.canBlock) {
      btnModalCodBlock.style.display = 'none';
      return;
    }
    btnModalCodBlock.style.display = 'inline-flex';
    btnModalCodBlock.setAttribute('data-order-id', target.orderId);
    btnModalCodBlock.setAttribute('data-phone', target.phone);
    btnModalCodBlock.setAttribute('data-user-id', target.userId);
    btnModalCodBlock.setAttribute('data-customer-name', target.customerName);
    if (target.existingBlock) {
      btnModalCodBlock.setAttribute('data-action', 'unblock');
      btnModalCodBlock.setAttribute('data-block-key', target.existingBlock.blockKey || '');
      btnModalCodBlock.classList.add('is-blocked');
      btnModalCodBlock.innerHTML = '<i class="fa-solid fa-unlock"></i> Unblock COD';
    } else {
      btnModalCodBlock.setAttribute('data-action', 'block');
      btnModalCodBlock.removeAttribute('data-block-key');
      btnModalCodBlock.classList.remove('is-blocked');
      btnModalCodBlock.innerHTML = '<i class="fa-solid fa-ban"></i> Block COD';
    }
  }
}

async function handleOwnerCodBlockToggleButton(btn) {
  if (!btn) return;
  const action = btn.getAttribute('data-action') || 'block';
  const orderId = btn.getAttribute('data-order-id') || '';
  const phone = btn.getAttribute('data-phone') || '';
  const userId = btn.getAttribute('data-user-id') || '';
  const customerName = btn.getAttribute('data-customer-name') || 'Customer';
  const blockKey = btn.getAttribute('data-block-key') || '';

  if (action === 'unblock') {
    const displayTarget = phone ? `+91 ${phone}` : customerName;
    if (!confirm(`Unblock Cash on Delivery (COD) for ${displayTarget}?`)) return;
    const prevHtml = btn.innerHTML;
    btn.disabled = true;
    btn.innerHTML = '<i class="fa-solid fa-spinner fa-spin"></i> Unblocking...';
    try {
      await dataService.unblockCustomerCod({ blockKey, phone, userId });
      showToast(`✅ COD unblocked for ${displayTarget}.`, 'success');
      if (activeModalOrder) updateOwnerInvoiceActionButtons(activeModalOrder);
      renderDashboard();
    } catch (err) {
      showToast(`⚠️ Failed to unblock COD: ${err?.message || 'Error'}`, 'error');
      btn.innerHTML = prevHtml;
    } finally {
      btn.disabled = false;
    }
    return;
  }

  openOwnerCodBlockModal({ orderId, phone, userId, customerName });
}

function openOwnerReturnKitchenModal(orderId) {
  const modal = document.getElementById('owner-return-kitchen-modal');
  if (!modal) return;
  const norm = (v) => String(v || '').trim().replace(/^#/, '');
  const orders = typeof dataService.getOrders === 'function' ? dataService.getOrders() : [];
  const order = orders.find(o => o && norm(o.id) === norm(orderId));
  if (!order || String(order.status || '').toLowerCase() !== 'on_the_way') {
    showToast('Only orders currently Out for Delivery can be returned to kitchen.', 'warning');
    return;
  }

  activeOwnerReturnOrderId = order.id;
  const idLabel = document.getElementById('owner-return-order-id');
  const subEl = document.getElementById('owner-return-customer-sub');
  const noteEl = document.getElementById('owner-return-kitchen-note');
  const blockCheckbox = document.getElementById('owner-return-kitchen-block-cod');
  const blockWrap = document.getElementById('owner-return-kitchen-block-cod-wrap');
  const target = resolveOwnerCodBlockTarget(order);

  if (idLabel) idLabel.textContent = formatDisplayOrderId(order.id, order.pickupCode);
  if (subEl) {
    const phoneStr = target.phone ? ` (+91 ${target.phone})` : '';
    const riderStr = order.assignedRiderName ? ` • Rider: ${order.assignedRiderName}` : '';
    subEl.textContent = `${target.customerName}${phoneStr}${riderStr}`;
  }
  if (noteEl) noteEl.value = '';
  if (blockCheckbox) blockCheckbox.checked = false;
  if (blockWrap) blockWrap.style.display = (target.canBlock && !target.existingBlock) ? 'flex' : 'none';

  document.querySelectorAll('.owner-return-reason-pill').forEach((p, idx) => {
    if (idx === 0) {
      p.classList.add('active');
      selectedOwnerReturnReason = p.getAttribute('data-reason') || 'Rider called: Customer did not answer calls';
    } else {
      p.classList.remove('active');
    }
  });

  modal.style.display = 'flex';
  ownerBackNav.pushStep('owner-modal-return-kitchen', () => closeOwnerReturnKitchenModal());
}

function closeOwnerReturnKitchenModal() {
  const modal = document.getElementById('owner-return-kitchen-modal');
  if (modal) modal.style.display = 'none';
  activeOwnerReturnOrderId = null;
  ownerBackNav.removeStep('owner-modal-return-kitchen');
}

function openOwnerCodBlockModal(target = {}) {
  const modal = document.getElementById('owner-cod-block-modal');
  if (!modal) return;
  if (!target.phone && !target.userId) {
    showToast('No customer phone or account ID found on this order.', 'warning');
    return;
  }
  activeOwnerCodBlockTarget = target;
  const summaryEl = document.getElementById('owner-cod-block-summary');
  const noteEl = document.getElementById('owner-cod-block-note');
  if (summaryEl) {
    const phoneStr = target.phone ? `+91 ${target.phone}` : 'Guest Account';
    const orderStr = target.orderId ? ` • Order ${target.orderId}` : '';
    summaryEl.textContent = `${target.customerName || 'Customer'} (${phoneStr})${orderStr}`;
  }
  if (noteEl) noteEl.value = '';

  document.querySelectorAll('.owner-cod-block-reason-pill').forEach((p, idx) => {
    if (idx === 0) {
      p.classList.add('active');
      selectedOwnerCodBlockReason = p.getAttribute('data-reason') || 'Customer refused COD order at doorstep';
    } else {
      p.classList.remove('active');
    }
  });

  modal.style.display = 'flex';
  ownerBackNav.pushStep('owner-modal-cod-block', () => closeOwnerCodBlockModal());
}

function closeOwnerCodBlockModal() {
  const modal = document.getElementById('owner-cod-block-modal');
  if (modal) modal.style.display = 'none';
  activeOwnerCodBlockTarget = null;
  ownerBackNav.removeStep('owner-modal-cod-block');
}

function initOwnerCodAndReturnControls() {
  if (isOwnerCodControlsWired) return;
  isOwnerCodControlsWired = true;

  document.querySelectorAll('.owner-return-reason-pill').forEach(pill => {
    pill.addEventListener('click', () => {
      document.querySelectorAll('.owner-return-reason-pill').forEach(p => p.classList.remove('active'));
      pill.classList.add('active');
      selectedOwnerReturnReason = pill.getAttribute('data-reason') || 'Rider called: Customer did not answer calls';
    });
  });

  document.querySelectorAll('.owner-cod-block-reason-pill').forEach(pill => {
    pill.addEventListener('click', () => {
      document.querySelectorAll('.owner-cod-block-reason-pill').forEach(p => p.classList.remove('active'));
      pill.classList.add('active');
      selectedOwnerCodBlockReason = pill.getAttribute('data-reason') || 'Customer refused COD order at doorstep';
    });
  });

  const btnModalCodBlock = document.getElementById('btn-owner-modal-cod-block');
  if (btnModalCodBlock) {
    btnModalCodBlock.addEventListener('click', () => handleOwnerCodBlockToggleButton(btnModalCodBlock));
  }

  const btnModalReturn = document.getElementById('btn-owner-modal-return-kitchen');
  if (btnModalReturn) {
    btnModalReturn.addEventListener('click', () => {
      const orderId = btnModalReturn.getAttribute('data-order-id') || activeModalOrder?.id;
      if (orderId) openOwnerReturnKitchenModal(orderId);
    });
  }

  const returnModal = document.getElementById('owner-return-kitchen-modal');
  const btnCloseReturn = document.getElementById('btn-close-owner-return-modal');
  const btnCancelReturn = document.getElementById('btn-cancel-owner-return');
  if (btnCloseReturn) btnCloseReturn.addEventListener('click', closeOwnerReturnKitchenModal);
  if (btnCancelReturn) btnCancelReturn.addEventListener('click', closeOwnerReturnKitchenModal);
  if (returnModal) {
    returnModal.addEventListener('click', (e) => {
      if (e.target === returnModal) closeOwnerReturnKitchenModal();
    });
  }

  const codModal = document.getElementById('owner-cod-block-modal');
  const btnCloseCod = document.getElementById('btn-close-owner-cod-block-modal');
  const btnCancelCod = document.getElementById('btn-cancel-owner-cod-block');
  if (btnCloseCod) btnCloseCod.addEventListener('click', closeOwnerCodBlockModal);
  if (btnCancelCod) btnCancelCod.addEventListener('click', closeOwnerCodBlockModal);
  if (codModal) {
    codModal.addEventListener('click', (e) => {
      if (e.target === codModal) closeOwnerCodBlockModal();
    });
  }

  const btnConfirmReturn = document.getElementById('btn-confirm-owner-return-kitchen');
  if (btnConfirmReturn) {
    btnConfirmReturn.addEventListener('click', async () => {
      if (isSubmittingOwnerReturn || !activeOwnerReturnOrderId) return;
      const norm = (v) => String(v || '').trim().replace(/^#/, '');
      const orders = typeof dataService.getOrders === 'function' ? dataService.getOrders() : [];
      const order = orders.find(o => o && norm(o.id) === norm(activeOwnerReturnOrderId));
      const target = resolveOwnerCodBlockTarget(order);
      const note = (document.getElementById('owner-return-kitchen-note')?.value || '').trim();
      const fullReason = note ? `${selectedOwnerReturnReason}: ${note}` : selectedOwnerReturnReason;
      const shouldBlockCod = Boolean(document.getElementById('owner-return-kitchen-block-cod')?.checked && target.canBlock);

      isSubmittingOwnerReturn = true;
      const origHtml = btnConfirmReturn.innerHTML;
      btnConfirmReturn.disabled = true;
      btnConfirmReturn.innerHTML = '<i class="fa-solid fa-spinner fa-spin"></i> Returning...';

      try {
        const res = await dataService.staffReturnOrderToKitchen(activeOwnerReturnOrderId, {
          reason: fullReason,
          blockCod: shouldBlockCod,
          blockCodReason: fullReason,
          customerPhone: target.phone,
          userId: target.userId,
          customerName: target.customerName
        });
        const closedId = activeOwnerReturnOrderId;
        closeOwnerReturnKitchenModal();
        closeInvoiceModal();
        renderDashboard();
        if (res.codBlocked) {
          showToast(`↩️ Order ${closedId} returned to kitchen (₹0 cash) & COD blocked.`, 'success');
        } else if (res.codBlockError) {
          showToast(`↩️ Order ${closedId} returned to kitchen, but COD block failed: ${res.codBlockError}`, 'warning');
        } else {
          showToast(`↩️ Order ${closedId} returned to kitchen & marked Undelivered.`, 'info');
        }
      } catch (err) {
        showToast(`⚠️ Failed to return order to kitchen: ${err?.message || 'Error'}`, 'error');
      } finally {
        isSubmittingOwnerReturn = false;
        btnConfirmReturn.disabled = false;
        btnConfirmReturn.innerHTML = origHtml;
      }
    });
  }

  const btnConfirmCod = document.getElementById('btn-confirm-owner-cod-block');
  if (btnConfirmCod) {
    btnConfirmCod.addEventListener('click', async () => {
      if (isSubmittingOwnerCodBlock || !activeOwnerCodBlockTarget) return;
      const note = (document.getElementById('owner-cod-block-note')?.value || '').trim();
      const fullReason = note ? `${selectedOwnerCodBlockReason}: ${note}` : selectedOwnerCodBlockReason;

      isSubmittingOwnerCodBlock = true;
      const origHtml = btnConfirmCod.innerHTML;
      btnConfirmCod.disabled = true;
      btnConfirmCod.innerHTML = '<i class="fa-solid fa-spinner fa-spin"></i> Blocking...';

      try {
        await dataService.blockCustomerCod({
          phone: activeOwnerCodBlockTarget.phone,
          userId: activeOwnerCodBlockTarget.userId,
          customerName: activeOwnerCodBlockTarget.customerName,
          orderId: activeOwnerCodBlockTarget.orderId,
          reason: fullReason
        });
        const label = activeOwnerCodBlockTarget.phone ? `+91 ${activeOwnerCodBlockTarget.phone}` : activeOwnerCodBlockTarget.customerName;
        closeOwnerCodBlockModal();
        if (activeModalOrder) updateOwnerInvoiceActionButtons(activeModalOrder);
        renderDashboard();
        showToast(`🚫 Cash on Delivery blocked for ${label}.`, 'success');
      } catch (err) {
        showToast(`⚠️ Could not block COD: ${err?.message || 'Error'}`, 'error');
      } finally {
        isSubmittingOwnerCodBlock = false;
        btnConfirmCod.disabled = false;
        btnConfirmCod.innerHTML = origHtml;
      }
    });
  }

  const manualForm = document.getElementById('owner-manual-cod-block-form');
  if (manualForm) {
    manualForm.addEventListener('submit', async (e) => {
      e.preventDefault();
      const phoneInput = document.getElementById('owner-manual-cod-phone');
      const nameInput = document.getElementById('owner-manual-cod-name');
      const digits = (typeof dataService._normalizeCodPhone === 'function')
        ? dataService._normalizeCodPhone(phoneInput?.value || '')
        : String(phoneInput?.value || '').replace(/\D/g, '').slice(-10);
      if (digits.length !== 10) {
        showToast('Enter a valid 10-digit customer mobile number.', 'warning');
        return;
      }
      const custName = String(nameInput?.value || '').trim() || 'Customer';
      openOwnerCodBlockModal({
        orderId: '',
        phone: digits,
        userId: '',
        customerName: custName
      });
      if (phoneInput) phoneInput.value = '';
      if (nameInput) nameInput.value = '';
    });
  }
}

// ==============================================================
// 11. PRINTING & REPORT EXPORT
// ==============================================================
function initActions() {
  // Owner Header Actions Dropdown Menu (3-Bars / 3-Dots Menu)
  const btnMenuToggle = document.getElementById('btn-owner-menu-toggle');
  const menuDropdown = document.getElementById('owner-menu-dropdown');
  const menuBackdrop = document.getElementById('owner-menu-backdrop');
  const menuIcon = document.getElementById('owner-menu-icon');

  function openOwnerMenuDropdown() {
    if (!menuDropdown || !btnMenuToggle) return;
    menuDropdown.style.display = 'block';
    if (menuBackdrop) menuBackdrop.style.display = 'block';
    btnMenuToggle.classList.add('active');
    btnMenuToggle.setAttribute('aria-expanded', 'true');
    if (menuIcon) {
      menuIcon.classList.remove('fa-bars');
      menuIcon.classList.add('fa-xmark');
    }
    ownerBackNav.pushStep('owner-dropdown-menu', () => closeOwnerMenuDropdown());
  }

  function closeOwnerMenuDropdown() {
    if (!menuDropdown || !btnMenuToggle) return;
    menuDropdown.style.display = 'none';
    if (menuBackdrop) menuBackdrop.style.display = 'none';
    btnMenuToggle.classList.remove('active');
    btnMenuToggle.setAttribute('aria-expanded', 'false');
    if (menuIcon) {
      menuIcon.classList.remove('fa-xmark');
      menuIcon.classList.add('fa-bars');
    }
    ownerBackNav.removeStep('owner-dropdown-menu');
  }

  function toggleOwnerMenuDropdown(e) {
    if (e) {
      e.preventDefault();
      e.stopPropagation();
    }
    const isOpen = menuDropdown && menuDropdown.style.display !== 'none';
    if (isOpen) closeOwnerMenuDropdown();
    else openOwnerMenuDropdown();
  }

  if (btnMenuToggle && menuDropdown) {
    btnMenuToggle.addEventListener('click', toggleOwnerMenuDropdown);

    if (menuBackdrop) {
      menuBackdrop.addEventListener('click', (e) => {
        e.stopPropagation();
        closeOwnerMenuDropdown();
      });
      menuBackdrop.addEventListener('touchstart', (e) => {
        e.stopPropagation();
        closeOwnerMenuDropdown();
      }, { passive: true });
    }

    menuDropdown.querySelectorAll('.owner-dropdown-item').forEach(item => {
      item.addEventListener('click', () => {
        closeOwnerMenuDropdown();
      });
    });

    document.addEventListener('click', (e) => {
      if (menuDropdown.style.display === 'none') return;
      if (btnMenuToggle.contains(e.target) || e.target.closest('#btn-owner-menu-toggle')) return;
      if (menuDropdown.contains(e.target) || e.target.closest('#owner-menu-dropdown')) return;
      closeOwnerMenuDropdown();
    });

    document.addEventListener('keydown', (e) => {
      if (e.key !== 'Escape') return;
      if (menuDropdown.style.display !== 'none') {
        closeOwnerMenuDropdown();
        return;
      }
      const openInvModal = document.getElementById('owner-invoice-modal');
      if (openInvModal && openInvModal.style.display === 'flex') {
        closeInvoiceModal();
        return;
      }
      const openRiderMod = document.getElementById('owner-rider-modal');
      if (openRiderMod && openRiderMod.style.display === 'flex') {
        document.getElementById('btn-close-rider-modal')?.click();
        return;
      }
      const openUpiModal = document.getElementById('owner-direct-upi-modal');
      if (openUpiModal && openUpiModal.style.display === 'flex') {
        closeDirectUpiPayoutModal();
      }
    });
  }

  // Refresh Button
  const btnRefresh = document.getElementById('btn-owner-refresh');
  if (btnRefresh) {
    btnRefresh.addEventListener('click', async () => {
      const rotateIcon = btnRefresh.querySelector('.fa-rotate');
      if (rotateIcon) rotateIcon.classList.add('fa-spin');
      else btnRefresh.innerHTML = '<i class="fa-solid fa-spinner fa-spin"></i> Refreshing...';

      const shouldSyncHistory = Boolean(
        ownerHistoryLoaded ||
        activeView === 'view-reports' ||
        activeView === 'view-fleet' ||
        activeView === 'view-cash' ||
        activeView === 'view-payouts' ||
        OWNER_HISTORICAL_PERIODS.has(currentPeriod)
      );
      await Promise.allSettled([
        (shouldSyncHistory && typeof dataService.loadOrderHistory === 'function')
          ? dataService.loadOrderHistory(true)
          : dataService.syncOrdersFromSupabase(true),
        dataService.syncRidersFromSupabase(true),
        typeof dataService.syncCodBlocksFromSupabase === 'function' ? dataService.syncCodBlocksFromSupabase(true) : Promise.resolve([]),
        activeView === 'view-reports' ? ensureReportChannelAuditsLoaded(null, true) : Promise.resolve(false)
      ]);
      renderDashboard();

      setTimeout(() => {
        if (rotateIcon) {
          rotateIcon.classList.remove('fa-spin');
        } else {
          btnRefresh.innerHTML = '<i class="fa-solid fa-rotate"></i> <span class="hide-mobile">Refresh</span>';
        }
        showToast('✓ Live data refreshed', 'success');
      }, 400);
    });
  }

  // Print Executive Statement
  const btnPrint = document.getElementById('btn-owner-print');
  if (btnPrint) {
    btnPrint.addEventListener('click', () => printExecutiveReport());
  }

  // Export CSV
  const btnExport = document.getElementById('btn-owner-export-csv');
  if (btnExport) {
    btnExport.addEventListener('click', () => exportOrdersToCSV());
  }

  // Lock Dashboard
  const btnLock = document.getElementById('btn-owner-lock');
  if (btnLock) {
    btnLock.addEventListener('click', () => showPasscodeLock());
  }

  // Close Invoice Modal
  const btnCloseModal = document.getElementById('btn-close-invoice');
  const btnCloseModalTrigger = document.getElementById('btn-modal-close-trigger');
  const invoiceModal = document.getElementById('owner-invoice-modal');

  if (btnCloseModal) btnCloseModal.addEventListener('click', closeInvoiceModal);
  if (btnCloseModalTrigger) btnCloseModalTrigger.addEventListener('click', closeInvoiceModal);
  if (invoiceModal) {
    invoiceModal.addEventListener('click', (e) => {
      if (e.target === invoiceModal) closeInvoiceModal();
    });
  }

  // Print Single Invoice
  const btnPrintSingle = document.getElementById('btn-print-single-invoice');
  if (btnPrintSingle) {
    btnPrintSingle.addEventListener('click', () => {
      window.print();
    });
  }

  // Mobile Fast-Jump Navigation Tabs
  const mobileTabs = document.getElementById('owner-mobile-tabs');
  if (mobileTabs) {
    mobileTabs.addEventListener('click', (e) => {
      const tabBtn = e.target.closest('.owner-tab-btn');
      if (!tabBtn) return;
      const targetId = tabBtn.getAttribute('data-target');
      const targetEl = document.getElementById(targetId);

      mobileTabs.querySelectorAll('.owner-tab-btn').forEach(b => b.classList.remove('active'));
      tabBtn.classList.add('active');

      if (targetEl) {
        targetEl.scrollIntoView({ behavior: 'smooth', block: 'start' });
      }
    });
  }

  // Delivery Boys View Toggle (Cards vs Table)
  wireResponsiveViewToggle(document.getElementById('rider-view-toggle'), 'rider-cards-container', 'rider-table-wrapper');

  // Delivery Fleet Onboarding & PIN Modal Controls
  const btnAddRider = document.getElementById('btn-owner-add-rider');
  const btnCloseRider = document.getElementById('btn-close-rider-modal');
  const btnCancelRider = document.getElementById('btn-cancel-rider-modal');
  const riderModal = document.getElementById('owner-rider-modal');
  const btnRegenPin = document.getElementById('btn-owner-regen-pin');
  const riderForm = document.getElementById('owner-rider-form');

  if (btnAddRider) {
    btnAddRider.addEventListener('click', () => openOwnerRiderModal());
  }
  if (btnCloseRider) {
    btnCloseRider.addEventListener('click', closeOwnerRiderModal);
  }
  if (btnCancelRider) {
    btnCancelRider.addEventListener('click', closeOwnerRiderModal);
  }
  if (riderModal) {
    riderModal.addEventListener('click', (e) => {
      if (e.target === riderModal) closeOwnerRiderModal();
    });
  }
  if (btnRegenPin) {
    btnRegenPin.addEventListener('click', () => {
      const pinInput = document.getElementById('owner-rider-pin');
      if (pinInput) {
        pinInput.value = dataService.generateUniqueRiderPin();
      }
    });
  }
  if (riderForm) {
    riderForm.addEventListener('submit', handleOwnerRiderSubmit);
  }

  // Direct Owner UPI QR / App Payout Modal Controls
  const directUpiModal = document.getElementById('owner-direct-upi-modal');
  const btnCloseUpiModal = document.getElementById('btn-close-upi-payout-modal');
  const btnCancelUpiModal = document.getElementById('btn-cancel-upi-payout');
  const btnCopyUpiVpa = document.getElementById('btn-copy-upi-vpa');
  const btnCopyUpiAmount = document.getElementById('btn-copy-upi-amount');
  const btnOpenUpiApp = document.getElementById('btn-open-upi-app');
  const btnConfirmUpiPayout = document.getElementById('btn-confirm-upi-payout');

  if (btnCloseUpiModal) btnCloseUpiModal.addEventListener('click', closeDirectUpiPayoutModal);
  if (btnCancelUpiModal) btnCancelUpiModal.addEventListener('click', closeDirectUpiPayoutModal);
  if (directUpiModal) {
    directUpiModal.addEventListener('click', (e) => {
      if (e.target === directUpiModal) closeDirectUpiPayoutModal();
    });
  }
  if (btnCopyUpiVpa) {
    btnCopyUpiVpa.addEventListener('click', () => {
      if (!activeDirectUpiPayout?.upiVpa) return;
      copyTextWithFeedback(btnCopyUpiVpa, activeDirectUpiPayout.upiVpa, 'UPI ID copied');
    });
  }
  if (btnCopyUpiAmount) {
    btnCopyUpiAmount.addEventListener('click', () => {
      if (!activeDirectUpiPayout) return;
      const amtClean = String(Math.round(Number(activeDirectUpiPayout.amount || 0) * 100) / 100);
      copyTextWithFeedback(btnCopyUpiAmount, amtClean, 'Amount copied');
    });
  }
  if (btnOpenUpiApp) {
    btnOpenUpiApp.addEventListener('click', (e) => {
      const href = btnOpenUpiApp.getAttribute('href') || '';
      if (!href.startsWith('upi://pay?')) {
        e.preventDefault();
        return;
      }
      const ua = typeof navigator !== 'undefined' ? String(navigator.userAgent || '') : '';
      const isMobileUa = /Android|iPhone|iPad|iPod|Mobile/i.test(ua);
      if (!isMobileUa) {
        e.preventDefault();
        showToast('📱 Scan the QR with PhonePe/GPay on your phone, or tap Copy UPI ID & Copy Amount.', 'info');
      }
    });
  }
  if (btnConfirmUpiPayout) {
    btnConfirmUpiPayout.addEventListener('click', handleConfirmDirectUpiPayout);
  }

  // Track known orders on startup so existing orders don't re-trigger alerts
  function isOwnerOrderAlerted(orderId) {
    try {
      const stored = JSON.parse(localStorage.getItem('quickbite_owner_alerted_orders') || '{}');
      return Boolean(stored[orderId]);
    } catch {
      return false;
    }
  }

  function markOwnerOrderAlerted(orderId) {
    try {
      const stored = JSON.parse(localStorage.getItem('quickbite_owner_alerted_orders') || '{}');
      stored[orderId] = Date.now();
      const now = Date.now();
      const pruned = {};
      Object.keys(stored).forEach(k => {
        if (now - stored[k] < 7 * 24 * 60 * 60 * 1000) {
          pruned[k] = stored[k];
        }
      });
      localStorage.setItem('quickbite_owner_alerted_orders', JSON.stringify(pruned));
    } catch {}
  }

  const knownOwnerOrderIds = new Set((dataService.getOrders() || []).map(o => o.id));

  // Executive Notifications & Sound Controls
  const notifBanner = document.getElementById('owner-notif-optin-banner');
  const btnEnableNotifs = document.getElementById('btn-owner-enable-notifs');
  const btnDismissNotifs = document.getElementById('btn-owner-dismiss-notifs');
  const btnSoundTest = document.getElementById('btn-owner-sound-test');

  try {
    if (getSystemNotificationPermission() === 'default' && notifBanner) {
      const dismissed = sessionStorage.getItem('quickbite_owner_notif_dismissed');
      if (!dismissed) notifBanner.style.display = 'block';
    }
  } catch {}

  if (btnEnableNotifs) {
    btnEnableNotifs.addEventListener('click', async () => {
      const res = await requestSystemNotificationPermission();
      if (notifBanner) notifBanner.style.display = 'none';
      if (res === 'granted') {
        showToast('🔔 Executive alerts activated successfully!', 'success');
        playNotificationSound('payout_received');
        sendSystemNotification({
          title: '🔔 Executive Alerts Active',
          body: 'You will receive real-time chimes for cash handovers, payouts, and orders.',
          tag: 'owner-welcome'
        });
      } else {
        showToast('⚠️ Notifications not granted. Sound chimes will still play.', 'warning');
      }
    });
  }

  if (btnDismissNotifs) {
    btnDismissNotifs.addEventListener('click', () => {
      if (notifBanner) notifBanner.style.display = 'none';
      try { sessionStorage.setItem('quickbite_owner_notif_dismissed', 'true'); } catch {}
    });
  }

  const updateSoundUI = () => {
    const soundTextEl = document.getElementById('owner-sound-text');
    const soundIconEl = document.getElementById('owner-sound-icon');
    const enabled = isSoundEnabled();
    if (soundTextEl) soundTextEl.textContent = enabled ? 'Alerts: Active' : 'Alerts: Muted';
    if (soundIconEl) soundIconEl.className = enabled ? 'fa-solid fa-bell' : 'fa-solid fa-bell-slash';
  };
  updateSoundUI();

  if (btnSoundTest) {
    btnSoundTest.addEventListener('click', () => {
      setSoundEnabled(true);
      updateSoundUI();
      playNotificationSound('payout_received');
      triggerDeviceVibration([80, 40, 80]);
      showToast('🔔 Alerts active: Playing Executive alert sound test...', 'info');
      if (getSystemNotificationPermission() === 'default') {
        requestSystemNotificationPermission().catch(() => {});
      }
    });
  }

  // Cross-tab and Realtime synchronization for riders, orders, cash handovers & payouts
  dataService.subscribeToChanges('riders', () => renderDashboard());
  dataService.subscribeToChanges('rider_duty_updated', () => renderDashboard());
  dataService.subscribeToChanges('orders', () => {
    const orders = dataService.getOrders();
    let hasNewOrder = false;
    let latestNewOrder = null;
    const now = Date.now();
    orders.forEach(o => {
      if (o && o.id && !knownOwnerOrderIds.has(o.id)) {
        knownOwnerOrderIds.add(o.id);
        const createdMs = parseOrderTimestampMs(o.createdAt || o.created_at);
        const orderAge = createdMs ? (now - createdMs) : 0;
        // Suppress alarms for stale/historical orders (>15 mins old) or already alerted orders
        if ((o.status === 'accepted' || o.status === 'pending') && orderAge < 15 * 60 * 1000 && !isOwnerOrderAlerted(o.id)) {
          hasNewOrder = true;
          latestNewOrder = o;
        }
      }
    });

    if (hasNewOrder && latestNewOrder) {
      markOwnerOrderAlerted(latestNewOrder.id);
      playNotificationSound('order_placed');
      const displayId = (typeof formatDisplayOrderId === 'function')
        ? formatDisplayOrderId(latestNewOrder.id, latestNewOrder.pickupCode)
        : latestNewOrder.id;
      flashTabTitle(`🔔 NEW ORDER: ${displayId}`);
      showToast(`🔔 New order received: ${displayId} (${latestNewOrder.total || '₹0'})`, 'info');
      sendSystemNotification({
        title: `🔔 New Order: ${displayId}`,
        body: `Customer ${latestNewOrder.customerName || 'Guest'} placed an order for ${latestNewOrder.total || '₹0'}`,
        tag: `owner-new-${latestNewOrder.id}`,
        data: { url: '/owner.html' }
      });
    }

    renderDashboard();
  });

  dataService.subscribeToChanges('cash_handover_requested', (data) => {
    const amt = Number(data?.amount || 0).toLocaleString('en-IN');
    playNotificationSound('rider_new_task');
    triggerDeviceVibration([200, 100, 200]);
    flashTabTitle('💵 CASH HANDOVER!');
    showToast(`🔔 Cash Handover: Rider submitted ₹${amt}!`, 'warning');
    sendSystemNotification({
      title: '💵 Cash Handover Pending',
      body: `Rider ${data?.riderName || ''} submitted ₹${amt}. Verify and confirm in drawer.`,
      tag: 'owner-cash-handover',
      data: { url: '/owner.html' }
    });
    renderDashboard();
  });

  dataService.subscribeToChanges('cash_settled', () => {
    playNotificationSound('accepted');
    renderDashboard();
  });

  dataService.subscribeToChanges('payout_paid', () => {
    playNotificationSound('payout_received');
    renderDashboard();
  });

  dataService.subscribeToChanges('km_rate_updated', () => renderDashboard());
  dataService.subscribeToChanges('payout_config_updated', () => renderDashboard());
  dataService.subscribeToChanges('cod_blocks_updated', () => renderDashboard());
}

// ==============================================================
// 10. OWNER FLEET ONBOARDING & PASSCODE MANAGEMENT
// ==============================================================
export function parseRiderVehicle(rawVehicle) {
  const str = String(rawVehicle || '').trim();
  if (!str) return { type: '🏍️ Bike', name: '' };

  let type = '🏍️ Bike';
  if (str.includes('🛵') || str.toLowerCase().includes('scooter')) {
    type = '🛵 Scooter';
  } else if (str.includes('🚲') || str.toLowerCase().includes('bicycle')) {
    type = '🚲 Bicycle';
  } else if (str.includes('🚗') || str.toLowerCase().includes('car')) {
    type = '🚗 Car';
  } else if (str.includes('⚡') || str.toLowerCase().includes('electric') || str.toLowerCase().includes('ev')) {
    type = '⚡ Electric / EV';
  } else {
    type = '🏍️ Bike';
  }

  let name = str.replace(/^[\p{Extended_Pictographic}\uFE0F\s]+/u, '').trim();
  const cleanCategory = type.replace(/^[\p{Extended_Pictographic}\uFE0F\s]+/u, '').trim().toLowerCase();
  if (name.toLowerCase() === cleanCategory || ['bike', 'scooter', 'bicycle', 'car', 'electric / ev', 'ev'].includes(name.toLowerCase())) {
    name = '';
  }

  return { type, name };
}

function openOwnerRiderModal(pin = null) {
  const modal = document.getElementById('owner-rider-modal');
  if (!modal) return;

  const modalTitle = document.getElementById('owner-rider-modal-title');
  const modalSubtitle = document.getElementById('owner-rider-modal-subtitle');
  const origPinInput = document.getElementById('owner-rider-original-pin');
  const pinInput = document.getElementById('owner-rider-pin');
  const nameInput = document.getElementById('owner-rider-name');
  const phoneInput = document.getElementById('owner-rider-phone');
  const upiInput = document.getElementById('owner-rider-upi');
  const vehicleSelect = document.getElementById('owner-rider-vehicle');
  const vehicleNameInput = document.getElementById('owner-rider-vehicle-name');
  const maxOrdersSelect = document.getElementById('owner-rider-max-orders');

  if (pin) {
    const rider = dataService.getRiderByPin(pin);
    if (!rider) return;
    if (modalTitle) modalTitle.textContent = `Edit Delivery Boy: ${rider.name}`;
    if (modalSubtitle) modalSubtitle.textContent = 'Update profile details or regenerate confidential login PIN';
    if (origPinInput) origPinInput.value = rider.pin;
    if (pinInput) pinInput.value = rider.pin;
    if (nameInput) nameInput.value = rider.name || '';
    if (phoneInput) phoneInput.value = rider.phone || '';
    if (upiInput) upiInput.value = rider.upiVpa || rider.upi_vpa || '';

    const parsed = parseRiderVehicle(rider.vehicle);
    if (vehicleSelect) vehicleSelect.value = rider.vehicleType || parsed.type;
    if (vehicleNameInput) vehicleNameInput.value = rider.vehicleName || parsed.name;
    if (maxOrdersSelect) maxOrdersSelect.value = String(rider.maxActiveOrders || rider.max_active_orders || 1);
  } else {
    const generatedPin = dataService.generateUniqueRiderPin();
    if (modalTitle) modalTitle.textContent = 'Add Delivery Boy';
    if (modalSubtitle) modalSubtitle.textContent = 'Proprietor Fleet Onboarding & Secret Passcode Management';
    if (origPinInput) origPinInput.value = '';
    if (pinInput) pinInput.value = generatedPin;
    if (nameInput) nameInput.value = '';
    if (phoneInput) phoneInput.value = '';
    if (upiInput) upiInput.value = '';
    if (vehicleSelect) vehicleSelect.value = '🏍️ Bike';
    if (vehicleNameInput) vehicleNameInput.value = '';
    if (maxOrdersSelect) maxOrdersSelect.value = '1';
  }

  modal.style.display = 'flex';
  ownerBackNav.pushStep('owner-modal-rider', () => closeOwnerRiderModal());
  if (nameInput) setTimeout(() => nameInput.focus(), 50);
}

function closeOwnerRiderModal() {
  const modal = document.getElementById('owner-rider-modal');
  if (modal) modal.style.display = 'none';
  ownerBackNav.removeStep('owner-modal-rider');
}

async function copyTextWithFeedback(btn, text, toastLabel) {
  const rawText = String(text || '');
  if (!rawText) return;
  let copied = false;
  try {
    if (typeof navigator !== 'undefined' && navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
      await navigator.clipboard.writeText(rawText);
      copied = true;
    }
  } catch {}
  if (!copied && typeof document !== 'undefined') {
    try {
      const ta = document.createElement('textarea');
      ta.value = rawText;
      ta.setAttribute('readonly', '');
      ta.style.position = 'fixed';
      ta.style.top = '-9999px';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      if (typeof ta.focus === 'function') ta.focus({ preventScroll: true });
      ta.select();
      if (typeof ta.setSelectionRange === 'function') ta.setSelectionRange(0, rawText.length);
      copied = document.execCommand('copy');
      document.body.removeChild(ta);
    } catch {}
  }
  if (copied) {
    showToast(`✓ ${toastLabel || 'Copied'}: ${rawText}`, 'success');
    if (btn) {
      if (btn._copyResetTimer) clearTimeout(btn._copyResetTimer);
      const origHtml = btn.getAttribute('data-orig-html') || btn.innerHTML;
      btn.setAttribute('data-orig-html', origHtml);
      btn.innerHTML = '<i class="fa-solid fa-check"></i> Copied!';
      btn._copyResetTimer = setTimeout(() => {
        if (btn && btn.getAttribute('data-orig-html')) {
          btn.innerHTML = btn.getAttribute('data-orig-html');
        }
        btn._copyResetTimer = null;
      }, 1500);
    }
  } else {
    showToast(`Copy manually: ${rawText}`, 'info');
  }
}

function resetCopyButtonLabel(btnId) {
  const btn = typeof document !== 'undefined' ? document.getElementById(btnId) : null;
  if (!btn) return;
  if (btn._copyResetTimer) {
    clearTimeout(btn._copyResetTimer);
    btn._copyResetTimer = null;
  }
  const orig = btn.getAttribute('data-orig-html');
  if (orig) btn.innerHTML = orig;
}

function getRiderMaxCompletedOrderTs(pin) {
  const cleanPin = String(pin || '').trim();
  if (!cleanPin || typeof dataService === 'undefined' || typeof dataService.getOrders !== 'function') return 0;
  return (dataService.getOrders() || []).reduce((maxTs, o) => {
    if (!o) return maxTs;
    const st = String(o.status || '').toLowerCase();
    if (st !== 'delivered' && st !== 'undelivered') return maxTs;
    if (String(o.assignedRiderPin || o.assigned_rider_pin || '').trim() !== cleanPin) return maxTs;
    const ts = parseOrderTimestampMs(
      o.deliveredAt || o.delivered_at || o.undeliveredAt || o.undelivered_at ||
      o.updatedAt || o.updated_at || o.claimedAt || o.claimed_at || o.createdAt || o.created_at
    );
    return ts > maxTs ? ts : maxTs;
  }, 0);
}

async function openDirectUpiPayoutModal({ pin, name, phone, amount, upiVpa, prevPaidAtMs = 0 }) {
  const modal = document.getElementById('owner-direct-upi-modal');
  if (!modal) return;
  const numericAmount = Math.round((Number(amount) || 0) * 100) / 100;
  const cleanVpa = String(upiVpa || '').trim();
  const upiUri = buildDirectUpiPaymentUri({
    upiVpa: cleanVpa,
    riderName: name,
    amount: numericAmount,
    note: `SMM Payout ${name}`
  });
  if (!upiUri) {
    showToast('⚠️ Valid rider UPI ID and positive amount required.', 'warning');
    return;
  }

  let qrDataUrl = '';
  try {
    if (typeof QRCode !== 'undefined' && typeof QRCode.toDataURL === 'function') {
      qrDataUrl = await QRCode.toDataURL(upiUri, { width: 260, margin: 2, errorCorrectionLevel: 'M' });
    }
  } catch (qrErr) {
    console.warn('[OwnerPayout] Local QR generation warning:', qrErr);
  }
  if (!qrDataUrl) {
    showToast('⚠️ Could not generate QR image locally. Use Open UPI App or Copy UPI ID.', 'warning');
  }

  const riderSubEl = document.getElementById('owner-upi-rider-name');
  const amtEl = document.getElementById('owner-upi-amount-display');
  const vpaEl = document.getElementById('owner-upi-vpa-display');
  const qrImg = document.getElementById('owner-upi-qr-img');
  const appLink = document.getElementById('btn-open-upi-app');
  const utrInput = document.getElementById('owner-upi-utr-input');
  const confirmBtn = document.getElementById('btn-confirm-upi-payout');

  if (riderSubEl) riderSubEl.textContent = `${name}${phone ? ` (${phone})` : ''} • Scan or Open UPI App`;
  if (amtEl) amtEl.textContent = `₹${formatInr(numericAmount)}`;
  if (vpaEl) vpaEl.textContent = cleanVpa;
  if (qrImg) {
    qrImg.src = qrDataUrl || '';
    qrImg.style.display = qrDataUrl ? 'block' : 'none';
  }
  if (appLink) appLink.setAttribute('href', upiUri);
  if (utrInput) utrInput.value = '';
  resetCopyButtonLabel('btn-copy-upi-vpa');
  resetCopyButtonLabel('btn-copy-upi-amount');
  if (confirmBtn) {
    confirmBtn.disabled = false;
    confirmBtn.innerHTML = '<i class="fa-solid fa-circle-check"></i> Confirm UPI Paid';
  }

  const snapshotCutoffTs = getRiderMaxCompletedOrderTs(pin);
  activeDirectUpiPayout = {
    pin: String(pin || '').trim(),
    name: String(name || 'Delivery Partner').trim(),
    phone: String(phone || '').trim(),
    amount: numericAmount,
    upiVpa: cleanVpa,
    upiUri,
    prevPaidAtMs: Number(prevPaidAtMs) || 0,
    snapshotCutoffTs
  };

  modal.style.display = 'flex';
  ownerBackNav.pushStep('owner-modal-upi-payout', () => closeDirectUpiPayoutModal());
}

function closeDirectUpiPayoutModal() {
  const modal = document.getElementById('owner-direct-upi-modal');
  if (modal) modal.style.display = 'none';
  const qrImg = document.getElementById('owner-upi-qr-img');
  const appLink = document.getElementById('btn-open-upi-app');
  const utrInput = document.getElementById('owner-upi-utr-input');
  if (qrImg) {
    qrImg.src = '';
    qrImg.style.display = 'none';
  }
  if (appLink) appLink.setAttribute('href', '#');
  if (utrInput) utrInput.value = '';
  resetCopyButtonLabel('btn-copy-upi-vpa');
  resetCopyButtonLabel('btn-copy-upi-amount');
  activeDirectUpiPayout = null;
  ownerBackNav.removeStep('owner-modal-upi-payout');
}

function rollbackLocalRiderPayout(pin, prevSnapshot, failedPaidAt = 0) {
  const cleanPin = String(pin || '').trim();
  if (prevSnapshot && cleanPin) {
    const curRiders = dataService.getRiders() || [];
    const rIdx = curRiders.findIndex(r => String(r?.pin || '').trim() === cleanPin);
    if (rIdx >= 0) {
      Object.assign(curRiders[rIdx], prevSnapshot);
      dataService.saveRiders(curRiders);
    }
    try {
      if (typeof localStorage !== 'undefined') {
        if (prevSnapshot.payoutPaidAt) {
          localStorage.setItem(`quickbite_rider_payout_paid_${cleanPin}`, JSON.stringify({
            paidAt: prevSnapshot.payoutPaidAt,
            amount: prevSnapshot.payoutAmountPaid,
            method: prevSnapshot.lastPayoutMethod,
            utr: prevSnapshot.lastPayoutRef
          }));
        } else {
          localStorage.removeItem(`quickbite_rider_payout_paid_${cleanPin}`);
        }
      }
    } catch {}
  }
  if (failedPaidAt > 0) {
    try {
      if (typeof localStorage !== 'undefined') {
        const rawAudit = localStorage.getItem('quickbite_drawer_audit');
        if (rawAudit) {
          const parsed = JSON.parse(rawAudit);
          if (Array.isArray(parsed)) {
            const filtered = parsed.filter(e => !(e && String(e.riderPin || '').trim() === cleanPin && Number(e.timestamp) === failedPaidAt));
            localStorage.setItem('quickbite_drawer_audit', JSON.stringify(filtered));
          }
        }
      }
    } catch {}
  }
}

async function handleConfirmDirectUpiPayout() {
  const payoutCtx = activeDirectUpiPayout;
  if (!payoutCtx || !payoutCtx.pin) return;
  const { pin, name, amount, upiVpa, prevPaidAtMs, snapshotCutoffTs } = payoutCtx;
  if (activeInFlightPayoutPins && activeInFlightPayoutPins.has(pin)) return;

  const confirmBtn = document.getElementById('btn-confirm-upi-payout');
  const utrInput = document.getElementById('owner-upi-utr-input');
  const utrVal = (utrInput?.value || '').trim();

  const currentRider = (dataService.getRiders() || []).find(r => String(r?.pin || '').trim() === pin);
  const currentPaidMs = Number(currentRider?.payoutPaidAt ?? currentRider?.payout_paid_at ?? 0) || 0;
  if (prevPaidAtMs >= 0 && currentPaidMs > prevPaidAtMs) {
    closeDirectUpiPayoutModal();
    showToast(`ℹ️ ${name} payout was already updated in another session. Refreshing...`, 'info');
    renderDashboard();
    return;
  }

  const prevSnapshot = currentRider ? {
    payoutPaidAt: currentRider.payoutPaidAt ?? null,
    payoutAmountPaid: currentRider.payoutAmountPaid ?? 0,
    payoutMethodPref: currentRider.payoutMethodPref ?? 'cash',
    lastPayoutMethod: currentRider.lastPayoutMethod ?? currentRider.payoutMethodPref ?? 'cash',
    lastPayoutRef: currentRider.lastPayoutRef ?? null
  } : null;

  if (activeInFlightPayoutPins) activeInFlightPayoutPins.add(pin);
  if (confirmBtn) {
    confirmBtn.disabled = true;
    confirmBtn.innerHTML = '<i class="fa-solid fa-spinner fa-spin"></i> Recording UPI...';
  }

  let optimisticPaidAt = 0;
  try {
    const payRes = dataService.markRiderPayoutPaid(pin, amount, {
      method: 'upi_direct',
      utr: utrVal,
      upiVpa,
      settledUntilTs: snapshotCutoffTs,
      expectedLastPaidAt: prevPaidAtMs
    });
    if (!payRes || !payRes.success) {
      throw new Error('Could not locate rider record for settlement.');
    }
    optimisticPaidAt = Number(payRes.paidAt) || 0;
    if (payRes.serverPromise && typeof payRes.serverPromise.then === 'function') {
      await payRes.serverPromise;
    }

    const postBalance = (typeof dataService.getRiderPayoutSummary === 'function')
      ? (Number(dataService.getRiderPayoutSummary(pin)?.payoutBalance) || 0)
      : 0;
    closeDirectUpiPayoutModal();
    const utrNote = payRes.utr ? ` (Ref: ${payRes.utr})` : '';
    playNotificationSound('payout_received');
    triggerDeviceVibration([120, 60, 180]);
    flashTabTitle('⚡ UPI PAYOUT PAID');
    if (postBalance > 0) {
      showToast(
        `✅ Paid ₹${amount.toLocaleString('en-IN')} via UPI${utrNote}. ${name} completed a new delivery while QR was open — ₹${postBalance.toLocaleString('en-IN')} still due.`,
        'info'
      );
    } else {
      showToast(`✅ Paid ₹${amount.toLocaleString('en-IN')} to ${name} via Direct UPI (${upiVpa})${utrNote}!`, 'success');
    }
    sendSystemNotification({
      title: '✅ Direct UPI Payout Recorded',
      body: `₹${amount.toLocaleString('en-IN')} paid to ${name} via UPI (${upiVpa})${utrNote}.`,
      tag: `owner-payout-${pin}`,
      data: { url: '/owner.html' }
    });
    renderDashboard();
  } catch (err) {
    rollbackLocalRiderPayout(pin, prevSnapshot, optimisticPaidAt);
    showToast(`⚠️ Failed to save UPI payout for ${name}: ${err?.message || 'Network error'}`, 'error');
    if (typeof dataService.syncRidersFromSupabase === 'function') {
      await dataService.syncRidersFromSupabase(true).catch(() => {});
    }
    renderDashboard();
  } finally {
    if (activeInFlightPayoutPins) activeInFlightPayoutPins.delete(pin);
    if (confirmBtn) {
      confirmBtn.disabled = false;
      confirmBtn.innerHTML = '<i class="fa-solid fa-circle-check"></i> Confirm UPI Paid';
    }
  }
}

async function deleteOwnerRider(pin) {
  if (!pin) return;
  const rider = dataService.getRiderByPin(pin);
  const riderName = rider ? rider.name : `PIN ${pin}`;
  if (confirm(`Are you sure you want to delete delivery boy "${riderName}" (PIN: ${pin})? This will permanently revoke their access to the Rider Portal.`)) {
    try {
      showToast(`Deleting "${riderName}"...`, 'info');
      await dataService.deleteRiderAsync(pin);
      renderDashboard();
      showToast(`🗑️ Delivery boy "${riderName}" deleted.`, 'info');
    } catch (err) {
      showToast(`❌ Failed to delete rider: ${err.message}`, 'error');
    }
  }
}

async function handleOwnerRiderSubmit(e) {
  if (e) e.preventDefault();
  const origPinInput = document.getElementById('owner-rider-original-pin');
  const pinInput = document.getElementById('owner-rider-pin');
  const nameInput = document.getElementById('owner-rider-name');
  const phoneInput = document.getElementById('owner-rider-phone');
  const upiInput = document.getElementById('owner-rider-upi');
  const vehicleSelect = document.getElementById('owner-rider-vehicle');
  const vehicleNameInput = document.getElementById('owner-rider-vehicle-name');
  const maxOrdersSelect = document.getElementById('owner-rider-max-orders');

  const originalPin = (origPinInput?.value || '').trim();
  let pin = (pinInput?.value || '').trim();
  const name = (nameInput?.value || '').trim();
  const phone = (phoneInput?.value || '').trim();
  const upiVpa = (upiInput?.value || '').trim() || null;
  const vehicleType = (vehicleSelect?.value || '🏍️ Bike').trim();
  const vehicleName = (vehicleNameInput?.value || '').trim();
  const maxActiveOrders = Math.max(1, Math.min(4, parseInt(maxOrdersSelect?.value || '1', 10) || 1));

  // Combine Type emoji and Vehicle Name (e.g., "🏍️ Honda Activa", "🛵 TVS Jupiter", or "🏍️ Bike" if name is blank)
  const emoji = vehicleType.split(' ')[0] || '🏍️';
  const vehicle = vehicleName ? `${emoji} ${vehicleName}` : vehicleType;

  if (!name) {
    showToast('⚠️ Please enter delivery boy full name.', 'warning');
    return;
  }
  const cleanDigits = phone.replace(/\D/g, '');
  if (!phone || cleanDigits.length < 10) {
    showToast('⚠️ Please enter a valid 10-digit mobile phone number.', 'warning');
    return;
  }
  if (!pin || pin.length !== 4 || !/^\d{4}$/.test(pin)) {
    pin = dataService.generateUniqueRiderPin();
  }

  // If changing PIN or adding new, check collision
  if ((!originalPin || originalPin !== pin) && dataService.getRiderByPin(pin)) {
    pin = dataService.generateUniqueRiderPin();
  }

  let saved;
  const formattedPhone = phone.startsWith('+') ? phone : (cleanDigits.length === 10 ? `+91 ${cleanDigits.slice(0, 5)} ${cleanDigits.slice(5)}` : phone);

  try {
    showToast('Saving delivery partner to server...', 'info');
    if (originalPin && originalPin !== pin) {
      const existingRider = dataService.getRiderByPin(originalPin) || {};
      const { status: _preserveServerStatus, ...safeExistingRider } = existingRider;
      const updatedRider = {
        ...safeExistingRider,
        pin,
        name,
        phone: formattedPhone,
        vehicle,
        vehicleType,
        vehicleName,
        maxActiveOrders,
        max_active_orders: maxActiveOrders,
        upiVpa: upiVpa,
        upi_vpa: upiVpa
      };

      saved = await dataService.saveOrUpdateRiderAsync(updatedRider, originalPin);

      const allOrders = dataService.getOrders();
      let ordersChanged = false;
      allOrders.forEach(o => {
        if (o && String(o.assignedRiderPin) === String(originalPin)) {
          o.assignedRiderPin = pin;
          o.assignedRiderName = name;
          ordersChanged = true;
        }
      });
      if (ordersChanged) {
        dataService.saveOrders(allOrders);
      }
    } else {
      const existingRider = dataService.getRiderByPin(pin) || {};
      const { status: _preserveServerStatus, ...safeExistingRider } = existingRider;
      saved = await dataService.saveOrUpdateRiderAsync({
        ...safeExistingRider,
        pin,
        name,
        phone: formattedPhone,
        vehicle,
        vehicleType,
        vehicleName,
        maxActiveOrders,
        max_active_orders: maxActiveOrders,
        upiVpa: upiVpa,
        upi_vpa: upiVpa
      });

      const allOrders = dataService.getOrders();
      let ordersChanged = false;
      allOrders.forEach(o => {
        if (o && String(o.assignedRiderPin) === String(pin)) {
          o.assignedRiderName = name;
          ordersChanged = true;
        }
      });
      if (ordersChanged) {
        dataService.saveOrders(allOrders);
      }
    }

    closeOwnerRiderModal();
    renderDashboard();
    showToast(`✅ Delivery boy "${saved.name}" saved! Secret Login PIN: ${saved.pin}`, 'success');
  } catch (err) {
    showToast(`❌ Failed to save delivery partner: ${err.message}`, 'error');
  }
}

// ==============================================================
// 11. NAVIGATION BAR & VIEW SWITCHING CONTROLLER
// ==============================================================
function initNavigation() {
  const navBtns = document.querySelectorAll('.owner-nav-btn');
  navBtns.forEach(btn => {
    btn.addEventListener('click', () => {
      const target = btn.getAttribute('data-target');
      if (target) switchOwnerView(target);
    });
  });

  // Toggles for Cash View
  wireResponsiveViewToggle(document.getElementById('cash-view-toggle'), 'cash-cards-container', 'cash-table-wrapper');

  // Toggles for Payout View
  wireResponsiveViewToggle(document.getElementById('payout-view-toggle'), 'payout-cards-container', 'payout-table-wrapper');

  // Collapsible Payout Compensation Settings Accordion Toggle
  const btnTogglePayoutAccordion = document.getElementById('btn-toggle-payout-settings-accordion');
  if (btnTogglePayoutAccordion) {
    btnTogglePayoutAccordion.addEventListener('click', () => {
      togglePayoutSettingsCollapsible();
    });
  }

  // Jump to Payout Settings from Header Pill Button
  const btnJumpPayoutConfig = document.getElementById('btn-jump-payout-config');
  if (btnJumpPayoutConfig) {
    btnJumpPayoutConfig.addEventListener('click', () => {
      togglePayoutSettingsCollapsible(true);
      const accordion = document.getElementById('payout-config-collapsible');
      if (accordion) {
        accordion.scrollIntoView({ behavior: 'smooth', block: 'start' });
      }
    });
  }

  // 3 Payout Compensation Method Buttons Selection (Opens Settings Directly or Toggles)
  document.querySelectorAll('.payout-method-card').forEach(card => {
    card.addEventListener('click', async () => {
      const method = card.getAttribute('data-method');
      if (!method) return;
      if (!(await ensureLiveSettingsSyncedForSave())) return;
      const cfg = dataService.getPayoutConfig();
      const prevMethod = cfg.activeMethod;
      const methodNames = {
        'tiered_standard': 'Tiered Standard Base Pay',
        'tiered_milestone': 'Tiered + Milestone Volume Incentive',
        'flat_linear': 'Flat Linear Rate'
      };

      if (prevMethod !== method) {
        try {
          const res = await dataService.patchSettings({ payoutConfig: { activeMethod: method } });
          assertOwnerCloudSettingsSynced(res);
          const nextCfg = { ...cfg, activeMethod: method };
          dataService._cachedLivePayoutConfig = nextCfg;
          try { localStorage.setItem('quickbite_payout_config', JSON.stringify(nextCfg)); } catch {}
        } catch (err) {
          showToast(`⚠️ Could not update payout model: ${err?.message || 'Check connection'}`, 'error');
          return;
        }
      }
      syncPayoutConfigUI(true);
      renderDashboard();

      if (prevMethod === method && isPayoutSettingsOpen) {
        closePayoutSettingsPanel();
        showToast(`Settings closed for ${methodNames[method] || method}`, 'info');
      } else {
        openPayoutSettingsPanel(true);
        showToast(`⚙️ Settings Opened: ${methodNames[method] || method}`, 'success');
      }
    });
  });

  // Old handler placeholder removed

  // Parameter Adjustment Steppers [ - ] and [ + ]
  document.querySelectorAll('.btn-step').forEach(btn => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      const action = btn.getAttribute('data-action');
      const targetId = btn.getAttribute('data-target');
      const step = parseFloat(btn.getAttribute('data-step')) || 1;
      const input = document.getElementById(targetId);
      if (!input) return;

      const current = parseFloat(input.value) || 0;
      const min = input.hasAttribute('min') ? parseFloat(input.getAttribute('min')) : 0;
      const max = input.hasAttribute('max') ? parseFloat(input.getAttribute('max')) : 9999;

      let next = action === 'inc' ? (current + step) : (current - step);
      if (next < min) next = min;
      if (next > max) next = max;

      input.value = step < 1 ? next.toFixed(1) : Math.round(next);
      input.dispatchEvent(new Event('input', { bubbles: true }));
      updateLiveSimulatorPreview();
    });
  });

  // Live recalculate simulator on numeric inputs change
  document.querySelectorAll('#payout-settings-panel input[type="number"]').forEach(input => {
    input.addEventListener('input', () => updateLiveSimulatorPreview());
    input.addEventListener('change', () => updateLiveSimulatorPreview());
  });

  // Toggle custom amount box on undelivered compensation mode change
  const uModeSelect = document.getElementById('payout-undelivered-mode');
  const uWrapBox = document.getElementById('wrap-undelivered-custom');
  if (uModeSelect && uWrapBox) {
    uModeSelect.addEventListener('change', () => {
      uWrapBox.style.display = uModeSelect.value === 'custom' ? 'inline-flex' : 'none';
    });
  }

  // Flat Linear Presets Chips
  document.querySelectorAll('.btn-fl-preset').forEach(btn => {
    btn.addEventListener('click', () => {
      const rate = parseFloat(btn.getAttribute('data-rate'));
      const input = document.getElementById('cfg-fl-rate');
      if (rate && input) {
        input.value = rate;
        document.querySelectorAll('.btn-fl-preset').forEach(b => b.classList.remove('active'));
        btn.classList.add('active');
        input.dispatchEvent(new Event('input', { bubbles: true }));
        updateLiveSimulatorPreview();
      }
    });
  });

  // Cashfree Minimum UPI Payout Presets & Live Sync
  const minPayoutInput = document.getElementById('cfg-min-cashfree-upi-payout');
  const syncMinPayoutPresetButtons = (val) => {
    const numVal = Math.max(0, Math.round(Number(val) || 0));
    document.querySelectorAll('.btn-min-payout-preset').forEach(b => {
      const pVal = Number(b.getAttribute('data-min'));
      b.classList.toggle('active', pVal === numVal);
    });
  };
  document.querySelectorAll('.btn-min-payout-preset').forEach(btn => {
    btn.addEventListener('click', () => {
      const minVal = Number(btn.getAttribute('data-min'));
      if (!Number.isFinite(minVal) || !minPayoutInput) return;
      minPayoutInput.value = Math.max(0, Math.round(minVal));
      syncMinPayoutPresetButtons(minPayoutInput.value);
      minPayoutInput.dispatchEvent(new Event('input', { bubbles: true }));
    });
  });
  if (minPayoutInput) {
    minPayoutInput.addEventListener('input', () => syncMinPayoutPresetButtons(minPayoutInput.value));
    minPayoutInput.addEventListener('change', () => syncMinPayoutPresetButtons(minPayoutInput.value));
  }

  const upiModeSelect = document.getElementById('cfg-upi-payout-mode');
  const minThresholdWrap = document.getElementById('wrap-cashfree-min-threshold');
  const syncUpiModeWrapState = (modeVal) => {
    if (minThresholdWrap) {
      minThresholdWrap.style.opacity = modeVal === 'cashfree_api' ? '1' : '0.68';
    }
  };
  if (upiModeSelect) {
    upiModeSelect.addEventListener('change', () => syncUpiModeWrapState(upiModeSelect.value));
  }

  // Live Trip Distance Simulator Stepper
  const btnSimDec = document.getElementById('btn-sim-dec');
  const btnSimInc = document.getElementById('btn-sim-inc');
  const simInput = document.getElementById('sim-trip-distance');
  if (btnSimDec && simInput) {
    btnSimDec.addEventListener('click', () => {
      const val = parseFloat(simInput.value) || 1.31;
      simInput.value = Math.max(0.1, val - 0.1).toFixed(2);
      updateLiveSimulatorPreview();
    });
  }
  if (btnSimInc && simInput) {
    btnSimInc.addEventListener('click', () => {
      const val = parseFloat(simInput.value) || 1.31;
      simInput.value = (val + 0.1).toFixed(2);
      updateLiveSimulatorPreview();
    });
  }

  // Save Payout Settings Button (Saves and Automatically Closes Settings)
  const btnSavePayout = document.getElementById('btn-save-payout-config');
  if (btnSavePayout) {
    btnSavePayout.addEventListener('click', async () => {
      const newCfg = readCurrentPayoutConfigFromUI();
      if (!(await ensureLiveSettingsSyncedForSave())) return;
      const prevCfg = dataService.getPayoutConfig();
      try {
        const saved = await dataService.savePayoutConfig(newCfg);
        assertOwnerCloudSettingsSynced(saved);
        closePayoutSettingsPanel();
        syncPayoutConfigUI(true);
        renderDashboard();
        showToast('✓ Payout settings saved & closed!', 'success');
      } catch (err) {
        dataService._cachedLivePayoutConfig = prevCfg;
        try {
          localStorage.setItem('quickbite_payout_config', JSON.stringify(prevCfg));
          localStorage.setItem('quickbite_owner_km_rate', String(prevCfg?.flatLinear?.ratePerKm || 30));
        } catch {}
        syncPayoutConfigUI(true);
        renderDashboard();
        showToast(`⚠️ Failed to save payout settings: ${err?.message || 'Check connection'}`, 'error');
      }
    });
  }

  // Close Payout Settings Button (without saving)
  const btnClosePayout = document.getElementById('btn-close-payout-config');
  if (btnClosePayout) {
    btnClosePayout.addEventListener('click', () => {
      isPayoutSettingsOpen = false;
      syncPayoutConfigUI(); // Revert modified stepper inputs back to persisted config
      closePayoutSettingsPanel();
      showToast('Payout settings closed (unsaved changes discarded)', 'info');
    });
  }

  // Backwards compatibility handlers for legacy KM rate inputs
  const inputKmRate = document.getElementById('input-km-rate');
  const btnSaveKmRate = document.getElementById('btn-save-km-rate');
  if (inputKmRate) {
    inputKmRate.value = dataService.getKmPayoutRate();
  }
  if (btnSaveKmRate) {
    btnSaveKmRate.addEventListener('click', async () => {
      if (!inputKmRate) return;
      const val = parseFloat(inputKmRate.value);
      if (isNaN(val) || val <= 0) return;
      if (!(await ensureLiveSettingsSyncedForSave())) return;
      dataService.setKmPayoutRate(val);
      syncPayoutConfigUI();
      renderDashboard();
    });
  }
}

function switchOwnerView(viewId, recordStep = true) {
  activeView = viewId;
  const navBtns = document.querySelectorAll('.owner-nav-btn');
  navBtns.forEach(btn => {
    if (btn.getAttribute('data-target') === viewId) {
      btn.classList.add('active');
    } else {
      btn.classList.remove('active');
    }
  });

  const views = document.querySelectorAll('.owner-view-tab');
  views.forEach(v => {
    if (v.id === viewId) {
      v.style.display = 'block';
      v.classList.add('active');
    } else {
      v.style.display = 'none';
      v.classList.remove('active');
    }
  });

  if (viewId === 'view-overview') {
    ['view-fleet', 'view-orders', 'view-cash', 'view-payouts', 'view-owner-corners', 'view-reports'].forEach(v => {
      ownerBackNav.removeStepDirect('owner-view-' + v);
    });
  } else {
    ['view-fleet', 'view-orders', 'view-cash', 'view-payouts', 'view-owner-corners', 'view-reports'].forEach(v => {
      if (v !== viewId) ownerBackNav.removeStepDirect('owner-view-' + v);
    });
    if (recordStep) {
      ownerBackNav.pushStep('owner-view-' + viewId, () => switchOwnerView('view-overview', false));
    }
  }

  window.scrollTo({ top: 0, behavior: 'smooth' });
  renderDashboard();
  if (viewId === 'view-reports') {
    ensureOwnerHistoricalOrdersLoaded().then((loaded) => {
      if (loaded) renderDashboard();
    });
    ensureReportChannelAuditsLoaded().then((loaded) => {
      if (loaded && activeView === 'view-reports') renderReportsView();
    });
  } else if (
    viewId === 'view-fleet' ||
    viewId === 'view-cash' ||
    viewId === 'view-payouts'
  ) {
    ensureOwnerSettlementOrdersLoaded().then((loaded) => {
      if (loaded) renderDashboard();
    });
  }
  if (viewId === 'view-fleet' && Date.now() - lastFleetTabSyncAt > 5000) {
    lastFleetTabSyncAt = Date.now();
    dataService.syncRidersFromSupabase(true).catch(() => {});
  }
}

function updateNavigationBadges(orders) {
  // Live orders badge (pending, accepted, cooking, ready, on_the_way)
  const badgeOrders = document.getElementById('nav-badge-orders');
  if (badgeOrders) {
    const allOrders = (typeof dataService !== 'undefined' && typeof dataService.getOrders === 'function')
      ? dataService.getOrders()
      : (Array.isArray(orders) ? orders : []);
    const liveCount = allOrders.filter(o => ['pending', 'accepted', 'cooking', 'ready', 'ready_for_pickup', 'on_the_way'].includes(String(o?.status).toLowerCase())).length;
    badgeOrders.textContent = liveCount;
  }

  // Cash alert badge (count pending cash handovers or total with cash)
  const badgeCash = document.getElementById('nav-badge-cash');
  if (badgeCash) {
    const riders = dataService.getRiders();
    const pendingHandovers = riders.filter(r => r.cashHandoverStatus === 'pending_owner_approval');
    if (pendingHandovers.length > 0) {
      badgeCash.textContent = pendingHandovers.length;
      badgeCash.style.display = 'flex';
      badgeCash.classList.add('alert');
    } else {
      badgeCash.style.display = 'none';
      badgeCash.classList.remove('alert');
    }
  }

  // Fleet badge
  const badgeFleet = document.getElementById('nav-badge-fleet');
  if (badgeFleet) {
    const riders = dataService.getRiders();
    const dutyCounts = computeFleetDutyCounts(riders);
    badgeFleet.textContent = dutyCounts.activeCount > 0 ? `${dutyCounts.onDutyCount}/${dutyCounts.activeCount}` : String(riders.length);
    badgeFleet.title = `${dutyCounts.onDutyCount} On Duty • ${dutyCounts.offDutyCount} Off Duty`;
    badgeFleet.classList.toggle('all-offline', dutyCounts.activeCount > 0 && dutyCounts.onDutyCount === 0);
  }
}

// ==============================================================
// 12. CASH COLLECTIONS & HANDOVER CONTROLLER (Mark as Taken)
// ==============================================================
function renderCashSettlementsView(orders) {
  const cardsContainer = document.getElementById('cash-cards-container');
  const tbody = document.getElementById('cash-table-body');
  const alertBanner = document.getElementById('cash-alert-banner');
  if (!cardsContainer && !tbody) return;

  try {
    const rawRiders = dataService.getRiders();
    const riders = Array.isArray(rawRiders) ? rawRiders.filter(r => r && typeof r === 'object') : [];
    const pendingHandovers = riders.filter(r => r.cashHandoverStatus === 'pending_owner_approval');

    // 1. Alert Banner
    if (alertBanner) {
      if (pendingHandovers.length > 0) {
        const names = pendingHandovers.map(r => r.name || `Rider ${r.pin || ''}`).join(', ');
        const totalPending = pendingHandovers.reduce((sum, r) => {
          let summaryCash = 0;
          try { summaryCash = Number(dataService.getRiderCashSummary(r.pin)?.cashInHand) || 0; } catch {}
          return sum + Math.max(Number(r.cashHandoverAmount) || 0, summaryCash);
        }, 0);
        const titleEl = document.getElementById('cash-alert-title');
        const descEl = document.getElementById('cash-alert-desc');
        if (titleEl) titleEl.textContent = `⚠️ Pending COD Cash Handover (${pendingHandovers.length} Rider${pendingHandovers.length > 1 ? 's' : ''})!`;
        if (descEl) descEl.textContent = `${names} submitted ₹${formatInr(totalPending)} cash. Please collect physical cash and click "Mark as Taken".`;
        alertBanner.style.display = 'flex';
      } else {
        alertBanner.style.display = 'none';
      }
    }

    if (!riders || riders.length === 0) {
      if (cardsContainer) {
        cardsContainer.innerHTML = `
          <div class="owner-empty-card" style="grid-column: 1 / -1;">
            <i class="fa-solid fa-vault"></i>
            <p>No delivery boys registered in fleet yet.</p>
          </div>
        `;
      }
      if (tbody) {
        tbody.innerHTML = `
          <tr>
            <td colspan="6" style="text-align: center; padding: 32px 16px; color: var(--owner-text-muted);">
              No delivery boys registered in fleet yet.
            </td>
          </tr>
        `;
      }
      return;
    }

    // Build rows & cards
    const cashList = riders.map(r => {
      let summary = null;
      try {
        summary = dataService.getRiderCashSummary(r.pin);
      } catch (sumErr) {
        console.warn('[Owner] getRiderCashSummary error for rider:', r.pin, sumErr);
      }
      const handoverAmt = Number(r.cashHandoverAmount) || 0;
      const summaryAmt = Number(summary?.cashInHand) || 0;
      const rawCashInHand = Math.max(handoverAmt, summaryAmt);
      const cashInHand = isNaN(rawCashInHand) ? 0 : rawCashInHand;
      const codOrdersCount = Array.isArray(summary?.codOrders) ? summary.codOrders.length : 0;
      const isPending = r.cashHandoverStatus === 'pending_owner_approval';
      const takenTs = r.cashTakenAt || r.cashSettledAt;
      const resolvedTakenTs = parseOrderTimestampMs(takenTs ?? r.cash_settled_at);
      let lastTakenTime = 'Never settled';
      if (resolvedTakenTs) {
        const takenDate = new Date(resolvedTakenTs);
        if (!isNaN(takenDate.getTime())) {
          const timePart = takenDate.toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' });
          lastTakenTime = isSameCalendarDay(takenDate, new Date())
            ? `Today, ${timePart}`
            : `${takenDate.toLocaleDateString('en-IN', { day: 'numeric', month: 'short' })}, ${timePart}`;
        }
      }

      return {
        pin: String(r.pin || '').trim(),
        name: String(r.name || `Rider ${r.pin || ''}`).trim() || 'Delivery Partner',
        phone: String(r.phone || '').trim(),
        vehicle: String(r.vehicle || '🏍️ Bike').trim(),
        cashInHand,
        codOrdersCount,
        isPending,
        lastTakenTime
      };
    });

    // Render Table
    if (tbody) {
      tbody.innerHTML = cashList.map(st => {
        let statusBadge = '';
        let actionBtn = '';

        if (st.isPending) {
          statusBadge = `<span class="badge-handover-pending"><i class="fa-solid fa-triangle-exclamation"></i> Submitted (₹${formatInr(st.cashInHand)})</span>`;
          actionBtn = `
            <button type="button" class="btn-mark-cash-taken" data-pin="${escapeHtml(st.pin)}" data-amount="${st.cashInHand}">
              <i class="fa-solid fa-hand-holding-dollar"></i> Mark as Taken (₹${formatInr(st.cashInHand)})
            </button>
          `;
        } else if (st.cashInHand > 0) {
          statusBadge = `<span class="badge-payout-pending"><i class="fa-solid fa-money-bill"></i> In Rider Hand (₹${formatInr(st.cashInHand)})</span>`;
          actionBtn = `
            <button type="button" class="btn-mark-cash-taken" data-pin="${escapeHtml(st.pin)}" data-amount="${st.cashInHand}">
              <i class="fa-solid fa-hand-holding-dollar"></i> Mark as Taken (₹${formatInr(st.cashInHand)})
            </button>
          `;
        } else {
          statusBadge = `<span class="badge-payout-paid"><i class="fa-solid fa-circle-check"></i> Settled (₹0)</span>`;
          actionBtn = `<button type="button" class="btn-mark-cash-taken" disabled><i class="fa-solid fa-check"></i> Taken</button>`;
        }

        return `
          <tr>
            <td>
              <div class="rider-cell-meta">
                <div class="rider-avatar-bubble">${escapeHtml(getRiderInitial(st.name))}</div>
                <div class="rider-name-box">
                  <span class="rider-name">${escapeHtml(st.name)}</span>
                  ${st.phone ? `<a href="tel:${sanitizePhone(st.phone)}" class="rider-phone-link"><i class="fa-solid fa-phone"></i> ${escapeHtml(st.phone)}</a>` : ''}
                  ${st.upiVpa ? `<span class="rider-upi-vpa"><i class="fa-solid fa-bolt"></i> ${escapeHtml(st.upiVpa)}</span>` : ''}
                </div>
              </div>
            </td>
            <td><span style="font-size:0.8rem; color:var(--owner-text-muted);">${escapeHtml(st.vehicle)}</span></td>
            <td class="text-center font-bold">${st.codOrdersCount}</td>
            <td class="text-right num-amber owner-money-cell" style="font-size: 0.95rem; font-weight: 800;">₹${formatInr(st.cashInHand)}</td>
            <td><span style="font-size: 0.78rem; color: var(--owner-text-muted);">${st.lastTakenTime}</span></td>
            <td class="text-center">${actionBtn}</td>
          </tr>
        `;
      }).join('');
    }

    // Render Mobile Cards (Ultra-compact collapsible strip, expandable on demand, with Call + Taken CTA inline)
    if (cardsContainer) {
      cardsContainer.innerHTML = cashList.map(st => {
        const cardBorder = st.isPending ? 'border-left: 4px solid #EF4444;' : (st.cashInHand > 0 ? 'border-left: 4px solid #F59E0B;' : 'border-left: 4px solid #10B981;');
        const statusText = st.isPending ? '⚠️ Rider Submitted Cash • Waiting for your Confirmation' : (st.cashInHand > 0 ? '💵 Physical cash currently with rider' : '✅ All collected cash deposited into counter drawer');
        const cardKey = String(st.pin || st.name || '');
        const isExpanded = expandedCashPins.has(cardKey);
        const cashActionBtn = st.cashInHand > 0
          ? `<button type="button" class="btn-mark-cash-taken oc-action-btn" data-pin="${escapeHtml(st.pin)}" data-amount="${st.cashInHand}">
               <i class="fa-solid fa-hand-holding-dollar"></i> Take ₹${formatInr(st.cashInHand)}
             </button>`
          : `<button type="button" class="btn-mark-cash-taken oc-action-btn" disabled style="opacity:0.55; cursor:default;">
               <i class="fa-solid fa-check"></i> Taken
             </button>`;

        return `
          <div class="rider-card-mobile owner-collapsible-card oc-ultra-compact ${isExpanded ? 'is-expanded' : ''}" style="${cardBorder}">
            <div class="oc-summary-bar" data-card-pin="${escapeHtml(cardKey)}" role="button" tabindex="0" aria-expanded="${isExpanded}">
              <div class="rc-profile oc-compact-profile">
                <div class="rider-avatar-bubble">${escapeHtml(getRiderInitial(st.name))}</div>
                <div class="oc-compact-meta">
                  <h4 class="rc-name">${escapeHtml(st.name)}</h4>
                </div>
              </div>
              <div class="oc-summary-right">
                <span class="oc-inline-amt ${st.cashInHand > 0 ? 'has-due' : 'is-clear'}">${st.isPending ? `Pending ₹${formatInr(st.cashInHand)}` : `₹${formatInr(st.cashInHand)}`}</span>
                <button type="button" class="btn-card-expand-toggle" aria-expanded="${isExpanded}" aria-label="${isExpanded ? 'Collapse cash details' : 'Expand cash details'}" title="View cash details">
                  <i class="fa-solid fa-chevron-down"></i>
                </button>
              </div>
            </div>

            <div class="oc-quick-actions-row">
              ${st.phone ? `<a href="tel:${sanitizePhone(st.phone)}" class="rc-call-btn oc-mini-call" title="Call ${escapeHtml(st.name)}"><i class="fa-solid fa-phone"></i> Call</a>` : '<span class="oc-no-phone">No phone</span>'}
              <div class="oc-quick-cta-right">${cashActionBtn}</div>
            </div>

            <div class="oc-collapsible-body" ${isExpanded ? '' : 'hidden'}>
              <div class="oc-details-meta-row">
                <span class="rc-vehicle">${escapeHtml(st.vehicle)}</span>
                ${st.upiVpa ? `<span class="oc-upi-chip"><i class="fa-solid fa-bolt"></i> UPI: ${escapeHtml(st.upiVpa)}</span>` : ''}
              </div>

              <div class="rc-settle-box" style="margin-top: 8px;">
                <div class="rc-settle-meta">
                  <span class="rc-settle-title">${st.isPending ? 'HANDOVER SUBMITTED' : 'COD CASH BALANCE'}${st.codOrdersCount > 0 ? ` (${st.codOrdersCount} COD)` : ''}</span>
                  <span class="rc-settle-formula">${statusText}</span>
                </div>
                <div class="rc-settle-amount num-amber" style="font-size: 1.15rem; font-weight: 800;">
                  ₹${formatInr(st.cashInHand)}
                </div>
              </div>

              <div class="oc-details-foot">
                <span><i class="fa-regular fa-clock"></i> Last taken: ${st.lastTakenTime}</span>
              </div>
            </div>
          </div>
        `;
      }).join('');
      wireCollapsibleRiderCards(cardsContainer, expandedCashPins);
    }
  } catch (err) {
    console.error('[Owner] renderCashSettlementsView failed:', err);
    if (tbody) {
      tbody.innerHTML = `
        <tr>
          <td colspan="6" style="text-align: center; padding: 28px 16px; color: var(--owner-text-muted);">
            <i class="fa-solid fa-triangle-exclamation" style="color: #F59E0B; font-size: 1.4rem; margin-bottom: 6px; display: block;"></i>
            Unable to load cash settlement records. Tap Refresh to retry.
          </td>
        </tr>
      `;
    }
  }

  // Wire Mark as Taken button listeners
  document.querySelectorAll('.btn-mark-cash-taken').forEach(btn => {
    btn.onclick = (e) => {
      e.stopPropagation();
      const pin = btn.getAttribute('data-pin');
      const amount = btn.getAttribute('data-amount');
      if (!pin) return;
        const prevCashRider = (dataService.getRiders() || []).find(r => String(r?.pin || '').trim() === String(pin).trim());
        const prevCashSnapshot = prevCashRider ? {
          cashSettledAt: prevCashRider.cashSettledAt ?? null,
          cashTakenAt: prevCashRider.cashTakenAt ?? null,
          cashHandoverStatus: prevCashRider.cashHandoverStatus ?? null,
          cashHandoverAmount: prevCashRider.cashHandoverAmount ?? 0,
          lastCashCollectedAmount: prevCashRider.lastCashCollectedAmount ?? 0
        } : null;
        const res = dataService.confirmRiderCashTaken(pin);
        if (res.success) {
          showToast(`💵 Confirmed! ₹${Number(amount || res.amount).toLocaleString('en-IN')} marked as taken from ${res.rider.name} into drawer!`, 'success');
          renderDashboard();
          if (res.serverPromise) {
            res.serverPromise.catch(async (err) => {
              if (prevCashSnapshot) {
                const curRiders = dataService.getRiders() || [];
                const rIdx = curRiders.findIndex(r => String(r?.pin || '').trim() === String(pin).trim());
                if (rIdx >= 0) {
                  Object.assign(curRiders[rIdx], prevCashSnapshot);
                  dataService.saveRiders(curRiders);
                }
              }
              showToast(`⚠️ Cash settlement failed to sync to server: ${err?.message || 'Check connection'}. Refreshing...`, 'error');
              await dataService.syncRidersFromSupabase(true).catch(() => {});
              renderDashboard();
            });
          }
        }
    };
  });
}

// ==============================================================
// 13. RIDER PAYOUT MODELS & DAILY SETTLEMENT CONTROLLER
// ==============================================================

function togglePayoutSettingsCollapsible(forceState = null) {
  const body = document.getElementById('payout-config-collapsible-body');
  const trigger = document.getElementById('btn-toggle-payout-settings-accordion');
  const statePill = document.getElementById('pcc-state-pill');
  if (!body || !trigger) return;

  const isCurrentlyOpen = body.style.display !== 'none';
  const shouldOpen = forceState !== null ? forceState : !isCurrentlyOpen;

  if (shouldOpen) {
    body.style.display = 'block';
    trigger.classList.add('expanded');
    trigger.setAttribute('aria-expanded', 'true');
    if (statePill) statePill.innerHTML = '<i class="fa-solid fa-chevron-up"></i> Hide Settings';
  } else {
    body.style.display = 'none';
    trigger.classList.remove('expanded');
    trigger.setAttribute('aria-expanded', 'false');
    if (statePill) statePill.innerHTML = '<i class="fa-solid fa-gear"></i> Configure Rates';
  }
}

function openPayoutSettingsPanel(scroll = true) {
  togglePayoutSettingsCollapsible(true);
  const panel = document.getElementById('payout-settings-panel');
  if (!panel) return;
  isPayoutSettingsOpen = true;
  panel.style.display = 'block';
  panel.classList.remove('panel-opened-pulse');
  void panel.offsetWidth;
  panel.classList.add('panel-opened-pulse');

  if (scroll) {
    setTimeout(() => {
      panel.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    }, 40);
  }
  updatePayoutButtonHints();
}

function closePayoutSettingsPanel() {
  const panel = document.getElementById('payout-settings-panel');
  if (!panel) return;
  isPayoutSettingsOpen = false;
  panel.style.display = 'none';
  updatePayoutButtonHints();
}

function updatePayoutButtonHints() {
  const cfg = dataService.getPayoutConfig() || DEFAULT_PAYOUT_CONFIG;
  const currentMethod = cfg?.activeMethod || 'tiered_standard';
  document.querySelectorAll('.payout-method-card').forEach(card => {
    const m = card.getAttribute('data-method');
    const isAct = m === currentMethod;
    const hint = card.querySelector('.pm-open-hint');
    if (hint) {
      if (isAct) {
        hint.innerHTML = isPayoutSettingsOpen 
          ? '<i class="fa-solid fa-sliders"></i> Settings Open ▾' 
          : '<i class="fa-solid fa-pen-to-square"></i> Tap to Edit Settings';
      } else {
        hint.innerHTML = '<i class="fa-solid fa-arrow-down"></i> Open Settings';
      }
    }
  });
}

function syncPayoutConfigUI(force = false) {
  try {
    const cfg = dataService.getPayoutConfig() || DEFAULT_PAYOUT_CONFIG;
    const method = cfg?.activeMethod || 'tiered_standard';

  // 1. Update active button styling & aria attributes
  document.querySelectorAll('.payout-method-card').forEach(card => {
    const m = card.getAttribute('data-method');
    const isAct = m === method;
    card.classList.toggle('active', isAct);
    card.setAttribute('aria-selected', isAct ? 'true' : 'false');
    const radio = card.querySelector('.pm-radio');
    if (radio) {
      radio.innerHTML = isAct ? '<i class="fa-solid fa-circle-check"></i>' : '<i class="fa-regular fa-circle"></i>';
    }
    const hint = card.querySelector('.pm-open-hint');
    if (hint) {
      hint.innerHTML = isAct 
        ? (isPayoutSettingsOpen ? '<i class="fa-solid fa-sliders"></i> Settings Open' : '<i class="fa-solid fa-pen-to-square"></i> Tap to Edit Settings')
        : '<i class="fa-solid fa-arrow-down"></i> Open Settings';
    }
  });

  // 2. Update active pill text
  const badgeText = document.getElementById('active-model-name-text');
  if (badgeText) {
    if (method === 'tiered_standard') badgeText.textContent = 'Tiered Standard Base Pay';
    else if (method === 'tiered_milestone') badgeText.textContent = 'Tiered + Milestone Volume Incentive';
    else badgeText.textContent = 'Flat Linear Rate';
  }

  // 3. Update settings panel title & controls visibility
  const panelTitle = document.getElementById('panel-active-title');
  if (panelTitle) {
    if (method === 'tiered_standard') panelTitle.textContent = 'Tiered Standard Base Pay Settings';
    else if (method === 'tiered_milestone') panelTitle.textContent = 'Tiered + Milestone Incentive Settings';
    else panelTitle.textContent = 'Flat Linear Rate Settings';
  }

  const grpTS = document.getElementById('controls-tiered-standard');
  const grpTM = document.getElementById('controls-tiered-milestone');
  const grpFL = document.getElementById('controls-flat-linear');
  if (grpTS) grpTS.style.display = method === 'tiered_standard' ? 'block' : 'none';
  if (grpTM) grpTM.style.display = method === 'tiered_milestone' ? 'block' : 'none';
  if (grpFL) grpFL.style.display = method === 'flat_linear' ? 'block' : 'none';

  // 4. Populate input values if forced or if settings panel is not currently open
  if (force || !isPayoutSettingsOpen) {
    const activeEl = document.activeElement;
    const setVal = (id, val) => {
      const el = document.getElementById(id);
      if (el && (force || el !== activeEl)) el.value = val;
    };

    setVal('cfg-ts-base-pay', cfg.tieredStandard.basePay);
    setVal('cfg-ts-base-km', cfg.tieredStandard.baseKm);
    setVal('cfg-ts-extra-km', cfg.tieredStandard.extraKmRate);

    setVal('cfg-tm-base-pay', cfg.tieredMilestone.basePay);
    setVal('cfg-tm-base-km', cfg.tieredMilestone.baseKm);
    setVal('cfg-tm-extra-km', cfg.tieredMilestone.extraKmRate);
    setVal('cfg-tm-milestone', cfg.tieredMilestone.milestoneOrders);
    setVal('cfg-tm-surge-km', cfg.tieredMilestone.surgeExtraKmRate);

    setVal('cfg-fl-rate', cfg.flatLinear.ratePerKm);

    // Sync Customer Unreachable Compensation controls
    const uModeEl = document.getElementById('payout-undelivered-mode');
    const uAmtEl = document.getElementById('payout-undelivered-amount');
    const uWrap = document.getElementById('wrap-undelivered-custom');
    const uCfg = cfg.undeliveredCompensation || { mode: 'zero', customAmount: 20 };
    if (uModeEl && (force || uModeEl !== activeEl)) {
      uModeEl.value = uCfg.mode || 'zero';
    }
    if (uAmtEl && (force || uAmtEl !== activeEl)) {
      uAmtEl.value = uCfg.customAmount || 20;
    }
    if (uWrap) {
      uWrap.style.display = (uModeEl && uModeEl.value === 'custom') ? 'inline-flex' : 'none';
    }

    const upiModeEl = document.getElementById('cfg-upi-payout-mode');
    const resolvedUpiMode = cfg.upiPayoutMode === 'cashfree_api' ? 'cashfree_api' : 'direct_upi';
    if (upiModeEl && (force || upiModeEl !== activeEl)) {
      upiModeEl.value = resolvedUpiMode;
    }
    const minThreshWrap = document.getElementById('wrap-cashfree-min-threshold');
    if (minThreshWrap) {
      minThreshWrap.style.opacity = resolvedUpiMode === 'cashfree_api' ? '1' : '0.68';
    }

    const minPayoutVal = (cfg.minCashfreeUpiPayout !== undefined && cfg.minCashfreeUpiPayout !== null && Number.isFinite(Number(cfg.minCashfreeUpiPayout)))
      ? Math.max(0, Math.round(Number(cfg.minCashfreeUpiPayout)))
      : (DEFAULT_PAYOUT_CONFIG.minCashfreeUpiPayout ?? 500);
    setVal('cfg-min-cashfree-upi-payout', minPayoutVal);
    document.querySelectorAll('.btn-min-payout-preset').forEach(btn => {
      btn.classList.toggle('active', Number(btn.getAttribute('data-min')) === minPayoutVal);
    });
  }

  // Update card formula tags
  const fTS = document.getElementById('formula-tag-ts');
  if (fTS) fTS.textContent = `₹${cfg.tieredStandard.basePay} first ${cfg.tieredStandard.baseKm}km + ₹${cfg.tieredStandard.extraKmRate}/km extra`;

  const fTM = document.getElementById('formula-tag-tm');
  if (fTM) fTM.textContent = `₹${cfg.tieredMilestone.basePay} base + ₹${cfg.tieredMilestone.extraKmRate}/km (1-${cfg.tieredMilestone.milestoneOrders}) → ₹${cfg.tieredMilestone.surgeExtraKmRate}/km (${cfg.tieredMilestone.milestoneOrders + 1}+)`;

  const fFL = document.getElementById('formula-tag-fl');
  if (fFL) fFL.textContent = `₹${cfg.flatLinear.ratePerKm} per exact road km`;

  // Update card dynamic example calculations (based on 1.31 km standard trip)
  const calc1 = dataService.calculateOrderPayout({ addressDetails: { distanceKm: 1.31 } }, 1, { ...cfg, activeMethod: 'tiered_standard' });
  const exTS = document.getElementById('example-ts-calc');
  if (exTS) exTS.textContent = `₹${calc1.amount.toFixed(2)}`;

  const calc2Early = dataService.calculateOrderPayout({ addressDetails: { distanceKm: 1.31 } }, 1, { ...cfg, activeMethod: 'tiered_milestone' });
  const calc2Surge = dataService.calculateOrderPayout({ addressDetails: { distanceKm: 1.31 } }, cfg.tieredMilestone.milestoneOrders + 1, { ...cfg, activeMethod: 'tiered_milestone' });
  const exTM = document.getElementById('example-tm-calc');
  if (exTM) exTM.innerHTML = `1-${cfg.tieredMilestone.milestoneOrders}: <strong>₹${calc2Early.amount.toFixed(2)}</strong> • ${cfg.tieredMilestone.milestoneOrders + 1}+: <strong class="pm-highlight-purple">₹${calc2Surge.amount.toFixed(2)}</strong>`;

  const calc3 = dataService.calculateOrderPayout({ addressDetails: { distanceKm: 1.31 } }, 1, { ...cfg, activeMethod: 'flat_linear' });
  const exFL = document.getElementById('example-fl-calc');
  if (exFL) exFL.textContent = `₹${calc3.amount.toFixed(2)}`;

  // Update Active Model Overview Banner inside settings panel
  const pamsBadge = document.getElementById('ams-badge');
  const pamsRate = document.getElementById('ams-rate-pill');
  const pamsCalc = document.getElementById('ams-calc-text');
  const pamsDesc = document.getElementById('ams-desc');

  if (method === 'tiered_standard') {
    if (pamsBadge) {
      pamsBadge.className = 'ams-badge badge-green';
      pamsBadge.innerHTML = '<i class="fa-solid fa-shield-halved"></i> Recommended Model';
    }
    if (pamsRate) pamsRate.textContent = `₹${cfg.tieredStandard.basePay} first ${cfg.tieredStandard.baseKm}km + ₹${cfg.tieredStandard.extraKmRate}/km extra`;
    if (pamsCalc) pamsCalc.textContent = `₹${calc1.amount.toFixed(2)}`;
    if (pamsDesc) pamsDesc.textContent = 'Guaranteed base pay protects profit margins on short trips while ensuring fair pay for deliveries beyond base distance.';
  } else if (method === 'tiered_milestone') {
    if (pamsBadge) {
      pamsBadge.className = 'ams-badge badge-purple';
      pamsBadge.innerHTML = '<i class="fa-solid fa-fire"></i> High Volume Fleet';
    }
    if (pamsRate) pamsRate.textContent = `₹${cfg.tieredMilestone.basePay} base + ₹${cfg.tieredMilestone.extraKmRate}/km (1-${cfg.tieredMilestone.milestoneOrders}) → ₹${cfg.tieredMilestone.surgeExtraKmRate}/km (${cfg.tieredMilestone.milestoneOrders + 1}+)`;
    if (pamsCalc) pamsCalc.textContent = `₹${calc2Early.amount.toFixed(2)} (surge: ₹${calc2Surge.amount.toFixed(2)})`;
    if (pamsDesc) pamsDesc.textContent = `Regular rate for orders 1-${cfg.tieredMilestone.milestoneOrders}. Rate automatically surges to reward hardworking riders from order ${cfg.tieredMilestone.milestoneOrders + 1} onward.`;
  } else {
    if (pamsBadge) {
      pamsBadge.className = 'ams-badge badge-amber';
      pamsBadge.innerHTML = '<i class="fa-solid fa-road"></i> Direct Distance';
    }
    if (pamsRate) pamsRate.textContent = `₹${cfg.flatLinear.ratePerKm} per exact road km`;
    if (pamsCalc) pamsCalc.textContent = `₹${calc3.amount.toFixed(2)}`;
    if (pamsDesc) pamsDesc.textContent = 'Straight payout per kilometer driven without fixed base fare. Benchmark model for transparent distance compensation.';
  }

  // Update active preset chip in flat linear
  document.querySelectorAll('.btn-fl-preset').forEach(btn => {
    const r = parseFloat(btn.getAttribute('data-rate'));
    btn.classList.toggle('active', r === cfg.flatLinear.ratePerKm);
  });

  updateLiveSimulatorPreview();
  updatePayoutButtonHints();
  } catch (err) {
    console.warn('[Owner] syncPayoutConfigUI warning:', err);
  }
}

function readCurrentPayoutConfigFromUI() {
  const currentCfg = dataService.getPayoutConfig();
  const activeCard = document.querySelector('.payout-method-card.active');
  const activeMethod = activeCard ? activeCard.getAttribute('data-method') : currentCfg.activeMethod;

  const numVal = (id, fallback) => {
    const el = document.getElementById(id);
    if (!el) return fallback;
    const v = parseFloat(el.value);
    return !isNaN(v) ? v : fallback;
  };

  const uModeEl = document.getElementById('payout-undelivered-mode');
  const uAmtEl = document.getElementById('payout-undelivered-amount');
  const undeliveredMode = uModeEl ? uModeEl.value : (currentCfg.undeliveredCompensation?.mode || 'zero');
  const undeliveredAmount = uAmtEl ? (parseFloat(uAmtEl.value) || 20) : (currentCfg.undeliveredCompensation?.customAmount || 20);
  const upiModeEl = document.getElementById('cfg-upi-payout-mode');
  const upiPayoutMode = upiModeEl
    ? (upiModeEl.value === 'cashfree_api' ? 'cashfree_api' : 'direct_upi')
    : (currentCfg.upiPayoutMode === 'cashfree_api' ? 'cashfree_api' : 'direct_upi');
  const minPayoutDefault = (currentCfg.minCashfreeUpiPayout !== undefined && currentCfg.minCashfreeUpiPayout !== null)
    ? currentCfg.minCashfreeUpiPayout
    : (DEFAULT_PAYOUT_CONFIG.minCashfreeUpiPayout ?? 500);
  const minCashfreeUpiPayout = Math.max(0, Math.min(25000, Math.round(numVal('cfg-min-cashfree-upi-payout', minPayoutDefault))));

  return {
    activeMethod: activeMethod || 'tiered_standard',
    tieredStandard: {
      basePay: numVal('cfg-ts-base-pay', 25),
      baseKm: numVal('cfg-ts-base-km', 1.0),
      extraKmRate: numVal('cfg-ts-extra-km', 10)
    },
    tieredMilestone: {
      basePay: numVal('cfg-tm-base-pay', 25),
      baseKm: numVal('cfg-tm-base-km', 1.0),
      extraKmRate: numVal('cfg-tm-extra-km', 10),
      milestoneOrders: Math.round(numVal('cfg-tm-milestone', 10)),
      surgeExtraKmRate: numVal('cfg-tm-surge-km', 15)
    },
    flatLinear: {
      ratePerKm: numVal('cfg-fl-rate', 30)
    },
    undeliveredCompensation: {
      mode: ['zero', 'half', 'base', 'full', 'custom'].includes(undeliveredMode) ? undeliveredMode : 'zero',
      customAmount: Math.max(0, undeliveredAmount)
    },
    minCashfreeUpiPayout,
    upiPayoutMode
  };
}

function updateLiveSimulatorPreview() {
  const simInput = document.getElementById('sim-trip-distance');
  const dist = simInput ? Math.max(0.1, parseFloat(simInput.value) || 1.31) : 1.31;
  const cfg = readCurrentPayoutConfigFromUI();

  const result = dataService.calculateOrderPayout({ addressDetails: { distanceKm: dist } }, 1, cfg);
  const valEl = document.getElementById('sim-payout-val');
  const textEl = document.getElementById('sim-breakdown-text');
  if (valEl) valEl.textContent = `₹${result.amount.toFixed(2)}`;

  if (textEl) {
    if (cfg.activeMethod === 'tiered_milestone') {
      const surgeRes = dataService.calculateOrderPayout({ addressDetails: { distanceKm: dist } }, cfg.tieredMilestone.milestoneOrders + 1, cfg);
      textEl.innerHTML = `Orders 1–${cfg.tieredMilestone.milestoneOrders}: <strong>₹${result.amount.toFixed(2)}</strong> (${result.formula}) • Order ${cfg.tieredMilestone.milestoneOrders + 1}+: <strong style="color:#7C3AED;">₹${surgeRes.amount.toFixed(2)}</strong> (${surgeRes.formula})`;
    } else {
      textEl.textContent = result.formula;
    }
  }
}

export function renderKmPayoutsView(orders) {
  const cardsContainer = document.getElementById('payout-cards-container');
  const tbody = document.getElementById('payout-table-body');
  if (!cardsContainer && !tbody) return;

  try {
    // Sync Payout Method UI
    syncPayoutConfigUI();

    const isLiveShift = (currentPeriod === 'today');
    const rawRiders = dataService.getRiders();
    const payoutConfig = dataService.getPayoutConfig() || DEFAULT_PAYOUT_CONFIG;
    const validRiders = Array.isArray(rawRiders) ? rawRiders.filter(r => r && typeof r === 'object') : [];

    if (validRiders.length === 0) {
      if (cardsContainer) {
        cardsContainer.innerHTML = `
          <div class="owner-empty-card" style="grid-column: 1 / -1;">
            <i class="fa-solid fa-calculator"></i>
            <p>No delivery boys registered in fleet yet.</p>
          </div>
        `;
      }
      if (tbody) {
        tbody.innerHTML = `
          <tr>
            <td colspan="9" style="text-align: center; padding: 32px 16px; color: var(--owner-text-muted);">
              No delivery boys registered in fleet yet.
            </td>
          </tr>
        `;
      }
      return;
    }

    const safeOrders = Array.isArray(orders) ? orders : [];
    const deliveredOrders = safeOrders.filter(o => o && (String(o.status || '').toLowerCase() === 'delivered' || String(o.status || '').toLowerCase() === 'undelivered'));

    // Pre-index delivered orders by rider PIN and name for high-performance O(1) matching with 100+ riders
    const ordersByPin = new Map();
    const ordersByName = new Map();

    deliveredOrders.forEach(o => {
      const oPin = String(o.assignedRiderPin || o.assigned_rider_pin || '').trim();
      const oName = String(o.assignedRiderName || o.assigned_rider_name || '').trim().toLowerCase();
      if (oPin) {
        if (!ordersByPin.has(oPin)) ordersByPin.set(oPin, []);
        ordersByPin.get(oPin).push(o);
      } else if (oName) {
        if (!ordersByName.has(oName)) ordersByName.set(oName, []);
        ordersByName.get(oName).push(o);
      }
    });

    const safeNumber = (val) => {
      const n = Number(val);
      return isNaN(n) ? 0 : n;
    };

    const payoutList = validRiders.map(r => {
      const riderPinStr = String(r.pin || '').trim();
      const riderNameStr = String(r.name || `Rider ${riderPinStr || ''}`).trim() || 'Delivery Partner';
      const riderInitial = getRiderInitial(riderNameStr);
      const riderPhone = String(r.phone || '').trim();
      const riderVehicle = String(r.vehicle || '🏍️ Bike').trim();

      // Find matching delivered orders from indexed maps
      const pinOrders = riderPinStr ? (ordersByPin.get(riderPinStr) || []) : [];
      const nameOrders = (!riderPinStr && riderNameStr) ? (ordersByName.get(riderNameStr.toLowerCase()) || []) : [];
      const riderOrders = pinOrders.length > 0 ? pinOrders : nameOrders;

      let payoutResult = null;
      try {
        payoutResult = dataService.calculateRiderPayout(riderOrders, payoutConfig);
      } catch (pErr) {
        console.warn('[Owner] calculateRiderPayout error for rider:', riderPinStr, pErr);
        payoutResult = { totalPayout: 0, exactPayout: 0, totalKms: 0, orderCount: riderOrders.length, surgeCount: 0 };
      }

      const calculatedPayout = safeNumber(payoutResult?.exactPayout ?? payoutResult?.totalPayout);
      const exactPayout = safeNumber(payoutResult?.exactPayout || calculatedPayout);
      const roundedKms = safeNumber(payoutResult?.totalKms);

      let modelBadge = '';
      const method = payoutConfig?.activeMethod || 'tiered_standard';
      if (method === 'tiered_milestone') {
        const surge = payoutResult?.surgeCount > 0 ? `${payoutResult.surgeCount} Surge 🔥` : 'Standard';
        modelBadge = `<span class="pm-badge badge-purple" style="font-size:0.72rem;"><i class="fa-solid fa-trophy"></i> Milestone (${surge})</span>`;
      } else if (method === 'flat_linear') {
        const rate = payoutConfig?.flatLinear?.ratePerKm ?? 30;
        modelBadge = `<span class="pm-badge badge-amber" style="font-size:0.72rem;"><i class="fa-solid fa-road"></i> Flat ₹${rate}/km</span>`;
      } else {
        const base = payoutConfig?.tieredStandard?.basePay ?? 25;
        modelBadge = `<span class="pm-badge badge-green" style="font-size:0.72rem;"><i class="fa-solid fa-shield-halved"></i> Tiered Base ₹${base}</span>`;
      }

      let cashInHand = 0;
      try {
        const summary = dataService.getRiderCashSummary(r.pin);
        cashInHand = safeNumber(summary?.cashInHand);
      } catch (sumErr) {
        console.warn('[Owner] Cash summary warning for rider:', riderPinStr, sumErr);
      }

      // Multi-delivery dynamic payout balance
      let payoutSummary = null;
      try {
        payoutSummary = (typeof dataService.getRiderPayoutSummary === 'function')
          ? dataService.getRiderPayoutSummary(r.pin)
          : null;
      } catch (sumErr) {
        console.warn('[Owner] Payout summary warning for rider:', riderPinStr, sumErr);
      }

      const payoutBalance = payoutSummary ? safeNumber(payoutSummary.payoutBalance) : calculatedPayout;
      const paidTs = parseOrderTimestampMs(r.payoutPaidAt ?? r.payout_paid_at);
      const paidDate = paidTs > 0 ? new Date(paidTs) : null;

      let isPaid = false;
      let paidTime = '';
      let paidAmount = 0;
      let currentPayable = 0;
      let hasUnpaidBalance = false;

      if (isLiveShift) {
        const shiftStartMs = (typeof dataService !== 'undefined' && typeof dataService.getShiftStartTimeMs === 'function')
          ? dataService.getShiftStartTimeMs()
          : new Date(new Date().setHours(1, 0, 0, 0)).getTime();
        isPaid = Boolean(paidTs && (paidTs >= shiftStartMs));
        paidTime = paidTs ? paidDate.toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' }) : '';
        paidAmount = safeNumber(r.payoutAmountPaid) || (payoutSummary ? safeNumber(payoutSummary.paidAmount) : calculatedPayout);
        currentPayable = (payoutBalance !== undefined && payoutBalance > 0) ? payoutBalance : (isPaid ? 0 : calculatedPayout);
        hasUnpaidBalance = currentPayable > 0;
      } else {
        // Historical or multi-day period view: strictly read-only audit of calculated earnings for that period
        const periodBounds = getPeriodDateBounds(currentPeriod);
        const isSingleHistoricalDay = (currentPeriod === 'yesterday') || (
          currentPeriod === 'custom' &&
          periodBounds.start &&
          periodBounds.end &&
          (periodBounds.end.getTime() - periodBounds.start.getTime() <= 24 * 60 * 60 * 1000 + 1000)
        );
        const parseOrderTs = (val) => {
          if (!val) return 0;
          if (typeof val === 'number') return Number.isFinite(val) ? val : 0;
          const num = Number(val);
          if (Number.isFinite(num) && num > 1e11) return num;
          const ms = Date.parse(val);
          return Number.isFinite(ms) ? ms : 0;
        };
        const maxPeriodOrderTs = riderOrders.reduce((mx, o) => {
          const ts = parseOrderTs(
            o?.deliveredAt ||
            o?.delivered_at ||
            o?.undeliveredAt ||
            o?.undelivered_at ||
            o?.updatedAt ||
            o?.updated_at ||
            o?.claimedAt ||
            o?.claimed_at ||
            o?.createdAt ||
            o?.created_at ||
            o?.ts
          );
          return ts > mx ? ts : mx;
        }, 0);
        const paidInPeriod = Boolean(
          isSingleHistoricalDay &&
          paidTs &&
          paidTs >= periodBounds.start.getTime() &&
          paidTs <= periodBounds.end.getTime() &&
          (!maxPeriodOrderTs || paidTs >= maxPeriodOrderTs)
        );
        const settledLater = Boolean(
          !paidInPeriod &&
          paidTs &&
          calculatedPayout > 0 &&
          maxPeriodOrderTs > 0 &&
          paidTs >= maxPeriodOrderTs
        );
        isPaid = paidInPeriod || settledLater || (calculatedPayout === 0);
        paidTime = (paidInPeriod || settledLater) && paidDate ? paidDate.toLocaleDateString('en-IN', { day: 'numeric', month: 'short' }) : '';
        paidAmount = paidInPeriod ? (safeNumber(r.payoutAmountPaid) || calculatedPayout) : calculatedPayout;
        currentPayable = 0; // Never allow live shift payout mutations from historical/multi-day audit views
        hasUnpaidBalance = false;
      }

      const deliveredCountVal = (isLiveShift && payoutSummary)
        ? safeNumber(payoutSummary.deliveredCount)
        : riderOrders.filter(o => String(o?.status || '').toLowerCase() === 'delivered').length;
      const undeliveredCountVal = (isLiveShift && payoutSummary)
        ? safeNumber(payoutSummary.undeliveredCount)
        : riderOrders.filter(o => String(o?.status || '').toLowerCase() === 'undelivered').length;
      const hasUnpaidPriorShift = (isLiveShift && payoutSummary) ? Boolean(payoutSummary.hasUnpaidPriorShift) : false;
      const priorUnpaidCount = (isLiveShift && payoutSummary) ? safeNumber(payoutSummary.priorUnpaidCount) : 0;
      const settlementsReady = Boolean(ownerHistoryLoaded || ownerSettlementsLoaded || dataService._hasLoadedFullOrderHistory || dataService._hasLoadedUnsettledSettlements);
      const needsHistSync = Boolean(isLiveShift && !settlementsReady && (!paidTs || paidTs < (Date.now() - 46 * 60 * 60 * 1000)));

      return {
        pin: riderPinStr,
        name: riderNameStr,
        initial: riderInitial,
        phone: riderPhone,
        vehicle: riderVehicle,
        upiVpa: (r.upiVpa || r.upi_vpa || '').trim(),
        deliveredCount: (isLiveShift && payoutSummary) ? safeNumber(payoutSummary.deliveredCount) : deliveredCountVal,
        undeliveredCount: undeliveredCountVal,
        hasUnpaidPriorShift,
        priorUnpaidCount,
        needsHistSync,
        kms: (isLiveShift && payoutSummary) ? safeNumber(payoutSummary.totalKms) : roundedKms,
        modelBadge,
        calculatedPayout: (isLiveShift && payoutSummary) ? safeNumber(payoutSummary.exactEarnings ?? payoutSummary.totalEarnings) : calculatedPayout,
        exactPayout: (isLiveShift && payoutSummary) ? safeNumber(payoutSummary.exactEarnings ?? payoutSummary.totalEarnings) : exactPayout,
        payoutBalance,
        hasUnpaidBalance,
        currentPayable,
        cashInHand,
        isPaid,
        isPaidToday: isPaid,
        paidTime,
        paidAmount,
        paidMethod: String(r.lastPayoutMethod || r.payoutMethodPref || r.payout_method_pref || 'cash').toLowerCase(),
        paidRef: r.lastPayoutRef || null
      };
    });

    const buildPayoutStatusBadge = (st) => {
      const priorBadgeLabel = st.hasUnpaidPriorShift
        ? `Unpaid (${st.priorUnpaidCount || 1} prior)`
        : 'Unpaid';
      const isLoadingHist = Boolean(ownerHistoryLoadPromise || ownerSettlementsLoadPromise);
      const isPaidViaUpi = st.paidMethod === 'upi_direct' || st.paidMethod === 'cashfree_upi' || st.paidMethod === 'upi';
      const paidMethodTag = isPaidViaUpi ? 'via UPI' : 'via Cash';
      const paidRefSuffix = st.paidRef ? ` • ${escapeHtml(st.paidRef)}` : '';
      return (st.isPaid && st.hasUnpaidBalance)
        ? `<span class="badge-payout-pending" style="background:#fef3c7; color:#d97706;"><i class="fa-solid fa-triangle-exclamation"></i> Partial (₹${formatInr(st.paidAmount)} ${paidMethodTag}, ₹${formatInr(st.currentPayable)} due)</span>`
        : (st.isPaid && (st.paidAmount > 0 || st.paidTime)
          ? `<span class="badge-payout-paid"><i class="fa-solid fa-circle-check"></i> Paid ₹${formatInr(st.paidAmount)} ${paidMethodTag}${st.paidTime ? ` (${st.paidTime})` : ''}${paidRefSuffix}</span>`
          : (st.needsHistSync && st.calculatedPayout === 0 && !st.hasUnpaidBalance
            ? `<span class="badge-payout-pending" style="background:#e0f2fe; color:#0369a1;"><i class="fa-solid fa-rotate ${isLoadingHist ? 'fa-spin' : ''}"></i> ${isLoadingHist ? 'Syncing prior shifts...' : 'Prior shifts unsynced'}</span>`
            : (st.calculatedPayout === 0 && !st.hasUnpaidBalance
              ? `<span class="badge-payout-paid" style="background:#f1f5f9; color:#64748b;"><i class="fa-solid fa-check"></i> Settled (₹0)</span>`
              : `<span class="badge-payout-pending"><i class="fa-regular fa-clock"></i> ${priorBadgeLabel}</span>`)));
    };

    const activeUpiPayoutMode = payoutConfig?.upiPayoutMode === 'cashfree_api' ? 'cashfree_api' : 'direct_upi';
    const minCashfreeUpi = (() => {
      const rawMin = payoutConfig?.minCashfreeUpiPayout;
      return (rawMin !== undefined && rawMin !== null && Number.isFinite(Number(rawMin)))
        ? Math.max(0, Math.round(Number(rawMin)))
        : (DEFAULT_PAYOUT_CONFIG.minCashfreeUpiPayout ?? 500);
    })();

    const buildCashfreeUpiPayoutBtn = (st, extraClass = '') => {
      const clsSuffix = extraClass ? ` ${extraClass}` : '';
      if (activeUpiPayoutMode === 'cashfree_api') {
        const isBelowMin = minCashfreeUpi > 0 && st.currentPayable < minCashfreeUpi;
        if (isBelowMin) {
          const remaining = Math.max(0, Math.round((minCashfreeUpi - st.currentPayable) * 100) / 100);
          return `<button type="button" class="btn-payout-upi is-below-min${clsSuffix}" data-upi-mode="cashfree_api" data-below-min="true" data-min-required="${minCashfreeUpi}" data-pin="${escapeHtml(st.pin)}" data-amount="${st.currentPayable}" data-name="${escapeHtml(st.name)}" data-phone="${escapeHtml(st.phone)}" title="Minimum ₹${formatInr(minCashfreeUpi)} required for Cashfree UPI Payout (₹${formatInr(remaining)} more due). Settle anytime in Cash."><i class="fa-solid fa-lock"></i> Min ₹${formatInr(minCashfreeUpi)}</button>`;
        }
        const cfAmtLabel = extraClass ? `UPI ₹${formatInr(st.currentPayable)}` : `UPI (₹${formatInr(st.currentPayable)})`;
        return `<button type="button" class="btn-payout-upi${clsSuffix}" data-upi-mode="cashfree_api" data-pin="${escapeHtml(st.pin)}" data-amount="${st.currentPayable}" data-name="${escapeHtml(st.name)}" data-phone="${escapeHtml(st.phone)}" title="Instant Transfer via Cashfree Payouts"><i class="fa-solid fa-bolt"></i> ${cfAmtLabel}</button>`;
      }

      // Direct Owner UPI QR / App Pay (₹0 Fee, Zero Minimum)
      if (!st.upiVpa) {
        return `<button type="button" class="btn-payout-upi is-missing-upi${clsSuffix}" data-upi-mode="direct_upi" data-missing-upi="true" data-pin="${escapeHtml(st.pin)}" data-amount="${st.currentPayable}" data-name="${escapeHtml(st.name)}" data-phone="${escapeHtml(st.phone)}" title="Add rider UPI ID to pay ₹${formatInr(st.currentPayable)} via Direct UPI QR (₹0 Fee)"><i class="fa-solid fa-plus"></i> Add UPI</button>`;
      }
      const amtLabel = extraClass ? `UPI ₹${formatInr(st.currentPayable)}` : `UPI (₹${formatInr(st.currentPayable)})`;
      return `<button type="button" class="btn-payout-upi is-direct-upi${clsSuffix}" data-upi-mode="direct_upi" data-upi-vpa="${escapeHtml(st.upiVpa)}" data-pin="${escapeHtml(st.pin)}" data-amount="${st.currentPayable}" data-name="${escapeHtml(st.name)}" data-phone="${escapeHtml(st.phone)}" title="Pay ₹${formatInr(st.currentPayable)} via Direct UPI QR / App (₹0 Fee)"><i class="fa-solid fa-qrcode"></i> ${amtLabel}</button>`;
    };

    const buildZeroBalanceActionBtn = (st, extraClass = '') => {
      const clsPrefix = extraClass ? `${extraClass} ` : '';
      if (st.needsHistSync) {
        const isLoading = Boolean(ownerHistoryLoadPromise || ownerSettlementsLoadPromise);
        return `<button type="button" class="btn-retry-payout-history btn-mark-payout-paid ${clsPrefix}" ${isLoading ? 'disabled style="opacity:0.7; cursor:wait;"' : 'style="background:#0284c7; color:#fff; cursor:pointer;"'}><i class="fa-solid fa-rotate ${isLoading ? 'fa-spin' : ''}"></i> ${isLoading ? 'Syncing...' : 'Sync History'}</button>`;
      }
      if (st.isPaid) {
        return `<button type="button" class="btn-mark-payout-paid ${clsPrefix}" disabled style="opacity:0.6; cursor:default;"><i class="fa-solid fa-check"></i> Paid</button>`;
      }
      return `<button type="button" class="btn-mark-payout-paid ${clsPrefix}" disabled style="opacity:0.6; cursor:default;"><i class="fa-solid fa-minus"></i> No Dues</button>`;
    };

    // Render Table
    if (tbody) {
      tbody.innerHTML = payoutList.map(st => {
        const statusBadge = buildPayoutStatusBadge(st);

        let actionBtn = '';
        if (activeInFlightPayoutPins && activeInFlightPayoutPins.has(st.pin)) {
          actionBtn = `<button type="button" class="btn-payout-upi" disabled style="opacity:0.7; cursor:wait;"><i class="fa-solid fa-spinner fa-spin"></i> Processing...</button>`;
        } else if (!isLiveShift) {
          actionBtn = st.isPaid
            ? `<button type="button" class="btn-mark-payout-paid" disabled style="opacity:0.6; cursor:default;"><i class="fa-solid fa-check"></i> Paid</button>`
            : `<button type="button" class="btn-mark-payout-paid" disabled style="opacity:0.6; cursor:default;"><i class="fa-solid fa-lock"></i> Switch to Today to Settle</button>`;
        } else if (st.hasUnpaidBalance) {
          actionBtn = `
            <div class="payout-actions-cell">
              <button type="button" class="btn-mark-payout-paid" data-pin="${escapeHtml(st.pin)}" data-amount="${st.currentPayable}" title="Mark Paid in Cash from Drawer">
                <i class="fa-solid fa-money-bill-wave"></i> Cash (₹${formatInr(st.currentPayable)})
              </button>
              ${buildCashfreeUpiPayoutBtn(st)}
            </div>
          `;
        } else {
          actionBtn = buildZeroBalanceActionBtn(st);
        }

        const returnedSubLabel = st.undeliveredCount > 0
          ? ` <span style="font-size:0.72rem; color:#d97706; font-weight:600;">(+${st.undeliveredCount} ret)</span>`
          : '';

        return `
          <tr>
            <td>
              <div class="rider-cell-meta">
                <div class="rider-avatar-bubble">${escapeHtml(st.initial)}</div>
                <div class="rider-name-box">
                  <span class="rider-name">${escapeHtml(st.name)}</span>
                  ${st.phone ? `<a href="tel:${sanitizePhone(st.phone)}" class="rider-phone-link"><i class="fa-solid fa-phone"></i> ${escapeHtml(st.phone)}</a>` : ''}
                  ${st.upiVpa ? `<span class="rider-upi-vpa"><i class="fa-solid fa-bolt"></i> ${escapeHtml(st.upiVpa)}</span>` : ''}
                </div>
              </div>
            </td>
            <td><span style="font-size:0.8rem; color:var(--owner-text-muted);">${escapeHtml(st.vehicle)}</span></td>
            <td class="text-center font-bold">${st.deliveredCount}${returnedSubLabel}</td>
            <td class="text-center font-bold" style="color: var(--owner-purple);"><span class="owner-km-chip"><i class="fa-solid fa-route"></i> ${st.kms} km</span></td>
            <td class="text-center">${st.modelBadge}</td>
            <td class="text-right num-purple owner-money-cell" style="font-weight: 800; font-size: 0.92rem;">₹${formatInr(st.calculatedPayout)}</td>
            <td class="text-right num-amber owner-money-cell" style="font-weight: 700;">₹${formatInr(st.cashInHand)}</td>
            <td class="text-center">${statusBadge}</td>
            <td class="text-center">${actionBtn}</td>
          </tr>
        `;
      }).join('');
    }

    // Render Mobile Cards (Collapsed by default, expandable on demand, with Call + Payout CTAs always visible)
    if (cardsContainer) {
      cardsContainer.innerHTML = payoutList.map(st => {
        const statusBadge = buildPayoutStatusBadge(st);

        const borderStyle = (st.isPaid && !st.hasUnpaidBalance)
          ? 'border-left: 4px solid #10B981;'
          : ((st.isPaid && st.hasUnpaidBalance) ? 'border-left: 4px solid #F59E0B;' : 'border-left: 4px solid #8B5CF6;');

        const cardKey = String(st.pin || st.name || '');
        const isExpanded = expandedPayoutPins.has(cardKey);
        const amountDisplay = st.hasUnpaidBalance
          ? `₹${formatInr(st.currentPayable)}`
          : `₹${formatInr(st.calculatedPayout)}`;

        const payoutActionButtons = (activeInFlightPayoutPins && activeInFlightPayoutPins.has(st.pin)) ? `
                <button type="button" class="btn-payout-upi oc-action-btn" disabled style="opacity:0.7; cursor:wait;">
                  <i class="fa-solid fa-spinner fa-spin"></i> Sending...
                </button>
              ` : (!isLiveShift ? (st.isPaid ? `
                <button type="button" class="btn-mark-payout-paid oc-action-btn" disabled style="opacity:0.6; cursor:default;">
                  <i class="fa-solid fa-check"></i> Paid
                </button>
              ` : `
                <button type="button" class="btn-mark-payout-paid oc-action-btn" disabled style="opacity:0.6; cursor:default;">
                  <i class="fa-solid fa-lock"></i> Switch to Today to Settle
                </button>
              `) : (st.hasUnpaidBalance ? `
                <div class="oc-payout-cta-pair">
                  <button type="button" class="btn-mark-payout-paid oc-action-btn" data-pin="${escapeHtml(st.pin)}" data-amount="${st.currentPayable}">
                    <i class="fa-solid fa-money-bill-wave"></i> Cash ₹${formatInr(st.currentPayable)}
                  </button>
                  ${buildCashfreeUpiPayoutBtn(st, 'oc-action-btn')}
                </div>
              ` : buildZeroBalanceActionBtn(st, 'oc-action-btn')));

        return `
          <div class="rider-card-mobile owner-collapsible-card oc-ultra-compact ${isExpanded ? 'is-expanded' : ''}" style="${borderStyle}">
            <div class="oc-summary-bar" data-card-pin="${escapeHtml(cardKey)}" role="button" tabindex="0" aria-expanded="${isExpanded}">
              <div class="rc-profile oc-compact-profile">
                <div class="rider-avatar-bubble">${escapeHtml(st.initial)}</div>
                <div class="oc-compact-meta">
                  <h4 class="rc-name">${escapeHtml(st.name)}</h4>
                </div>
              </div>
              <div class="oc-summary-right">
                <span class="oc-inline-amt ${st.hasUnpaidBalance ? 'has-payout-due' : 'is-clear'}">${amountDisplay}</span>
                <button type="button" class="btn-card-expand-toggle" aria-expanded="${isExpanded}" aria-label="${isExpanded ? 'Collapse payout details' : 'Expand payout details'}" title="View payout details">
                  <i class="fa-solid fa-chevron-down"></i>
                </button>
              </div>
            </div>

            <div class="oc-quick-actions-row">
              ${st.phone ? `<a href="tel:${sanitizePhone(st.phone)}" class="rc-call-btn oc-mini-call" title="Call ${escapeHtml(st.name)}"><i class="fa-solid fa-phone"></i> Call</a>` : '<span class="oc-no-phone">No phone</span>'}
              <div class="oc-quick-cta-right">${payoutActionButtons}</div>
            </div>

            <div class="oc-collapsible-body" ${isExpanded ? '' : 'hidden'}>
              <div class="oc-details-meta-row">
                <span class="rc-vehicle">${escapeHtml(st.vehicle)}</span>
                ${statusBadge}
              </div>
              ${st.upiVpa ? `<div class="oc-upi-chip" style="margin-top:6px;"><i class="fa-solid fa-bolt"></i> UPI: ${escapeHtml(st.upiVpa)}</div>` : ''}

              <div class="rc-metrics-grid" style="margin-top: 10px;">
                <div class="rc-metric">
                  <span class="rc-val">${st.deliveredCount}${st.undeliveredCount > 0 ? ` <small style="font-size:0.7em; color:#d97706;">(+${st.undeliveredCount} ret)</small>` : ''}</span>
                  <span class="rc-lbl">Delivered</span>
                </div>
                <div class="rc-metric">
                  <span class="rc-val" style="color: var(--owner-purple);">${st.kms} km</span>
                  <span class="rc-lbl">Road Run</span>
                </div>
                <div class="rc-metric">
                  <span class="rc-val" style="display:flex; justify-content:center;">${st.modelBadge}</span>
                  <span class="rc-lbl">Model</span>
                </div>
                <div class="rc-metric">
                  <span class="rc-val num-purple">₹${formatInr(st.calculatedPayout)}</span>
                  <span class="rc-lbl">${st.hasUnpaidPriorShift ? 'Pending Payout' : 'Day Payout'}</span>
                </div>
              </div>

              <div class="oc-details-foot">
                <span>COD Cash: <strong class="num-amber">₹${formatInr(st.cashInHand)}</strong></span>
              </div>
            </div>
          </div>
        `;
      }).join('');
      wireCollapsibleRiderCards(cardsContainer, expandedPayoutPins);
    }

    // Wire Retry History Sync buttons if history wasn't loaded yet
    document.querySelectorAll('.btn-retry-payout-history').forEach(btn => {
      btn.onclick = (e) => {
        e.stopPropagation();
        ensureOwnerSettlementOrdersLoaded(true).then(() => renderDashboard());
      };
    });

    // Wire Mark Paid in Cash button listeners (exclude Outside Corner settlement buttons)
    document.querySelectorAll('.btn-mark-payout-paid:not(.btn-mark-corner-paid)').forEach(btn => {
      btn.onclick = (e) => {
        e.stopPropagation();
        const pin = btn.getAttribute('data-pin');
        const amount = btn.getAttribute('data-amount');
        if (!pin || (activeInFlightPayoutPins && activeInFlightPayoutPins.has(pin))) return;
        const prevPayRider = (dataService.getRiders() || []).find(r => String(r?.pin || '').trim() === String(pin).trim());
        const prevPaidAtMs = Number(prevPayRider?.payoutPaidAt ?? prevPayRider?.payout_paid_at ?? 0) || 0;
        const cashSnapshotCutoffTs = getRiderMaxCompletedOrderTs(pin);
        const prevPayoutSnapshot = prevPayRider ? {
          payoutPaidAt: prevPayRider.payoutPaidAt ?? null,
          payoutAmountPaid: prevPayRider.payoutAmountPaid ?? 0,
          payoutMethodPref: prevPayRider.payoutMethodPref ?? 'cash',
          lastPayoutMethod: prevPayRider.lastPayoutMethod ?? prevPayRider.payoutMethodPref ?? 'cash',
          lastPayoutRef: prevPayRider.lastPayoutRef ?? null
        } : null;
        if (activeInFlightPayoutPins) activeInFlightPayoutPins.add(pin);
        const res = dataService.markRiderPayoutPaid(pin, amount, {
          method: 'cash',
          settledUntilTs: cashSnapshotCutoffTs,
          expectedLastPaidAt: prevPaidAtMs
        });
        if (res && res.success) {
          const riderName = res.rider?.name || 'Rider';
          showToast(`💵 Cash payout of ₹${Number(amount || 0).toLocaleString('en-IN')} marked as paid to ${riderName}!`, 'success');
          renderDashboard();
          if (res.serverPromise && typeof res.serverPromise.catch === 'function') {
            res.serverPromise.catch(async (err) => {
              rollbackLocalRiderPayout(pin, prevPayoutSnapshot, Number(res.paidAt) || 0);
              showToast(`⚠️ Server failed to save payout for ${riderName}: ${err?.message || 'Network error'}. Syncing latest state...`, 'error');
              if (typeof dataService.syncRidersFromSupabase === 'function') {
                await dataService.syncRidersFromSupabase(true).catch(() => {});
              }
              renderDashboard();
            }).finally(() => {
              if (activeInFlightPayoutPins) activeInFlightPayoutPins.delete(pin);
            });
          } else if (activeInFlightPayoutPins) {
            activeInFlightPayoutPins.delete(pin);
          }
        } else if (activeInFlightPayoutPins) {
          activeInFlightPayoutPins.delete(pin);
        }
      };
    });

    // Wire UPI Payout button listeners (Direct UPI QR/App or optional Cashfree Payouts V2)
    document.querySelectorAll('.btn-payout-upi').forEach(btn => {
      btn.onclick = async (e) => {
        e.stopPropagation();
        const pin = btn.getAttribute('data-pin');
        const amount = Number(btn.getAttribute('data-amount')) || 0;
        const name = btn.getAttribute('data-name') || 'Delivery Partner';
        const phone = btn.getAttribute('data-phone') || '';
        const upiMode = btn.getAttribute('data-upi-mode') || activeUpiPayoutMode || 'direct_upi';
        if (!pin || amount <= 0 || (activeInFlightPayoutPins && activeInFlightPayoutPins.has(pin))) return;

        if (upiMode === 'cashfree_api' && btn.getAttribute('data-below-min') === 'true') {
          const minReq = Number(btn.getAttribute('data-min-required')) || minCashfreeUpi || 500;
          const remaining = Math.max(0, Math.round((minReq - amount) * 100) / 100);
          showToast(
            `⏳ Minimum ₹${formatInr(minReq)} required for Cashfree UPI Payout (currently ₹${formatInr(amount)} — ₹${formatInr(remaining)} more needed). You can settle anytime via Cash.`,
            'info'
          );
          return;
        }

        const rd = (typeof dataService !== 'undefined' && dataService.getRiderByPin) ? dataService.getRiderByPin(pin) : null;
        let targetUpi = (rd && (rd.upiVpa || rd.upi_vpa))
          ? String(rd.upiVpa || rd.upi_vpa).trim()
          : String(btn.getAttribute('data-upi-vpa') || '').trim();

        if (!targetUpi) {
          const cleanDigits = String(phone || '').replace(/\D/g, '').slice(-10);
          const promptDefault = cleanDigits.length === 10 ? `${cleanDigits}@ybl` : '';
          const entered = prompt(`📱 Rider ${name} does not have a UPI ID saved.\n\nEnter their PhonePe, Google Pay, or Paytm UPI ID (or tap Cancel to pay in Cash):`, promptDefault);
          if (!entered || !entered.trim()) {
            return;
          }
          const cleanEntered = entered.trim();
          if (!/^[^\s@]{2,}@[^\s@]{2,}$/.test(cleanEntered)) {
            showToast('⚠️ Invalid UPI ID format (expected e.g. 9876543210@ybl).', 'warning');
            return;
          }
          targetUpi = cleanEntered;
          if (rd) {
            rd.upiVpa = targetUpi;
            rd.upi_vpa = targetUpi;
            const { status: _preserveServerStatus, ...safeRd } = rd;
            dataService.saveOrUpdateRiderAsync({ ...safeRd, upiVpa: targetUpi, upi_vpa: targetUpi }).catch(err => {
              console.warn('[OwnerPayout] Failed to persist rider UPI VPA:', err);
            });
          }
        }

        const prevPaidAtMs = Number(rd?.payoutPaidAt ?? rd?.payout_paid_at ?? 0) || 0;

        // Default Mode: Direct Owner UPI QR & App Intent (₹0 Fee, Zero Minimum)
        if (upiMode !== 'cashfree_api') {
          await openDirectUpiPayoutModal({
            pin,
            name,
            phone,
            amount,
            upiVpa: targetUpi,
            prevPaidAtMs
          });
          return;
        }

        // Optional Cashfree Payouts V2 API Mode (requires Business PAN & Cashfree Payout secrets)
        const cashfreeSnapshotCutoffTs = getRiderMaxCompletedOrderTs(pin) || Date.now();
        const prevPayoutSnapshot = rd ? {
          payoutPaidAt: rd.payoutPaidAt ?? rd.payout_paid_at ?? null,
          payoutAmountPaid: rd.payoutAmountPaid ?? rd.payout_amount_paid ?? 0,
          payoutMethodPref: rd.payoutMethodPref ?? rd.payout_method_pref ?? 'cash',
          lastPayoutMethod: rd.lastPayoutMethod ?? rd.payoutMethodPref ?? rd.payout_method_pref ?? 'cash',
          lastPayoutRef: rd.lastPayoutRef ?? null
        } : null;

        const confirmed = confirm(`⚡ Initiate Cashfree Instant UPI Payout of ₹${amount.toLocaleString('en-IN')} to ${name}?\n\nTarget UPI VPA: ${targetUpi}`);
        if (!confirmed) return;

        if (activeInFlightPayoutPins) activeInFlightPayoutPins.add(pin);
        btn.disabled = true;
        btn.innerHTML = `<i class="fa-solid fa-spinner fa-spin"></i> Sending...`;

        const resolvedUpiForBatch = targetUpi || (function() {
          const rdObj = (typeof dataService !== 'undefined' && dataService.getRiderByPin) ? dataService.getRiderByPin(pin) : null;
          if (rdObj && rdObj.upiVpa && String(rdObj.upiVpa).trim()) return String(rdObj.upiVpa).trim();
          const cleanDigits = String(phone || '').replace(/\D/g, '').slice(-10);
          return cleanDigits.length === 10 ? `${cleanDigits}@upi` : `${pin}@upi`;
        })();
        const batchKey = `${pin}_${prevPaidAtMs}_${Math.round(amount * 100)}_${resolvedUpiForBatch.toLowerCase()}`;
        const retryNonce = pendingCashfreeTransferRetryNonce.get(batchKey) || 0;
        const deterministicTransferId = buildDeterministicPayoutTransferId(pin, prevPaidAtMs, amount, resolvedUpiForBatch, retryNonce);

        try {
          const token = (typeof ensureAdminToken === 'function')
            ? await ensureAdminToken('owner')
            : (sessionStorage.getItem('quickbite_owner_token') || sessionStorage.getItem('quickbite_admin_token') || '');

          const resp = await fetch('/api/cashfree-payout', {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              'Authorization': `Bearer ${token || ''}`,
              'x-admin-token': token || ''
            },
            body: JSON.stringify({
              riderPin: pin,
              transferId: deterministicTransferId,
              expectedLastPaidAt: prevPaidAtMs,
              settledUntilTs: cashfreeSnapshotCutoffTs,
              amount,
              phone,
              name,
              upiVpa: resolvedUpiForBatch
            })
          });
          const res = await resp.json().catch(() => null);
          if (resp.ok && res && res.success && (res.status === 'SUCCESS' || res.status === 'RECEIVED' || res.status === 'PENDING' || !res.status)) {
            pendingCashfreeTransferRetryNonce.delete(batchKey);
            if (res.casConflict) {
              if (typeof dataService.syncRidersFromSupabase === 'function') {
                await dataService.syncRidersFromSupabase(true).catch(() => {});
              }
              renderDashboard();
              showToast(`⚠️ Cashfree transfer sent for ${name}, but rider settlement state changed concurrently. Dashboard refreshed.`, 'warning');
              return;
            }
            const payRes = dataService.markRiderPayoutPaid(pin, amount, {
              method: 'cashfree_upi',
              utr: res.utr || '',
              upiVpa: resolvedUpiForBatch,
              settledUntilTs: res.settledUntilTs || cashfreeSnapshotCutoffTs,
              expectedLastPaidAt: prevPaidAtMs,
              ...(res.serverSaved && Number(res.paidAt) > 0 ? { prePersistedPaidAt: Number(res.paidAt) } : {})
            });
            if (!payRes || !payRes.success) {
              throw new Error('Could not locate rider record for settlement.');
            }
            const optimisticPaidAt = Number(payRes.paidAt) || 0;
            if (payRes.serverPromise && typeof payRes.serverPromise.then === 'function') {
              try {
                await payRes.serverPromise;
              } catch (persistErr) {
                rollbackLocalRiderPayout(pin, prevPayoutSnapshot, optimisticPaidAt);
                if (typeof dataService.syncRidersFromSupabase === 'function') {
                  await dataService.syncRidersFromSupabase(true).catch(() => {});
                }
                renderDashboard();
                throw persistErr;
              }
            }
            const postBalance = (typeof dataService.getRiderPayoutSummary === 'function')
              ? (Number(dataService.getRiderPayoutSummary(pin)?.payoutBalance) || 0)
              : 0;
            const refTag = res.utr ? ` (UTR: ${res.utr})` : (res.transferId ? ` (Ref: ${res.transferId})` : '');
            const isPending = res.status === 'PENDING' || res.status === 'RECEIVED';
            playNotificationSound('payout_received');
            triggerDeviceVibration([120, 60, 180]);
            flashTabTitle(isPending ? '⏳ PAYOUT INITIATED' : '⚡ PAYOUT COMPLETED');
            if (postBalance > 0) {
              showToast(
                `⚡ Cashfree payout of ₹${amount.toLocaleString('en-IN')} sent${refTag}. ${name} completed a new delivery during confirmation — ₹${postBalance.toLocaleString('en-IN')} still due.`,
                'info'
              );
            } else {
              showToast(
                isPending
                  ? `⏳ Cashfree Payout of ₹${amount.toLocaleString('en-IN')} initiated to ${name}${refTag}. Bank status syncs automatically.`
                  : `⚡ Instant Payout of ₹${amount.toLocaleString('en-IN')} sent to ${name} via Cashfree${refTag}!`,
                'success'
              );
            }
            sendSystemNotification({
              title: isPending ? '⏳ Cashfree Payout Processing' : '⚡ Instant Payout Executed',
              body: `₹${amount.toLocaleString('en-IN')} ${isPending ? 'initiated' : 'transferred'} to ${name} via Cashfree UPI${refTag}.`,
              tag: `owner-payout-${pin}`,
              data: { url: '/owner.html' }
            });
            renderDashboard();
          } else {
            const isTransientReachError = String(res?.message || '').toLowerCase().includes('unreachable');
            if ((resp.status === 400 || resp.status === 404 || (res?.error === 'Payout Failed' && !isTransientReachError))) {
              pendingCashfreeTransferRetryNonce.set(batchKey, retryNonce + 1);
            }
            throw new Error(res?.message || res?.error || `Payout transfer failed (HTTP ${resp.status})`);
          }
        } catch (err) {
          console.error('[OwnerPayout] Instant transfer error:', err);
          showToast(`❌ Cashfree payout failed: ${err.message || 'Transfer could not be completed'}`, 'error');
        } finally {
          if (activeInFlightPayoutPins) activeInFlightPayoutPins.delete(pin);
          btn.disabled = false;
          renderDashboard();
        }
      };
    });
  } catch (err) {
    console.error('[Owner] renderKmPayoutsView failed:', err);
    if (tbody) {
      tbody.innerHTML = `
        <tr>
          <td colspan="9" style="text-align: center; padding: 28px 16px; color: var(--owner-text-muted);">
            <i class="fa-solid fa-triangle-exclamation" style="color: #F59E0B; font-size: 1.4rem; margin-bottom: 6px; display: block;"></i>
            Unable to load payout records. Tap Refresh to retry.
          </td>
        </tr>
      `;
    }
    if (cardsContainer) {
      cardsContainer.innerHTML = `
        <div class="owner-empty-card" style="grid-column: 1 / -1;">
          <i class="fa-solid fa-triangle-exclamation" style="color: #F59E0B;"></i>
          <p>Unable to load payout records. Tap Refresh to retry.</p>
        </div>
      `;
    }
  }
}

function printExecutiveReport() {
  const bounds = getPeriodDateBounds(currentPeriod);
  const orders = getFilteredOrders();
  const printContainer = document.getElementById('print-report-container');
  if (!printContainer) return;

  let totalRev = 0;
  let codRev = 0;
  let onlineRev = 0;
  let deliveredCount = 0;
  let totalKms = 0;

  orders.forEach(o => {
    if (String(o.status).toLowerCase() === 'delivered') {
      deliveredCount++;
      const num = Number(String(o.total || '0').replace(/[^0-9.]/g, '')) || 0;
      totalRev += num;
      const isOnline = isOnlineOrderPayment(o);
      if (isOnline) onlineRev += num;
      else codRev += num;

      const dist = Number(o.addressDetails?.distanceKm || o.distance_km || o.distanceKm || 0);
      totalKms += dist;
    }
  });

  // Render fleet table to ensure fresh DOM elements before cloning
  try { renderRiderFleetTable(orders); } catch {}

  // Sanitize Delivery Boys table for paper print: strip secret login PINs and interactive buttons
  let printRiderTableHtml = '';
  const originalTable = document.getElementById('owner-rider-table');
  if (originalTable) {
    const tableClone = originalTable.cloneNode(true);
    tableClone.querySelectorAll('tr').forEach(row => {
      const ths = Array.from(row.querySelectorAll('th'));
      const tds = Array.from(row.querySelectorAll('td'));
      if (ths.length >= 11) {
        ths[10]?.remove(); // Remove Actions column
        ths[2]?.remove();  // Remove Login PIN column
      } else if (ths.length > 0) {
        ths.forEach(th => {
          const txt = th.textContent.toLowerCase();
          if (txt.includes('pin') || txt.includes('action')) th.remove();
        });
      }
      if (tds.length >= 11) {
        tds[10]?.remove(); // Remove Action buttons
        tds[2]?.remove();  // Remove Secret Login PIN
      } else if (tds.length > 0) {
        tds.forEach(td => {
          if (td.querySelector('.badge-rider-pin-table, .badge-rider-pin, .rc-action-btn-group, button')) {
            td.remove();
          }
        });
      }
    });
    tableClone.querySelectorAll('button, .rc-action-btn-group').forEach(el => el.remove());
    printRiderTableHtml = tableClone.outerHTML;
  }

  printContainer.innerHTML = `
    <div style="padding: 24px; font-family: sans-serif; color: #000; background: #FFF;">
      <div style="border-bottom: 2px solid #000; padding-bottom: 12px; margin-bottom: 16px;">
        <h1 style="margin: 0; font-size: 1.6rem;">👑 SMM TAJ IMPERIA</h1>
        <h3 style="margin: 4px 0 0 0; font-size: 1.1rem; color: #333;">Executive Financial & Fleet Audit Statement</h3>
        <p style="margin: 4px 0 0 0; font-size: 0.85rem; color: #666;">Generated on: ${new Date().toLocaleString('en-IN')} • Period: ${escapeHtml(bounds.label)}</p>
      </div>

      <div style="display: flex; gap: 20px; margin-bottom: 20px;">
        <div style="flex: 1; border: 1px solid #CCC; padding: 12px; border-radius: 6px;">
          <strong style="display: block; font-size: 0.8rem; color: #666;">TOTAL REVENUE</strong>
          <span style="font-size: 1.4rem; font-weight: bold;">₹${totalRev.toLocaleString('en-IN')}</span>
          <div style="font-size: 0.75rem; color: #444;">${deliveredCount} orders delivered</div>
        </div>
        <div style="flex: 1; border: 1px solid #CCC; padding: 12px; border-radius: 6px;">
          <strong style="display: block; font-size: 0.8rem; color: #666;">COD CASH IN HAND</strong>
          <span style="font-size: 1.4rem; font-weight: bold;">₹${codRev.toLocaleString('en-IN')}</span>
          <div style="font-size: 0.75rem; color: #444;">Physical Cash Collected</div>
        </div>
        <div style="flex: 1; border: 1px solid #CCC; padding: 12px; border-radius: 6px;">
          <strong style="display: block; font-size: 0.8rem; color: #666;">ONLINE PAYOUTS</strong>
          <span style="font-size: 1.4rem; font-weight: bold;">₹${onlineRev.toLocaleString('en-IN')}</span>
          <div style="font-size: 0.75rem; color: #444;">Direct to Bank Account</div>
        </div>
        <div style="flex: 1; border: 1px solid #CCC; padding: 12px; border-radius: 6px;">
          <strong style="display: block; font-size: 0.8rem; color: #666;">FLEET KILOMETERS</strong>
          <span style="font-size: 1.4rem; font-weight: bold;">${totalKms.toFixed(1)} km</span>
          <div style="font-size: 0.75rem; color: #444;">Road Distance Traveled</div>
        </div>
      </div>

      <div style="margin-top: 24px;">
        <h4 style="margin: 0 0 8px 0;">Delivery Boys Settlement Summary</h4>
        ${printRiderTableHtml}
      </div>

      <div style="margin-top: 40px; display: flex; justify-content: space-between; font-size: 0.85rem; color: #555;">
        <div>Prepared by: Executive Analytics Engine</div>
        <div style="border-top: 1px solid #000; width: 200px; text-align: center; padding-top: 4px;">Proprietor / Owner Signature</div>
      </div>
    </div>
  `;

  window.print();
  const cleanupPrint = () => {
    if (printContainer) printContainer.innerHTML = '';
  };
  window.addEventListener('afterprint', cleanupPrint, { once: true });
  setTimeout(cleanupPrint, 3000);
}

/**
 * Neutralizes CSV Formula Injection (CWE-1236).
 * Any cell value starting with =, +, -, @, \t, or \r is prefixed with a single quote (')
 * to force spreadsheet programs (Excel, Calc, Sheets) to treat it strictly as text.
 */
export function sanitizeCsvCell(val) {
  if (val === null || val === undefined) return '""';
  let str = String(val);
  const trimmed = str.trim();
  const firstRaw = str.charAt(0);
  const firstTrimmed = trimmed.charAt(0);
  if (firstRaw === '\t' || firstRaw === '\r' || firstTrimmed === '=' || firstTrimmed === '+' || firstTrimmed === '-' || firstTrimmed === '@') {
    str = "'" + str;
  }
  return `"${str.replace(/"/g, '""')}"`;
}

function exportOrdersToCSV() {
  const bounds = getPeriodDateBounds(currentPeriod);
  const orders = getFilteredOrders();

  const headers = [
    'Order ID',
    'Date',
    'Time',
    'Customer Name',
    'Phone',
    'Address',
    'Road Distance (KM)',
    'Payment Method',
    'Total Amount (INR)',
    'Order Status',
    'Assigned Delivery Boy',
    'Items Summary'
  ];

  const rows = orders.map(o => {
    const cleanId = formatDisplayOrderId(o.id, o.pickupCode);
    const dateObj = o.createdAt ? new Date(o.createdAt) : new Date();
    const dateStr = dateObj.toLocaleDateString('en-IN');
    const timeStr = dateObj.toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit', hour12: true });

    const dist = Number(o.addressDetails?.distanceKm || o.distance_km || o.distanceKm || 0).toFixed(1);
    const payment = String(o.paymentMethod || o.payment_method || 'COD');
    const rawTotal = Number(String(o.total || '0').replace(/[^0-9.]/g, '')) || 0;
    const status = String(o.status || 'pending');
    const items = Array.isArray(o.items) ? o.items : [];
    const itemsSummary = items.map(it => `${it.quantity || 1}x ${it.name}`).join('; ');

    return [
      sanitizeCsvCell(cleanId),
      sanitizeCsvCell(dateStr),
      sanitizeCsvCell(timeStr),
      sanitizeCsvCell(o.customerName || o.customer_name || 'Customer'),
      sanitizeCsvCell(extractPhoneFromOrder(o) || ''),
      sanitizeCsvCell(cleanDeliveryAddress(o.deliveryAddress || o.delivery_address || '')),
      sanitizeCsvCell(dist),
      sanitizeCsvCell(payment),
      sanitizeCsvCell(rawTotal),
      sanitizeCsvCell(status),
      sanitizeCsvCell(o.assignedRiderName || 'Unassigned'),
      sanitizeCsvCell(itemsSummary)
    ].join(',');
  });

  const csvText = [headers.join(','), ...rows].join('\n');
  const blob = new Blob([csvText], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.setAttribute('href', url);
  link.setAttribute('download', `SMM_Taj_Imperia_Financial_Report_${currentPeriod}_${new Date().toISOString().split('T')[0]}.csv`);
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

// ==============================================================
// 12. SALES CALENDAR & HISTORICAL FINANCIAL AUDIT (READ-ONLY)
// ==============================================================

/**
 * Returns formatted Date string YYYY-MM-DD in local time
 */
export function toLocalDateKey(date) {
  if (!date) return '';
  const d = new Date(date);
  const year = d.getFullYear();
  const month = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

/**
 * Returns whether two Date objects represent the same calendar day
 */
export function isSameCalendarDay(d1, d2) {
  if (!d1 || !d2) return false;
  return d1.getFullYear() === d2.getFullYear() &&
         d1.getMonth() === d2.getMonth() &&
         d1.getDate() === d2.getDate();
}

/**
 * Initializes the Sales Calendar & Audit Reports module
 */
function initCalendarReportsView() {
  const today = new Date();
  calCurrentYear = today.getFullYear();
  calCurrentMonth = today.getMonth();
  calSelectedDate = new Date(today.getFullYear(), today.getMonth(), today.getDate());
  calRangeStart = new Date(today.getFullYear(), today.getMonth(), today.getDate());
  calRangeEnd = new Date(today.getFullYear(), today.getMonth(), today.getDate());

  // Calendar Collapsible Panel Toggle
  const toggleCalPanel = (forceState) => {
    const wrapper = document.getElementById('owner-calendar-collapsible-wrapper');
    const bar = document.getElementById('calendar-compact-bar');
    if (!wrapper) return;
    const isCurrentlyOpen = wrapper.style.display !== 'none';
    const nextState = forceState !== undefined ? forceState : !isCurrentlyOpen;
    wrapper.style.display = nextState ? 'block' : 'none';
    if (bar) {
      if (nextState) bar.classList.add('is-open');
      else bar.classList.remove('is-open');
    }
    if (nextState) {
      ownerBackNav.pushStep('owner-calendar-wrapper', () => toggleCalPanel(false));
      renderCalendarMonth(calCurrentYear, calCurrentMonth);
    } else {
      ownerBackNav.removeStep('owner-calendar-wrapper');
    }
  };

  const btnToggleBar = document.getElementById('btn-toggle-calendar-panel');
  if (btnToggleBar) {
    btnToggleBar.addEventListener('click', () => toggleCalPanel());
  }

  const btnDoneCal = document.getElementById('btn-done-calendar');
  if (btnDoneCal) {
    btnDoneCal.addEventListener('click', () => toggleCalPanel(false));
  }

  const btnDoneCalTop = document.getElementById('btn-done-calendar-top');
  if (btnDoneCalTop) {
    btnDoneCalTop.addEventListener('click', () => toggleCalPanel(false));
  }

  // Accordion Dropdown Bars Toggle
  const setupAccordion = (toggleId, bodyId, containerId) => {
    const toggle = document.getElementById(toggleId);
    const body = document.getElementById(bodyId);
    const container = document.getElementById(containerId);
    if (!toggle || !body) return;

    toggle.addEventListener('click', () => {
      const isCurrentlyOpen = body.style.display !== 'none';
      body.style.display = isCurrentlyOpen ? 'none' : 'block';
      if (container) {
        if (isCurrentlyOpen) container.classList.remove('is-open');
        else container.classList.add('is-open');
      }
      toggle.setAttribute('aria-expanded', isCurrentlyOpen ? 'false' : 'true');
    });
  };

  setupAccordion('rep-bar-riders-toggle', 'rep-body-riders', 'report-section-riders');
  setupAccordion('rep-bar-dishes-toggle', 'rep-body-dishes', 'report-section-dishes');
  setupAccordion('rep-bar-orders-toggle', 'rep-body-orders', 'report-section-orders');

  // Mode buttons
  const btnModeSingle = document.getElementById('btn-cal-mode-single');
  const btnModeRange = document.getElementById('btn-cal-mode-range');
  const endGroup = document.getElementById('report-input-end-group');

  if (btnModeSingle) {
    btnModeSingle.addEventListener('click', () => {
      calMode = 'single';
      btnModeSingle.classList.add('active');
      if (btnModeRange) btnModeRange.classList.remove('active');
      if (endGroup) endGroup.style.display = 'none';
      renderCalendarMonth(calCurrentYear, calCurrentMonth);
      renderReportsView();
    });
  }

  if (btnModeRange) {
    btnModeRange.addEventListener('click', () => {
      calMode = 'range';
      btnModeRange.classList.add('active');
      if (btnModeSingle) btnModeSingle.classList.remove('active');
      if (endGroup) endGroup.style.display = 'flex';
      renderCalendarMonth(calCurrentYear, calCurrentMonth);
      renderReportsView();
    });
  }

  // Month navigation
  const btnPrev = document.getElementById('btn-cal-prev');
  const btnNext = document.getElementById('btn-cal-next');
  const btnJumpToday = document.getElementById('btn-cal-jump-today');

  if (btnPrev) {
    btnPrev.addEventListener('click', () => {
      calCurrentMonth--;
      if (calCurrentMonth < 0) {
        calCurrentMonth = 11;
        calCurrentYear--;
      }
      renderCalendarMonth(calCurrentYear, calCurrentMonth);
    });
  }

  if (btnNext) {
    btnNext.addEventListener('click', () => {
      const now = new Date();
      if (calCurrentYear < now.getFullYear() || (calCurrentYear === now.getFullYear() && calCurrentMonth < now.getMonth())) {
        calCurrentMonth++;
        if (calCurrentMonth > 11) {
          calCurrentMonth = 0;
          calCurrentYear++;
        }
        renderCalendarMonth(calCurrentYear, calCurrentMonth);
      } else {
        showToast('Future dates cannot be selected for historical audits', 'info');
      }
    });
  }

  if (btnJumpToday) {
    btnJumpToday.addEventListener('click', () => {
      calIsAllTimePreset = false;
      const now = new Date();
      calCurrentYear = now.getFullYear();
      calCurrentMonth = now.getMonth();
      calSelectedDate = new Date(now.getFullYear(), now.getMonth(), now.getDate());
      calRangeStart = new Date(now.getFullYear(), now.getMonth(), now.getDate());
      calRangeEnd = new Date(now.getFullYear(), now.getMonth(), now.getDate());
      renderCalendarMonth(calCurrentYear, calCurrentMonth);
      renderReportsView();
    });
  }

  // 4-Channel Report Switcher Bars (All | Delivery | Dine-In | Parcel — 100% Read-Only)
  const channelBars = document.getElementById('report-channel-bars');
  if (channelBars) {
    channelBars.addEventListener('click', (e) => {
      const btn = e.target.closest('.report-channel-bar');
      if (!btn) return;
      reportChannelFilter = normalizeReportChannel(btn.getAttribute('data-rep-channel') || 'all');
      renderReportsView();
    });
  }

  // Quick Preset Pills
  const presetsContainer = document.getElementById('calendar-presets-pills');
  if (presetsContainer) {
    presetsContainer.addEventListener('click', (e) => {
      const btn = e.target.closest('.cal-preset-pill');
      if (!btn) return;
      presetsContainer.querySelectorAll('.cal-preset-pill').forEach(p => p.classList.remove('active'));
      btn.classList.add('active');

      const preset = btn.getAttribute('data-preset');
      applyCalendarPreset(preset);
    });
  }

  // Direct Date input apply
  const btnApplyDirect = document.getElementById('btn-cal-apply-direct');
  const inputStart = document.getElementById('report-input-start');
  const inputEnd = document.getElementById('report-input-end');

  if (inputStart) inputStart.value = toLocalDateKey(calSelectedDate);
  if (inputEnd) inputEnd.value = toLocalDateKey(calSelectedDate);

  if (btnApplyDirect) {
    btnApplyDirect.addEventListener('click', () => {
      if (!inputStart || !inputStart.value) return;
      const parsedStart = new Date(inputStart.value + 'T00:00:00');
      if (isNaN(parsedStart.getTime())) return;
      calIsAllTimePreset = false;

      if (calMode === 'single') {
        calSelectedDate = parsedStart;
        calCurrentYear = parsedStart.getFullYear();
        calCurrentMonth = parsedStart.getMonth();
      } else {
        const parsedEnd = (inputEnd && inputEnd.value) ? new Date(inputEnd.value + 'T23:59:59') : new Date(inputStart.value + 'T23:59:59');
        if (parsedStart <= parsedEnd) {
          calRangeStart = parsedStart;
          calRangeEnd = parsedEnd;
        } else {
          calRangeStart = parsedEnd;
          calRangeEnd = parsedStart;
        }
        calCurrentYear = calRangeEnd.getFullYear();
        calCurrentMonth = calRangeEnd.getMonth();
      }
      renderCalendarMonth(calCurrentYear, calCurrentMonth);
      renderReportsView();
    });
  }

  // Print & CSV buttons
  const btnPrintCal = document.getElementById('btn-print-calendar-report');
  if (btnPrintCal) {
    btnPrintCal.addEventListener('click', () => printCalendarReport());
  }

  const btnExportCal = document.getElementById('btn-export-calendar-csv');
  if (btnExportCal) {
    btnExportCal.addEventListener('click', () => exportCalendarReportCSV());
  }

  // Sync to Overview Button
  const btnSyncOverview = document.getElementById('btn-sync-to-overview');
  if (btnSyncOverview) {
    btnSyncOverview.addEventListener('click', () => {
      const bounds = getCalendarReportDateBounds();
      customStartDate = bounds.start;
      customEndDate = bounds.end;
      currentPeriod = 'custom';

      const pillsContainer = document.getElementById('owner-period-pills');
      if (pillsContainer) {
        pillsContainer.querySelectorAll('.period-pill').forEach(p => p.classList.remove('active'));
        const customPill = document.getElementById('btn-period-custom');
        if (customPill) customPill.classList.add('active');
      }

      switchOwnerView('view-overview');
      showToast(`Filter applied across all tabs: ${bounds.label}`, 'success');
    });
  }

  // Search input in report
  const searchInput = document.getElementById('report-orders-search');
  if (searchInput) {
    searchInput.addEventListener('input', (e) => {
      reportOrderSearchQuery = (e.target.value || '').trim().toLowerCase();
      renderReportOrdersTable();
    });
  }

  // Status pills in report
  const statusPills = document.getElementById('report-status-pills');
  if (statusPills) {
    statusPills.addEventListener('click', (e) => {
      const btn = e.target.closest('.order-filter-pill');
      if (!btn) return;
      statusPills.querySelectorAll('.order-filter-pill').forEach(p => p.classList.remove('active'));
      btn.classList.add('active');
      reportStatusFilter = btn.getAttribute('data-rep-status') || 'all';
      renderReportOrdersTable();
    });
  }

  // Initial render of month and report
  renderCalendarMonth(calCurrentYear, calCurrentMonth);
  renderReportsView();
}

/**
 * Handles preset clicks on the calendar widget
 */
function applyCalendarPreset(preset) {
  const now = new Date();
  const btnModeSingle = document.getElementById('btn-cal-mode-single');
  const btnModeRange = document.getElementById('btn-cal-mode-range');
  const endGroup = document.getElementById('report-input-end-group');

  if (preset === 'today') {
    calIsAllTimePreset = false;
    calMode = 'single';
    if (btnModeSingle) btnModeSingle.classList.add('active');
    if (btnModeRange) btnModeRange.classList.remove('active');
    if (endGroup) endGroup.style.display = 'none';
    calSelectedDate = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    calCurrentYear = now.getFullYear();
    calCurrentMonth = now.getMonth();
  } else if (preset === 'yesterday') {
    calIsAllTimePreset = false;
    calMode = 'single';
    if (btnModeSingle) btnModeSingle.classList.add('active');
    if (btnModeRange) btnModeRange.classList.remove('active');
    if (endGroup) endGroup.style.display = 'none';
    const yest = new Date(now);
    yest.setDate(yest.getDate() - 1);
    calSelectedDate = new Date(yest.getFullYear(), yest.getMonth(), yest.getDate());
    calCurrentYear = yest.getFullYear();
    calCurrentMonth = yest.getMonth();
  } else if (preset === 'last7') {
    calIsAllTimePreset = false;
    calMode = 'range';
    if (btnModeRange) btnModeRange.classList.add('active');
    if (btnModeSingle) btnModeSingle.classList.remove('active');
    if (endGroup) endGroup.style.display = 'flex';
    calRangeEnd = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    calRangeStart = new Date(now.getTime() - 6 * 24 * 60 * 60 * 1000);
    calRangeStart = new Date(calRangeStart.getFullYear(), calRangeStart.getMonth(), calRangeStart.getDate());
    calCurrentYear = now.getFullYear();
    calCurrentMonth = now.getMonth();
  } else if (preset === 'thismonth') {
    calIsAllTimePreset = false;
    calMode = 'range';
    if (btnModeRange) btnModeRange.classList.add('active');
    if (btnModeSingle) btnModeSingle.classList.remove('active');
    if (endGroup) endGroup.style.display = 'flex';
    calRangeStart = new Date(now.getFullYear(), now.getMonth(), 1);
    calRangeEnd = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    calCurrentYear = now.getFullYear();
    calCurrentMonth = now.getMonth();
  } else if (preset === 'lastmonth') {
    calIsAllTimePreset = false;
    calMode = 'range';
    if (btnModeRange) btnModeRange.classList.add('active');
    if (btnModeSingle) btnModeSingle.classList.remove('active');
    if (endGroup) endGroup.style.display = 'flex';
    const lastMonthEnd = new Date(now.getFullYear(), now.getMonth(), 0);
    const lastMonthStart = new Date(lastMonthEnd.getFullYear(), lastMonthEnd.getMonth(), 1);
    calRangeStart = lastMonthStart;
    calRangeEnd = lastMonthEnd;
    calCurrentYear = lastMonthStart.getFullYear();
    calCurrentMonth = lastMonthStart.getMonth();
  } else if (preset === 'all') {
    calIsAllTimePreset = true;
    calMode = 'range';
    if (btnModeRange) btnModeRange.classList.add('active');
    if (btnModeSingle) btnModeSingle.classList.remove('active');
    if (endGroup) endGroup.style.display = 'flex';
    calRangeStart = new Date(2025, 0, 1);
    calRangeEnd = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    calCurrentYear = now.getFullYear();
    calCurrentMonth = now.getMonth();
  }

  // Sync inputs
  const inputStart = document.getElementById('report-input-start');
  const inputEnd = document.getElementById('report-input-end');
  if (inputStart) inputStart.value = toLocalDateKey(calMode === 'single' ? calSelectedDate : calRangeStart);
  if (inputEnd) inputEnd.value = toLocalDateKey(calMode === 'single' ? calSelectedDate : calRangeEnd);

  renderCalendarMonth(calCurrentYear, calCurrentMonth);
  renderReportsView();
}

/**
 * Renders the visual month calendar grid for a given year and month
 */
function renderCalendarMonth(year, month) {
  const gridEl = document.getElementById('calendar-days-grid');
  const labelEl = document.getElementById('cal-month-year-label');
  if (!gridEl) return;

  const monthNames = [
    'January', 'February', 'March', 'April', 'May', 'June',
    'July', 'August', 'September', 'October', 'November', 'December'
  ];

  if (labelEl) {
    labelEl.textContent = `${monthNames[month]} ${year}`;
  }

  gridEl.innerHTML = '';

  const now = new Date();
  const todayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();

  // Aggregate orders by day for visual indicators
  const allOrders = dataService.getOrders();
  const ordersByDateKey = new Map();
  allOrders.forEach(o => {
    if (!o) return;
    const ts = getOrderAuditTimestampMs(o);
    if (!ts) return;
    const dateKey = toLocalDateKey(new Date(ts));
    const rawTotal = Number(String(o.total || '0').replace(/[^0-9.]/g, '')) || 0;
    if (!ordersByDateKey.has(dateKey)) {
      ordersByDateKey.set(dateKey, { count: 0, revenue: 0 });
    }
    const stat = ordersByDateKey.get(dateKey);
    stat.count++;
    if (String(o.status || '').toLowerCase() === 'delivered') {
      stat.revenue += rawTotal;
    }
  });

  // Calculate days
  const firstDayOfWeek = new Date(year, month, 1).getDay(); // 0 = Sun
  const daysInMonth = new Date(year, month + 1, 0).getDate();
  const daysInPrevMonth = new Date(year, month, 0).getDate();

  // Trailing days from previous month
  for (let i = firstDayOfWeek - 1; i >= 0; i--) {
    const prevDayNum = daysInPrevMonth - i;
    const cell = document.createElement('div');
    cell.className = 'cal-day-cell is-other-month';
    cell.innerHTML = `<span class="cal-day-num">${prevDayNum}</span>`;
    gridEl.appendChild(cell);
  }

  // Days of current month
  for (let d = 1; d <= daysInMonth; d++) {
    const cellDate = new Date(year, month, d);
    const dateKey = toLocalDateKey(cellDate);
    const cellTime = cellDate.getTime();
    const cell = document.createElement('div');
    cell.className = 'cal-day-cell';
    cell.setAttribute('data-date', dateKey);

    const isToday = isSameCalendarDay(cellDate, now);
    const isFuture = cellTime > todayStart;

    if (isToday) cell.classList.add('is-today');
    if (isFuture) cell.classList.add('is-future');

    // Selection highlight
    if (calMode === 'single') {
      if (isSameCalendarDay(cellDate, calSelectedDate)) {
        cell.classList.add('is-selected');
      }
    } else if (calMode === 'range') {
      const s = calRangeStart ? new Date(calRangeStart.getFullYear(), calRangeStart.getMonth(), calRangeStart.getDate()).getTime() : 0;
      const e = calRangeEnd ? new Date(calRangeEnd.getFullYear(), calRangeEnd.getMonth(), calRangeEnd.getDate()).getTime() : 0;

      if (calRangeStart && isSameCalendarDay(cellDate, calRangeStart)) {
        cell.classList.add('range-start');
      }
      if (calRangeEnd && isSameCalendarDay(cellDate, calRangeEnd)) {
        cell.classList.add('range-end');
      }
      if (s && e && cellTime > s && cellTime < e) {
        cell.classList.add('in-range');
      }
    }

    // Sales dot
    const dayOrders = ordersByDateKey.get(dateKey);
    let dotHtml = '';
    if (dayOrders && dayOrders.count > 0) {
      cell.classList.add('has-sales');
      dotHtml = `<span class="cal-sales-dot" title="${dayOrders.count} orders · ₹${Math.round(dayOrders.revenue).toLocaleString('en-IN')}"></span>`;
    }

    cell.innerHTML = `<span class="cal-day-num">${d}</span>${dotHtml}`;

    if (!isFuture) {
      cell.addEventListener('click', () => {
        handleCalendarDayClick(cellDate);
      });
    }

    gridEl.appendChild(cell);
  }

  // Leading days of next month to fill grid row
  const totalRendered = firstDayOfWeek + daysInMonth;
  const remainingCells = (7 - (totalRendered % 7)) % 7;
  for (let n = 1; n <= remainingCells; n++) {
    const cell = document.createElement('div');
    cell.className = 'cal-day-cell is-other-month';
    cell.innerHTML = `<span class="cal-day-num">${n}</span>`;
    gridEl.appendChild(cell);
  }
}

/**
 * Handles day cell click
 */
function handleCalendarDayClick(date) {
  calIsAllTimePreset = false;
  const inputStart = document.getElementById('report-input-start');
  const inputEnd = document.getElementById('report-input-end');

  if (calMode === 'single') {
    calSelectedDate = new Date(date.getFullYear(), date.getMonth(), date.getDate());
    if (inputStart) inputStart.value = toLocalDateKey(calSelectedDate);
    if (inputEnd) inputEnd.value = toLocalDateKey(calSelectedDate);

    renderCalendarMonth(calCurrentYear, calCurrentMonth);
    renderReportsView();

    // Auto-collapse calendar on mobile to avoid long scrolling
    if (typeof window !== 'undefined' && window.innerWidth <= 768) {
      const wrapper = document.getElementById('owner-calendar-collapsible-wrapper');
      const bar = document.getElementById('calendar-compact-bar');
      if (wrapper) wrapper.style.display = 'none';
      if (bar) bar.classList.remove('is-open');
    }
  } else if (calMode === 'range') {
    if (!calRangeStart || (calRangeStart && calRangeEnd)) {
      // Begin new range
      calRangeStart = new Date(date.getFullYear(), date.getMonth(), date.getDate());
      calRangeEnd = null;
      if (inputStart) inputStart.value = toLocalDateKey(calRangeStart);
      if (inputEnd) inputEnd.value = '';
      renderCalendarMonth(calCurrentYear, calCurrentMonth);
    } else if (calRangeStart && !calRangeEnd) {
      // Complete range
      const clickedTime = date.getTime();
      const startTime = calRangeStart.getTime();

      if (clickedTime < startTime) {
        calRangeEnd = calRangeStart;
        calRangeStart = new Date(date.getFullYear(), date.getMonth(), date.getDate());
      } else {
        calRangeEnd = new Date(date.getFullYear(), date.getMonth(), date.getDate());
      }

      if (inputStart) inputStart.value = toLocalDateKey(calRangeStart);
      if (inputEnd) inputEnd.value = toLocalDateKey(calRangeEnd);

      renderCalendarMonth(calCurrentYear, calCurrentMonth);
      renderReportsView();

      // Auto-collapse calendar on mobile once range selection is complete
      if (typeof window !== 'undefined' && window.innerWidth <= 768) {
        const wrapper = document.getElementById('owner-calendar-collapsible-wrapper');
        const bar = document.getElementById('calendar-compact-bar');
        if (wrapper) wrapper.style.display = 'none';
        if (bar) bar.classList.remove('is-open');
      }
    }
  }
}

/**
 * Returns date bounds object { start, end, label, typeTag, isSingleDay }
 */
export function getCalendarReportDateBounds() {
  if (calMode === 'single') {
    let start = new Date(calSelectedDate.getFullYear(), calSelectedDate.getMonth(), calSelectedDate.getDate(), 0, 0, 0, 0);
    const end = new Date(calSelectedDate.getFullYear(), calSelectedDate.getMonth(), calSelectedDate.getDate(), 23, 59, 59, 999);
    const isToday = isSameCalendarDay(calSelectedDate, new Date());
    if (isToday && typeof dataService !== 'undefined' && typeof dataService.getShiftStartTimeMs === 'function') {
      const shiftStartMs = dataService.getShiftStartTimeMs(Date.now());
      if (shiftStartMs < start.getTime()) {
        start = new Date(shiftStartMs);
      }
    }
    const label = calSelectedDate.toLocaleDateString('en-IN', {
      weekday: 'long',
      day: 'numeric',
      month: 'long',
      year: 'numeric'
    });
    return {
      start,
      end,
      label,
      typeTag: isToday ? "TODAY'S LIVE AUDIT" : "SINGLE DAY AUDIT",
      isSingleDay: true
    };
  } else {
    const rStart = calRangeStart || calSelectedDate;
    const rEnd = calRangeEnd || calRangeStart || calSelectedDate;
    const s = rStart < rEnd ? rStart : rEnd;
    const e = rStart < rEnd ? rEnd : rStart;

    const start = new Date(s.getFullYear(), s.getMonth(), s.getDate(), 0, 0, 0, 0);
    const end = new Date(e.getFullYear(), e.getMonth(), e.getDate(), 23, 59, 59, 999);
    const daysCount = Math.max(1, Math.round((end.getTime() - start.getTime()) / (24 * 60 * 60 * 1000)));

    const startStr = s.toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' });
    const endStr = e.toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' });
    const label = calIsAllTimePreset
      ? 'All-Time Cumulative Audit'
      : `${startStr} – ${endStr} (${daysCount} Days Full Report)`;

    return {
      start,
      end,
      label,
      typeTag: calIsAllTimePreset ? 'ALL-TIME CUMULATIVE AUDIT' : 'DATE RANGE FULL REPORT',
      isSingleDay: false,
      allTime: Boolean(calIsAllTimePreset)
    };
  }
}

function getReportBoundsRangeKey(bounds) {
  if (!bounds) return '';
  if (bounds.allTime) return 'ALL_TIME';
  const s = bounds.start instanceof Date ? bounds.start.toISOString() : String(bounds.start || '');
  const e = bounds.end instanceof Date ? bounds.end.toISOString() : String(bounds.end || '');
  return `${s}__${e}`;
}

function updateReportChannelSyncChip(labelText, isBusy = false) {
  const chip = document.getElementById('rep-channel-sync-chip');
  if (!chip) return;
  chip.innerHTML = `<i class="fa-solid ${isBusy ? 'fa-spinner fa-spin' : 'fa-check-double'}"></i> ${escapeHtml(labelText)}`;
}

async function ensureReportChannelAuditsLoaded(boundsOverride = null, force = false) {
  const bounds = boundsOverride || getCalendarReportDateBounds();
  const rangeKey = getReportBoundsRangeKey(bounds);
  if (!force && reportChannelAuditCache.rangeKey === rangeKey && !reportChannelAuditCache.loading) {
    return true;
  }

  let token = '';
  try {
    token = (typeof ensureAdminToken === 'function')
      ? await ensureAdminToken('owner')
      : (typeof sessionStorage !== 'undefined' ? (sessionStorage.getItem('quickbite_owner_token') || sessionStorage.getItem('quickbite_admin_token') || '') : '');
  } catch {
    token = '';
  }
  if (!token) {
    updateReportChannelSyncChip('Unlock Portal to Sync', false);
    return false;
  }

  const seq = ++reportAuditFetchSeq;
  reportChannelAuditCache.loading = true;
  reportChannelAuditCache.rangeKey = rangeKey;
  updateReportChannelSyncChip('Syncing Dine-In & Parcel...', true);

  const qs = new URLSearchParams({ action: 'owner_report_audit' });
  if (bounds.allTime) {
    qs.set('allTime', '1');
  } else {
    qs.set('startIso', bounds.start.toISOString());
    qs.set('endIso', bounds.end.toISOString());
  }

  const reqOpts = {
    method: 'GET',
    headers: {
      'Authorization': `Bearer ${token}`,
      'x-admin-token': token
    }
  };

  try {
    const [diRes, prRes] = await Promise.allSettled([
      fetch(`/api/dine-in?${qs.toString()}`, reqOpts).then(r => r.json().then(d => ({ ok: r.ok, data: d }))),
      fetch(`/api/parcel?${qs.toString()}`, reqOpts).then(r => r.json().then(d => ({ ok: r.ok, data: d })))
    ]);

    if (seq !== reportAuditFetchSeq) return false;

    if (diRes.status === 'fulfilled' && diRes.value?.ok && diRes.value.data?.success) {
      reportChannelAuditCache.dineInSessions = Array.isArray(diRes.value.data.sessions) ? diRes.value.data.sessions : [];
      reportChannelAuditCache.dineInItemsBySession = diRes.value.data.itemsBySession || {};
      reportChannelAuditCache.dineInMigrationRequired = Boolean(diRes.value.data.migrationRequired);
    } else {
      reportChannelAuditCache.dineInSessions = [];
      reportChannelAuditCache.dineInItemsBySession = {};
    }

    if (prRes.status === 'fulfilled' && prRes.value?.ok && prRes.value.data?.success) {
      reportChannelAuditCache.parcelOrders = Array.isArray(prRes.value.data.orders) ? prRes.value.data.orders : [];
      reportChannelAuditCache.parcelItemsByOrder = prRes.value.data.itemsByOrder || {};
      reportChannelAuditCache.parcelMigrationRequired = Boolean(prRes.value.data.migrationRequired);
    } else {
      reportChannelAuditCache.parcelOrders = [];
      reportChannelAuditCache.parcelItemsByOrder = {};
    }

    reportChannelAuditCache.lastError = null;
    reportChannelAuditCache.lastFetchedAt = Date.now();
    reportChannelAuditCache.loading = false;
    updateReportChannelSyncChip('All Channels Ready', false);
    return true;
  } catch (err) {
    if (seq === reportAuditFetchSeq) {
      reportChannelAuditCache.loading = false;
      reportChannelAuditCache.lastError = err?.message || 'Channel audit sync failed';
      updateReportChannelSyncChip('Sync Retry Ready', false);
    }
    return false;
  }
}

export function getActiveChannelAuditBundle() {
  const bounds = getCalendarReportDateBounds();
  const payoutConfig = typeof dataService.getPayoutConfig === 'function' ? dataService.getPayoutConfig() : DEFAULT_PAYOUT_CONFIG;
  const registeredRiders = (typeof dataService !== 'undefined' && typeof dataService.getRiders === 'function')
    ? (dataService.getRiders() || [])
    : [];
  const allDeliveryOrders = (typeof dataService !== 'undefined' && typeof dataService.getOrders === 'function')
    ? (dataService.getOrders() || [])
    : [];

  const deliveryRep = computeDeliveryChannelReport({
    orders: allDeliveryOrders,
    riders: registeredRiders,
    payoutConfig,
    bounds,
    splitOrderMainVsCornerAmount,
    isOnlineOrderPayment,
    computePeriodPayoutDrawerSplit,
    getOrderAuditTimestampMs
  });

  const dineInRep = computeDineInChannelReport({
    sessions: reportChannelAuditCache.dineInSessions,
    itemsBySession: reportChannelAuditCache.dineInItemsBySession,
    bounds
  });

  const parcelRep = computeParcelChannelReport({
    orders: reportChannelAuditCache.parcelOrders,
    itemsByOrder: reportChannelAuditCache.parcelItemsByOrder,
    bounds
  });

  const allRep = computeAllChannelsCombinedReport({
    delivery: deliveryRep,
    dineIn: dineInRep,
    parcel: parcelRep
  });

  const ch = normalizeReportChannel(reportChannelFilter);
  const activeRep = ch === 'delivery'
    ? deliveryRep
    : ch === 'dine_in'
      ? dineInRep
      : ch === 'parcel'
        ? parcelRep
        : allRep;

  return {
    bounds,
    payoutConfig,
    channel: ch,
    activeRep,
    allRep,
    deliveryRep,
    dineInRep,
    parcelRep
  };
}

/**
 * Returns orders falling strictly inside the calendar's active date bounds
 */
export function getOrdersForCalendarReport() {
  const bounds = getCalendarReportDateBounds();
  const allOrders = dataService.getOrders();

  return allOrders.filter(o => {
    if (!o) return false;
    const orderTimestamp = getOrderAuditTimestampMs(o);
    return orderTimestamp >= bounds.start.getTime() && orderTimestamp <= bounds.end.getTime();
  });
}

/**
 * Master renderer for View 6: Sales Calendar & Financial Audit Reports
 */
export function setReportChannelFilter(channel) {
  reportChannelFilter = normalizeReportChannel(channel);
}

function renderReportsView() {
  try {
    const bundle = getActiveChannelAuditBundle();
    const {
      bounds,
      payoutConfig,
      channel,
      activeRep,
      allRep,
      deliveryRep,
      dineInRep,
      parcelRep
    } = bundle;

    // Lazy background fetch for Dine-In & Parcel audits when date horizon changes (Zero polling)
    const isReportsActive = activeView === 'view-reports' || document.getElementById('view-reports')?.classList.contains('active');
    if (isReportsActive) {
      const rangeKey = getReportBoundsRangeKey(bounds);
      if (reportChannelAuditCache.rangeKey !== rangeKey && !reportChannelAuditCache.loading) {
        ensureReportChannelAuditsLoaded(bounds).then((ok) => {
          if (ok && (activeView === 'view-reports' || document.getElementById('view-reports')?.classList.contains('active'))) {
            renderReportsView();
          }
        });
      }
      if ((bounds.allTime || !bounds.isSingleDay) && !ownerHistoryLoaded) {
        ensureOwnerHistoricalOrdersLoaded().then((loaded) => {
          if (loaded) renderReportsView();
        });
      }
    }

    // 1. Update Horizon Meta
    const rangeLabel = document.getElementById('cal-active-range-label');
    const rangeSub = document.getElementById('cal-active-range-sub');
    const bannerTag = document.getElementById('report-banner-type-tag');
    const bannerDate = document.getElementById('report-banner-date-heading');
    const bannerOrders = document.getElementById('report-banner-orders-count');
    const bannerTime = document.getElementById('report-banner-timestamp');

    if (rangeLabel) rangeLabel.textContent = bounds.label;
    if (rangeSub) rangeSub.textContent = bounds.isSingleDay ? 'Single day cross-channel audit' : 'Date range cross-channel full report';
    if (bannerTag) bannerTag.textContent = `${bounds.typeTag} • ${activeRep.channelLabel.toUpperCase()}`;
    if (bannerDate) bannerDate.textContent = bounds.label;
    if (bannerTime) bannerTime.textContent = `Generated: ${new Date().toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' })}`;

    // Update Top Compact Calendar Bar
    const barTypeTag = document.getElementById('cal-bar-type-tag');
    const barDateDisplay = document.getElementById('cal-bar-date-display');
    if (barTypeTag) barTypeTag.textContent = bounds.typeTag;
    if (barDateDisplay) barDateDisplay.textContent = bounds.label;

    // 1B. Update 4-Channel Switcher Bars (All | Delivery | Dine-In | Parcel)
    const channelBarsEl = document.getElementById('report-channel-bars');
    if (channelBarsEl) {
      channelBarsEl.querySelectorAll('.report-channel-bar').forEach(btn => {
        const barCh = normalizeReportChannel(btn.getAttribute('data-rep-channel') || 'all');
        const isActive = barCh === channel;
        btn.classList.toggle('active', isActive);
        btn.setAttribute('aria-selected', isActive ? 'true' : 'false');
      });
    }

    const totalAllRev = allRep.revenue || 0;
    const calcPct = (v) => (totalAllRev > 0 ? Math.round((v / totalAllRev) * 100) : 0);

    const setBar = (revId, subId, badgeId, revVal, subText, badgeText) => {
      const rEl = document.getElementById(revId);
      const sEl = document.getElementById(subId);
      const bEl = document.getElementById(badgeId);
      if (rEl) rEl.textContent = `₹${formatInr(revVal)}`;
      if (sEl) sEl.textContent = subText;
      if (bEl) bEl.textContent = badgeText;
    };

    setBar(
      'rep-bar-all-rev',
      'rep-bar-all-sub',
      'rep-bar-all-badge',
      allRep.revenue,
      `${allRep.count} total settled bills`,
      '100%'
    );
    setBar(
      'rep-bar-delivery-rev',
      'rep-bar-delivery-sub',
      'rep-bar-delivery-badge',
      deliveryRep.revenue,
      `${deliveryRep.count} delivered order${deliveryRep.count === 1 ? '' : 's'}`,
      `${calcPct(deliveryRep.revenue)}%`
    );
    setBar(
      'rep-bar-dinein-rev',
      'rep-bar-dinein-sub',
      'rep-bar-dinein-badge',
      dineInRep.revenue,
      `${dineInRep.count} settled table${dineInRep.count === 1 ? '' : 's'}`,
      `${calcPct(dineInRep.revenue)}%`
    );
    setBar(
      'rep-bar-parcel-rev',
      'rep-bar-parcel-sub',
      'rep-bar-parcel-badge',
      parcelRep.revenue,
      `${parcelRep.count} settled parcel${parcelRep.count === 1 ? '' : 's'}`,
      `${calcPct(parcelRep.revenue)}%`
    );

    // 2. Dynamic KPI Titles & Metrics for Selected Channel
    const titleByChannel = {
      all: {
        rev: 'TOTAL COMBINED SALES',
        cash: 'ALL CASH COLLECTED',
        online: 'ALL UPI / ONLINE / CARD',
        rider: 'PAID TO RIDERS',
        drawer: 'NET CASH IN DRAWER',
        retention: 'NET SALES RETENTION',
        retentionSub: 'Combined Sales minus Rider Delivery Pay'
      },
      delivery: {
        rev: 'DELIVERY SALES EARNINGS',
        cash: 'CASH (COD) COLLECTED',
        online: 'UPI & ONLINE (BANK)',
        rider: 'PAID TO RIDERS',
        drawer: 'NET CASH IN DRAWER',
        retention: 'NET SALES RETENTION',
        retentionSub: 'Delivery Sales minus Rider Delivery Pay'
      },
      dine_in: {
        rev: 'DINE-IN BILL SALES',
        cash: 'DINE-IN CASH COLLECTED',
        online: 'DINE-IN UPI & CARD',
        rider: 'RIDER PAYOUTS (N/A)',
        drawer: 'NET DINE-IN DRAWER CASH',
        retention: 'NET DINE-IN RETENTION',
        retentionSub: '100% Retained (No Rider Expense)'
      },
      parcel: {
        rev: 'PARCEL COUNTER SALES',
        cash: 'PARCEL CASH COLLECTED',
        online: 'PARCEL UPI & CARD',
        rider: 'RIDER PAYOUTS (N/A)',
        drawer: 'NET PARCEL DRAWER CASH',
        retention: 'NET PARCEL RETENTION',
        retentionSub: '100% Retained (Walk-In Takeaway)'
      }
    }[channel];

    const setElText = (id, text) => {
      const el = document.getElementById(id);
      if (el) el.textContent = text;
    };

    setElText('rep-title-revenue', titleByChannel.rev);
    setElText('rep-title-cash', titleByChannel.cash);
    setElText('rep-title-online', titleByChannel.online);
    setElText('rep-title-rider', titleByChannel.rider);
    setElText('rep-title-drawer', titleByChannel.drawer);
    setElText('rep-title-retention', titleByChannel.retention);
    setElText('rep-retention-sub', titleByChannel.retentionSub);

    const elTotalRev = document.getElementById('rep-total-revenue');
    const elDelivCount = document.getElementById('rep-delivered-count');
    const elAov = document.getElementById('rep-aov');
    const elCodRev = document.getElementById('rep-cod-revenue');
    const elCodCount = document.getElementById('rep-cod-count');
    const elCodPct = document.getElementById('rep-cod-percent');
    const elOnlineRev = document.getElementById('rep-online-revenue');
    const elOnlineCount = document.getElementById('rep-online-count');
    const elOnlinePct = document.getElementById('rep-online-percent');
    const elRiderPayout = document.getElementById('rep-rider-payouts');
    const elRiderDeliv = document.getElementById('rep-rider-deliveries');
    const elFleetKms = document.getElementById('rep-fleet-kms');
    const elDrawerNet = document.getElementById('rep-drawer-net');
    const elDrawerMath = document.getElementById('rep-drawer-math');
    const elNetRetention = document.getElementById('rep-net-retention');

    const countNoun = channel === 'delivery'
      ? 'delivered orders'
      : channel === 'dine_in'
        ? 'settled table bills'
        : channel === 'parcel'
          ? 'settled parcel bills'
          : 'total settled bills';

    if (elTotalRev) elTotalRev.textContent = `₹${formatInr(activeRep.revenue)}`;
    if (elDelivCount) elDelivCount.textContent = `${activeRep.count} ${countNoun}`;
    if (elAov) elAov.textContent = `AOV: ₹${formatInr(activeRep.aov)}`;

    const splitSuffix = activeRep.splitCount > 0 ? ` (incl. ${activeRep.splitCount} split)` : '';
    if (elCodRev) elCodRev.textContent = `₹${formatInr(activeRep.cashRevenue)}`;
    if (elCodCount) elCodCount.textContent = `${activeRep.cashCount} cash${splitSuffix}`;
    if (elCodPct) elCodPct.textContent = `${activeRep.cashPercent}% of Sales`;

    if (elOnlineRev) elOnlineRev.textContent = `₹${formatInr(activeRep.digitalRevenue)}`;
    if (elOnlineCount) elOnlineCount.textContent = `${activeRep.digitalCount} digital${splitSuffix}`;
    if (elOnlinePct) elOnlinePct.textContent = `${activeRep.digitalPercent}% of Sales`;

    if (elRiderPayout) elRiderPayout.textContent = `₹${formatInr(activeRep.riderPayouts)}`;
    if (elRiderDeliv) {
      elRiderDeliv.textContent = (channel === 'dine_in' || channel === 'parcel')
        ? `0 deliveries (No riders)`
        : `${activeRep.payoutDeliveriesCount ?? deliveryRep.count} deliveries`;
    }
    if (elFleetKms) {
      if (channel === 'dine_in') {
        elFleetKms.textContent = `Service Charge: ₹${formatInr(dineInRep.serviceCharge)}`;
      } else if (channel === 'parcel') {
        elFleetKms.textContent = `Parcel Fee: ₹${formatInr(parcelRep.parcelFee)}`;
      } else {
        elFleetKms.textContent = `${Number(activeRep.fleetKms || 0).toFixed(1)} km driven`;
      }
    }

    const netDrawerCash = activeRep.netCashInDrawer || 0;
    if (elDrawerNet) {
      if (netDrawerCash >= 0) {
        elDrawerNet.textContent = `₹${formatInr(netDrawerCash)}`;
        elDrawerNet.className = 'report-kpi-val num-emerald';
      } else {
        elDrawerNet.textContent = `−₹${formatInr(Math.abs(netDrawerCash))}`;
        elDrawerNet.className = 'report-kpi-val num-amber';
      }
    }
    if (elDrawerMath) {
      if (channel === 'dine_in' || channel === 'parcel') {
        elDrawerMath.textContent = `₹${formatInr(activeRep.cashRevenue)} Counter Cash (100% stays in drawer)`;
      } else {
        elDrawerMath.textContent = activeRep.upiPayouts > 0
          ? `₹${formatInr(activeRep.cashRevenue)} Cash In − ₹${formatInr(activeRep.cashDrawerPayouts)} Cash Payout (₹${formatInr(activeRep.upiPayouts)} via UPI)`
          : `₹${formatInr(activeRep.cashRevenue)} Cash In − ₹${formatInr(activeRep.cashDrawerPayouts)} Payout`;
      }
    }

    if (elNetRetention) elNetRetention.textContent = `₹${formatInr(activeRep.netRetention)}`;
    const horizonCountSummary = channel === 'all'
      ? `${allRep.count} Settled (${deliveryRep.count} Del • ${dineInRep.count} Dine-In • ${parcelRep.count} Parcel)`
      : channel === 'delivery'
        ? `${deliveryRep.count} Delivered (${deliveryRep.totalRecordsCount} Total Orders)`
        : channel === 'dine_in'
          ? `${dineInRep.count} Settled Dine-In Bills`
          : `${parcelRep.count} Settled Parcel Bills`;
    if (bannerOrders) bannerOrders.textContent = horizonCountSummary;
    setElText('rep-mobile-orders-line', `${activeRep.channelLabel} • ${horizonCountSummary}`);

    // 3. Payment Split Bar
    const barCash = document.getElementById('rep-bar-cash');
    const barOnline = document.getElementById('rep-bar-online');
    const legCash = document.getElementById('rep-legend-cash');
    const legOnline = document.getElementById('rep-legend-online');

    setElText('rep-ratio-cash-label', channel === 'delivery' ? 'COD Cash' : 'Cash Collected');
    setElText('rep-ratio-online-label', channel === 'delivery' ? 'Online & UPI' : 'UPI / Online / Card');

    if (barCash) barCash.style.width = `${activeRep.cashPercent}%`;
    if (barOnline) barOnline.style.width = `${activeRep.digitalPercent}%`;
    if (legCash) legCash.textContent = `₹${formatInr(activeRep.cashRevenue)} (${activeRep.cashPercent}%)`;
    if (legOnline) legOnline.textContent = `₹${formatInr(activeRep.digitalRevenue)} (${activeRep.digitalPercent}%)`;

    // 4. Tax, Fees, Discounts & Settlement Audit Math Strip
    const mixWrap = document.getElementById('report-all-mix-wrap');
    if (mixWrap) {
      mixWrap.style.display = channel === 'all' ? 'block' : 'none';
      if (channel === 'all') {
        const shares = allRep.channelShares || {};
        const dSh = shares.delivery || { revenue: deliveryRep.revenue, percent: 0 };
        const diSh = shares.dine_in || { revenue: dineInRep.revenue, percent: 0 };
        const pSh = shares.parcel || { revenue: parcelRep.revenue, percent: 0 };
        setElText('rep-mix-del-txt', `₹${formatInr(dSh.revenue)} (${dSh.percent}%)`);
        setElText('rep-mix-di-txt', `₹${formatInr(diSh.revenue)} (${diSh.percent}%)`);
        setElText('rep-mix-pr-txt', `₹${formatInr(pSh.revenue)} (${pSh.percent}%)`);
        const bDel = document.getElementById('rep-mix-bar-del');
        const bDi = document.getElementById('rep-mix-bar-di');
        const bPr = document.getElementById('rep-mix-bar-pr');
        if (totalAllRev > 0) {
          if (bDel) bDel.style.width = `${dSh.percent}%`;
          if (bDi) bDi.style.width = `${diSh.percent}%`;
          if (bPr) bPr.style.width = `${Math.max(0, 100 - dSh.percent - diSh.percent)}%`;
        } else {
          if (bDel) bDel.style.width = '34%';
          if (bDi) bDi.style.width = '33%';
          if (bPr) bPr.style.width = '33%';
        }
      }
    }

    setElText('rep-calc-mode-chip', `${activeRep.channelLabel} • 100% Read-Only`);
    setElText('rep-calc-subtotal', `₹${formatInr(activeRep.subtotal)}`);
    setElText('rep-calc-gst', `₹${formatInr(activeRep.gstTotal)}`);
    setElText('rep-calc-gst-sub', `CGST ₹${formatInr(activeRep.cgst)} + SGST ₹${formatInr(activeRep.sgst)}`);
    setElText('rep-calc-sc', `₹${formatInr((activeRep.serviceCharge || 0) + (activeRep.extraCharges || 0))}`);
    setElText('rep-calc-sc-sub', `Service ₹${formatInr(activeRep.serviceCharge || 0)} • Extras ₹${formatInr(activeRep.extraCharges || 0)}`);
    setElText(
      'rep-calc-fees-label',
      channel === 'delivery' ? 'Delivery Fees' : channel === 'parcel' ? 'Parcel Packaging Fee' : channel === 'dine_in' ? 'Extra Fees' : 'Delivery + Parcel Fees'
    );
    setElText('rep-calc-fees', `₹${formatInr((activeRep.deliveryFee || 0) + (activeRep.parcelFee || 0))}`);
    setElText('rep-calc-fees-sub', `Delivery ₹${formatInr(activeRep.deliveryFee || 0)} • Parcel ₹${formatInr(activeRep.parcelFee || 0)}`);
    setElText('rep-calc-discount', `−₹${formatInr(activeRep.discount)}`);
    setElText('rep-calc-payments', `₹${formatInr((activeRep.upiRevenue || 0) + (activeRep.cardRevenue || 0))}`);
    setElText(
      'rep-calc-payments-sub',
      `UPI/Online ₹${formatInr(activeRep.upiRevenue || 0)} • Card ₹${formatInr(activeRep.cardRevenue || 0)} • Split: ${activeRep.splitCount || 0}`
    );

    const plainBanner = document.getElementById('rep-plain-math-banner');
    if (plainBanner) {
      let msg = '';
      if (channel === 'all') {
        msg = `In Simple Words: Total ₹${formatInr(allRep.revenue)} (Delivery ₹${formatInr(deliveryRep.revenue)} + Dine-In ₹${formatInr(dineInRep.revenue)} + Parcel ₹${formatInr(parcelRep.revenue)}). Cash ₹${formatInr(allRep.cashRevenue)} − Rider Cash Pay ₹${formatInr(allRep.cashDrawerPayouts)} = ₹${formatInr(netDrawerCash)} Net Cash in Drawer.`;
      } else if (channel === 'delivery') {
        msg = `In Simple Words: Delivery Sales ₹${formatInr(deliveryRep.revenue)} (${deliveryRep.count} orders • ${Number(deliveryRep.fleetKms || 0).toFixed(1)} km). Cash ₹${formatInr(deliveryRep.cashRevenue)} − Rider Cash Pay ₹${formatInr(deliveryRep.cashDrawerPayouts)} = ₹${formatInr(netDrawerCash)} Net Drawer Cash.`;
      } else if (channel === 'dine_in') {
        msg = `In Simple Words: Dine-In Sales ₹${formatInr(dineInRep.revenue)} (Items ₹${formatInr(dineInRep.subtotal)} + GST ₹${formatInr(dineInRep.gstTotal)} + Service ₹${formatInr(dineInRep.serviceCharge)} − Discounts ₹${formatInr(dineInRep.discount)}). No Rider Payouts — all ₹${formatInr(dineInRep.cashRevenue)} cash stays in Drawer.`;
      } else {
        msg = `In Simple Words: Parcel Sales ₹${formatInr(parcelRep.revenue)} (Items ₹${formatInr(parcelRep.subtotal)} + Pkg Fee ₹${formatInr(parcelRep.parcelFee)} + GST ₹${formatInr(parcelRep.gstTotal)} − Discounts ₹${formatInr(parcelRep.discount)}). No Rider Payouts — all ₹${formatInr(parcelRep.cashRevenue)} cash stays in Drawer.`;
      }
      plainBanner.innerHTML = `<i class="fa-solid fa-circle-info"></i><span>${escapeHtml(msg)}</span>`;
    }

    // 4B. Adapt Audit Filter Pills for Active Channel
    const statusPillsRow = document.getElementById('report-status-pills');
    if (statusPillsRow) {
      const splitPill = statusPillsRow.querySelector('[data-rep-status="split"]');
      const cancPill = statusPillsRow.querySelector('[data-rep-status="cancelled"]');
      if (splitPill) splitPill.style.display = channel === 'delivery' ? 'none' : '';
      if (cancPill) cancPill.style.display = (channel === 'dine_in' || channel === 'parcel') ? 'none' : '';
      if ((channel === 'delivery' && reportStatusFilter === 'split') || ((channel === 'dine_in' || channel === 'parcel') && reportStatusFilter === 'cancelled')) {
        reportStatusFilter = 'all';
        statusPillsRow.querySelectorAll('.order-filter-pill').forEach(p => {
          p.classList.toggle('active', p.getAttribute('data-rep-status') === 'all');
        });
      }
    }

    // 5. Sub-Tables (Adapt Riders Accordion by Channel)
    const ridersSection = document.getElementById('report-section-riders');
    if (ridersSection) {
      ridersSection.style.display = (channel === 'dine_in' || channel === 'parcel') ? 'none' : '';
    }
    if (channel === 'all' || channel === 'delivery') {
      renderReportRiderTable(deliveryRep.payoutOrders, payoutConfig);
    }
    renderReportDishesTable(activeRep);
    renderReportOrdersTable(activeRep);
  } catch (err) {
    console.error('[Owner] renderReportsView failed:', err);
  }
}

/**
 * Renders the Delivery Boys Settlement table for the chosen period
 */
function renderReportRiderTable(deliveredOrders, payoutConfig) {
  const tbody = document.getElementById('report-rider-tbody');
  if (!tbody) return;

  try {
    const rawRiders = dataService.getRiders();
    const riders = Array.isArray(rawRiders) ? rawRiders.filter(r => r && typeof r === 'object') : [];
    const riderOrdersMap = new Map();

    (deliveredOrders || []).forEach(o => {
      let rPin = String(o?.assignedRiderPin || o?.assigned_rider_pin || '').trim();
      const rName = String(o?.assignedRiderName || o?.assigned_rider_name || '').trim().toLowerCase();
      if (!rPin && rName) {
        const matched = riders.find(r => r && r.name && String(r.name).trim().toLowerCase() === rName);
        if (matched && matched.pin) rPin = String(matched.pin).trim();
      }
      const key = rPin || rName;
      if (!key) return; // Skip unassigned orders
      if (!riderOrdersMap.has(key)) riderOrdersMap.set(key, []);
      riderOrdersMap.get(key).push(o);
    });

    const activeRidersList = [];

    riders.forEach(r => {
      const key = String(r.pin || '').trim();
      const rOrders = riderOrdersMap.get(key) || [];
      if (rOrders.length > 0) {
        activeRidersList.push({ rider: r, orders: rOrders });
      }
    });

    // Include any assignments not matched by pin
    riderOrdersMap.forEach((rOrders, key) => {
      const matched = activeRidersList.some(item => String(item?.rider?.pin || '').trim() === key || String(item?.rider?.name || '').trim().toLowerCase() === key);
      if (!matched && key !== 'unassigned') {
        const sample = rOrders[0];
        activeRidersList.push({
          rider: { name: sample?.assignedRiderName || 'Delivery Boy', pin: sample?.assignedRiderPin || '----', vehicle: '🏍️ Bike' },
          orders: rOrders
        });
      }
    });

    if (activeRidersList.length === 0) {
      tbody.innerHTML = `<tr><td colspan="8" class="text-center" style="padding: 24px; color: #94A3B8;"><i class="fa-solid fa-motorcycle" style="font-size: 1.4rem; opacity: 0.5; margin-bottom: 6px; display: block;"></i>No delivery boy orders recorded in this period horizon.</td></tr>`;
      updateReportRiderFooter(0, 0, 0, 0, 0);
      return;
    }

    let totalDeliveries = 0;
    let totalKms = 0;
    let totalPayouts = 0;
    let totalCash = 0;
    let totalNet = 0;

    tbody.innerHTML = activeRidersList.map(({ rider, orders }) => {
      const delivCount = orders.filter(o => String(o?.status || '').toLowerCase() === 'delivered').length;
      totalDeliveries += delivCount;

      let riderKms = 0;
      let riderCodCash = 0;

      orders.forEach(o => {
        if (String(o?.status || '').toLowerCase() !== 'delivered') return;
        riderKms += Number(o?.addressDetails?.distanceKm || o?.distance_km || o?.distanceKm || 0);
        if (!isOnlineOrderPayment(o)) {
          const cash = (typeof o?.cashCollected === 'number' && o.cashCollected > 0)
            ? o.cashCollected
            : (Number(String(o?.total || '0').replace(/[^0-9.]/g, '')) || 0);
          riderCodCash = Math.round((riderCodCash + cash) * 100) / 100;
        }
      });

      totalKms += riderKms;
      totalCash += riderCodCash;

      const payoutRes = dataService.calculateRiderPayout(orders, payoutConfig);
      const payoutAmt = payoutRes?.exactPayout || payoutRes?.totalPayout || 0;
      totalPayouts += payoutAmt;

      const netToDrawer = Math.round((riderCodCash - payoutAmt) * 100) / 100;
      totalNet += netToDrawer;

      const rName = String(rider?.name || 'Delivery Partner').trim();
      const rPin = String(rider?.pin || '----').trim();
      const rVehicle = String(rider?.vehicle || '🏍️ Bike').trim();

      return `
        <tr>
          <td><strong>${escapeHtml(rName)}</strong> <span style="font-size: 0.72rem; color: #94A3B8;">(PIN: ${escapeHtml(rPin)})</span></td>
          <td>${escapeHtml(rVehicle)}</td>
          <td class="text-center">${delivCount}</td>
          <td class="text-center">${riderKms.toFixed(1)} km</td>
          <td class="text-right num-purple font-bold">₹${formatInr(Math.round(payoutAmt))}</td>
          <td class="text-right num-amber font-bold">₹${formatInr(Math.round(riderCodCash))}</td>
          <td class="text-right font-bold ${netToDrawer >= 0 ? 'num-emerald' : 'num-amber'}">₹${formatInr(netToDrawer)}</td>
          <td class="text-center"><span class="status-chip success"><i class="fa-solid fa-lock"></i> Audited</span></td>
        </tr>
      `;
    }).join('');

    updateReportRiderFooter(totalDeliveries, totalKms, totalPayouts, totalCash, totalNet);

    const previewRiders = document.getElementById('rep-bar-preview-riders');
    if (previewRiders) {
      previewRiders.textContent = `${activeRidersList.length} Riders · ₹${formatInr(Math.round(totalPayouts))} Paid`;
    }
  } catch (err) {
    console.error('[Owner] renderReportRiderTable failed:', err);
    tbody.innerHTML = `<tr><td colspan="8" class="text-center" style="padding: 24px; color: #94A3B8;">Unable to calculate rider settlements for this period.</td></tr>`;
  }
}

function updateReportRiderFooter(deliveries, kms, payouts, cash, net) {
  const fDeliv = document.getElementById('rep-foot-deliveries');
  const fKms = document.getElementById('rep-foot-kms');
  const fPay = document.getElementById('rep-foot-payouts');
  const fCash = document.getElementById('rep-foot-cash');
  const fNet = document.getElementById('rep-foot-net');

  if (fDeliv) fDeliv.textContent = `${deliveries}`;
  if (fKms) fKms.textContent = `${kms.toFixed(1)} km`;
  if (fPay) fPay.textContent = `₹${Math.round(payouts).toLocaleString('en-IN')}`;
  if (fCash) fCash.textContent = `₹${Math.round(cash).toLocaleString('en-IN')}`;
  if (fNet) fNet.textContent = `₹${Math.round(net).toLocaleString('en-IN')}`;
}

/**
 * Renders the Menu Dish Sales breakdown table across the active channel (All / Delivery / Dine-In / Parcel)
 */
function renderReportDishesTable(reportArg = null) {
  const tbody = document.getElementById('report-dishes-tbody');
  const tfootQty = document.getElementById('rep-dishes-total-qty');
  const tfootRev = document.getElementById('rep-dishes-total-revenue');
  const previewDishes = document.getElementById('rep-bar-preview-dishes');
  if (!tbody) return;

  const rep = reportArg && Array.isArray(reportArg.dishes)
    ? reportArg
    : getActiveChannelAuditBundle().activeRep;
  const dishList = Array.isArray(rep?.dishes) ? rep.dishes : [];
  const totalRevenue = Number(rep?.revenue || 0) || 0;

  if (dishList.length === 0) {
    tbody.innerHTML = `<tr><td colspan="6" class="text-center" style="padding: 24px; color: #94A3B8;"><i class="fa-solid fa-utensils" style="font-size: 1.4rem; opacity: 0.5; margin-bottom: 6px; display: block;"></i>No itemized dish sales recorded for ${escapeHtml(rep?.channelLabel || 'selected channel')} in this period.</td></tr>`;
    if (tfootQty) tfootQty.textContent = '0 items';
    if (tfootRev) tfootRev.textContent = '₹0';
    if (previewDishes) previewDishes.textContent = '0 Dishes Sold · ₹0';
    return;
  }

  let totalQty = 0;
  let totalDishesRev = 0;

  tbody.innerHTML = dishList.map(dish => {
    totalQty += Number(dish.qty || 0);
    totalDishesRev += Number(dish.revenue || 0);
    const avgPrice = dish.qty > 0 ? Math.round((dish.revenue / dish.qty) * 100) / 100 : 0;
    const share = totalRevenue > 0 ? Math.round((dish.revenue / totalRevenue) * 100) : 0;
    const chLabel = (Array.isArray(dish.channels) && dish.channels.length > 0)
      ? dish.channels.join(' · ')
      : (rep?.channelLabel || 'Menu');

    return `
      <tr>
        <td><strong>${escapeHtml(dish.name)}</strong></td>
        <td><span class="report-meta-chip" style="font-size: 0.7rem;">${escapeHtml(chLabel)}</span></td>
        <td class="text-center font-bold">${dish.qty}</td>
        <td class="text-right">₹${avgPrice.toLocaleString('en-IN')}</td>
        <td class="text-right font-bold num-gold">₹${Math.round(dish.revenue).toLocaleString('en-IN')}</td>
        <td class="text-right">${share}%</td>
      </tr>
    `;
  }).join('');

  if (tfootQty) tfootQty.textContent = `${totalQty} items`;
  if (tfootRev) tfootRev.textContent = `₹${Math.round(totalDishesRev).toLocaleString('en-IN')}`;
  if (previewDishes) {
    previewDishes.textContent = `${dishList.length} Dishes (${totalQty} Items) · ₹${Math.round(totalDishesRev).toLocaleString('en-IN')}`;
  }
}

/**
 * Renders the unified Read-Only Orders & Bills Audit table for the selected channel & date horizon
 */
function renderReportOrdersTable(reportArg = null) {
  const tbody = document.getElementById('report-orders-tbody');
  const countLabel = document.getElementById('rep-orders-count-label');
  if (!tbody) return;

  const rep = reportArg && Array.isArray(reportArg.auditRows)
    ? reportArg
    : getActiveChannelAuditBundle().activeRep;
  const rows = Array.isArray(rep?.auditRows) ? rep.auditRows : [];

  const filtered = rows.filter(row => {
    if (!row) return false;
    const status = String(row.status || '').toLowerCase();
    const pay = row.paymentSplit || { mode: row.paymentMode || 'cash', cash: 0, digital: 0 };

    if (reportStatusFilter === 'delivered' && status !== 'delivered' && status !== 'settled' && status !== 'collected') return false;
    if (reportStatusFilter === 'cash' && pay.cash <= 0 && pay.mode !== 'cash') return false;
    if (reportStatusFilter === 'online' && pay.digital <= 0 && !['upi', 'card', 'online'].includes(pay.mode)) return false;
    if (reportStatusFilter === 'split' && pay.mode !== 'split') return false;
    if (reportStatusFilter === 'cancelled' && status !== 'cancelled' && status !== 'rejected') return false;

    if (reportOrderSearchQuery) {
      const q = reportOrderSearchQuery;
      const haystack = [
        row.displayId,
        row.id,
        row.customerOrTable,
        row.secondaryMeta,
        row.channelLabel,
        ...(Array.isArray(row.items) ? row.items.map(it => it.name || '') : [])
      ].filter(Boolean).join(' ').toLowerCase();
      if (!haystack.includes(q)) return false;
    }

    return true;
  });

  if (countLabel) countLabel.textContent = `${filtered.length}`;

  const previewOrders = document.getElementById('rep-bar-preview-orders');
  if (previewOrders) {
    previewOrders.textContent = `${filtered.length} Shown (${rep.count} Settled • ${rep.channelLabel})`;
  }

  if (filtered.length === 0) {
    tbody.innerHTML = `<tr><td colspan="9" class="text-center" style="padding: 30px; color: #94A3B8;"><i class="fa-solid fa-receipt" style="font-size: 1.6rem; opacity: 0.5; margin-bottom: 8px; display: block;"></i>No ${escapeHtml(rep.channelLabel || '')} records found matching this period and filter selection.</td></tr>`;
    return;
  }

  tbody.innerHTML = filtered.map((row, idx) => {
    const dateObj = row.timestampMs ? new Date(row.timestampMs) : new Date();
    const datePart = dateObj.toLocaleDateString('en-IN', { day: '2-digit', month: 'short' });
    const timePart = dateObj.toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit', hour12: true });
    const chClass = row.channel === 'dine_in' ? 'ch-dine-in' : row.channel === 'parcel' ? 'ch-parcel' : 'ch-delivery';
    const chIcon = row.channel === 'dine_in' ? 'fa-utensils' : row.channel === 'parcel' ? 'fa-bag-shopping' : 'fa-motorcycle';

    const items = Array.isArray(row.items) ? row.items : [];
    const itemsSummary = items.map(it => `${it.quantity || 1}x ${it.name}`).join(', ') || 'Items';

    const pay = row.paymentSplit || { mode: row.paymentMode || 'cash', cash: row.amount, digital: 0 };
    let payChipText = 'Cash';
    let payChipClass = 'num-amber';
    let payIcon = 'fa-money-bill-wave';
    if (pay.mode === 'split') {
      payChipText = `Split (₹${formatInr(pay.cash)} + ₹${formatInr(pay.digital)})`;
      payChipClass = 'num-purple';
      payIcon = 'fa-code-branch';
    } else if (pay.mode === 'card') {
      payChipText = 'Card';
      payChipClass = 'num-teal';
      payIcon = 'fa-credit-card';
    } else if (pay.mode === 'upi' || pay.mode === 'online') {
      payChipText = row.channel === 'delivery' ? 'Online/UPI' : 'UPI';
      payChipClass = 'num-teal';
      payIcon = 'fa-qrcode';
    } else if (row.channel === 'delivery') {
      payChipText = 'COD Cash';
    }

    const status = String(row.status || 'settled').toLowerCase();
    const statusChipClass = (status === 'delivered' || status === 'settled' || status === 'collected')
      ? 'success'
      : (status === 'cancelled' || status === 'rejected')
        ? 'cancelled'
        : 'pending';

    return `
      <tr>
        <td>
          <div style="display:flex; flex-direction:column; gap:3px;">
            <span class="rep-ch-badge ${chClass}"><i class="fa-solid ${chIcon}"></i> ${escapeHtml(row.channelLabel)}</span>
            <strong style="font-size:0.84rem;">${escapeHtml(row.displayId)}</strong>
          </div>
        </td>
        <td style="font-size: 0.76rem; color: #64748B;">
          <div>${escapeHtml(timePart)}</div>
          <div style="font-size:0.7rem; color:#94A3B8;">${escapeHtml(datePart)}</div>
        </td>
        <td>
          <div style="font-weight: 600;">${escapeHtml(row.customerOrTable)}</div>
          <div style="font-size: 0.72rem; color: #94A3B8;">${escapeHtml(row.secondaryMeta || '—')}</div>
        </td>
        <td style="max-width: 220px; font-size: 0.78rem; color: #475569;" title="${escapeHtml(itemsSummary)}">${escapeHtml(itemsSummary)}</td>
        <td>
          <span class="report-meta-chip ${payChipClass}" style="font-size: 0.7rem;">
            <i class="fa-solid ${payIcon}"></i> ${escapeHtml(payChipText)}
          </span>
        </td>
        <td style="font-size: 0.8rem;">${escapeHtml(row.secondaryMeta || (row.channel === 'dine_in' ? 'Dine-In Hall' : row.channel === 'parcel' ? 'Walk-In Counter' : 'Unassigned'))}</td>
        <td class="text-right font-bold" style="font-size: 0.92rem;">₹${formatInr(row.amount)}</td>
        <td class="text-center"><span class="status-chip ${statusChipClass}">${escapeHtml(status)}</span></td>
        <td class="text-center">
          <button type="button" class="btn-cal-order-receipt" data-row-idx="${idx}" style="background: #F1F5F9; border: 1px solid #CBD5E1; color: #0F172A; border-radius: 6px; padding: 4px 8px; font-size: 0.74rem; font-weight: 700; cursor: pointer;">
            <i class="fa-solid fa-eye"></i> View
          </button>
        </td>
      </tr>
    `;
  }).join('');

  tbody.querySelectorAll('.btn-cal-order-receipt').forEach(btn => {
    btn.addEventListener('click', () => {
      const idx = Number(btn.getAttribute('data-row-idx'));
      const row = Number.isFinite(idx) ? filtered[idx] : null;
      if (row) openChannelAuditBillModal(row);
    });
  });
}

/**
 * Generates an executive printable financial audit statement for the selected channel and date/range (100% Read-Only)
 */
function printCalendarReport() {
  const { bounds, channel, activeRep, deliveryRep, dineInRep, parcelRep } = getActiveChannelAuditBundle();
  const printContainer = document.getElementById('print-report-container');
  if (!printContainer) return;

  const netDrawer = Math.round(activeRep.netCashInDrawer || 0);
  const netRetention = Math.round(activeRep.netRetention || 0);

  const channelSharesHtml = channel === 'all' ? `
    <div style="display:grid; grid-template-columns:repeat(3,1fr); gap:10px; margin-bottom:18px;">
      <div style="border:1px solid #CBD5E1; padding:10px; border-radius:6px; background:#F8FAFC;">
        <div style="font-size:0.72rem; color:#475569; font-weight:bold;">DELIVERY CHANNEL</div>
        <div style="font-size:1.15rem; font-weight:bold;">₹${formatInr(deliveryRep.revenue)}</div>
        <div style="font-size:0.72rem; color:#64748B;">${deliveryRep.count} orders • Rider Pay ₹${formatInr(deliveryRep.riderPayouts)}</div>
      </div>
      <div style="border:1px solid #CBD5E1; padding:10px; border-radius:6px; background:#F8FAFC;">
        <div style="font-size:0.72rem; color:#475569; font-weight:bold;">DINE-IN CHANNEL</div>
        <div style="font-size:1.15rem; font-weight:bold;">₹${formatInr(dineInRep.revenue)}</div>
        <div style="font-size:0.72rem; color:#64748B;">${dineInRep.count} bills • GST ₹${formatInr(dineInRep.gstTotal)} • SC ₹${formatInr(dineInRep.serviceCharge)}</div>
      </div>
      <div style="border:1px solid #CBD5E1; padding:10px; border-radius:6px; background:#F8FAFC;">
        <div style="font-size:0.72rem; color:#475569; font-weight:bold;">PARCEL CHANNEL</div>
        <div style="font-size:1.15rem; font-weight:bold;">₹${formatInr(parcelRep.revenue)}</div>
        <div style="font-size:0.72rem; color:#64748B;">${parcelRep.count} bills • GST ₹${formatInr(parcelRep.gstTotal)} • Pkg Fee ₹${formatInr(parcelRep.parcelFee)}</div>
      </div>
    </div>
  ` : '';

  const riderSnapshotHtml = (channel === 'all' || channel === 'delivery') ? `
    <div style="margin-top: 20px;">
      <h4 style="margin: 0 0 8px 0; font-size: 0.95rem; text-transform: uppercase;">Delivery Boys Settlement Breakdown</h4>
      ${(function() {
        const rTable = document.getElementById('report-rider-table');
        if (!rTable) return '<p>No delivery riders.</p>';
        const clone = rTable.cloneNode(true);
        clone.querySelectorAll('span').forEach(s => {
          if (s.textContent.includes('PIN:')) s.remove();
        });
        return clone.outerHTML;
      })()}
    </div>
  ` : '';

  printContainer.innerHTML = `
    <div style="padding: 28px; font-family: sans-serif; color: #000; background: #FFF;">
      <div style="border-bottom: 2px solid #000; padding-bottom: 12px; margin-bottom: 18px; display: flex; justify-content: space-between; align-items: flex-end;">
        <div>
          <h1 style="margin: 0; font-size: 1.6rem; letter-spacing: -0.01em;">👑 SMM TAJ IMPERIA</h1>
          <h3 style="margin: 4px 0 0 0; font-size: 1.1rem; color: #111;">Executive Financial Audit Statement — ${escapeHtml(activeRep.channelLabel)}</h3>
          <p style="margin: 4px 0 0 0; font-size: 0.82rem; color: #555;">Audited Horizon: <strong>${escapeHtml(bounds.label)}</strong></p>
        </div>
        <div style="text-align: right; font-size: 0.78rem; color: #666;">
          <div>Generated on: ${new Date().toLocaleString('en-IN')}</div>
          <div style="font-weight: bold; color: #111; margin-top: 2px;">🔒 100% READ-ONLY CERTIFIED RECORD</div>
        </div>
      </div>

      ${channelSharesHtml}

      <!-- Financial Metrics Grid -->
      <div style="display: grid; grid-template-columns: repeat(3, 1fr); gap: 12px; margin-bottom: 16px;">
        <div style="border: 1px solid #000; padding: 12px; border-radius: 6px;">
          <span style="display: block; font-size: 0.72rem; color: #444; font-weight: bold;">TOTAL SALES EARNINGS</span>
          <span style="font-size: 1.4rem; font-weight: bold;">₹${formatInr(activeRep.revenue)}</span>
          <div style="font-size: 0.72rem; color: #666;">${activeRep.count} settled bills/orders • AOV ₹${formatInr(activeRep.aov)}</div>
        </div>
        <div style="border: 1px solid #000; padding: 12px; border-radius: 6px;">
          <span style="display: block; font-size: 0.72rem; color: #444; font-weight: bold;">CASH COLLECTED</span>
          <span style="font-size: 1.4rem; font-weight: bold;">₹${formatInr(activeRep.cashRevenue)}</span>
          <div style="font-size: 0.72rem; color: #666;">${activeRep.cashPercent}% of Sales</div>
        </div>
        <div style="border: 1px solid #000; padding: 12px; border-radius: 6px;">
          <span style="display: block; font-size: 0.72rem; color: #444; font-weight: bold;">UPI / ONLINE / CARD</span>
          <span style="font-size: 1.4rem; font-weight: bold;">₹${formatInr(activeRep.digitalRevenue)}</span>
          <div style="font-size: 0.72rem; color: #666;">${activeRep.digitalPercent}% of Sales</div>
        </div>
        <div style="border: 1px solid #000; padding: 12px; border-radius: 6px;">
          <span style="display: block; font-size: 0.72rem; color: #444; font-weight: bold;">PAID TO RIDERS</span>
          <span style="font-size: 1.4rem; font-weight: bold;">₹${formatInr(Math.round(activeRep.riderPayouts))}</span>
          <div style="font-size: 0.72rem; color: #666;">${activeRep.fleetKms.toFixed(1)} km fleet driven</div>
        </div>
        <div style="border: 1px solid #000; padding: 12px; border-radius: 6px;">
          <span style="display: block; font-size: 0.72rem; color: #444; font-weight: bold;">NET CASH IN DRAWER</span>
          <span style="font-size: 1.4rem; font-weight: bold;">₹${formatInr(netDrawer)}</span>
          <div style="font-size: 0.72rem; color: #666;">Cash Collected − Cash Rider Pay</div>
        </div>
        <div style="border: 1px solid #000; padding: 12px; border-radius: 6px;">
          <span style="display: block; font-size: 0.72rem; color: #444; font-weight: bold;">NET SALES RETENTION</span>
          <span style="font-size: 1.4rem; font-weight: bold;">₹${formatInr(netRetention)}</span>
          <div style="font-size: 0.72rem; color: #666;">Sales − Rider Expenses</div>
        </div>
      </div>

      <div style="border: 1px solid #CBD5E1; padding: 10px 14px; border-radius: 6px; margin-bottom: 18px; font-size: 0.8rem;">
        <strong>Taxes &amp; Charges Breakdown:</strong>
        Subtotal ₹${formatInr(activeRep.subtotal)} &nbsp;|&nbsp;
        GST ₹${formatInr(activeRep.gstTotal)} (CGST ₹${formatInr(activeRep.cgst)} + SGST ₹${formatInr(activeRep.sgst)}) &nbsp;|&nbsp;
        Service Charge ₹${formatInr(activeRep.serviceCharge)} &nbsp;|&nbsp;
        Parcel Fee ₹${formatInr(activeRep.parcelFee)} &nbsp;|&nbsp;
        Delivery Fee ₹${formatInr(activeRep.deliveryFee)} &nbsp;|&nbsp;
        Discounts −₹${formatInr(activeRep.discount)}
      </div>

      ${riderSnapshotHtml}

      <!-- Dish Sales Summary Snapshot -->
      <div style="margin-top: 24px;">
        <h4 style="margin: 0 0 8px 0; font-size: 0.95rem; text-transform: uppercase;">Menu Items Sales Summary (${escapeHtml(activeRep.channelLabel)})</h4>
        ${document.getElementById('report-dishes-table')?.outerHTML || '<p>No menu items.</p>'}
      </div>

      <!-- Signatures -->
      <div style="margin-top: 48px; display: flex; justify-content: space-between; font-size: 0.85rem; color: #333;">
        <div>Executive Auditor: Owner Portal System</div>
        <div style="border-top: 1px solid #000; width: 220px; text-align: center; padding-top: 6px;">Proprietor / Owner Signature</div>
      </div>
    </div>
  `;

  window.print();
  const cleanupPrint = () => {
    if (printContainer) printContainer.innerHTML = '';
  };
  window.addEventListener('afterprint', cleanupPrint, { once: true });
  setTimeout(cleanupPrint, 3000);
}

/**
 * Exports the active channel & date horizon audit records into CSV
 */
function exportCalendarReportCSV() {
  const { bounds, activeRep } = getActiveChannelAuditBundle();
  const rowsList = Array.isArray(activeRep?.auditRows) ? activeRep.auditRows : [];

  const headers = [
    'Channel',
    'Bill / Order ID',
    'Date',
    'Time',
    'Customer / Table',
    'Contact / Rider / Waiter',
    'Payment Mode',
    'Cash Amount (INR)',
    'Digital UPI/Card (INR)',
    'Item Subtotal (INR)',
    'CGST (INR)',
    'SGST (INR)',
    'Service Charge (INR)',
    'Parcel Fee (INR)',
    'Delivery Fee (INR)',
    'Discount (INR)',
    'Grand Total (INR)',
    'Status',
    'Items Summary'
  ];

  const rows = rowsList.map(row => {
    const dateObj = row.timestampMs ? new Date(row.timestampMs) : new Date();
    const dateStr = dateObj.toLocaleDateString('en-IN');
    const timeStr = dateObj.toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit', hour12: true });
    const pay = row.paymentSplit || { mode: row.paymentMode || 'cash', cash: row.amount, digital: 0 };
    const items = Array.isArray(row.items) ? row.items : [];
    const itemsSummary = items.map(it => `${it.quantity || 1}x ${it.name}`).join('; ');

    return [
      sanitizeCsvCell(row.channelLabel || ''),
      sanitizeCsvCell(row.displayId || row.id || ''),
      sanitizeCsvCell(dateStr),
      sanitizeCsvCell(timeStr),
      sanitizeCsvCell(row.customerOrTable || ''),
      sanitizeCsvCell(row.secondaryMeta || ''),
      sanitizeCsvCell(String(pay.mode || 'cash').toUpperCase()),
      sanitizeCsvCell(pay.cash || 0),
      sanitizeCsvCell(pay.digital || 0),
      sanitizeCsvCell(row.subtotal || 0),
      sanitizeCsvCell(row.cgst || 0),
      sanitizeCsvCell(row.sgst || 0),
      sanitizeCsvCell(row.serviceCharge || 0),
      sanitizeCsvCell(row.parcelFee || 0),
      sanitizeCsvCell(row.deliveryFee || 0),
      sanitizeCsvCell(row.discount || 0),
      sanitizeCsvCell(row.amount || 0),
      sanitizeCsvCell(row.status || 'settled'),
      sanitizeCsvCell(itemsSummary)
    ].join(',');
  });

  const csvText = [headers.join(','), ...rows].join('\n');
  const blob = new Blob([csvText], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.setAttribute('href', url);
  const safeChannel = String(activeRep.channelLabel || 'All').replace(/[^a-zA-Z0-9_-]/g, '_');
  const safeLabel = bounds.label.replace(/[^a-zA-Z0-9_-]/g, '_');
  link.setAttribute('download', `SMM_Taj_Imperia_${safeChannel}_Audit_${safeLabel}.csv`);
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

// ==============================================================
// 15. CORNERS SEPARATED LEDGER, ITEM CUTS & MANUAL PAYOUTS
// ==============================================================

export async function renderOwnerCornersView(forceFetch = true) {
  const mainSalesEl = document.getElementById('owner-corner-main-sales');
  const baseSalesEl = document.getElementById('owner-corner-base-sales');
  const markupEarnedEl = document.getElementById('owner-corner-markup-earned');
  const dueTotalEl = document.getElementById('owner-corner-due-total');
  const settleListEl = document.getElementById('owner-corners-settlement-list');
  const cutSelectEl = document.getElementById('owner-cut-corner-select');
  const cutEditorEl = document.getElementById('owner-corners-markup-editor');
  const historyEl = document.getElementById('owner-corners-payout-history');
  const couponsToggleEl = document.getElementById('owner-toggle-corners-coupons');
  const dynamicToggleEl = document.getElementById('owner-toggle-corners-dynamic');
  const navBadgeEl = document.getElementById('nav-badge-corners');

  const settings = typeof dataService.getSettings === 'function' ? dataService.getSettings() : {};
  if (couponsToggleEl) couponsToggleEl.checked = settings.cornersCouponsMasterEnabled !== false;
  if (dynamicToggleEl) dynamicToggleEl.checked = settings.cornersDynamicPricingMasterEnabled !== false;

  if (forceFetch || !ownerCornerLedgerCache) {
    try {
      if (typeof dataService.listCornerPayouts === 'function') {
        ownerCornerLedgerCache = await dataService.listCornerPayouts();
      }
      if (typeof dataService.listCorners === 'function') {
        await dataService.listCorners(true);
      }
    } catch (err) {
      console.warn('[Owner Corners] Failed to fetch corner payouts ledger:', err?.message || err);
    }
  }

  const ledger = ownerCornerLedgerCache || {};
  const mainSummary = ledger.mainKitchenSummary || {};
  const ledgerCorners = Array.isArray(ledger.corners) ? ledger.corners : [];
  const allCorners = typeof dataService.getCorners === 'function' ? (dataService.getCorners() || []) : [];
  const outsideCorners = allCorners.filter(c => c.cornerType !== 'personal');
  const cornerNameById = new Map(allCorners.map(c => [String(c.id), c.name || c.id]));

  const flattenedHistory = ledgerCorners.flatMap(lc => Array.isArray(lc.payoutHistory) ? lc.payoutHistory : []);
  const rawPayouts = Array.isArray(ledger.payouts) && ledger.payouts.length > 0 ? ledger.payouts : flattenedHistory;
  const payouts = [...rawPayouts].sort((a, b) => Date.parse(b.paid_at || b.paidAt || 0) - Date.parse(a.paid_at || a.paidAt || 0));

  const pricingRows = Array.isArray(ledger.pricing)
    ? ledger.pricing
    : (typeof dataService.getCornerPricing === 'function' ? dataService.getCornerPricing() : []);

  const pricingMap = new Map();
  (pricingRows || []).forEach(p => {
    const id = String(p?.dishId || p?.dish_id || '').trim();
    if (id) pricingMap.set(id, p);
  });

  // Compute totals across all outside corners (Daily software fee reduces Corner payable, NEVER Owner commission)
  let totalBaseSales = 0;
  let totalMarkup = 0;
  let totalUnsettledDue = 0;
  let unsettledCornerCount = 0;

  ledgerCorners.forEach(lc => {
    const lcCorner = lc?.corner || {};
    if (lcCorner.cornerType === 'personal') return;
    const base = Number(lc.unsettledGrossSales ?? lc.baseSales ?? lc.unsettledBaseSales ?? 0) || 0;
    const markup = Number(lc.unsettledOwnerMarkup ?? lc.ownerMarkup ?? lc.unsettledMarkup ?? 0) || 0;
    const netCorner = Number(lc.unsettledNetCornerShare ?? lc.netCornerShare ?? lc.unsettledNetShare ?? 0) || 0;
    const calcFee = Number(lc.calculatedDailySoftwareFee ?? 0) || 0;
    const netPayable = Number(lc.unsettledNetPayable ?? Math.max(0, netCorner - calcFee)) || 0;
    totalBaseSales += base;
    totalMarkup += markup;
    totalUnsettledDue += netPayable;
    if ((Number(lc.unsettledOrderCount ?? lc.unsettledCount ?? 0) || 0) > 0 || netPayable > 0) {
      unsettledCornerCount++;
    }
  });

  if (navBadgeEl) {
    navBadgeEl.textContent = String(unsettledCornerCount);
    navBadgeEl.style.display = unsettledCornerCount > 0 ? '' : 'none';
  }
  if (mainSalesEl) {
    const mainRev = Number(
      mainSummary.mainKitchenSales ?? mainSummary.totalRevenue ?? mainSummary.mainRevenue ?? 0
    ) || 0;
    mainSalesEl.textContent = `₹${Math.round(mainRev).toLocaleString('en-IN')}`;
  }
  if (baseSalesEl) baseSalesEl.textContent = `₹${Math.round(totalBaseSales).toLocaleString('en-IN')}`;
  if (markupEarnedEl) markupEarnedEl.textContent = `₹${Math.round(totalMarkup).toLocaleString('en-IN')}`;
  if (dueTotalEl) dueTotalEl.textContent = `₹${Math.round(totalUnsettledDue).toLocaleString('en-IN')}`;

  // Render Settlement Cards
  if (settleListEl) {
    const outsideLedgerCorners = ledgerCorners.filter(lc => lc?.corner?.cornerType !== 'personal');
    if (outsideCorners.length === 0 && outsideLedgerCorners.length === 0) {
      settleListEl.innerHTML = `<div style="padding:18px; background:#FFF; border:1px dashed #CBD5E1; border-radius:12px; color:#64748B;">No Outside Corners configured yet. Main Kitchen can add Corners in Admin &rarr; Corners.</div>`;
    } else {
      const ledgerById = new Map(outsideLedgerCorners.map(lc => [String(lc.corner?.id || lc.cornerId || lc.id || ''), lc]));
      const activeIds = new Set(outsideCorners.map(c => String(c.id || c.cornerId || '')));
      const extraDeletedUnsettled = outsideLedgerCorners.filter(lc => {
        const lid = String(lc.corner?.id || lc.cornerId || lc.id || '');
        return lid && !activeIds.has(lid) && ((Number(lc.unsettledOrderCount ?? 0) || 0) > 0 || (Number(lc.unsettledNetCornerShare ?? 0) || 0) > 0);
      });
      const cardsSource = outsideCorners.length > 0 ? [...outsideCorners, ...extraDeletedUnsettled] : outsideLedgerCorners;
      settleListEl.innerHTML = cardsSource.map(c => {
        const lcCorner = c.corner || {};
        const cid = String(c.id || c.cornerId || lcCorner.id || '');
        const lc = ledgerById.get(cid) || c;
        const resolvedCorner = lc.corner || c;
        const cornerName = escapeHtml(resolvedCorner.name || lc.cornerName || 'Outside Corner');
        const mainImgFallback = typeof dataService.getMainCornerImage === 'function' ? dataService.getMainCornerImage() : '/images/taj-logo.png';
        const cornerImgUrl = typeof dataService.sanitizeCornerImageUrl === 'function'
          ? dataService.sanitizeCornerImageUrl(resolvedCorner.image, mainImgFallback)
          : (resolvedCorner.image || mainImgFallback);

        const unsettledOrders = Number(lc.unsettledOrderCount ?? lc.unsettledCount ?? 0) || 0;
        const unsettledDays = Number(lc.unsettledDayCount ?? (Array.isArray(lc.unsettledDays) ? lc.unsettledDays.length : (unsettledOrders > 0 ? 1 : 0))) || 0;
        const chargeableDays = Number(lc.chargeableSoftwareFeeDayCount ?? (unsettledOrders > 0 ? unsettledDays : 0)) || 0;
        const baseSales = Number(lc.unsettledGrossSales ?? lc.baseSales ?? lc.unsettledBaseSales ?? 0) || 0;
        const ownerMarkup = Number(lc.unsettledOwnerMarkup ?? lc.ownerMarkup ?? lc.unsettledMarkup ?? 0) || 0;
        const couponDeduct = Number(lc.unsettledCouponDeduction ?? lc.couponCornerShare ?? lc.couponDeduction ?? 0) || 0;
        const netShare = Number(lc.unsettledNetCornerShare ?? lc.netCornerShare ?? lc.unsettledNetShare ?? 0) || 0;
        const dailyRate = Number(
          lc.dailySoftwareFeeRate ?? lc.defaultSoftwareFee ?? resolvedCorner.defaultSoftwareFee ??
          c.defaultSoftwareFee ?? c.softwareFeeDefault ?? c.software_fee_default ?? 0
        ) || 0;
        const defaultFee = unsettledOrders > 0
          ? Number(lc.calculatedDailySoftwareFee ?? Math.round(dailyRate * chargeableDays * 100) / 100) || 0
          : 0;
        const initialFinal = Math.max(0, Math.round((netShare - defaultFee) * 100) / 100);
        const dayMetaText = unsettledOrders > 0
          ? `${unsettledOrders} unsettled order${unsettledOrders === 1 ? '' : 's'} &bull; ${chargeableDays} fee day${chargeableDays === 1 ? '' : 's'} due (₹${dailyRate}/day)`
          : `0 unsettled orders &bull; Daily fee ₹${dailyRate}/day`;

        return `
          <article class="owner-corner-settle-card" data-corner-id="${escapeHtml(cid)}">
            <div style="display:flex; justify-content:space-between; align-items:center; gap:10px;">
              <div style="display:flex; align-items:center; gap:10px; min-width:0;">
                <img src="${escapeHtml(cornerImgUrl)}" alt="${cornerName}" style="width:40px; height:40px; border-radius:50%; object-fit:cover; border:1.5px solid #FED7AA; flex-shrink:0;" onerror="if(this.src.indexOf('/images/taj-logo.png')===-1){this.src='/images/taj-logo.png';}">
                <div style="min-width:0;">
                  <div style="font-weight:800; font-size:1.02rem; white-space:nowrap; overflow:hidden; text-overflow:ellipsis;">${cornerName}</div>
                  <div style="font-size:0.74rem; color:#64748B;">${dayMetaText}</div>
                </div>
              </div>
              <span style="padding:4px 10px; border-radius:9999px; font-size:0.74rem; font-weight:800; flex-shrink:0; background:${resolvedCorner.isEnabledByKitchen === false ? '#FEE2E2' : '#D1FAE5'}; color:${resolvedCorner.isEnabledByKitchen === false ? '#991B1B' : '#065F46'};">
                ${resolvedCorner.isEnabledByKitchen === false ? 'Kitchen Locked' : 'Active'}
              </span>
            </div>

            <div class="owner-corner-math-row"><span>Corner Base Sales</span><strong>₹${baseSales.toFixed(2)}</strong></div>
            ${couponDeduct > 0 ? `<div class="owner-corner-math-row"><span>Corner Coupon Share</span><strong style="color:#DC2626;">−₹${couponDeduct.toFixed(2)}</strong></div>` : ''}
            <div class="owner-corner-math-row" style="border-top:1px dashed #E2E8F0; padding-top:6px;">
              <span>Corner Share Before Daily Fee</span><strong>₹${netShare.toFixed(2)}</strong>
            </div>

            <div style="display:flex; align-items:center; justify-content:space-between; gap:8px;">
              <label style="font-size:0.78rem; font-weight:700; color:#475569;">Daily Software Fee (₹${dailyRate}/day &times; ${chargeableDays}d, deducted from Corner):</label>
              <input type="number" min="0" step="1" class="owner-cut-input owner-corner-software-fee" value="${defaultFee}" data-net-share="${netShare}" data-cid="${escapeHtml(cid)}">
            </div>

            <div class="owner-corner-math-row" style="background:#ECFDF5; padding:8px 10px; border-radius:8px; font-weight:800; color:#065F46;">
              <span>Final Net Payout to Corner</span>
              <span class="owner-corner-final-payout" id="corner-final-payout-${escapeHtml(cid)}">₹${initialFinal.toFixed(2)}</span>
            </div>

            <div class="owner-corner-math-row" style="background:#FFFBEB; padding:6px 10px; border-radius:8px; border:1px solid #FDE68A; font-size:0.78rem;">
              <span style="color:#92400E; font-weight:700;">Owner Commission / Cut Kept (Untouched)</span>
              <strong style="color:#B45309;">+₹${ownerMarkup.toFixed(2)}</strong>
            </div>

            <div style="display:flex; gap:8px;">
              <input type="text" class="owner-form-input owner-corner-payout-ref" placeholder="UPI / Cash Ref (optional)" style="flex:1; padding:8px 10px; font-size:0.8rem;" data-cid="${escapeHtml(cid)}">
              <button type="button" class="btn-mark-payout-paid btn-mark-corner-paid" data-cid="${escapeHtml(cid)}" ${inFlightCornerPayoutIds.has(cid) || (unsettledOrders <= 0 && netShare <= 0) ? 'disabled style="opacity:0.55;"' : ''}>
                <i class="fa-solid fa-check-double"></i> ${inFlightCornerPayoutIds.has(cid) ? 'Processing...' : 'Mark Paid'}
              </button>
            </div>
          </article>`;
      }).join('');

      settleListEl.querySelectorAll('.owner-corner-software-fee').forEach(inp => {
        inp.addEventListener('input', () => {
          const cid = inp.getAttribute('data-cid');
          const netShare = Number(inp.getAttribute('data-net-share')) || 0;
          const fee = Math.max(0, Number(inp.value) || 0);
          const finalEl = document.getElementById(`corner-final-payout-${cid}`);
          if (finalEl) {
            finalEl.textContent = `₹${Math.max(0, Math.round((netShare - fee) * 100) / 100).toFixed(2)}`;
          }
        });
      });

      settleListEl.querySelectorAll('.btn-mark-corner-paid').forEach(btn => {
        btn.addEventListener('click', async () => {
          const cid = btn.getAttribute('data-cid');
          if (!cid || inFlightCornerPayoutIds.has(cid)) return;
          const card = btn.closest('.owner-corner-settle-card');
          const feeInput = card?.querySelector('.owner-corner-software-fee');
          const refInput = card?.querySelector('.owner-corner-payout-ref');
          const softwareFee = Math.max(0, Number(feeInput?.value) || 0);
          const payoutRef = String(refInput?.value || '').trim();
          inFlightCornerPayoutIds.add(cid);
          btn.disabled = true;
          let markSucceeded = false;
          try {
            await dataService.markCornerPaid({ cornerId: cid, softwareFee, payoutRef });
            markSucceeded = true;
            showToast('✓ Corner payout marked as Paid!', 'success');
          } catch (err) {
            showToast(`⚠️ ${err?.message || 'Failed to mark corner paid'}`, 'error');
          } finally {
            inFlightCornerPayoutIds.delete(cid);
          }
          if (markSucceeded) {
            await renderOwnerCornersView(true);
          } else {
            const safeCid = (typeof CSS !== 'undefined' && typeof CSS.escape === 'function') ? CSS.escape(cid) : cid;
            const liveBtn = settleListEl.querySelector(`.btn-mark-corner-paid[data-cid="${safeCid}"]`) || btn;
            liveBtn.disabled = false;
            liveBtn.style.opacity = '';
            liveBtn.innerHTML = '<i class="fa-solid fa-check-double"></i> Mark Paid';
          }
        });
      });
    }
  }

  // Render Per-Item Owner Cut Editor
  if (cutSelectEl && cutEditorEl) {
    const prevSelected = cutSelectEl.value;
    cutSelectEl.innerHTML = outsideCorners.length === 0
      ? '<option value="">No Outside Corners yet</option>'
      : outsideCorners.map(c => `<option value="${escapeHtml(c.id)}">${escapeHtml(c.name)}</option>`).join('');
    if (prevSelected && outsideCorners.some(c => c.id === prevSelected)) {
      cutSelectEl.value = prevSelected;
    }

    const renderCutRows = () => {
      const selectedCid = cutSelectEl.value;
      const allDishes = typeof dataService.getDishes === 'function' ? (dataService.getDishes() || []) : [];
      const cornerDishes = allDishes.filter(d => String(d?.cornerId || d?.corner_id || '') === selectedCid);
      if (!selectedCid || cornerDishes.length === 0) {
        cutEditorEl.innerHTML = '<div style="padding:16px; background:#FFF; border:1px dashed #CBD5E1; border-radius:12px; color:#64748B;">No menu items linked to this outside corner yet.</div>';
        return;
      }
      cutEditorEl.innerHTML = `
        <div class="owner-table-wrapper">
        <table class="owner-cut-table">
          <thead>
            <tr>
              <th>Dish Item</th>
              <th>Corner Rate (₹)</th>
              <th>Owner Cut / Markup (₹)</th>
              <th>Customer Selling Price (₹)</th>
            </tr>
          </thead>
          <tbody>
            ${cornerDishes.map(d => {
              const pr = pricingMap.get(d.id);
              const portions = typeof getDishPortions === 'function' ? getDishPortions(d) : [];
              if (portions.length >= 2) {
                return portions.map(p => {
                  const baseRate = p.cornerPrice !== undefined
                    ? (Number(p.cornerPrice) || 0)
                    : (p.key === 'full' && pr
                      ? (Number(pr.cornerPrice ?? pr.corner_price ?? p.price) || 0)
                      : (Number(p.price) || 0));
                  const markup = p.ownerMarkup !== undefined
                    ? (Number(p.ownerMarkup) || 0)
                    : (p.key === 'full' && pr
                      ? (Number(pr.ownerMarkup ?? pr.owner_markup ?? 0) || 0)
                      : 0);
                  const selling = Math.round((baseRate + markup) * 100) / 100;
                  return `
                    <tr data-dish-id="${escapeHtml(d.id)}" data-portion-key="${escapeHtml(p.key)}">
                      <td><strong>${escapeHtml(d.name || '')}</strong> <span style="display:inline-block; margin-left:4px; padding:1px 6px; border-radius:999px; background:#EEF2FF; color:#4338CA; font-size:0.74rem; font-weight:700;">${escapeHtml(p.label)}</span></td>
                      <td><input type="number" min="0" step="1" class="owner-cut-input js-cut-base" value="${baseRate}"></td>
                      <td><input type="number" min="0" step="1" class="owner-cut-input js-cut-markup" value="${markup}"></td>
                      <td><strong class="js-cut-total" style="color:#059669;">₹${selling}</strong></td>
                    </tr>`;
                }).join('');
              }
              const baseRate = pr ? (Number(pr.cornerPrice ?? pr.corner_price ?? d.price) || 0) : (Number(d.price) || 0);
              const markup = pr ? (Number(pr.ownerMarkup ?? pr.owner_markup ?? 0) || 0) : 0;
              const selling = Math.round((baseRate + markup) * 100) / 100;
              return `
                <tr data-dish-id="${escapeHtml(d.id)}">
                  <td><strong>${escapeHtml(d.name || '')}</strong></td>
                  <td><input type="number" min="0" step="1" class="owner-cut-input js-cut-base" value="${baseRate}"></td>
                  <td><input type="number" min="0" step="1" class="owner-cut-input js-cut-markup" value="${markup}"></td>
                  <td><strong class="js-cut-total" style="color:#059669;">₹${selling}</strong></td>
                </tr>`;
            }).join('')}
          </tbody>
        </table>
        </div>`;

      cutEditorEl.querySelectorAll('tr[data-dish-id]').forEach(row => {
        const baseEl = row.querySelector('.js-cut-base');
        const markupEl = row.querySelector('.js-cut-markup');
        const totalEl = row.querySelector('.js-cut-total');
        const recalc = () => {
          const sum = (Math.max(0, Number(baseEl?.value) || 0)) + (Math.max(0, Number(markupEl?.value) || 0));
          if (totalEl) totalEl.textContent = `₹${Math.round(sum * 100) / 100}`;
        };
        baseEl?.addEventListener('input', recalc);
        markupEl?.addEventListener('input', recalc);
      });
    };

    cutSelectEl.onchange = renderCutRows;
    renderCutRows();
  }

  // Render Payout History
  if (historyEl) {
    if (payouts.length === 0) {
      historyEl.innerHTML = '<div style="padding:14px; color:#64748B; font-size:0.84rem;">No corner settlements recorded yet.</div>';
    } else {
      historyEl.innerHTML = `
        <div class="owner-table-wrapper">
        <table class="owner-cut-table">
          <thead>
            <tr>
              <th>Date</th>
              <th>Corner</th>
              <th>Corner Share</th>
              <th>Daily Software Fee</th>
              <th>Net Paid to Corner</th>
              <th>Reference</th>
            </tr>
          </thead>
          <tbody>
            ${payouts.slice(0, 30).map(p => {
              const dt = p.paidAt || p.paid_at || p.createdAt || p.created_at;
              const dateStr = dt ? new Date(dt).toLocaleString('en-IN') : '--';
              const pCid = String(p.cornerId || p.corner_id || '');
              const pCornerLabel = p.cornerName || p.corner_name || cornerNameById.get(pCid) || pCid;
              return `
                <tr>
                  <td>${escapeHtml(dateStr)}</td>
                  <td><strong>${escapeHtml(pCornerLabel)}</strong></td>
                  <td>₹${Number(p.netCornerShare ?? p.net_corner_share ?? 0).toFixed(2)}</td>
                  <td style="color:#DC2626;">−₹${Number(p.softwareFee ?? p.software_fee ?? 0).toFixed(2)}</td>
                  <td style="color:#059669; font-weight:800;">₹${Number(p.netPaid ?? p.net_paid ?? p.finalNetPayout ?? p.final_net_payout ?? 0).toFixed(2)}</td>
                  <td>${escapeHtml(p.payoutRef || p.payout_ref || p.paymentMethod || p.payment_method || 'Manual')}</td>
                </tr>`;
            }).join('')}
          </tbody>
        </table>
        </div>`;
    }
  }
}

if (typeof document !== 'undefined') {
  const bindOwnerCornerViewControls = () => {
    document.getElementById('btn-owner-refresh-corners')?.addEventListener('click', () => {
      renderOwnerCornersView(true).then(() => showToast('✓ Refreshed corner ledgers', 'success'));
    });

    document.getElementById('owner-toggle-corners-coupons')?.addEventListener('change', async (e) => {
      const enabled = Boolean(e.target.checked);
      if (!(await ensureLiveSettingsSyncedForSave())) {
        e.target.checked = !enabled;
        return;
      }
      try {
        const res = await dataService.patchSettings({ cornersCouponsMasterEnabled: enabled });
        assertOwnerCloudSettingsSynced(res);
        showToast(enabled ? 'Coupons enabled for Outside Corners' : 'Coupons disabled for Outside Corners (Main only)', 'success');
      } catch (err) {
        e.target.checked = !enabled;
        showToast(err?.message || 'Failed to update coupon master setting', 'error');
      }
    });

    document.getElementById('owner-toggle-corners-dynamic')?.addEventListener('change', async (e) => {
      const enabled = Boolean(e.target.checked);
      if (!(await ensureLiveSettingsSyncedForSave())) {
        e.target.checked = !enabled;
        return;
      }
      try {
        const res = await dataService.patchSettings({ cornersDynamicPricingMasterEnabled: enabled });
        assertOwnerCloudSettingsSynced(res);
        showToast(enabled ? 'Dynamic pricing enabled for Outside Corners' : 'Dynamic pricing turned OFF for Outside Corners', 'success');
      } catch (err) {
        e.target.checked = !enabled;
        showToast(err?.message || 'Failed to update dynamic pricing setting', 'error');
      }
    });

    document.getElementById('btn-publish-corner-cuts')?.addEventListener('click', async () => {
      const editorEl = document.getElementById('owner-corners-markup-editor');
      const selectedCornerId = document.getElementById('owner-cut-corner-select')?.value || '';
      if (!editorEl || !selectedCornerId) return;
      const rows = Array.from(editorEl.querySelectorAll('tr[data-dish-id]'));
      if (rows.length === 0) return;
      const byDish = new Map();
      rows.forEach(r => {
        const dishId = r.getAttribute('data-dish-id');
        if (!dishId) return;
        const portionKey = r.getAttribute('data-portion-key');
        const cornerPrice = Math.max(0, Number(r.querySelector('.js-cut-base')?.value) || 0);
        const ownerMarkup = Math.max(0, Number(r.querySelector('.js-cut-markup')?.value) || 0);
        if (!byDish.has(dishId)) {
          byDish.set(dishId, { dishId, cornerId: selectedCornerId, cornerPrice, ownerMarkup });
        }
        const entry = byDish.get(dishId);
        if (portionKey === 'half' || portionKey === 'full') {
          if (!entry.portionCuts) entry.portionCuts = {};
          entry.portionCuts[portionKey] = { cornerPrice, ownerMarkup };
          if (portionKey === 'full') {
            entry.cornerPrice = cornerPrice;
            entry.ownerMarkup = ownerMarkup;
          }
        } else {
          entry.cornerPrice = cornerPrice;
          entry.ownerMarkup = ownerMarkup;
        }
      });
      const items = Array.from(byDish.values());
      try {
        const res = await dataService.saveCornerItemCuts(items);
        const savedCount = Array.isArray(res?.items) ? res.items.length : 0;
        if (savedCount === 0) {
          showToast('⚠️ No corner cuts were saved on the server. Check dish corner assignment.', 'warning');
          return;
        }
        showToast(`✓ Published ${savedCount} corner item prices to storefront menu!`, 'success');
        await renderOwnerCornersView(true);
      } catch (err) {
        showToast(`⚠️ ${err?.message || 'Could not publish corner cuts'}`, 'error');
      }
    });
  };

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', bindOwnerCornerViewControls);
  } else {
    bindOwnerCornerViewControls();
  }
}

