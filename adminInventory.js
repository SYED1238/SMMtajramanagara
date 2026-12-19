/**
 * SMM Taj Imperia — Inventory Management Controller
 * Manages:
 * - Raw Stock (Categories, Weight / Quantity / Both tracking modes, Starter Seed, Linked Dishes)
 * - Purchases (Cash Drawer / UPI / Bank / Credit Udhar log & + Log Purchase modal)
 * - Wastage (Dedicated spoilage/damage & kitchen usage deduction log & modal)
 * - Alerts (Kitchen Out-of-Stock & Low Stock prioritized list + Quick Restock + WhatsApp Bazaar List)
 * Zero Polling: uses Supabase Realtime on inventory_items + atomic Postgres RPCs via /api/inventory.
 */
import {
  INVENTORY_CATEGORIES,
  INVENTORY_WEIGHT_UNITS,
  INVENTORY_QTY_UNITS,
  INVENTORY_PAYMENT_LABELS,
  round2,
  normalizeInventoryCategory,
  sanitizeInventoryImageUrl,
  mergeInventoryCategoryList,
  normalizeTrackingMode,
  normalizePaymentMode,
  normalizeSupplierPhone,
  formatInventoryMetricValue,
  formatQtyUnitLabel,
  formatInventoryStock,
  formatInventoryMinPar,
  computeAutoWeightFromQty,
  computeInventoryStockStatus,
  getWeightUnitStep,
  getInventoryStepIncrement,
  computeInventoryStepDelta,
  getInventoryProgressMeta,
  buildSupplierTelHref,
  buildSupplierWhatsAppUrl,
  applyRealtimeRowDelta,
  buildWhatsAppBazaarList
} from './api/_inventory.js';
import { getIstDateKey, getIstDayBoundsIso } from './api/_dineIn.js';
import { formatRs } from './adminReceipt.js';

function formatShortTime(tsInput) {
  if (!tsInput) return '';
  const d = new Date(tsInput);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleString('en-IN', {
    day: '2-digit',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
    hour12: true
  });
}

function formatRelativeAgo(tsInput) {
  if (!tsInput) return '';
  const ts = new Date(tsInput).getTime();
  if (!Number.isFinite(ts) || ts <= 0) return '';
  const mins = Math.max(0, Math.floor((Date.now() - ts) / 60000));
  if (mins < 1) return 'just now';
  if (mins < 60) return `${mins}m ago`;
  const hrs = Math.floor(mins / 60);
  const rem = mins % 60;
  return rem > 0 ? `${hrs}h ${rem}m ago` : `${hrs}h ago`;
}

function playInventoryAlertChime() {
  if (typeof window === 'undefined') return;
  try {
    const AudioCtor = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtor) return;
    const ctx = new AudioCtor();
    const notes = [
      [587.33, 0, 0.14],
      [880, 0.15, 0.22]
    ];
    for (const [freq, off, dur] of notes) {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      const start = ctx.currentTime + off;
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(freq, start);
      gain.gain.setValueAtTime(0.001, start);
      gain.gain.exponentialRampToValueAtTime(0.14, start + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.001, start + dur);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(start);
      osc.stop(start + dur + 0.02);
    }
    setTimeout(() => { try { ctx.close(); } catch {} }, 900);
  } catch {}
}

function getStatusBadgeHtml(status, chefAlertActive) {
  if (status === 'out_of_stock') {
    return `<span class="inv-status-pill is-out">Out of Stock${chefAlertActive ? ' • Chef' : ''}</span>`;
  }
  if (status === 'low') {
    return `<span class="inv-status-pill is-low">Running Low${chefAlertActive ? ' • Chef' : ''}</span>`;
  }
  return `<span class="inv-status-pill is-in">In Stock</span>`;
}

function getCategoryVisualMeta(category) {
  const clean = String(category || '').trim().toLowerCase();
  if (clean === 'vegs') return { icon: 'fa-carrot', tone: 'is-vegs' };
  if (clean === 'meat') return { icon: 'fa-drumstick-bite', tone: 'is-meat' };
  if (clean === 'dairy') return { icon: 'fa-cheese', tone: 'is-dairy' };
  if (clean.includes('dry') || clean.includes('masala')) return { icon: 'fa-jar', tone: 'is-dry' };
  if (clean.includes('pack')) return { icon: 'fa-box-open', tone: 'is-pack' };
  if (clean.includes('bev') || clean.includes('drink')) return { icon: 'fa-bottle-water', tone: 'is-bev' };
  return { icon: 'fa-tags', tone: 'is-other' };
}

function formatCleanUnitCost(val) {
  const num = round2(Number(val) || 0);
  if (num <= 0) return '—';
  return Number.isInteger(num) ? formatRs(num) : formatRs(num, true);
}

const INV_VIEW_MODE_KEY = 'smm_inv_view_mode';

function readSavedInventoryViewMode() {
  try {
    if (typeof localStorage === 'undefined') return 'cards';
    const raw = localStorage.getItem(INV_VIEW_MODE_KEY);
    return raw === 'compact' ? 'compact' : 'cards';
  } catch {
    return 'cards';
  }
}

function saveInventoryViewMode(mode) {
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(INV_VIEW_MODE_KEY, mode === 'compact' ? 'compact' : 'cards');
    }
  } catch {}
}

function getInventoryMinParPercent(item = {}) {
  const mode = normalizeTrackingMode(item?.tracking_mode);
  const wUnit = item?.weight_unit || 'kg';
  const qUnit = item?.qty_unit || 'pcs';
  const curW = Math.max(0, Number(item?.weight_value) || 0);
  const curQ = Math.max(0, Number(item?.qty_value) || 0);
  const rawFullW = Math.max(0, Number(item?.full_weight_capacity) || 0);
  const rawFullQ = Math.max(0, Number(item?.full_qty_capacity) || 0);
  const minW = Math.max(0, Number(item?.min_par_weight) || 0);
  const minQ = Math.max(0, Number(item?.min_par_qty) || 0);

  let pct = 0;
  let label = '';
  if (mode === 'weight') {
    const denom = rawFullW > 0 ? Math.max(rawFullW, curW) : curW;
    if (minW > 0 && denom > 0) {
      pct = Math.round((minW / denom) * 100);
      label = `${formatInventoryMetricValue(minW)} ${wUnit}`;
    }
  } else if (mode === 'quantity') {
    const denom = rawFullQ > 0 ? Math.max(rawFullQ, curQ) : curQ;
    if (minQ > 0 && denom > 0) {
      pct = Math.round((minQ / denom) * 100);
      label = `${formatInventoryMetricValue(minQ)} ${formatQtyUnitLabel(minQ, qUnit)}`;
    }
  } else {
    const qDenom = rawFullQ > 0 ? Math.max(rawFullQ, curQ) : curQ;
    const wDenom = rawFullW > 0 ? Math.max(rawFullW, curW) : curW;
    if (minQ > 0 && qDenom > 0) {
      pct = Math.round((minQ / qDenom) * 100);
      label = `${formatInventoryMetricValue(minQ)} ${formatQtyUnitLabel(minQ, qUnit)}`;
    } else if (minW > 0 && wDenom > 0) {
      pct = Math.round((minW / wDenom) * 100);
      label = `${formatInventoryMetricValue(minW)} ${wUnit}`;
    }
  }
  if (!Number.isFinite(pct) || pct <= 0 || pct > 100) return null;
  return { pct: Math.min(98, Math.max(2, pct)), rawPct: pct, label };
}

function computeRestockDeficit(item = {}) {
  const mode = normalizeTrackingMode(item?.tracking_mode);
  const wUnit = item?.weight_unit || 'kg';
  const qUnit = item?.qty_unit || 'pcs';
  const curW = Math.max(0, Number(item?.weight_value) || 0);
  const curQ = Math.max(0, Number(item?.qty_value) || 0);
  const rawFullW = Math.max(0, Number(item?.full_weight_capacity) || 0);
  const rawFullQ = Math.max(0, Number(item?.full_qty_capacity) || 0);
  const minW = Math.max(0, Number(item?.min_par_weight) || 0);
  const minQ = Math.max(0, Number(item?.min_par_qty) || 0);
  const ratio = Math.max(0, Number(item?.unit_weight_ratio) || 0);
  const avgCost = round2(Math.max(0, Number(item?.avg_unit_cost) || 0));

  let missingWeight = 0;
  let missingQty = 0;
  let label = '';
  let estimatedCost = 0;

  if (mode === 'weight') {
    const targetW = rawFullW > 0 ? rawFullW : minW;
    missingWeight = round2(Math.max(0, targetW - curW));
    if (missingWeight > 0) {
      label = `+${formatInventoryMetricValue(missingWeight)} ${wUnit}`;
      estimatedCost = avgCost > 0 ? round2(missingWeight * avgCost) : 0;
    }
  } else if (mode === 'quantity') {
    const targetQ = rawFullQ > 0 ? rawFullQ : minQ;
    missingQty = round2(Math.max(0, targetQ - curQ));
    if (missingQty > 0) {
      label = `+${formatInventoryMetricValue(missingQty)} ${formatQtyUnitLabel(missingQty, qUnit)}`;
      estimatedCost = avgCost > 0 ? round2(missingQty * avgCost) : 0;
    }
  } else {
    const targetQ = rawFullQ > 0 ? rawFullQ : minQ;
    const targetW = rawFullW > 0 ? rawFullW : minW;
    missingQty = round2(Math.max(0, targetQ - curQ));
    missingWeight = round2(Math.max(0, targetW - curW));
    if (missingQty > 0 && ratio > 0 && missingWeight <= 0) {
      missingWeight = round2(computeAutoWeightFromQty(missingQty, ratio));
    }
    const parts = [];
    if (missingQty > 0) parts.push(`${formatInventoryMetricValue(missingQty)} ${formatQtyUnitLabel(missingQty, qUnit)}`);
    if (missingWeight > 0 && parts.length === 0) parts.push(`${formatInventoryMetricValue(missingWeight)} ${wUnit}`);
    if (parts.length > 0) label = `+${parts.join(' • ')}`;
    if (avgCost > 0 && missingWeight > 0) estimatedCost = round2(missingWeight * avgCost);
  }

  return {
    missingWeight,
    missingQty,
    estimatedCost,
    label,
    hasDeficit: missingWeight > 0 || missingQty > 0
  };
}

function getInlineEditSpec(item = {}) {
  const mode = normalizeTrackingMode(item?.tracking_mode);
  const ratio = Math.max(0, Number(item?.unit_weight_ratio) || 0);
  const curW = round2(Math.max(0, Number(item?.weight_value) || 0));
  const curQ = round2(Math.max(0, Number(item?.qty_value) || 0));
  const wUnit = item?.weight_unit || 'kg';
  const qUnit = item?.qty_unit || 'pcs';

  if (mode === 'quantity') {
    return { field: 'qty', value: curQ, unit: qUnit, ratio: 0, step: '1' };
  }
  if (mode === 'weight') {
    return { field: 'weight', value: curW, unit: wUnit, ratio: 0, step: 'any' };
  }
  if (ratio > 0 || Number(item?.full_qty_capacity) > 0 || curQ > 0) {
    return { field: 'qty', value: curQ, unit: qUnit, ratio, step: '1' };
  }
  return { field: 'weight', value: curW, unit: wUnit, ratio: 0, step: 'any' };
}

function buildInvR2FileName(itemName, originalName = 'photo.jpg') {
  const cleanSlug = String(itemName || 'item')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 36) || 'item';
  const extMatch = String(originalName || '').toLowerCase().match(/\.(jpe?g|png|webp|gif)$/);
  const ext = extMatch ? extMatch[1] : 'jpg';
  return `inv_${cleanSlug}.${ext}`;
}

function formatTxDeltaLabel(tx, item) {
  const mode = normalizeTrackingMode(item?.tracking_mode);
  const wVal = Math.abs(round2(Number(tx?.weight_delta) || 0));
  const qVal = Math.abs(round2(Number(tx?.qty_delta) || 0));
  const sign = (Number(tx?.weight_delta) < 0 || Number(tx?.qty_delta) < 0) ? '−' : '+';
  const wUnit = item?.weight_unit || 'kg';
  const qUnit = item?.qty_unit || 'pcs';

  const parts = [];
  if (mode === 'quantity') {
    if (qVal > 0) parts.push(`${sign}${formatInventoryMetricValue(qVal)} ${formatQtyUnitLabel(qVal, qUnit)}`);
  } else if (mode === 'weight') {
    if (wVal > 0) parts.push(`${sign}${formatInventoryMetricValue(wVal)} ${wUnit}`);
  } else {
    if (qVal > 0) parts.push(`${sign}${formatInventoryMetricValue(qVal)} ${formatQtyUnitLabel(qVal, qUnit)}`);
    if (wVal > 0) parts.push(`${sign}${formatInventoryMetricValue(wVal)} ${wUnit}`);
  }
  if (parts.length === 0) {
    if (qVal > 0) parts.push(`${sign}${formatInventoryMetricValue(qVal)} ${formatQtyUnitLabel(qVal, qUnit)}`);
    if (wVal > 0) parts.push(`${sign}${formatInventoryMetricValue(wVal)} ${wUnit}`);
  }
  return parts.join(' • ') || 'Status Flag';
}

const INVENTORY_VIEW_ALIASES = Object.freeze({
  raw_stock: 'view-inventory-stock',
  stock: 'view-inventory-stock',
  'view-inventory-stock': 'view-inventory-stock',
  purchases: 'view-inventory-purchases',
  'view-inventory-purchases': 'view-inventory-purchases',
  wastage: 'view-inventory-wastage',
  'view-inventory-wastage': 'view-inventory-wastage',
  alerts: 'view-inventory-alerts',
  'view-inventory-alerts': 'view-inventory-alerts'
});

function normalizeInventoryTargetView(targetView) {
  const key = String(targetView || '').trim().toLowerCase();
  return INVENTORY_VIEW_ALIASES[key] || 'view-inventory-stock';
}

export function createInventoryController({
  dataService,
  showToast,
  escapeHtml,
  sanitizeUrl,
  cloudflareR2Service,
  compressImageFile,
  backNav,
  ensureAdminToken,
  isStaffSessionActive,
  isActiveWorkspace = () => true,
  stepDebounceMs = 600,
  onBadgeCountChange,
  onChefAlert,
  getMenuDishNames
} = {}) {
  const safeSanitizeUrl = (raw, fallback = '') => {
    const pre = sanitizeInventoryImageUrl(raw);
    if (!pre) return fallback;
    if (typeof sanitizeUrl === 'function') {
      return sanitizeUrl(pre, fallback) || fallback;
    }
    return pre;
  };
  const safeStepDebounceMs = Math.max(20, Number(stepDebounceMs) || 600);
  const pendingStepMap = new Map();
  const inFlightStepIds = new Set();
  const state = {
    initialized: false,
    isBootstrapping: false,
    migrationRequired: false,
    migrationV44Required: false,
    m44BannerDismissed: false,
    activeView: 'view-inventory-stock', // 'view-inventory-stock' | 'view-inventory-purchases' | 'view-inventory-wastage' | 'view-inventory-alerts'
    items: [],
    categories: [],
    transactions: [],
    // Raw Stock Filters
    stockSearch: '',
    stockCategoryFilter: 'all',
    stockStatusFilter: 'all', // 'all' | 'in_stock' | 'low' | 'out_of_stock'
    stockSort: 'alerts_first', // 'alerts_first' | 'lowest_pct' | 'highest_val' | 'name_asc'
    stockViewMode: readSavedInventoryViewMode(), // 'cards' | 'compact'
    inlineEditItemId: '',
    inlineEditCommitting: false,
    // Purchases Filters
    purchaseDateFilter: 'today', // 'today' | 'yesterday' | 'all' | 'custom'
    purchaseCustomDate: getIstDateKey(),
    purchasePaymentFilter: 'all',
    // Wastage Filters
    wastageDateFilter: 'today',
    wastageCustomDate: getIstDateKey(),
    wastageTypeFilter: 'wastage', // 'wastage' | 'all_deductions'
    // Modal state
    itemFormTrackingMode: 'weight',
    itemFormLinkedDishes: [],
    pendingUploadedR2Key: '',
    isUploadingItemImage: false,
    pendingCategoryCallback: null,
    purchasePayMode: 'cash_drawer',
    wasteTxType: 'wastage',
    isSubmittingItem: false,
    isSubmittingCategory: false,
    isSubmittingPurchase: false,
    isSubmittingWaste: false,
    isSeeding: false
  };

  // DOM References
  const viewStock = document.getElementById('view-inventory-stock');
  const viewPurchases = document.getElementById('view-inventory-purchases');
  const viewWastage = document.getElementById('view-inventory-wastage');
  const viewAlerts = document.getElementById('view-inventory-alerts');
  const allViews = [viewStock, viewPurchases, viewWastage, viewAlerts];

  const navBtns = Array.from(document.querySelectorAll('.inv-nav-btn[data-inventory-target]'));
  const alertsNavBadgeEl = document.getElementById('capsule-inventory-alerts-badge');

  // Stock View DOM
  const migrationBannerEl = document.getElementById('inv-migration-banner');
  const btnRetryBootstrap = document.getElementById('btn-inv-retry-bootstrap');
  const m44BannerEl = document.getElementById('inv-m44-banner');
  const btnRetryM44 = document.getElementById('btn-inv-retry-m44');
  const btnDismissM44 = document.getElementById('btn-inv-dismiss-m44');
  const kpiTotalEl = document.getElementById('inv-kpi-total');
  const kpiInEl = document.getElementById('inv-kpi-in');
  const kpiOosEl = document.getElementById('inv-kpi-oos');
  const kpiLowEl = document.getElementById('inv-kpi-low');
  const kpiCatSubEl = document.getElementById('inv-kpi-cat-sub');
  const kpiTodayPurchasesEl = document.getElementById('inv-kpi-today-purchases');
  const kpiStockValueEl = document.getElementById('inv-kpi-stock-value');
  const heroRestockHintEl = document.getElementById('inv-hero-restock-hint');
  const btnHeroOrderList = document.getElementById('btn-inv-hero-order-list');
  const heroOrderCountEl = document.getElementById('inv-hero-order-count');
  const btnHeroAddItem = document.getElementById('btn-inv-add-item');
  const btnHeroAddCategory = document.getElementById('btn-inv-hero-add-category');
  const btnHeroSeedStaples = document.getElementById('btn-inv-seed-staples-hero');
  const stockHeroStrip = viewStock?.querySelector?.('.inv-hero-strip') || null;
  const stockSearchInput = document.getElementById('inv-stock-search');
  const btnClearStockSearch = document.getElementById('btn-inv-clear-search');
  const stockStatusPills = document.getElementById('inv-status-pills');
  const stockSortPills = document.getElementById('inv-stock-sort');
  const viewModeToggle = document.getElementById('inv-view-mode-toggle');
  const stockCategoryPills = document.getElementById('inv-category-pills');
  const stockEmptyEl = document.getElementById('inv-stock-empty');
  const itemsGridEl = document.getElementById('inv-items-grid');
  let renderedStockItemIds = [];

  // Purchases View DOM
  const purHeroTotalEl = document.getElementById('inv-pur-hero-total');
  const purHeroCashEl = document.getElementById('inv-pur-hero-cash');
  const purHeroUpiBankEl = document.getElementById('inv-pur-hero-upi-bank');
  const purHeroCreditEl = document.getElementById('inv-pur-hero-credit');
  const btnOpenPurchaseModal = document.getElementById('btn-inv-open-purchase');
  const purDatePills = document.getElementById('inv-pur-date-pills');
  const purDateInput = document.getElementById('inv-pur-date-input');
  const purPayFilterPills = document.getElementById('inv-pur-pay-pills');
  const purchasesListEl = document.getElementById('inv-purchases-list');

  // Wastage View DOM
  const wasteHeroCountEl = document.getElementById('inv-waste-hero-count');
  const wasteHeroCostEl = document.getElementById('inv-waste-hero-cost');
  const wasteHeroUsageCountEl = document.getElementById('inv-waste-hero-usage');
  const btnOpenWasteModal = document.getElementById('btn-inv-open-wastage');
  const wasteDatePills = document.getElementById('inv-waste-date-pills');
  const wasteDateInput = document.getElementById('inv-waste-date-input');
  const wasteTypePills = document.getElementById('inv-waste-type-pills');
  const wastageListEl = document.getElementById('inv-wastage-list');

  // Alerts View DOM
  const alertHeroOosEl = document.getElementById('inv-alert-hero-oos');
  const alertHeroLowEl = document.getElementById('inv-alert-hero-low');
  const alertHeroChefEl = document.getElementById('inv-alert-hero-chef');
  const btnCopyWhatsapp = document.getElementById('btn-inv-copy-whatsapp');
  const alertsListEl = document.getElementById('inv-alerts-list');

  // Add/Edit Item Modal DOM
  const modalItemBackdrop = document.getElementById('modal-inv-item-backdrop');
  const btnItemModalClose = document.getElementById('btn-inv-item-modal-close');
  const btnItemCancel = document.getElementById('btn-inv-cancel-item');
  const formItem = document.getElementById('form-inv-item');
  const itemModalTitle = document.getElementById('inv-item-modal-title');
  const itemModalSub = document.getElementById('inv-item-modal-sub');
  const itemEditId = document.getElementById('inv-item-edit-id');
  const itemNameInput = document.getElementById('inv-item-name');
  const itemCategorySelect = document.getElementById('inv-item-category');
  const btnItemNewCat = document.getElementById('btn-inv-item-new-cat');
  const itemPreviewDropzone = document.getElementById('inv-item-preview-dropzone');
  const itemImagePreview = document.getElementById('inv-item-image-preview');
  const itemImageFallback = document.getElementById('inv-item-image-fallback');
  const itemImageInput = document.getElementById('inv-item-image-input');
  const itemFileUpload = document.getElementById('inv-item-file-upload');
  const btnPasteItemImage = document.getElementById('btn-inv-paste-image');
  const btnClearItemImage = document.getElementById('btn-inv-clear-image');
  const itemUploadStatus = document.getElementById('inv-item-upload-status');
  const trackingModeSeg = document.getElementById('inv-tracking-mode-seg');
  const weightFieldsWrap = document.getElementById('inv-weight-fields-wrap');
  const itemWeightVal = document.getElementById('inv-weight-value');
  const itemWeightUnit = document.getElementById('inv-weight-unit');
  const itemMinParWeight = document.getElementById('inv-min-par-weight');
  const itemFullWeightCapacity = document.getElementById('inv-full-weight-capacity');
  const qtyFieldsWrap = document.getElementById('inv-qty-fields-wrap');
  const itemQtyVal = document.getElementById('inv-qty-value');
  const itemQtyUnit = document.getElementById('inv-qty-unit');
  const itemMinParQty = document.getElementById('inv-min-par-qty');
  const itemFullQtyCapacity = document.getElementById('inv-full-qty-capacity');
  const ratioFieldsWrap = document.getElementById('inv-ratio-fields-wrap');
  const itemRatioInput = document.getElementById('inv-unit-weight-ratio');
  const itemRatioPreview = document.getElementById('inv-ratio-preview');
  const itemSupplierNameInput = document.getElementById('inv-item-supplier-name');
  const itemSupplierPhoneInput = document.getElementById('inv-item-supplier-phone');
  const itemAvgCostInput = document.getElementById('inv-avg-unit-cost');
  const itemAvgCostUnitHint = document.getElementById('inv-avg-cost-unit-hint');
  const linkedDishSearch = document.getElementById('inv-linked-dish-search');
  const linkedDishCustom = document.getElementById('inv-linked-dish-custom');
  const btnAddCustomLinkedDish = document.getElementById('btn-inv-add-custom-dish');
  const linkedDishesGrid = document.getElementById('inv-linked-dishes-grid');
  const linkedDishesSelectedCount = document.getElementById('inv-linked-dishes-count');
  const btnDeleteItem = document.getElementById('btn-inv-delete-item');
  const btnSaveItem = document.getElementById('btn-inv-save-item');

  // Category Manager & Create/Rename Category Modals DOM
  const modalCatsBackdrop = document.getElementById('modal-inv-categories-backdrop');
  const btnCatsModalClose = document.getElementById('btn-inv-cats-modal-close');
  const btnCatsModalAdd = document.getElementById('btn-inv-cats-modal-add');
  const btnCatsDone = document.getElementById('btn-inv-cats-done');
  const catsManagerList = document.getElementById('inv-cats-manager-list');

  const modalCatBackdrop = document.getElementById('modal-inv-category-backdrop');
  const btnCatModalClose = document.getElementById('btn-inv-cat-modal-close');
  const btnCatCancel = document.getElementById('btn-inv-cancel-cat');
  const formCategory = document.getElementById('form-inv-category');
  const catModalTitle = document.getElementById('inv-cat-modal-title');
  const catModalSub = document.getElementById('inv-cat-modal-sub');
  const catEditId = document.getElementById('inv-cat-edit-id');
  const catNameInput = document.getElementById('inv-cat-name-input');
  const catRenameHint = document.getElementById('inv-cat-rename-hint');
  const btnDeleteCategory = document.getElementById('btn-inv-delete-category');
  const btnSaveCategory = document.getElementById('btn-inv-save-cat');

  // Purchase Modal DOM
  const modalPurchaseBackdrop = document.getElementById('modal-inv-purchase-backdrop');
  const btnPurModalClose = document.getElementById('btn-inv-pur-modal-close');
  const btnPurCancel = document.getElementById('btn-inv-cancel-purchase');
  const formPurchase = document.getElementById('form-inv-purchase');
  const purItemSelect = document.getElementById('inv-pur-item-select');
  const purStockPreview = document.getElementById('inv-pur-stock-preview');
  const purQtyWrap = document.getElementById('inv-pur-qty-wrap');
  const purQtyAdd = document.getElementById('inv-pur-qty-add');
  const purQtyUnitLbl = document.getElementById('inv-pur-qty-unit-lbl');
  const purWeightWrap = document.getElementById('inv-pur-weight-wrap');
  const purWeightAdd = document.getElementById('inv-pur-weight-add');
  const purWeightUnitLbl = document.getElementById('inv-pur-weight-unit-lbl');
  const purRatioHint = document.getElementById('inv-pur-ratio-hint');
  const purTotalCost = document.getElementById('inv-pur-total-cost');
  const purPayModeGroup = document.getElementById('inv-pur-pay-mode-group');
  const purSupplier = document.getElementById('inv-pur-supplier');
  const purSupplierPhone = document.getElementById('inv-pur-supplier-phone');
  const purNote = document.getElementById('inv-pur-note');
  const btnPurSubmit = document.getElementById('btn-inv-save-purchase');

  // Wastage / Usage Modal DOM
  const modalWasteBackdrop = document.getElementById('modal-inv-waste-backdrop');
  const btnWasteModalClose = document.getElementById('btn-inv-waste-modal-close');
  const btnWasteCancel = document.getElementById('btn-inv-cancel-waste');
  const formWaste = document.getElementById('form-inv-waste');
  const wasteItemSelect = document.getElementById('inv-waste-item-select');
  const wasteStockPreview = document.getElementById('inv-waste-stock-preview');
  const wasteTypeGroup = document.getElementById('inv-waste-type-group');
  const wasteQtyWrap = document.getElementById('inv-waste-qty-wrap');
  const wasteQtySub = document.getElementById('inv-waste-qty-sub');
  const wasteQtyUnitLbl = document.getElementById('inv-waste-qty-unit-lbl');
  const wasteWeightWrap = document.getElementById('inv-waste-weight-wrap');
  const wasteWeightSub = document.getElementById('inv-waste-weight-sub');
  const wasteWeightUnitLbl = document.getElementById('inv-waste-weight-unit-lbl');
  const wasteRatioHint = document.getElementById('inv-waste-ratio-hint');
  const wasteReasonChips = document.getElementById('inv-waste-reason-chips');
  const wasteReasonInput = document.getElementById('inv-waste-reason');
  const btnWasteSubmit = document.getElementById('btn-inv-save-waste');

  async function callApi(action, payload = {}, { keepalive = false } = {}) {
    const token = await ensureAdminToken('admin');
    if (!token) throw new Error('Admin session expired. Please unlock with your PIN.');
    const res = await fetch('/api/inventory', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
        'x-admin-token': token
      },
      ...(keepalive ? { keepalive: true } : {}),
      body: JSON.stringify({ action, ...payload })
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      const err = new Error(data?.error || `Request failed (${res.status})`);
      err.migrationRequired = Boolean(data?.migrationRequired);
      throw err;
    }
    return data;
  }

  function flushPendingAdminSteps({ useKeepalive = false } = {}) {
    if (pendingStepMap.size === 0) return;
    const entries = Array.from(pendingStepMap.entries());
    for (const [idKey, snap] of entries) {
      if (snap?.timerId) clearTimeout(snap.timerId);
      pendingStepMap.delete(idKey);
      if (!snap || !snap.baselineItem) continue;
      const finalOpt = applyStepDeltaOptimistic(snap.baselineItem, snap.weightDelta, snap.qtyDelta);
      const actualW = round2((Number(finalOpt.weight_value) || 0) - (Number(snap.baselineItem.weight_value) || 0));
      const actualQ = round2((Number(finalOpt.qty_value) || 0) - (Number(snap.baselineItem.qty_value) || 0));
      if (actualW === 0 && actualQ === 0) continue;

      if (useKeepalive) {
        let cachedTok = '';
        try {
          if (typeof sessionStorage !== 'undefined') {
            cachedTok = sessionStorage.getItem('quickbite_admin_token') || sessionStorage.getItem('quickbite_owner_token') || '';
          }
        } catch {}
        if (cachedTok && typeof fetch === 'function') {
          fetch('/api/inventory', {
            method: 'POST',
            keepalive: true,
            headers: {
              'Content-Type': 'application/json',
              Authorization: `Bearer ${cachedTok}`,
              'x-admin-token': cachedTok
            },
            body: JSON.stringify({
              action: 'adjust_quantity',
              itemId: snap.baselineItem.id,
              weightDelta: actualW,
              qtyDelta: actualQ
            })
          }).catch(() => {});
        }
        continue;
      }

      inFlightStepIds.add(idKey);
      callApi('adjust_quantity', {
        itemId: snap.baselineItem.id,
        weightDelta: actualW,
        qtyDelta: actualQ
      })
        .then((res) => {
          inFlightStepIds.delete(idKey);
          if (res?.item) {
            state.items = applyRealtimeRowDelta(state.items, { eventType: 'UPSERT', new: res.item }, 'id');
          }
          if (res?.transaction) {
            state.transactions = [res.transaction, ...state.transactions.filter(t => String(t.id) !== String(res.transaction.id))];
          }
          syncBadges();
          renderActiveView();
        })
        .catch(() => {
          inFlightStepIds.delete(idKey);
        });
    }
  }

  function getActiveItems() {
    return (state.items || []).filter(it => it && it.is_active !== false);
  }

  function getAllCategories() {
    return mergeInventoryCategoryList(state.categories, getActiveItems());
  }

  function renderItemThumbHtml(item, size = 'md') {
    const safeUrl = safeSanitizeUrl(item?.image_url, '');
    if (safeUrl) {
      return `
        <div class="inv-item-thumb-wrap is-${size}">
          <img class="inv-item-thumb" src="${escapeHtml(safeUrl)}" alt="${escapeHtml(item?.name || 'Item')}" loading="lazy">
        </div>
      `;
    }
    const meta = getCategoryVisualMeta(item?.category);
    return `
      <div class="inv-item-thumb-wrap is-${size} is-fallback ${meta.tone}" aria-hidden="true">
        <i class="fa-solid ${meta.icon}"></i>
      </div>
    `;
  }

  function getAlertItems() {
    return getActiveItems().filter(it => (
      it.stock_status === 'out_of_stock' ||
      it.stock_status === 'low' ||
      it.chef_alert_active === true
    ));
  }

  function syncBadges() {
    const alerts = getAlertItems();
    const alertCount = alerts.length;
    const hasCritical = alerts.some(it => it.stock_status === 'out_of_stock' || it.chef_alert_active === true);

    if (alertsNavBadgeEl) {
      alertsNavBadgeEl.textContent = String(alertCount);
      alertsNavBadgeEl.style.display = alertCount > 0 ? 'inline-flex' : 'none';
      alertsNavBadgeEl.classList.toggle('is-danger', hasCritical);
    }

    if (typeof onBadgeCountChange === 'function') {
      onBadgeCountChange({ count: alertCount, hasCritical });
    }
  }

  function filterTransactionsByDate(list, dateFilter, customDate) {
    if (dateFilter === 'all') return list;
    const bounds = getIstDayBoundsIso(dateFilter, customDate);
    const startMs = new Date(bounds.startIso).getTime();
    const endMs = new Date(bounds.endIso).getTime();
    return list.filter(tx => {
      const ms = new Date(tx?.created_at || 0).getTime();
      return Number.isFinite(ms) && ms >= startMs && ms <= endMs;
    });
  }

  function renderSupplierContactHtml(itemOrMeta, { phoneOverride = '', nameOverride = '', compact = false } = {}) {
    const phone = normalizeSupplierPhone(phoneOverride || itemOrMeta?.supplier_phone);
    const name = String(nameOverride || itemOrMeta?.supplier_name || '').trim();
    const telHref = buildSupplierTelHref(phone);
    const waUrl = buildSupplierWhatsAppUrl(itemOrMeta, { phone, supplierName: name });
    if (!name && !phone) return '';
    return `
      <div class="inv-supplier-row ${compact ? 'is-compact' : ''}">
        <span class="inv-supplier-info">
          <i class="fa-solid fa-truck-field"></i>
          ${name ? `<strong>${escapeHtml(name)}</strong>` : '<span>Supplier</span>'}
          ${phone ? `<span class="inv-supplier-phone">${escapeHtml(phone)}</span>` : ''}
        </span>
        ${telHref || waUrl ? `
          <div class="inv-supplier-btns">
            ${telHref ? `
              <a href="${escapeHtml(telHref)}" class="inv-contact-btn is-call" title="Call supplier ${escapeHtml(name || phone)}">
                <i class="fa-solid fa-phone"></i> Call
              </a>
            ` : ''}
            ${waUrl ? `
              <a href="${escapeHtml(waUrl)}" target="_blank" rel="noopener noreferrer" class="inv-contact-btn is-wa" title="WhatsApp restock request to ${escapeHtml(name || phone)}">
                <i class="fa-brands fa-whatsapp"></i> WhatsApp
              </a>
            ` : ''}
          </div>
        ` : ''}
      </div>
    `;
  }

  function applyStepDeltaOptimistic(item, wDelta, qDelta) {
    const mode = normalizeTrackingMode(item.tracking_mode);
    const curW = Math.max(0, Number(item.weight_value) || 0);
    const curQ = Math.max(0, Number(item.qty_value) || 0);
    const nextW = mode === 'quantity' ? 0 : round2(Math.max(0, curW + (Number(wDelta) || 0)));
    const nextQ = mode === 'weight' ? 0 : round2(Math.max(0, curQ + (Number(qDelta) || 0)));
    const nextFullW = mode === 'quantity'
      ? 0
      : round2(Math.max(Number(item.full_weight_capacity) || 0, nextW, Number(item.min_par_weight) || 0));
    const nextFullQ = mode === 'weight'
      ? 0
      : round2(Math.max(Number(item.full_qty_capacity) || 0, nextQ, Number(item.min_par_qty) || 0));
    const nextStatus = computeInventoryStockStatus({
      ...item,
      weight_value: nextW,
      qty_value: nextQ
    }, { isPurchase: false });
    return {
      ...item,
      weight_value: nextW,
      qty_value: nextQ,
      full_weight_capacity: nextFullW,
      full_qty_capacity: nextFullQ,
      stock_status: nextStatus,
      ...(nextStatus === 'in_stock' ? { chef_alert_active: false, chef_alert_note: null, chef_alert_at: null } : {})
    };
  }

  function queueAdminStepAdjustment(itemId, direction) {
    const idKey = String(itemId || '');
    const curItem = state.items.find(it => String(it.id) === idKey);
    if (!curItem) return;

    const existingPending = pendingStepMap.get(idKey);
    const step = computeInventoryStepDelta(curItem, direction);
    if (direction < 0 && step.weightDelta === 0 && step.qtyDelta === 0) return;

    const baselineItem = existingPending ? existingPending.baselineItem : { ...curItem };
    const nextQtyDelta = round2((existingPending ? existingPending.qtyDelta : 0) + step.qtyDelta);
    const nextWeightDelta = round2((existingPending ? existingPending.weightDelta : 0) + step.weightDelta);

    if (existingPending?.timerId) clearTimeout(existingPending.timerId);

    const optimisticItem = applyStepDeltaOptimistic(baselineItem, nextWeightDelta, nextQtyDelta);
    state.items = state.items.map(it => (String(it.id) === idKey ? optimisticItem : it));
    syncBadges();
    renderActiveView();

    const timerId = setTimeout(async () => {
      const snap = pendingStepMap.get(idKey);
      pendingStepMap.delete(idKey);
      if (!snap) return;

      const actualW = round2((Number(applyStepDeltaOptimistic(snap.baselineItem, snap.weightDelta, snap.qtyDelta).weight_value) || 0) - (Number(snap.baselineItem.weight_value) || 0));
      const actualQ = round2((Number(applyStepDeltaOptimistic(snap.baselineItem, snap.weightDelta, snap.qtyDelta).qty_value) || 0) - (Number(snap.baselineItem.qty_value) || 0));

      if (actualW === 0 && actualQ === 0) {
        if (!pendingStepMap.has(idKey)) {
          state.items = state.items.map(it => (String(it.id) === idKey ? snap.baselineItem : it));
          syncBadges();
          renderActiveView();
        }
        return;
      }

      inFlightStepIds.add(idKey);
      try {
        const res = await callApi('adjust_quantity', {
          itemId: snap.baselineItem.id,
          weightDelta: actualW,
          qtyDelta: actualQ
        });
        inFlightStepIds.delete(idKey);
        if (res?.item) {
          const newPending = pendingStepMap.get(idKey);
          if (newPending) {
            newPending.baselineItem = res.item;
            const merged = applyStepDeltaOptimistic(res.item, newPending.weightDelta, newPending.qtyDelta);
            state.items = state.items.map(it => (String(it.id) === idKey ? merged : it));
          } else {
            state.items = applyRealtimeRowDelta(state.items, { eventType: 'UPSERT', new: res.item }, 'id');
          }
        }
        if (res?.transaction) {
          state.transactions = [res.transaction, ...state.transactions.filter(t => String(t.id) !== String(res.transaction.id))];
        }
        syncBadges();
        renderActiveView();
      } catch (err) {
        inFlightStepIds.delete(idKey);
        if (!pendingStepMap.has(idKey)) {
          state.items = state.items.map(it => (String(it.id) === idKey ? snap.baselineItem : it));
          syncBadges();
          renderActiveView();
        }
        showToast(`⚠️ ${err.message}`, 'error');
      }
    }, safeStepDebounceMs);

    pendingStepMap.set(idKey, {
      baselineItem,
      qtyDelta: nextQtyDelta,
      weightDelta: nextWeightDelta,
      timerId
    });
  }

  async function handleAdminSetStatus(item, nextStatus) {
    if (!item || !item.id || item.stock_status === nextStatus) return;
    const prevItems = state.items;
    state.items = state.items.map(it => (
      String(it.id) === String(item.id)
        ? { ...it, stock_status: nextStatus, chef_alert_active: false, chef_alert_note: null, chef_alert_at: null }
        : it
    ));
    syncBadges();
    renderActiveView();

    try {
      const res = await callApi('admin_set_stock_status', { itemId: item.id, status: nextStatus });
      if (res?.item) {
        state.items = applyRealtimeRowDelta(state.items, { eventType: 'UPSERT', new: res.item }, 'id');
      }
      if (res?.transaction) {
        state.transactions = [res.transaction, ...state.transactions.filter(t => String(t.id) !== String(res.transaction.id))];
      }
      dataService?.broadcastInventorySync?.({ table: 'inventory_items', type: 'refresh' });
      syncBadges();
      renderActiveView();
      const label = nextStatus === 'in_stock' ? 'In Stock' : (nextStatus === 'low' ? 'Running Low' : 'Out of Stock');
      showToast(`${item.name} marked ${label}`, nextStatus === 'out_of_stock' ? 'warning' : 'success');
    } catch (err) {
      state.items = prevItems;
      syncBadges();
      renderActiveView();
      showToast(`⚠️ ${err.message}`, 'error');
    }
  }

  // =========================================================================
  // VIEW 1: RAW STOCK (SEHRI CATEGORY-GROUPED LIST STYLE + PRICES & SETTINGS)
  // =========================================================================
  function estimateItemStockValue(item) {
    const avgCost = round2(Number(item?.avg_unit_cost) || 0);
    if (avgCost <= 0) return 0;
    const mode = normalizeTrackingMode(item?.tracking_mode);
    const activeAmt = mode === 'quantity'
      ? Math.max(0, Number(item?.qty_value) || 0)
      : Math.max(0, Number(item?.weight_value) || 0);
    return round2(avgCost * activeAmt);
  }

  async function commitInlineStockCount(itemId, rawValue, { moveNext = false } = {}) {
    const idKey = String(itemId || '');
    if (!idKey || state.inlineEditCommitting) return;
    const item = state.items.find(it => String(it.id) === idKey);
    if (!item) {
      state.inlineEditItemId = '';
      renderStockView();
      return;
    }

    const trimmed = String(rawValue ?? '').trim();
    const parsed = Number(trimmed);
    if (trimmed === '' || !Number.isFinite(parsed) || parsed < 0) {
      showToast('Enter a valid non-negative stock count.', 'warning');
      state.inlineEditItemId = '';
      renderStockView();
      return;
    }

    // Fold any un-flushed debounced step adjustment into the baseline so no delta is lost
    const pendingSnap = pendingStepMap.get(idKey);
    let baselineItem = item;
    if (pendingSnap) {
      if (pendingSnap.timerId) clearTimeout(pendingSnap.timerId);
      pendingStepMap.delete(idKey);
      if (pendingSnap.baselineItem) baselineItem = pendingSnap.baselineItem;
    }

    const spec = getInlineEditSpec(item);
    const targetVal = round2(Math.max(0, parsed));
    const baseW = Math.max(0, Number(baselineItem.weight_value) || 0);
    const baseQ = Math.max(0, Number(baselineItem.qty_value) || 0);

    let weightDelta = 0;
    let qtyDelta = 0;
    if (spec.field === 'qty') {
      qtyDelta = round2(targetVal - baseQ);
      if (spec.ratio > 0) {
        const nextW = round2(computeAutoWeightFromQty(targetVal, spec.ratio));
        weightDelta = round2(nextW - baseW);
      }
    } else {
      weightDelta = round2(targetVal - baseW);
    }

    let nextItemId = '';
    if (moveNext && renderedStockItemIds.length > 0) {
      const idx = renderedStockItemIds.indexOf(idKey);
      if (idx >= 0 && idx + 1 < renderedStockItemIds.length) {
        nextItemId = renderedStockItemIds[idx + 1];
      }
    }

    if (weightDelta === 0 && qtyDelta === 0) {
      state.inlineEditItemId = nextItemId;
      renderStockView();
      return;
    }

    state.inlineEditCommitting = true;
    const optimisticItem = {
      ...baselineItem,
      weight_value: round2(Math.max(0, baseW + weightDelta)),
      qty_value: round2(Math.max(0, baseQ + qtyDelta))
    };
    optimisticItem.stock_status = computeInventoryStockStatus(optimisticItem, { isPurchase: false });
    state.items = state.items.map(it => (String(it.id) === idKey ? optimisticItem : it));
    state.inlineEditItemId = nextItemId;
    syncBadges();
    renderActiveView();

    inFlightStepIds.add(idKey);
    try {
      const res = await callApi('adjust_quantity', {
        itemId: baselineItem.id,
        weightDelta,
        qtyDelta,
        note: 'Closing stock count'
      });
      inFlightStepIds.delete(idKey);
      if (res?.item) {
        state.items = applyRealtimeRowDelta(state.items, { eventType: 'UPSERT', new: res.item }, 'id');
      }
      if (res?.transaction) {
        state.transactions = [res.transaction, ...state.transactions.filter(t => String(t.id) !== String(res.transaction.id))];
      }
      dataService?.broadcastInventorySync?.({ table: 'inventory_items', type: 'refresh' });
      syncBadges();
      renderActiveView();
      showToast(`✓ ${baselineItem.name} updated to ${formatInventoryMetricValue(targetVal)} ${spec.unit}`, 'success');
    } catch (err) {
      inFlightStepIds.delete(idKey);
      state.items = state.items.map(it => (String(it.id) === idKey ? baselineItem : it));
      syncBadges();
      renderActiveView();
      showToast(`⚠️ ${err.message}`, 'error');
    } finally {
      state.inlineEditCommitting = false;
    }
  }

  function renderInlineStockControlHtml(item, stockStr, { compact = false } = {}) {
    const idStr = String(item.id);
    if (state.inlineEditItemId === idStr) {
      const spec = getInlineEditSpec(item);
      return `
        <span class="inv-inline-edit-wrap ${compact ? 'is-compact' : ''}" data-inv-inline-wrap="${escapeHtml(idStr)}">
          <input
            type="number"
            min="0"
            step="${escapeHtml(spec.step)}"
            class="inv-inline-stock-input"
            data-inv-inline-input="${escapeHtml(idStr)}"
            value="${escapeHtml(String(spec.value))}"
            aria-label="Closing stock for ${escapeHtml(item.name)} in ${escapeHtml(spec.unit)}"
          />
          <span class="inv-inline-unit-tag">${escapeHtml(spec.unit)}</span>
          <button type="button" class="inv-inline-act-btn is-save" data-inv-inline-save="${escapeHtml(idStr)}" title="Save (Enter)" aria-label="Save stock count"><i class="fa-solid fa-check"></i></button>
          <button type="button" class="inv-inline-act-btn is-cancel" data-inv-inline-cancel="${escapeHtml(idStr)}" title="Cancel (Esc)" aria-label="Cancel stock edit"><i class="fa-solid fa-xmark"></i></button>
        </span>
      `;
    }
    return `
      <button
        type="button"
        class="inv-step-current-btn"
        data-inv-inline-edit="${escapeHtml(idStr)}"
        data-inv-id="${escapeHtml(idStr)}"
        title="Tap to type exact closing count (Enter to save, Tab next)"
      >${escapeHtml(stockStr)}</button>
    `;
  }

  function renderStockView() {
    if (migrationBannerEl) migrationBannerEl.style.display = state.migrationRequired ? 'flex' : 'none';
    if (m44BannerEl) {
      m44BannerEl.style.display = (!state.migrationRequired && state.migrationV44Required && !state.m44BannerDismissed)
        ? 'flex'
        : 'none';
    }
    const items = getActiveItems();
    const categories = getAllCategories();
    const oosItems = items.filter(it => it.stock_status === 'out_of_stock');
    const lowItems = items.filter(it => it.stock_status === 'low');
    const alertItems = [...oosItems, ...lowItems];
    const oosCount = oosItems.length;
    const lowCount = lowItems.length;
    const inCount = Math.max(0, items.length - oosCount - lowCount);
    const totalStockValue = round2(items.reduce((s, it) => s + estimateItemStockValue(it), 0));
    const totalRestockCost = round2(alertItems.reduce((s, it) => s + computeRestockDeficit(it).estimatedCost, 0));

    const todayBounds = getIstDayBoundsIso('today');
    const todayStartMs = new Date(todayBounds.startIso).getTime();
    const todayEndMs = new Date(todayBounds.endIso).getTime();
    const todayPurchaseTotal = (state.transactions || [])
      .filter(tx => {
        if (!tx || tx.tx_type !== 'purchase') return false;
        const ms = new Date(tx.created_at || 0).getTime();
        return Number.isFinite(ms) && ms >= todayStartMs && ms <= todayEndMs;
      })
      .reduce((s, tx) => s + (Number(tx.total_cost) || 0), 0);

    if (kpiTotalEl) kpiTotalEl.textContent = String(items.length);
    if (kpiInEl) kpiInEl.textContent = String(inCount);
    if (kpiOosEl) kpiOosEl.textContent = String(oosCount);
    if (kpiLowEl) kpiLowEl.textContent = String(lowCount);
    if (kpiCatSubEl) kpiCatSubEl.textContent = `${categories.length} ${categories.length === 1 ? 'category' : 'categories'}`;
    if (kpiTodayPurchasesEl) kpiTodayPurchasesEl.textContent = formatRs(todayPurchaseTotal);
    if (kpiStockValueEl) kpiStockValueEl.textContent = formatRs(totalStockValue);

    if (heroRestockHintEl) {
      if (alertItems.length > 0) {
        const itemWord = alertItems.length === 1 ? 'item needs' : 'items need';
        const costTail = totalRestockCost > 0 ? ` • ~<strong>${escapeHtml(formatRs(totalRestockCost))}</strong> to fill par` : '';
        heroRestockHintEl.innerHTML = `<i class="fa-solid fa-triangle-exclamation"></i> ${alertItems.length} ${itemWord} restock${costTail}`;
        heroRestockHintEl.style.display = 'inline-flex';
      } else {
        heroRestockHintEl.style.display = 'none';
      }
    }
    if (btnHeroOrderList) {
      btnHeroOrderList.style.display = alertItems.length > 0 ? 'inline-flex' : 'none';
    }
    if (heroOrderCountEl) {
      heroOrderCountEl.textContent = String(alertItems.length);
    }

    stockHeroStrip?.querySelectorAll?.('.di-hero-stat[data-inv-status-kpi]')?.forEach(el => {
      const kpiStatus = el.getAttribute('data-inv-status-kpi');
      el.classList.toggle('is-filter-active', kpiStatus === state.stockStatusFilter);
    });

    if (btnHeroSeedStaples) {
      btnHeroSeedStaples.style.display = items.length === 0 && !state.migrationRequired ? 'inline-flex' : 'none';
    }

    if (stockCategoryPills) {
      const catCounts = new Map();
      for (const c of categories) catCounts.set(c.name.toLowerCase(), 0);
      for (const it of items) {
        const cleanCat = normalizeInventoryCategory(it.category, categories);
        const key = cleanCat.toLowerCase();
        catCounts.set(key, (catCounts.get(key) || 0) + 1);
      }
      stockCategoryPills.innerHTML = [
        `<span class="inv-cat-bar-label"><i class="fa-solid fa-layer-group"></i> Categories:</span>`,
        `<button type="button" class="di-cat-pill ${state.stockCategoryFilter === 'all' ? 'active' : ''}" data-inv-cat="all">All (${items.length})</button>`,
        ...categories.map(c => `
          <button type="button" class="di-cat-pill ${state.stockCategoryFilter.toLowerCase() === c.name.toLowerCase() ? 'active' : ''}" data-inv-cat="${escapeHtml(c.name)}">
            ${escapeHtml(c.name)} (${catCounts.get(c.name.toLowerCase()) || 0})
          </button>
        `),
        `<button type="button" class="di-cat-pill inv-add-cat-pill" id="btn-inv-add-category" title="Create new raw stock category"><i class="fa-solid fa-plus"></i> New Category</button>`,
        `<button type="button" class="di-cat-pill inv-manage-cat-pill" id="btn-inv-manage-categories" title="Rename or delete custom categories"><i class="fa-solid fa-sliders"></i> Manage</button>`
      ].join('');
    }

    if (stockStatusPills) {
      stockStatusPills.querySelectorAll('.di-pill[data-inv-status]').forEach(btn => {
        btn.classList.toggle('active', btn.getAttribute('data-inv-status') === state.stockStatusFilter);
      });
    }
    if (stockSortPills) {
      stockSortPills.querySelectorAll('[data-inv-sort]').forEach(btn => {
        const active = btn.getAttribute('data-inv-sort') === state.stockSort;
        btn.classList.toggle('active', active);
        btn.setAttribute('aria-pressed', active ? 'true' : 'false');
      });
    }
    if (viewModeToggle) {
      viewModeToggle.querySelectorAll('[data-inv-view]').forEach(btn => {
        const active = btn.getAttribute('data-inv-view') === state.stockViewMode;
        btn.classList.toggle('active', active);
        btn.setAttribute('aria-pressed', active ? 'true' : 'false');
      });
    }

    const sortRank = (s) => (s === 'out_of_stock' ? 0 : (s === 'low' ? 1 : 2));
    const q = state.stockSearch.trim().toLowerCase();
    const filtered = items.filter(it => {
      if (state.stockCategoryFilter !== 'all' && String(it.category || '').toLowerCase() !== state.stockCategoryFilter.toLowerCase()) return false;
      if (state.stockStatusFilter !== 'all' && it.stock_status !== state.stockStatusFilter) return false;
      if (q) {
        const hay = `${it.name || ''} ${it.category || ''} ${it.supplier_name || ''} ${it.weight_unit || ''} ${it.qty_unit || ''} ${(it.linked_dish_names || []).join(' ')}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    }).sort((a, b) => {
      if (state.stockSort === 'lowest_pct') {
        const diff = getInventoryProgressMeta(a).percent - getInventoryProgressMeta(b).percent;
        if (diff !== 0) return diff;
      } else if (state.stockSort === 'highest_val') {
        const diff = estimateItemStockValue(b) - estimateItemStockValue(a);
        if (diff !== 0) return diff;
      } else if (state.stockSort === 'name_asc') {
        return String(a.name || '').localeCompare(String(b.name || ''));
      }
      return sortRank(a.stock_status) - sortRank(b.stock_status) || String(a.name || '').localeCompare(String(b.name || ''));
    });

    if (items.length === 0) {
      renderedStockItemIds = [];
      if (itemsGridEl) itemsGridEl.innerHTML = '';
      if (stockEmptyEl) {
        stockEmptyEl.style.display = 'block';
        stockEmptyEl.innerHTML = `
          <div class="di-menu-empty-icon"><i class="fa-solid fa-boxes-stacked"></i></div>
          <h3>No Raw Inventory Items Yet</h3>
          <p>Add ingredients, packaging, and beverages in Weight, Quantity, or Both tracking mode — or seed starter staples in 1 click.</p>
          <div class="di-menu-empty-actions">
            <button type="button" class="inv-fb-btn inv-fb-btn-coral" id="btn-inv-empty-seed">
              <i class="fa-solid fa-wand-magic-sparkles"></i> Quick Seed Starter Staples
            </button>
            <button type="button" class="inv-fb-btn inv-fb-btn-cream" id="btn-inv-empty-add">
              <i class="fa-solid fa-plus"></i> Add Item
            </button>
          </div>
        `;
      }
      return;
    }

    // Build Sehri-style Category Group Containers
    const targetCats = state.stockCategoryFilter === 'all'
      ? categories
      : categories.filter(c => c.name.toLowerCase() === state.stockCategoryFilter.toLowerCase());
    const knownCatSet = new Set(categories.map(c => c.name.toLowerCase()));
    const groups = [];

    for (const cat of targetCats) {
      const catKey = cat.name.toLowerCase();
      const totalInCategory = items.filter(it => normalizeInventoryCategory(it.category, categories).toLowerCase() === catKey).length;
      const catItems = filtered.filter(it => normalizeInventoryCategory(it.category, categories).toLowerCase() === catKey);
      const shouldHideEmpty = (Boolean(q) || state.stockStatusFilter !== 'all' || (state.stockCategoryFilter === 'all' && cat.is_default && totalInCategory === 0)) && catItems.length === 0;
      if (!shouldHideEmpty) {
        groups.push({ category: cat, items: catItems, totalInCategory });
      }
    }

    if (state.stockCategoryFilter === 'all') {
      const orphans = filtered.filter(it => !knownCatSet.has(normalizeInventoryCategory(it.category, categories).toLowerCase()));
      if (orphans.length > 0) {
        groups.push({
          category: { id: '__other', name: 'Other', is_default: true },
          items: orphans,
          totalInCategory: orphans.length
        });
      }
    }

    if (groups.length === 0 || (filtered.length === 0 && (Boolean(q) || state.stockStatusFilter !== 'all'))) {
      renderedStockItemIds = [];
      if (itemsGridEl) itemsGridEl.innerHTML = '';
      if (stockEmptyEl) {
        stockEmptyEl.style.display = 'block';
        stockEmptyEl.innerHTML = `
          <div class="di-menu-empty-icon"><i class="fa-solid fa-magnifying-glass"></i></div>
          <h3>No Matching Inventory Items</h3>
          <p>Clear your search or category filter to see all tracked items.</p>
          <div class="di-menu-empty-actions">
            <button type="button" class="inv-fb-btn inv-fb-btn-cream" id="btn-inv-reset-filters">
              <i class="fa-solid fa-rotate-left"></i> Show All Items
            </button>
          </div>
        `;
      }
      return;
    }

    const isCompactView = state.stockViewMode === 'compact';
    renderedStockItemIds = groups.flatMap(g => g.items.map(it => String(it.id)));
    if (stockEmptyEl) stockEmptyEl.style.display = 'none';
    if (itemsGridEl) {
      itemsGridEl.classList?.toggle?.('is-compact-view', isCompactView);
      itemsGridEl.innerHTML = groups.map(({ category, items: catItems }) => {
        const catMeta = getCategoryVisualMeta(category.name);
        const catOosCount = catItems.filter(i => i.stock_status === 'out_of_stock').length;
        const catLowCount = catItems.filter(i => i.stock_status === 'low').length;
        const catTotalValue = round2(catItems.reduce((sum, it) => sum + estimateItemStockValue(it), 0));
        const isOtherCat = category.name.toLowerCase() === 'other';

        const rowsHtml = catItems.length === 0 ? `
          <div class="inv-cat-empty-row">
            <span>No items in <strong>${escapeHtml(category.name)}</strong> yet.</span>
            <button type="button" class="inv-cat-empty-add" data-inv-add-in-cat="${escapeHtml(category.name)}">
              <i class="fa-solid fa-plus"></i> Add first item
            </button>
          </div>
        ` : catItems.map(it => {
          const mode = normalizeTrackingMode(it.tracking_mode);
          const stockStr = formatInventoryStock(it);
          const minStr = formatInventoryMinPar(it);
          const unitLabel = mode === 'quantity' ? (it.qty_unit || 'pcs') : (it.weight_unit || 'kg');
          const avgCost = round2(Number(it.avg_unit_cost) || 0);
          const stockVal = estimateItemStockValue(it);
          const linked = Array.isArray(it.linked_dish_names) ? it.linked_dish_names.filter(Boolean) : [];
          const progress = getInventoryProgressMeta(it);
          const minTick = getInventoryMinParPercent(it);
          const deficit = computeRestockDeficit(it);
          const stepInfo = getInventoryStepIncrement(it);
          const isAtZero = Number(it.weight_value || 0) <= 0 && Number(it.qty_value || 0) <= 0;
          const isIn = it.stock_status === 'in_stock';
          const isLow = it.stock_status === 'low';
          const isOos = it.stock_status === 'out_of_stock';
          const showRestockBtn = (isLow || isOos) && deficit.hasDeficit;
          const minTickHtml = minTick
            ? `<span class="inv-progress-min-tick" style="left: ${minTick.pct}%" title="Min Alert: ${escapeHtml(minTick.label)} (${minTick.rawPct}%)"></span>`
            : '';
          const inlineControlHtml = renderInlineStockControlHtml(it, stockStr, { compact: isCompactView });

          if (isCompactView) {
            return `
              <article class="inv-item-row inv-compact-row is-${escapeHtml(it.stock_status)} ${it.chef_alert_active ? 'has-chef-alert' : ''}" data-inv-id="${escapeHtml(it.id)}">
                <div class="inv-compact-ident">
                  <span class="inv-live-dot is-${escapeHtml(it.stock_status)}" aria-hidden="true"></span>
                  ${renderItemThumbHtml(it, 'sm')}
                  <div class="inv-compact-title-wrap">
                    <div class="inv-compact-title-line">
                      <h4 class="inv-item-name">${escapeHtml(it.name)}</h4>
                      ${it.chef_alert_active ? `<span class="inv-compact-chef-tag" title="${escapeHtml(it.chef_alert_note || 'Kitchen Alert')}"><i class="fa-solid fa-bell"></i> Chef</span>` : ''}
                    </div>
                    <div class="inv-compact-sub">
                      ${avgCost > 0 ? `Avg ${escapeHtml(formatCleanUnitCost(avgCost))}/${escapeHtml(unitLabel)}` : 'Avg —'}
                      ${stockVal > 0 ? ` • ${escapeHtml(formatRs(stockVal))}` : ''}
                      • Min ${escapeHtml(minStr)}
                    </div>
                  </div>
                </div>

                <div class="inv-compact-meter">
                  <div class="inv-progress-head">
                    <span class="inv-progress-label">${escapeHtml(progress.primaryText)}</span>
                    <span class="inv-progress-pct">${progress.percent}%</span>
                  </div>
                  <div class="inv-progress-track" role="progressbar" aria-valuenow="${progress.percent}" aria-valuemin="0" aria-valuemax="100">
                    <div class="inv-progress-fill is-${escapeHtml(progress.tone)}" style="width: ${progress.percent}%"></div>
                    ${minTickHtml}
                  </div>
                </div>

                <div class="inv-card-stepper-bar is-sehri-pill inv-compact-stepper">
                  <button
                    type="button"
                    class="inv-step-btn is-minus"
                    data-inv-step="-1"
                    data-inv-id="${escapeHtml(it.id)}"
                    ${isAtZero ? 'disabled' : ''}
                    title="Reduce by ${escapeHtml(stepInfo.label)}"
                  >−</button>
                  ${inlineControlHtml}
                  <button
                    type="button"
                    class="inv-step-btn is-plus"
                    data-inv-step="1"
                    data-inv-id="${escapeHtml(it.id)}"
                    title="Add ${escapeHtml(stepInfo.label)}"
                  >+</button>
                </div>

                <div class="inv-status-switch-group inv-compact-status" role="group" aria-label="Quick stock status for ${escapeHtml(it.name)}">
                  <button type="button" class="inv-status-sw-btn is-in ${isIn ? 'active' : ''}" data-inv-set-status="in_stock" data-inv-id="${escapeHtml(it.id)}" aria-pressed="${isIn}" title="Mark In Stock">In</button>
                  <button type="button" class="inv-status-sw-btn is-low ${isLow ? 'active' : ''}" data-inv-set-status="low" data-inv-id="${escapeHtml(it.id)}" aria-pressed="${isLow}" title="Mark Running Low">Low</button>
                  <button type="button" class="inv-status-sw-btn is-out ${isOos ? 'active' : ''}" data-inv-set-status="out_of_stock" data-inv-id="${escapeHtml(it.id)}" aria-pressed="${isOos}" title="Mark Out of Stock">Out</button>
                </div>

                <div class="inv-compact-actions">
                  ${showRestockBtn ? `
                    <button type="button" class="inv-fb-btn inv-fb-btn-amber-soft inv-fb-btn-sm inv-restock-btn" data-inv-restock-id="${escapeHtml(it.id)}" title="Pre-fill purchase to reach full par${deficit.estimatedCost > 0 ? ` (~${escapeHtml(formatRs(deficit.estimatedCost))})` : ''}">
                      <i class="fa-solid fa-bolt"></i> ${escapeHtml(deficit.label)}
                    </button>
                  ` : `
                    <button type="button" class="inv-fb-btn inv-fb-btn-coral inv-fb-btn-sm" data-inv-act="purchase" data-inv-id="${escapeHtml(it.id)}" title="Log purchase">
                      <i class="fa-solid fa-plus"></i> Buy
                    </button>
                  `}
                  <button type="button" class="inv-edit-pill-btn inv-icon-only-btn" data-inv-act="edit" data-inv-id="${escapeHtml(it.id)}" title="Edit ${escapeHtml(it.name)}" aria-label="Edit ${escapeHtml(it.name)}">
                    <i class="fa-solid fa-pen"></i>
                  </button>
                </div>
              </article>
            `;
          }

          return `
            <article class="inv-item-row is-${escapeHtml(it.stock_status)} ${it.chef_alert_active ? 'has-chef-alert' : ''}" data-inv-id="${escapeHtml(it.id)}">
              <!-- Left Column: Live Dot, Photo, Name, Price/Par Settings, Progress Bar & Supplier/Dishes -->
              <div class="inv-row-main">
                <div class="inv-row-head">
                  <span class="inv-live-dot is-${escapeHtml(it.stock_status)}" aria-hidden="true"></span>
                  ${renderItemThumbHtml(it, 'md')}
                  <div class="inv-row-title-block">
                    <div class="inv-row-title-line">
                      <h4 class="inv-item-name">${escapeHtml(it.name)}</h4>
                      ${getStatusBadgeHtml(it.stock_status, it.chef_alert_active)}
                    </div>
                    <div class="inv-row-sub-meta">
                      <span class="inv-price-chip">
                        <i class="fa-solid fa-tag"></i>
                        ${avgCost > 0 ? `Avg <strong>${escapeHtml(formatCleanUnitCost(avgCost))}/${escapeHtml(unitLabel)}</strong>` : 'Avg Cost: <strong>—</strong>'}
                      </span>
                      ${stockVal > 0 ? `<span class="inv-val-chip">Value: <strong>${escapeHtml(formatRs(stockVal))}</strong></span>` : ''}
                      <span class="inv-par-chip">Min Alert: <strong>${escapeHtml(minStr)}</strong></span>
                    </div>
                  </div>
                </div>

                <div class="inv-progress-wrap is-row-bar">
                  <div class="inv-progress-head">
                    <span class="inv-progress-label">${escapeHtml(progress.primaryText)}</span>
                    <span class="inv-progress-pct">${progress.percent}%</span>
                  </div>
                  <div class="inv-progress-track" role="progressbar" aria-valuenow="${progress.percent}" aria-valuemin="0" aria-valuemax="100">
                    <div class="inv-progress-fill is-${escapeHtml(progress.tone)}" style="width: ${progress.percent}%"></div>
                    ${minTickHtml}
                  </div>
                </div>

                ${it.chef_alert_active ? `
                  <div class="inv-chef-alert-line">
                    <i class="fa-solid fa-bell"></i>
                    <span>${escapeHtml(it.chef_alert_note || 'Kitchen Alert')}${it.chef_alert_at ? ` • ${formatRelativeAgo(it.chef_alert_at)}` : ''}</span>
                  </div>
                ` : ''}

                ${renderSupplierContactHtml(it, { compact: true })}

                ${linked.length > 0 ? `
                  <div class="inv-linked-row">
                    <span class="inv-linked-label">Dishes:</span>
                    ${linked.slice(0, 3).map(d => `<span class="inv-linked-chip">${escapeHtml(d)}</span>`).join('')}
                    ${linked.length > 3 ? `<span class="inv-linked-chip">+${linked.length - 3} more</span>` : ''}
                  </div>
                ` : ''}
              </div>

              <!-- Right Column: Clean 2-Row Controls (Status + Edit | Stepper + Restock/Purchase/Waste) -->
              <div class="inv-row-controls">
                <div class="inv-row-ctrl-top">
                  <div class="inv-status-switch-group" role="group" aria-label="Quick stock status for ${escapeHtml(it.name)}">
                    <button
                      type="button"
                      class="inv-status-sw-btn is-in ${isIn ? 'active' : ''}"
                      data-inv-set-status="in_stock"
                      data-inv-id="${escapeHtml(it.id)}"
                      aria-pressed="${isIn}"
                    ><i class="fa-solid fa-circle-check"></i> In Stock</button>
                    <button
                      type="button"
                      class="inv-status-sw-btn is-low ${isLow ? 'active' : ''}"
                      data-inv-set-status="low"
                      data-inv-id="${escapeHtml(it.id)}"
                      aria-pressed="${isLow}"
                    ><i class="fa-solid fa-triangle-exclamation"></i> Low</button>
                    <button
                      type="button"
                      class="inv-status-sw-btn is-out ${isOos ? 'active' : ''}"
                      data-inv-set-status="out_of_stock"
                      data-inv-id="${escapeHtml(it.id)}"
                      aria-pressed="${isOos}"
                    ><i class="fa-solid fa-circle-xmark"></i> Out</button>
                  </div>
                  <button type="button" class="inv-edit-pill-btn inv-icon-only-btn" data-inv-act="edit" data-inv-id="${escapeHtml(it.id)}" title="Edit item price, units & settings" aria-label="Edit ${escapeHtml(it.name)}">
                    <i class="fa-solid fa-pen"></i>
                  </button>
                </div>

                <div class="inv-row-ctrl-bottom">
                  <div class="inv-card-stepper-bar is-sehri-pill">
                    <button
                      type="button"
                      class="inv-step-btn is-minus"
                      data-inv-step="-1"
                      data-inv-id="${escapeHtml(it.id)}"
                      ${isAtZero ? 'disabled' : ''}
                      title="Reduce by ${escapeHtml(stepInfo.label)}"
                    >− ${escapeHtml(stepInfo.label)}</button>
                    ${inlineControlHtml}
                    <button
                      type="button"
                      class="inv-step-btn is-plus"
                      data-inv-step="1"
                      data-inv-id="${escapeHtml(it.id)}"
                      title="Add ${escapeHtml(stepInfo.label)}"
                    >+ ${escapeHtml(stepInfo.label)}</button>
                  </div>

                  <div class="inv-row-actions">
                    ${showRestockBtn ? `
                      <button type="button" class="inv-fb-btn inv-fb-btn-amber-soft inv-fb-btn-sm inv-restock-btn" data-inv-restock-id="${escapeHtml(it.id)}" title="Pre-fill purchase to reach full par${deficit.estimatedCost > 0 ? ` (~${escapeHtml(formatRs(deficit.estimatedCost))})` : ''}">
                        <i class="fa-solid fa-bolt"></i> Restock ${escapeHtml(deficit.label)}
                      </button>
                    ` : ''}
                    <button type="button" class="inv-fb-btn inv-fb-btn-coral inv-fb-btn-sm" data-inv-act="purchase" data-inv-id="${escapeHtml(it.id)}" title="Log purchase & update cost">
                      <i class="fa-solid fa-plus"></i> Purchase
                    </button>
                    <button type="button" class="inv-fb-btn inv-fb-btn-cream inv-fb-btn-sm" data-inv-act="waste" data-inv-id="${escapeHtml(it.id)}" title="Log wastage or kitchen usage">
                      <i class="fa-solid fa-minus"></i> Waste
                    </button>
                  </div>
                </div>
              </div>
            </article>
          `;
        }).join('');

        return `
          <section class="inv-cat-group-card" data-inv-cat-section="${escapeHtml(category.name)}">
            <header class="inv-cat-group-head">
              <div class="inv-cat-group-title-wrap">
                <span class="inv-item-thumb-wrap is-sm is-fallback ${catMeta.tone}" aria-hidden="true">
                  <i class="fa-solid ${catMeta.icon}"></i>
                </span>
                <h3 class="inv-cat-group-title">${escapeHtml(category.name)}</h3>
                <span class="inv-cat-count-chip">${catItems.length} ${catItems.length === 1 ? 'item' : 'items'}</span>
                ${catOosCount > 0 ? `<span class="inv-cat-alert-chip is-out">${catOosCount} out of stock</span>` : ''}
                ${catLowCount > 0 ? `<span class="inv-cat-alert-chip is-low">${catLowCount} low</span>` : ''}
                ${catTotalValue > 0 ? `<span class="inv-cat-val-chip">Stock Value: ${escapeHtml(formatRs(catTotalValue))}</span>` : ''}
              </div>
              <div class="inv-cat-group-actions">
                <button type="button" class="inv-cat-add-item-btn" data-inv-add-in-cat="${escapeHtml(category.name)}">
                  <i class="fa-solid fa-plus"></i> Add Item
                </button>
                ${!isOtherCat ? `
                  <button type="button" class="inv-cat-icon-btn" data-inv-rename-cat="${escapeHtml(category.name)}" title="Rename ${escapeHtml(category.name)}" aria-label="Rename ${escapeHtml(category.name)}">
                    <i class="fa-solid fa-pen"></i>
                  </button>
                ` : ''}
              </div>
            </header>
            <div class="inv-row-list">
              ${rowsHtml}
            </div>
          </section>
        `;
      }).join('');

      if (state.inlineEditItemId && typeof itemsGridEl.querySelector === 'function') {
        const inp = itemsGridEl.querySelector(`[data-inv-inline-input="${state.inlineEditItemId}"]`);
        if (inp) {
          setTimeout(() => {
            try { inp.focus(); inp.select?.(); } catch {}
          }, 0);
        }
      }
    }
  }

  // =========================================================================
  // VIEW 2: PURCHASES LOG
  // =========================================================================
  function renderPurchasesView() {
    const itemById = new Map((state.items || []).map(it => [String(it.id), it]));
    const allPurchases = (state.transactions || []).filter(tx => tx && tx.tx_type === 'purchase');
    const dateFiltered = filterTransactionsByDate(allPurchases, state.purchaseDateFilter, state.purchaseCustomDate);

    let totalCost = 0;
    let cashTotal = 0;
    let upiTotal = 0;
    let bankTotal = 0;
    let creditTotal = 0;
    for (const tx of dateFiltered) {
      const c = round2(Number(tx.total_cost) || 0);
      totalCost = round2(totalCost + c);
      if (tx.payment_mode === 'cash_drawer') cashTotal = round2(cashTotal + c);
      else if (tx.payment_mode === 'upi') upiTotal = round2(upiTotal + c);
      else if (tx.payment_mode === 'bank') bankTotal = round2(bankTotal + c);
      else if (tx.payment_mode === 'credit_udhar') creditTotal = round2(creditTotal + c);
    }

    if (purHeroTotalEl) purHeroTotalEl.textContent = formatRs(totalCost);
    if (purHeroCashEl) purHeroCashEl.textContent = formatRs(cashTotal);
    if (purHeroUpiBankEl) purHeroUpiBankEl.textContent = formatRs(round2(upiTotal + bankTotal));
    if (purHeroCreditEl) purHeroCreditEl.textContent = formatRs(creditTotal);

    if (purDatePills) {
      purDatePills.querySelectorAll('.di-pill[data-inv-pur-date]').forEach(btn => {
        btn.classList.toggle('active', btn.getAttribute('data-inv-pur-date') === state.purchaseDateFilter);
      });
    }
    if (purPayFilterPills) {
      purPayFilterPills.querySelectorAll('.di-pill[data-inv-pur-pay]').forEach(btn => {
        btn.classList.toggle('active', btn.getAttribute('data-inv-pur-pay') === state.purchasePaymentFilter);
      });
    }

    const shown = state.purchasePaymentFilter === 'all'
      ? dateFiltered
      : dateFiltered.filter(tx => tx.payment_mode === state.purchasePaymentFilter);

    if (!purchasesListEl) return;
    if (shown.length === 0) {
      purchasesListEl.innerHTML = `<div class="di-empty-line">No purchase entries recorded for this period. Click <strong>+ Log Purchase</strong> to record stock bought.</div>`;
      return;
    }

    purchasesListEl.innerHTML = shown.map(tx => {
      const item = itemById.get(String(tx.item_id));
      const payMode = normalizePaymentMode(tx.payment_mode);
      const payLabel = INVENTORY_PAYMENT_LABELS[payMode] || 'Cash Drawer';
      const deltaLabel = formatTxDeltaLabel(tx, item);
      const supPhone = normalizeSupplierPhone(tx.supplier_phone || item?.supplier_phone);
      const supName = String(tx.supplier_name || item?.supplier_name || '').trim();
      const contactBar = supPhone
        ? renderSupplierContactHtml(item || { name: 'Item' }, { phoneOverride: supPhone, nameOverride: supName, compact: true })
        : '';

      return `
        <div class="inv-tx-card">
          <div class="inv-tx-main">
            <div class="inv-tx-title-row">
              <strong>${escapeHtml(item?.name || 'Deleted Item')}</strong>
              ${item?.category ? `<span class="inv-cat-pill">${escapeHtml(item.category)}</span>` : ''}
              <span class="inv-tx-delta is-plus">${escapeHtml(deltaLabel)}</span>
            </div>
            <div class="inv-tx-sub">
              <span>${escapeHtml(formatShortTime(tx.created_at))}</span>
              ${supName && !contactBar ? `<span>• Supplier: <strong>${escapeHtml(supName)}</strong></span>` : ''}
              ${tx.reason ? `<span>• ${escapeHtml(tx.reason)}</span>` : ''}
            </div>
            ${contactBar}
          </div>
          <div class="inv-tx-right">
            <span class="inv-pay-pill is-${escapeHtml(payMode)}">${escapeHtml(payLabel)}</span>
            <strong class="inv-tx-cost">${formatRs(tx.total_cost, true)}</strong>
          </div>
        </div>
      `;
    }).join('');
  }

  // =========================================================================
  // VIEW 3: WASTAGE & DEDUCTION LOG
  // =========================================================================
  function renderWastageView() {
    const itemById = new Map((state.items || []).map(it => [String(it.id), it]));
    const allDeductions = (state.transactions || []).filter(tx => tx && (tx.tx_type === 'wastage' || tx.tx_type === 'usage'));
    const dateFiltered = filterTransactionsByDate(allDeductions, state.wastageDateFilter, state.wastageCustomDate);

    const wasteRows = dateFiltered.filter(tx => tx.tx_type === 'wastage');
    const usageRows = dateFiltered.filter(tx => tx.tx_type === 'usage');
    const totalWasteCost = wasteRows.reduce((s, tx) => s + (Number(tx.total_cost) || 0), 0);

    if (wasteHeroCountEl) wasteHeroCountEl.textContent = String(wasteRows.length);
    if (wasteHeroCostEl) wasteHeroCostEl.textContent = formatRs(totalWasteCost);
    if (wasteHeroUsageCountEl) wasteHeroUsageCountEl.textContent = String(usageRows.length);

    if (wasteDatePills) {
      wasteDatePills.querySelectorAll('.di-pill[data-inv-waste-date]').forEach(btn => {
        btn.classList.toggle('active', btn.getAttribute('data-inv-waste-date') === state.wastageDateFilter);
      });
    }
    if (wasteTypePills) {
      wasteTypePills.querySelectorAll('.di-pill[data-inv-waste-filter]').forEach(btn => {
        btn.classList.toggle('active', btn.getAttribute('data-inv-waste-filter') === state.wastageTypeFilter);
      });
    }

    const shown = state.wastageTypeFilter === 'all_deductions' ? dateFiltered : wasteRows;

    if (!wastageListEl) return;
    if (shown.length === 0) {
      wastageListEl.innerHTML = `<div class="di-empty-line">No ${state.wastageTypeFilter === 'wastage' ? 'wastage' : 'deduction'} logs for this period.</div>`;
      return;
    }

    wastageListEl.innerHTML = shown.map(tx => {
      const item = itemById.get(String(tx.item_id));
      const deltaLabel = formatTxDeltaLabel(tx, item);
      const isWaste = tx.tx_type === 'wastage';
      return `
        <div class="inv-tx-card ${isWaste ? 'is-waste' : ''}">
          <div class="inv-tx-main">
            <div class="inv-tx-title-row">
              <strong>${escapeHtml(item?.name || 'Deleted Item')}</strong>
              ${item?.category ? `<span class="inv-cat-pill">${escapeHtml(item.category)}</span>` : ''}
              <span class="inv-tx-delta ${isWaste ? 'is-minus' : 'is-neutral'}">${escapeHtml(deltaLabel)}</span>
              <span class="inv-status-pill ${isWaste ? 'is-out' : 'is-low'}">${isWaste ? 'Wastage' : 'Usage'}</span>
            </div>
            <div class="inv-tx-sub">
              <span>${escapeHtml(formatShortTime(tx.created_at))}</span>
              ${tx.reason ? `<span>• ${escapeHtml(tx.reason)}</span>` : ''}
            </div>
          </div>
          <div class="inv-tx-right">
            <span style="font-size:0.74rem; color:var(--kv-muted);">Est. Value</span>
            <strong class="inv-tx-cost ${isWaste ? 'is-loss' : ''}">${formatRs(tx.total_cost, true)}</strong>
          </div>
        </div>
      `;
    }).join('');
  }

  // =========================================================================
  // VIEW 4: ALERTS & WHATSAPP BAZAAR LIST
  // =========================================================================
  function renderAlertsView() {
    const alerts = getAlertItems();
    const oosItems = alerts
      .filter(it => it.stock_status === 'out_of_stock')
      .sort((a, b) => Number(Boolean(b.chef_alert_active)) - Number(Boolean(a.chef_alert_active)) || String(a.name).localeCompare(String(b.name)));
    const lowItems = alerts
      .filter(it => it.stock_status !== 'out_of_stock')
      .sort((a, b) => Number(Boolean(b.chef_alert_active)) - Number(Boolean(a.chef_alert_active)) || String(a.name).localeCompare(String(b.name)));
    const chefFlagCount = alerts.filter(it => it.chef_alert_active === true).length;

    if (alertHeroOosEl) alertHeroOosEl.textContent = String(oosItems.length);
    if (alertHeroLowEl) alertHeroLowEl.textContent = String(lowItems.length);
    if (alertHeroChefEl) alertHeroChefEl.textContent = String(chefFlagCount);

    if (!alertsListEl) return;
    if (alerts.length === 0) {
      alertsListEl.innerHTML = `
        <div class="di-menu-empty-state">
          <div class="di-menu-empty-icon"><i class="fa-solid fa-circle-check"></i></div>
          <h3>All Kitchen Inventory Well Stocked</h3>
          <p>Zero items are Out of Stock or below Min Alert levels.</p>
        </div>
      `;
      return;
    }

    const renderAlertCard = (it) => {
      const progress = getInventoryProgressMeta(it);
      const contactHtml = renderSupplierContactHtml(it, { compact: true });
      return `
        <div class="inv-alert-card is-${escapeHtml(it.stock_status)}">
          <div class="inv-alert-card-left">
            <div class="inv-tx-title-row">
              ${renderItemThumbHtml(it, 'sm')}
              <strong>${escapeHtml(it.name)}</strong>
              <span class="inv-cat-pill">${escapeHtml(it.category || 'Other')}</span>
              ${getStatusBadgeHtml(it.stock_status, it.chef_alert_active)}
            </div>
            <div class="inv-progress-wrap is-compact">
              <div class="inv-progress-head">
                <span class="inv-progress-label">${escapeHtml(progress.primaryText)}</span>
                <span class="inv-progress-pct">${progress.percent}%</span>
              </div>
              <div class="inv-progress-track">
                <div class="inv-progress-fill is-${escapeHtml(progress.tone)}" style="width: ${progress.percent}%"></div>
              </div>
            </div>
            <div class="inv-alert-meta">
              <span>Alert below <strong>${escapeHtml(formatInventoryMinPar(it))}</strong></span>
              ${it.chef_alert_active ? `<span class="inv-chef-flag-text">• ${escapeHtml(it.chef_alert_note || 'Chef flagged')}${it.chef_alert_at ? ` (${formatRelativeAgo(it.chef_alert_at)})` : ''}</span>` : ''}
            </div>
            ${contactHtml}
          </div>
          <div class="inv-alert-actions">
            <button type="button" class="inv-fb-btn inv-fb-btn-coral inv-fb-btn-sm" data-inv-quick-restock="${escapeHtml(it.id)}">
              <i class="fa-solid fa-cart-plus"></i> Quick Restock
            </button>
          </div>
        </div>
      `;
    };

    const sections = [];
    if (oosItems.length > 0) {
      sections.push(`
        <section class="inv-alert-group inv-cat-group-card is-danger">
          <div class="inv-cat-group-head">
            <h3 class="inv-alert-group-title is-danger">🚨 Kitchen Out-of-Stock <span class="inv-cat-alert-chip is-out">${oosItems.length}</span></h3>
          </div>
          <div class="inv-alert-stack">${oosItems.map(renderAlertCard).join('')}</div>
        </section>
      `);
    }
    if (lowItems.length > 0) {
      sections.push(`
        <section class="inv-alert-group inv-cat-group-card is-warn">
          <div class="inv-cat-group-head">
            <h3 class="inv-alert-group-title is-warn">⚠️ Low Stock <span class="inv-cat-alert-chip is-low">${lowItems.length}</span></h3>
          </div>
          <div class="inv-alert-stack">${lowItems.map(renderAlertCard).join('')}</div>
        </section>
      `);
    }
    alertsListEl.innerHTML = sections.join('');
  }

  // =========================================================================
  // MODAL 1: ADD / EDIT INVENTORY ITEM
  // =========================================================================
  function getAvailableMenuDishNames() {
    const set = new Set();
    try {
      const fromCaller = typeof getMenuDishNames === 'function' ? getMenuDishNames() : [];
      for (const n of Array.isArray(fromCaller) ? fromCaller : []) {
        const clean = String(n || '').trim();
        if (clean) set.add(clean);
      }
    } catch {}
    for (const d of dataService?.getDishes?.() || []) {
      const clean = String(d?.name || '').trim();
      if (clean) set.add(clean);
    }
    for (const n of state.itemFormLinkedDishes || []) {
      const clean = String(n || '').trim();
      if (clean) set.add(clean);
    }
    return Array.from(set).sort((a, b) => a.localeCompare(b));
  }

  function renderLinkedDishesPicker() {
    if (!linkedDishesGrid) return;
    const allNames = getAvailableMenuDishNames();
    const selectedSet = new Set((state.itemFormLinkedDishes || []).map(s => s.toLowerCase()));
    const q = String(linkedDishSearch?.value || '').trim().toLowerCase();
    const filtered = q ? allNames.filter(n => n.toLowerCase().includes(q)) : allNames;

    if (linkedDishesSelectedCount) {
      linkedDishesSelectedCount.textContent = `${state.itemFormLinkedDishes.length} linked`;
    }

    if (filtered.length === 0) {
      linkedDishesGrid.innerHTML = `<div class="inv-linked-empty">No matching menu dishes. Use "+ Link" above to add any dish name.</div>`;
      return;
    }

    linkedDishesGrid.innerHTML = filtered.map(name => {
      const checked = selectedSet.has(name.toLowerCase());
      return `
        <label class="inv-linked-option ${checked ? 'is-checked' : ''}">
          <input type="checkbox" class="inv-linked-dish-cb" value="${escapeHtml(name)}" ${checked ? 'checked' : ''}>
          <span>${escapeHtml(name)}</span>
        </label>
      `;
    }).join('');
  }

  function syncItemFormModeUi() {
    const mode = normalizeTrackingMode(state.itemFormTrackingMode);
    trackingModeSeg?.querySelectorAll('.di-seg-btn[data-inv-track-mode]').forEach(btn => {
      btn.classList.toggle('active', btn.getAttribute('data-inv-track-mode') === mode);
    });
    if (weightFieldsWrap) weightFieldsWrap.style.display = (mode === 'weight' || mode === 'both') ? 'block' : 'none';
    if (qtyFieldsWrap) qtyFieldsWrap.style.display = (mode === 'quantity' || mode === 'both') ? 'block' : 'none';
    if (ratioFieldsWrap) ratioFieldsWrap.style.display = mode === 'both' ? 'block' : 'none';

    if (itemAvgCostUnitHint) {
      const u = mode === 'quantity'
        ? (itemQtyUnit?.value || 'pcs')
        : (itemWeightUnit?.value || 'kg');
      itemAvgCostUnitHint.textContent = `per ${u}`;
    }
    if (itemRatioPreview) {
      const r = Number(itemRatioInput?.value || 0);
      const qU = itemQtyUnit?.value || 'pack';
      const wU = itemWeightUnit?.value || 'kg';
      itemRatioPreview.textContent = r > 0
        ? `Auto-calc active: 1 ${qU} = ${formatInventoryMetricValue(r)} ${wU}`
        : `Optional: e.g. 1 ${qU} = 0.5 ${wU} to auto-fill weight from qty`;
    }
  }

  function populateCategorySelectOptions(selectedCategory = 'Vegs') {
    if (!itemCategorySelect) return;
    const cats = getAllCategories();
    const target = normalizeInventoryCategory(selectedCategory, cats);
    itemCategorySelect.innerHTML = cats.map(c => (
      `<option value="${escapeHtml(c.name)}">${escapeHtml(c.name)}</option>`
    )).join('');
    const matched = cats.find(c => c.name.toLowerCase() === target.toLowerCase());
    itemCategorySelect.value = matched ? matched.name : (cats[0]?.name || 'Other');
  }

  function setItemUploadStatus(message = '', tone = '') {
    if (!itemUploadStatus) return;
    if (!message) {
      itemUploadStatus.style.display = 'none';
      itemUploadStatus.textContent = '';
      itemUploadStatus.className = 'inv-upload-status';
      return;
    }
    itemUploadStatus.textContent = message;
    itemUploadStatus.className = `inv-upload-status ${tone ? `is-${tone}` : ''}`.trim();
    itemUploadStatus.style.display = 'block';
  }

  function syncItemImagePreview(previewSrc = '', categoryName = 'Other') {
    const cleanInput = String(previewSrc || '').trim();
    const isTempDataUrl = /^data:image\/(png|jpe?g|webp|gif);base64,/i.test(cleanInput);
    const displayUrl = isTempDataUrl ? cleanInput : safeSanitizeUrl(cleanInput, '');
    if (itemImagePreview) {
      if (displayUrl) {
        itemImagePreview.src = displayUrl;
        itemImagePreview.style.display = 'block';
      } else {
        itemImagePreview.removeAttribute('src');
        itemImagePreview.style.display = 'none';
      }
    }
    if (itemImageFallback) {
      const meta = getCategoryVisualMeta(categoryName || itemCategorySelect?.value || 'Other');
      itemImageFallback.innerHTML = `<i class="fa-solid ${meta.icon}"></i>`;
      itemImageFallback.style.display = displayUrl ? 'none' : 'inline-flex';
    }
    if (btnClearItemImage) {
      btnClearItemImage.style.display = (displayUrl || String(itemImageInput?.value || '').trim()) ? 'inline-flex' : 'none';
    }
  }

  function cleanupPendingR2Upload() {
    const key = state.pendingUploadedR2Key;
    state.pendingUploadedR2Key = '';
    if (key && typeof cloudflareR2Service?.deleteImage === 'function') {
      cloudflareR2Service.deleteImage(key).catch(() => {});
    }
  }

  async function handleItemImageFiles(fileList) {
    const files = Array.from(fileList || []).filter(f => f && String(f.type || '').startsWith('image/'));
    if (files.length === 0) {
      showToast('Please select a JPG, PNG, WebP, or GIF image.', 'warning');
      return;
    }
    if (typeof cloudflareR2Service?.uploadImage !== 'function' || typeof compressImageFile !== 'function') {
      showToast('⚠️ R2 image upload is not initialized in this browser.', 'error');
      return;
    }

    const file = files[0];
    if (file.size > 12 * 1024 * 1024) {
      showToast('⚠️ Image is too large (max 12 MB).', 'warning');
      return;
    }

    state.isUploadingItemImage = true;
    setItemUploadStatus('Compressing & uploading to Cloudflare R2...', 'busy');
    if (btnSaveItem) btnSaveItem.disabled = true;

    const r2FileName = buildInvR2FileName(itemNameInput?.value, file.name || 'item.jpg');
    const uploadController = typeof AbortController === 'function' ? new AbortController() : null;
    let timeoutId = null;

    try {
      const compressedDataUrl = await compressImageFile(file, 640, 0.72);
      if (!compressedDataUrl) {
        throw new Error('Could not read that image file.');
      }
      syncItemImagePreview(compressedDataUrl, itemCategorySelect?.value);

      const timeoutPromise = new Promise((_, reject) => {
        timeoutId = setTimeout(() => {
          try { uploadController?.abort(); } catch {}
          reject(new Error('Upload timed out. Check your internet and retry.'));
        }, 25000);
      });

      const r2Res = await Promise.race([
        cloudflareR2Service.uploadImage(
          compressedDataUrl || file,
          r2FileName,
          'dishes',
          uploadController ? { signal: uploadController.signal } : {}
        ),
        timeoutPromise
      ]);

      if (!modalItemBackdrop?.classList.contains('open')) {
        if (r2Res?.key && typeof cloudflareR2Service.deleteImage === 'function') {
          cloudflareR2Service.deleteImage(r2Res.key).catch(() => {});
        }
        return;
      }

      if (!r2Res?.url) {
        if (r2Res?.networkError || /failed to fetch|networkerror/i.test(String(r2Res?.error || ''))) {
          throw new Error('Upload server unreachable — make sure localhost:5173 / internet is running, refresh the page, and retry.');
        }
        throw new Error(r2Res?.error || 'R2 upload did not return an image URL.');
      }

      cleanupPendingR2Upload();
      state.pendingUploadedR2Key = r2Res.key || '';
      if (itemImageInput) itemImageInput.value = r2Res.url;
      syncItemImagePreview(r2Res.url, itemCategorySelect?.value);
      setItemUploadStatus('✓ Photo stored in Cloudflare R2 (dishes/)', 'ok');
    } catch (err) {
      const rawMsg = String(err?.message || 'Image upload failed');
      const friendlyMsg = /failed to fetch|networkerror/i.test(rawMsg)
        ? 'Upload server unreachable — ensure localhost:5173 / internet is running, refresh the page, and retry.'
        : rawMsg;
      setItemUploadStatus(`⚠️ ${friendlyMsg}`, 'err');
      syncItemImagePreview(itemImageInput?.value || '', itemCategorySelect?.value);
      showToast(`⚠️ ${friendlyMsg}`, 'error');
    } finally {
      if (timeoutId) clearTimeout(timeoutId);
      state.isUploadingItemImage = false;
      if (btnSaveItem) btnSaveItem.disabled = false;
      if (itemFileUpload) itemFileUpload.value = '';
    }
  }

  function openItemModal(item = null, { presetCategory = '' } = {}) {
    if (!modalItemBackdrop) return;
    cleanupPendingR2Upload();
    setItemUploadStatus('');
    const isEdit = Boolean(item && item.id);
    if (itemModalTitle) itemModalTitle.textContent = isEdit ? `Edit ${item.name}` : 'Add Inventory Item';
    if (itemModalSub) {
      itemModalSub.textContent = isEdit
        ? 'Update photo, category, tracking mode, par levels, or linked dishes.'
        : 'Track raw stock by Weight/Volume, Quantity, or Both.';
    }
    if (itemEditId) itemEditId.value = isEdit ? String(item.id) : '';
    if (itemNameInput) itemNameInput.value = isEdit ? String(item.name || '') : '';
    populateCategorySelectOptions(
      isEdit ? item.category : (presetCategory || (state.stockCategoryFilter !== 'all' ? state.stockCategoryFilter : 'Vegs'))
    );

    const existingImgUrl = isEdit ? (safeSanitizeUrl(item.image_url, '') || '') : '';
    if (itemImageInput) itemImageInput.value = existingImgUrl;
    if (itemFileUpload) itemFileUpload.value = '';
    syncItemImagePreview(existingImgUrl, itemCategorySelect?.value);

    state.itemFormTrackingMode = isEdit ? normalizeTrackingMode(item.tracking_mode) : 'weight';
    if (itemWeightVal) itemWeightVal.value = isEdit ? String(item.weight_value ?? 0) : '';
    if (itemWeightUnit) itemWeightUnit.value = isEdit && INVENTORY_WEIGHT_UNITS.includes(item.weight_unit) ? item.weight_unit : 'kg';
    if (itemMinParWeight) itemMinParWeight.value = isEdit ? String(item.min_par_weight ?? 0) : '0';
    if (itemFullWeightCapacity) itemFullWeightCapacity.value = isEdit && Number(item.full_weight_capacity) > 0 ? String(item.full_weight_capacity) : '';

    if (itemQtyVal) itemQtyVal.value = isEdit ? String(item.qty_value ?? 0) : '';
    if (itemQtyUnit) itemQtyUnit.value = isEdit && INVENTORY_QTY_UNITS.includes(item.qty_unit) ? item.qty_unit : 'pcs';
    if (itemMinParQty) itemMinParQty.value = isEdit ? String(item.min_par_qty ?? 0) : '0';
    if (itemFullQtyCapacity) itemFullQtyCapacity.value = isEdit && Number(item.full_qty_capacity) > 0 ? String(item.full_qty_capacity) : '';

    if (itemRatioInput) itemRatioInput.value = isEdit && item.unit_weight_ratio ? String(item.unit_weight_ratio) : '';
    if (itemSupplierNameInput) itemSupplierNameInput.value = isEdit && item.supplier_name ? String(item.supplier_name) : '';
    if (itemSupplierPhoneInput) itemSupplierPhoneInput.value = isEdit && item.supplier_phone ? String(item.supplier_phone) : '';
    if (itemAvgCostInput) itemAvgCostInput.value = isEdit ? String(item.avg_unit_cost ?? 0) : '0';

    state.itemFormLinkedDishes = isEdit && Array.isArray(item.linked_dish_names)
      ? [...item.linked_dish_names]
      : [];
    if (linkedDishSearch) linkedDishSearch.value = '';
    if (linkedDishCustom) linkedDishCustom.value = '';
    if (btnDeleteItem) btnDeleteItem.style.display = isEdit ? 'inline-flex' : 'none';

    syncItemFormModeUi();
    renderLinkedDishesPicker();
    modalItemBackdrop.classList.add('open');
    backNav?.pushStep?.('modal-inv-item', () => closeItemModal());
    setTimeout(() => itemNameInput?.focus(), 60);
  }

  function closeItemModal({ preservePendingR2 = false } = {}) {
    if (!preservePendingR2) cleanupPendingR2Upload();
    state.pendingUploadedR2Key = '';
    setItemUploadStatus('');
    modalItemBackdrop?.classList.remove('open');
    backNav?.removeStep?.('modal-inv-item');
  }

  // =========================================================================
  // CATEGORY MANAGEMENT MODALS
  // =========================================================================
  function renderCategoriesManagerList() {
    if (!catsManagerList) return;
    const cats = getAllCategories();
    const activeItems = getActiveItems();
    const counts = new Map();
    for (const it of activeItems) {
      const clean = normalizeInventoryCategory(it.category, cats).toLowerCase();
      counts.set(clean, (counts.get(clean) || 0) + 1);
    }

    catsManagerList.innerHTML = cats.map(c => {
      const cnt = counts.get(c.name.toLowerCase()) || 0;
      const isOther = c.name.toLowerCase() === 'other';
      const meta = getCategoryVisualMeta(c.name);
      return `
        <div class="di-cat-mgr-row">
          <div class="inv-cat-mgr-info">
            <span class="inv-item-thumb-wrap is-xs is-fallback ${meta.tone}"><i class="fa-solid ${meta.icon}"></i></span>
            <div>
              <strong>${escapeHtml(c.name)}</strong>
              <span>${cnt} item${cnt === 1 ? '' : 's'} • ${c.is_default ? 'Standard' : 'Custom'}</span>
            </div>
          </div>
          <div class="di-cat-mgr-actions">
            ${!isOther ? `
              <button type="button" class="btn btn-secondary-admin btn-di-sm" data-inv-edit-cat="${escapeHtml(c.name)}">
                <i class="fa-solid fa-pen"></i> Rename
              </button>
            ` : `<span class="inv-cat-locked-hint">Fallback</span>`}
          </div>
        </div>
      `;
    }).join('');
  }

  function openCategoriesManagerModal() {
    if (!modalCatsBackdrop) return;
    renderCategoriesManagerList();
    modalCatsBackdrop.classList.add('open');
    backNav?.pushStep?.('modal-inv-categories', () => closeCategoriesManagerModal());
  }

  function closeCategoriesManagerModal() {
    modalCatsBackdrop?.classList.remove('open');
    backNav?.removeStep?.('modal-inv-categories');
  }

  function openCategoryModal(categoryObj = null, { onSaved = null } = {}) {
    if (!modalCatBackdrop) return;
    const isEdit = Boolean(categoryObj && categoryObj.name);
    state.pendingCategoryCallback = typeof onSaved === 'function' ? onSaved : null;
    if (catModalTitle) catModalTitle.textContent = isEdit ? `Rename "${categoryObj.name}"` : 'Create Inventory Category';
    if (catModalSub) {
      catModalSub.textContent = isEdit
        ? 'Rename this category or remove a custom category (items move cleanly to Other).'
        : 'Add a clean category pill right next to Other for organizing stock.';
    }
    if (catEditId) catEditId.value = isEdit ? String(categoryObj.id || categoryObj.name) : '';
    if (catNameInput) catNameInput.value = isEdit ? String(categoryObj.name || '') : '';
    if (catRenameHint) catRenameHint.style.display = isEdit ? 'block' : 'none';
    const canDelete = isEdit && !categoryObj.is_default && String(categoryObj.name).toLowerCase() !== 'other';
    if (btnDeleteCategory) {
      btnDeleteCategory.style.display = canDelete ? 'inline-flex' : 'none';
      btnDeleteCategory.dataset.catId = String(categoryObj?.id || '');
      btnDeleteCategory.dataset.catName = String(categoryObj?.name || '');
    }
    modalCatBackdrop.classList.add('open');
    backNav?.pushStep?.('modal-inv-category', () => closeCategoryModal());
    setTimeout(() => catNameInput?.focus(), 60);
  }

  function closeCategoryModal() {
    state.pendingCategoryCallback = null;
    modalCatBackdrop?.classList.remove('open');
    backNav?.removeStep?.('modal-inv-category');
  }

  // =========================================================================
  // MODAL 2: LOG PURCHASE / QUICK RESTOCK
  // =========================================================================
  function syncPurchaseModalFields() {
    const itemId = String(purItemSelect?.value || '');
    const item = state.items.find(it => String(it.id) === itemId) || null;
    if (!item) {
      if (purStockPreview) purStockPreview.textContent = 'Select an item to view current stock';
      if (purWeightWrap) purWeightWrap.style.display = 'block';
      if (purQtyWrap) purQtyWrap.style.display = 'none';
      if (purRatioHint) purRatioHint.style.display = 'none';
      return;
    }

    const mode = normalizeTrackingMode(item.tracking_mode);
    if (purStockPreview) {
      purStockPreview.textContent = `Current: ${formatInventoryStock(item)} • Min Alert: ${formatInventoryMinPar(item)}`;
    }
    if (purWeightWrap) purWeightWrap.style.display = (mode === 'weight' || mode === 'both') ? 'block' : 'none';
    if (purQtyWrap) purQtyWrap.style.display = (mode === 'quantity' || mode === 'both') ? 'block' : 'none';
    if (purWeightUnitLbl) purWeightUnitLbl.textContent = item.weight_unit || 'kg';
    if (purQtyUnitLbl) purQtyUnitLbl.textContent = item.qty_unit || 'pcs';

    if (purRatioHint) {
      const ratio = Number(item.unit_weight_ratio || 0);
      if (mode === 'both' && ratio > 0) {
        purRatioHint.style.display = 'block';
        purRatioHint.textContent = `Auto-calc: 1 ${item.qty_unit || 'unit'} = ${formatInventoryMetricValue(ratio)} ${item.weight_unit || 'kg'}`;
      } else {
        purRatioHint.style.display = 'none';
      }
    }
    if (purSupplier) purSupplier.value = item.supplier_name ? String(item.supplier_name) : '';
    if (purSupplierPhone) purSupplierPhone.value = item.supplier_phone ? String(item.supplier_phone) : '';
  }

  function populateItemSelectOptions(selectEl, preselectId = '') {
    if (!selectEl) return;
    const active = getActiveItems().sort((a, b) => String(a.name).localeCompare(String(b.name)));
    selectEl.innerHTML = active.map(it => `
      <option value="${escapeHtml(it.id)}">${escapeHtml(it.name)} (${escapeHtml(it.category)} • ${escapeHtml(formatInventoryStock(it))})</option>
    `).join('');
    if (preselectId && active.some(it => String(it.id) === String(preselectId))) {
      selectEl.value = String(preselectId);
    } else if (active[0]) {
      selectEl.value = String(active[0].id);
    }
  }

  function openPurchaseModal(preselectItemId = '', prefill = null) {
    if (!modalPurchaseBackdrop) return;
    if (getActiveItems().length === 0) {
      showToast('Add an inventory item first before logging a purchase.', 'warning');
      openItemModal();
      return;
    }
    populateItemSelectOptions(purItemSelect, preselectItemId);
    if (purQtyAdd) purQtyAdd.value = '';
    if (purWeightAdd) purWeightAdd.value = '';
    if (purTotalCost) purTotalCost.value = '';
    if (purSupplier) purSupplier.value = '';
    if (purSupplierPhone) purSupplierPhone.value = '';
    if (purNote) purNote.value = '';
    state.purchasePayMode = 'cash_drawer';
    purPayModeGroup?.querySelectorAll('.di-pay-mode-btn[data-inv-pay]').forEach(btn => {
      btn.classList.toggle('active', btn.getAttribute('data-inv-pay') === 'cash_drawer');
    });
    syncPurchaseModalFields();
    if (prefill && typeof prefill === 'object') {
      if (Number(prefill.weightAdd) > 0 && purWeightAdd) purWeightAdd.value = String(prefill.weightAdd);
      if (Number(prefill.qtyAdd) > 0 && purQtyAdd) purQtyAdd.value = String(prefill.qtyAdd);
      if (Number(prefill.estimatedCost) > 0 && purTotalCost) purTotalCost.value = String(prefill.estimatedCost);
      if (prefill.note && purNote) purNote.value = String(prefill.note);
    }
    modalPurchaseBackdrop.classList.add('open');
    backNav?.pushStep?.('modal-inv-purchase', () => closePurchaseModal());
    if (prefill && purTotalCost) {
      setTimeout(() => {
        try { purTotalCost.focus(); purTotalCost.select?.(); } catch {}
      }, 60);
    }
  }

  function closePurchaseModal() {
    modalPurchaseBackdrop?.classList.remove('open');
    backNav?.removeStep?.('modal-inv-purchase');
  }

  // =========================================================================
  // MODAL 3: LOG WASTAGE / KITCHEN USAGE
  // =========================================================================
  function syncWasteModalFields() {
    const itemId = String(wasteItemSelect?.value || '');
    const item = state.items.find(it => String(it.id) === itemId) || null;
    if (!item) return;

    const mode = normalizeTrackingMode(item.tracking_mode);
    if (wasteStockPreview) {
      wasteStockPreview.textContent = `Available: ${formatInventoryStock(item)}`;
    }
    if (wasteWeightWrap) wasteWeightWrap.style.display = (mode === 'weight' || mode === 'both') ? 'block' : 'none';
    if (wasteQtyWrap) wasteQtyWrap.style.display = (mode === 'quantity' || mode === 'both') ? 'block' : 'none';
    if (wasteWeightUnitLbl) wasteWeightUnitLbl.textContent = item.weight_unit || 'kg';
    if (wasteQtyUnitLbl) wasteQtyUnitLbl.textContent = item.qty_unit || 'pcs';

    if (wasteRatioHint) {
      const ratio = Number(item.unit_weight_ratio || 0);
      if (mode === 'both' && ratio > 0) {
        wasteRatioHint.style.display = 'block';
        wasteRatioHint.textContent = `Auto-calc: 1 ${item.qty_unit || 'unit'} = ${formatInventoryMetricValue(ratio)} ${item.weight_unit || 'kg'}`;
      } else {
        wasteRatioHint.style.display = 'none';
      }
    }
  }

  function openWasteModal(preselectItemId = '', defaultType = 'wastage') {
    if (!modalWasteBackdrop) return;
    if (getActiveItems().length === 0) {
      showToast('Add an inventory item first.', 'warning');
      openItemModal();
      return;
    }
    populateItemSelectOptions(wasteItemSelect, preselectItemId);
    state.wasteTxType = defaultType === 'usage' ? 'usage' : 'wastage';
    wasteTypeGroup?.querySelectorAll('.di-seg-btn[data-inv-waste-type]').forEach(btn => {
      btn.classList.toggle('active', btn.getAttribute('data-inv-waste-type') === state.wasteTxType);
    });
    if (wasteQtySub) wasteQtySub.value = '';
    if (wasteWeightSub) wasteWeightSub.value = '';
    if (wasteReasonInput) {
      wasteReasonInput.value = state.wasteTxType === 'usage' ? 'Daily Kitchen Prep' : 'Spoiled / Expired';
    }
    wasteReasonChips?.querySelectorAll('.di-pill[data-inv-reason]').forEach(btn => {
      btn.classList.toggle('active', btn.getAttribute('data-inv-reason') === (wasteReasonInput?.value || ''));
    });
    syncWasteModalFields();
    modalWasteBackdrop.classList.add('open');
    backNav?.pushStep?.('modal-inv-waste', () => closeWasteModal());
  }

  function closeWasteModal() {
    modalWasteBackdrop?.classList.remove('open');
    backNav?.removeStep?.('modal-inv-waste');
  }

  // =========================================================================
  // EVENT BINDINGS
  // =========================================================================
  function canRenderWorkspaceDom() {
    return typeof isActiveWorkspace === 'function' ? Boolean(isActiveWorkspace()) : true;
  }

  function switchInventoryView(targetView) {
    const normalized = normalizeInventoryTargetView(targetView);
    const clean = allViews.some(v => v && v.id === normalized) ? normalized : 'view-inventory-stock';
    if (state.activeView === 'view-inventory-stock' && clean !== 'view-inventory-stock') {
      flushPendingAdminSteps({ useKeepalive: false });
    }
    state.activeView = clean;
    navBtns.forEach(btn => {
      btn.classList.toggle('active', btn.getAttribute('data-inventory-target') === clean);
    });
    if (!canRenderWorkspaceDom()) {
      allViews.forEach(v => {
        if (v) v.classList.remove('active');
      });
      return;
    }
    allViews.forEach(v => {
      if (v) v.classList.toggle('active', v.id === clean);
    });
    renderActiveView();
    if (typeof window !== 'undefined' && typeof window.scrollTo === 'function') {
      window.scrollTo({ top: 0, behavior: 'smooth' });
    }
  }

  navBtns.forEach(btn => {
    btn.addEventListener('click', () => switchInventoryView(btn.getAttribute('data-inventory-target')));
  });

  btnRetryBootstrap?.addEventListener('click', () => bootstrap(false));
  btnRetryM44?.addEventListener('click', () => bootstrap(false));
  btnDismissM44?.addEventListener('click', () => {
    state.m44BannerDismissed = true;
    renderStockView();
  });
  btnHeroAddItem?.addEventListener('click', () => openItemModal());
  btnHeroAddCategory?.addEventListener('click', () => openCategoryModal());
  stockHeroStrip?.addEventListener('click', (e) => {
    const kpiCard = e.target.closest('.di-hero-stat[data-inv-status-kpi]');
    if (!kpiCard) return;
    const target = kpiCard.getAttribute('data-inv-status-kpi') || 'all';
    state.stockStatusFilter = (target !== 'all' && state.stockStatusFilter === target) ? 'all' : target;
    renderStockView();
  });
  stockHeroStrip?.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter' && e.key !== ' ') return;
    const kpiCard = e.target.closest('.di-hero-stat[data-inv-status-kpi]');
    if (!kpiCard) return;
    e.preventDefault();
    const target = kpiCard.getAttribute('data-inv-status-kpi') || 'all';
    state.stockStatusFilter = (target !== 'all' && state.stockStatusFilter === target) ? 'all' : target;
    renderStockView();
  });

  async function handleSeedStaples() {
    if (state.isSeeding) return;
    state.isSeeding = true;
    try {
      const res = await callApi('seed_starter_staples', {});
      if (Array.isArray(res?.items)) {
        state.items = res.items;
      }
      dataService?.broadcastInventorySync?.({ table: 'inventory_items', type: 'refresh' });
      syncBadges();
      renderActiveView();
      showToast(`✓ Added ${res?.addedCount ?? 0} starter inventory items!`, 'success');
    } catch (err) {
      showToast(`⚠️ ${err.message}`, 'error');
    } finally {
      state.isSeeding = false;
    }
  }

  btnHeroSeedStaples?.addEventListener('click', handleSeedStaples);

  stockSearchInput?.addEventListener('input', () => {
    state.stockSearch = stockSearchInput.value || '';
    if (btnClearStockSearch) btnClearStockSearch.style.display = state.stockSearch ? 'inline-flex' : 'none';
    renderStockView();
  });
  btnClearStockSearch?.addEventListener('click', () => {
    state.stockSearch = '';
    if (stockSearchInput) stockSearchInput.value = '';
    btnClearStockSearch.style.display = 'none';
    renderStockView();
  });
  stockStatusPills?.addEventListener('click', (e) => {
    const btn = e.target.closest('.di-pill[data-inv-status]');
    if (!btn) return;
    state.stockStatusFilter = btn.getAttribute('data-inv-status') || 'all';
    renderStockView();
  });
  stockSortPills?.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-inv-sort]');
    if (!btn) return;
    state.stockSort = btn.getAttribute('data-inv-sort') || 'alerts_first';
    renderStockView();
  });
  viewModeToggle?.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-inv-view]');
    if (!btn) return;
    const mode = btn.getAttribute('data-inv-view') === 'compact' ? 'compact' : 'cards';
    state.stockViewMode = mode;
    saveInventoryViewMode(mode);
    renderStockView();
  });
  stockCategoryPills?.addEventListener('click', (e) => {
    if (e.target.closest('#btn-inv-add-category')) {
      openCategoryModal();
      return;
    }
    if (e.target.closest('#btn-inv-manage-categories')) {
      openCategoriesManagerModal();
      return;
    }
    const btn = e.target.closest('.di-cat-pill[data-inv-cat]');
    if (!btn) return;
    state.stockCategoryFilter = btn.getAttribute('data-inv-cat') || 'all';
    renderStockView();
  });
  stockEmptyEl?.addEventListener('click', (e) => {
    if (e.target.closest('#btn-inv-empty-seed')) handleSeedStaples();
    else if (e.target.closest('#btn-inv-empty-add')) openItemModal();
    else if (e.target.closest('#btn-inv-reset-filters')) {
      state.stockSearch = '';
      state.stockCategoryFilter = 'all';
      state.stockStatusFilter = 'all';
      if (stockSearchInput) stockSearchInput.value = '';
      if (btnClearStockSearch) btnClearStockSearch.style.display = 'none';
      renderStockView();
    }
  });

  itemsGridEl?.addEventListener('mousedown', (e) => {
    if (e.target.closest('[data-inv-inline-save]') || e.target.closest('[data-inv-inline-cancel]')) {
      e.preventDefault();
    }
  });
  itemsGridEl?.addEventListener('keydown', (e) => {
    const inlineInp = e.target.closest('[data-inv-inline-input]');
    if (!inlineInp) return;
    const id = inlineInp.getAttribute('data-inv-inline-input');
    if (e.key === 'Enter') {
      e.preventDefault();
      commitInlineStockCount(id, inlineInp.value, { moveNext: false });
    } else if (e.key === 'Tab') {
      e.preventDefault();
      commitInlineStockCount(id, inlineInp.value, { moveNext: true });
    } else if (e.key === 'Escape') {
      e.preventDefault();
      state.inlineEditItemId = '';
      renderStockView();
    }
  });
  itemsGridEl?.addEventListener('focusout', (e) => {
    const inlineInp = e.target.closest?.('[data-inv-inline-input]');
    if (!inlineInp) return;
    const id = inlineInp.getAttribute('data-inv-inline-input');
    const related = e.relatedTarget;
    if (related?.closest?.(`[data-inv-inline-wrap="${id}"]`)) return;
    setTimeout(() => {
      if (state.inlineEditItemId === String(id) && !state.inlineEditCommitting) {
        state.inlineEditItemId = '';
        renderStockView();
      }
    }, 80);
  });
  itemsGridEl?.addEventListener('click', (e) => {
    const inlineSaveBtn = e.target.closest('[data-inv-inline-save]');
    if (inlineSaveBtn) {
      const id = inlineSaveBtn.getAttribute('data-inv-inline-save');
      const inp = itemsGridEl?.querySelector?.(`[data-inv-inline-input="${id}"]`);
      if (inp) commitInlineStockCount(id, inp.value, { moveNext: false });
      return;
    }
    const inlineCancelBtn = e.target.closest('[data-inv-inline-cancel]');
    if (inlineCancelBtn) {
      state.inlineEditItemId = '';
      renderStockView();
      return;
    }
    const inlineEditBtn = e.target.closest('[data-inv-inline-edit]');
    if (inlineEditBtn) {
      const id = inlineEditBtn.getAttribute('data-inv-inline-edit') || '';
      if (id) {
        state.inlineEditItemId = id;
        renderStockView();
      }
      return;
    }
    const restockBtn = e.target.closest('[data-inv-restock-id]');
    if (restockBtn) {
      const id = restockBtn.getAttribute('data-inv-restock-id');
      const item = state.items.find(it => String(it.id) === String(id));
      if (item) {
        const deficit = computeRestockDeficit(item);
        openPurchaseModal(item.id, {
          weightAdd: deficit.missingWeight,
          qtyAdd: deficit.missingQty,
          estimatedCost: deficit.estimatedCost,
          note: 'Restock to full par'
        });
      }
      return;
    }
    const addInCatBtn = e.target.closest('[data-inv-add-in-cat]');
    if (addInCatBtn) {
      openItemModal(null, { presetCategory: addInCatBtn.getAttribute('data-inv-add-in-cat') || '' });
      return;
    }
    const renameCatBtn = e.target.closest('[data-inv-rename-cat]');
    if (renameCatBtn) {
      const catName = String(renameCatBtn.getAttribute('data-inv-rename-cat') || '').trim();
      const cat = getAllCategories().find(c => c.name.toLowerCase() === catName.toLowerCase());
      if (cat) openCategoryModal(cat);
      return;
    }
    const statusBtn = e.target.closest('[data-inv-set-status][data-inv-id]');
    if (statusBtn) {
      const id = statusBtn.getAttribute('data-inv-id');
      const nextStatus = statusBtn.getAttribute('data-inv-set-status');
      const item = state.items.find(it => String(it.id) === String(id));
      if (item && nextStatus) handleAdminSetStatus(item, nextStatus);
      return;
    }
    const stepBtn = e.target.closest('[data-inv-step][data-inv-id]');
    if (stepBtn) {
      const dir = Number(stepBtn.getAttribute('data-inv-step')) >= 0 ? 1 : -1;
      const id = stepBtn.getAttribute('data-inv-id');
      queueAdminStepAdjustment(id, dir);
      return;
    }
    const btn = e.target.closest('[data-inv-act][data-inv-id]');
    if (!btn) return;
    const act = btn.getAttribute('data-inv-act');
    const id = btn.getAttribute('data-inv-id');
    const item = state.items.find(it => String(it.id) === String(id));
    if (!item) return;
    if (act === 'purchase') openPurchaseModal(item.id);
    else if (act === 'waste') openWasteModal(item.id, 'wastage');
    else if (act === 'edit') openItemModal(item);
  });

  // Purchases view listeners
  btnOpenPurchaseModal?.addEventListener('click', () => openPurchaseModal());
  purDatePills?.addEventListener('click', (e) => {
    const btn = e.target.closest('.di-pill[data-inv-pur-date]');
    if (!btn) return;
    state.purchaseDateFilter = btn.getAttribute('data-inv-pur-date') || 'today';
    renderPurchasesView();
  });
  purDateInput?.addEventListener('change', () => {
    if (!purDateInput.value) return;
    state.purchaseDateFilter = 'custom';
    state.purchaseCustomDate = purDateInput.value;
    renderPurchasesView();
  });
  purPayFilterPills?.addEventListener('click', (e) => {
    const btn = e.target.closest('.di-pill[data-inv-pur-pay]');
    if (!btn) return;
    state.purchasePaymentFilter = btn.getAttribute('data-inv-pur-pay') || 'all';
    renderPurchasesView();
  });

  // Wastage view listeners
  btnOpenWasteModal?.addEventListener('click', () => openWasteModal('', 'wastage'));
  wasteDatePills?.addEventListener('click', (e) => {
    const btn = e.target.closest('.di-pill[data-inv-waste-date]');
    if (!btn) return;
    state.wastageDateFilter = btn.getAttribute('data-inv-waste-date') || 'today';
    renderWastageView();
  });
  wasteDateInput?.addEventListener('change', () => {
    if (!wasteDateInput.value) return;
    state.wastageDateFilter = 'custom';
    state.wastageCustomDate = wasteDateInput.value;
    renderWastageView();
  });
  wasteTypePills?.addEventListener('click', (e) => {
    const btn = e.target.closest('.di-pill[data-inv-waste-filter]');
    if (!btn) return;
    state.wastageTypeFilter = btn.getAttribute('data-inv-waste-filter') || 'wastage';
    renderWastageView();
  });

  // Alerts view listeners
  alertsListEl?.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-inv-quick-restock]');
    if (!btn) return;
    openPurchaseModal(btn.getAttribute('data-inv-quick-restock'));
  });

  async function handleCopyWhatsappBazaarList() {
    const text = buildWhatsAppBazaarList(getActiveItems(), {
      dateLabel: getIstDateKey(),
      categories: getAllCategories().map(c => c.name)
    });
    try {
      await navigator.clipboard.writeText(text);
      showToast('✓ Categorized Bazaar List copied for WhatsApp!', 'success');
    } catch {
      showToast('Clipboard blocked in browser — check console/permissions.', 'warning');
    }
  }

  btnCopyWhatsapp?.addEventListener('click', handleCopyWhatsappBazaarList);
  btnHeroOrderList?.addEventListener('click', handleCopyWhatsappBazaarList);

  // Item Modal listeners
  btnItemModalClose?.addEventListener('click', () => closeItemModal());
  btnItemCancel?.addEventListener('click', () => closeItemModal());
  btnItemNewCat?.addEventListener('click', () => {
    openCategoryModal(null, {
      onSaved: (savedCat) => {
        populateCategorySelectOptions(savedCat?.name || itemCategorySelect?.value);
      }
    });
  });
  itemCategorySelect?.addEventListener('change', () => {
    if (!itemImageInput?.value) {
      syncItemImagePreview('', itemCategorySelect.value);
    }
  });
  itemImageInput?.addEventListener('input', () => {
    syncItemImagePreview(itemImageInput.value, itemCategorySelect?.value);
  });
  itemFileUpload?.addEventListener('change', (e) => {
    if (e.target?.files?.length) handleItemImageFiles(e.target.files);
  });
  btnClearItemImage?.addEventListener('click', () => {
    cleanupPendingR2Upload();
    if (itemImageInput) itemImageInput.value = '';
    if (itemFileUpload) itemFileUpload.value = '';
    setItemUploadStatus('');
    syncItemImagePreview('', itemCategorySelect?.value);
  });
  btnPasteItemImage?.addEventListener('click', async () => {
    try {
      if (!navigator.clipboard?.read) {
        showToast('Press Ctrl+V inside this dialog or click Upload to select a photo.', 'info');
        return;
      }
      const clipItems = await navigator.clipboard.read();
      for (const ci of clipItems) {
        const imgType = ci.types.find(t => t.startsWith('image/'));
        if (imgType) {
          const blob = await ci.getType(imgType);
          const file = new File([blob], `pasted_inv.${imgType.split('/')[1] || 'png'}`, { type: imgType });
          await handleItemImageFiles([file]);
          return;
        }
      }
      showToast('No image found in clipboard. Copy an image first or use Upload.', 'warning');
    } catch {
      showToast('Tip: Press Ctrl+V inside this dialog to paste an image directly.', 'info');
    }
  });
  modalItemBackdrop?.addEventListener('paste', (e) => {
    const clipItems = Array.from(e.clipboardData?.items || []);
    const imgItem = clipItems.find(it => String(it.type || '').startsWith('image/'));
    if (!imgItem) return;
    const file = imgItem.getAsFile();
    if (file) {
      e.preventDefault();
      handleItemImageFiles([file]);
    }
  });

  // Category Manager & Create/Rename Modal listeners
  btnCatsModalClose?.addEventListener('click', closeCategoriesManagerModal);
  btnCatsDone?.addEventListener('click', closeCategoriesManagerModal);
  btnCatsModalAdd?.addEventListener('click', () => openCategoryModal());
  catsManagerList?.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-inv-edit-cat]');
    if (!btn) return;
    const targetName = String(btn.getAttribute('data-inv-edit-cat') || '').trim();
    const cat = getAllCategories().find(c => c.name.toLowerCase() === targetName.toLowerCase());
    if (cat) openCategoryModal(cat);
  });

  btnCatModalClose?.addEventListener('click', closeCategoryModal);
  btnCatCancel?.addEventListener('click', closeCategoryModal);
  formCategory?.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (state.isSubmittingCategory) return;
    const name = String(catNameInput?.value || '').replace(/\s+/g, ' ').trim().slice(0, 60);
    if (!name || name.toLowerCase() === 'all') {
      showToast('⚠️ Please enter a valid category name.', 'warning');
      return;
    }

    const editKey = String(catEditId?.value || '').trim();
    const existing = editKey
      ? getAllCategories().find(c => String(c.id || c.name).toLowerCase() === editKey.toLowerCase())
      : null;

    state.isSubmittingCategory = true;
    if (btnSaveCategory) btnSaveCategory.disabled = true;

    try {
      const res = await callApi('save_category', {
        id: existing?.id || null,
        oldName: existing?.name || '',
        name
      });
      if (Array.isArray(res?.categories)) {
        state.categories = res.categories;
      }
      if (Array.isArray(res?.items)) {
        state.items = res.items;
      } else if (Array.isArray(res?.updatedItems) && res.updatedItems.length > 0) {
        const byId = new Map(res.updatedItems.map(it => [String(it.id), it]));
        state.items = state.items.map(it => byId.get(String(it.id)) || it);
      } else if (existing?.name && existing.name.toLowerCase() !== (res?.category?.name || name).toLowerCase()) {
        const newCatName = res?.category?.name || name;
        state.items = state.items.map(it => (
          String(it.category || '').toLowerCase() === existing.name.toLowerCase()
            ? { ...it, category: newCatName }
            : it
        ));
      }
      if (existing && state.stockCategoryFilter.toLowerCase() === existing.name.toLowerCase()) {
        state.stockCategoryFilter = res?.category?.name || name;
      }
      const savedCb = state.pendingCategoryCallback;
      const savedCat = res?.category || { name };
      closeCategoryModal();
      if (modalCatsBackdrop?.classList.contains('open')) {
        renderCategoriesManagerList();
      }
      if (modalItemBackdrop?.classList.contains('open')) {
        populateCategorySelectOptions(savedCat.name);
      }
      renderActiveView();
      if (savedCb) savedCb(savedCat);
      showToast(`✓ Category "${savedCat.name}" saved!`, 'success');
    } catch (err) {
      showToast(`⚠️ ${err.message}`, 'error');
    } finally {
      state.isSubmittingCategory = false;
      if (btnSaveCategory) btnSaveCategory.disabled = false;
    }
  });

  btnDeleteCategory?.addEventListener('click', async () => {
    const id = String(btnDeleteCategory.dataset.catId || '').trim();
    const name = String(btnDeleteCategory.dataset.catName || '').trim();
    if (!name || !window.confirm(`Delete custom category "${name}"? Any items in it will be moved safely to "Other".`)) {
      return;
    }
    try {
      const res = await callApi('delete_category', { id: id || null, name });
      if (Array.isArray(res?.categories)) state.categories = res.categories;
      if (Array.isArray(res?.items)) {
        state.items = res.items;
      } else if (Array.isArray(res?.reassignedItems) && res.reassignedItems.length > 0) {
        const byId = new Map(res.reassignedItems.map(it => [String(it.id), it]));
        state.items = state.items.map(it => byId.get(String(it.id)) || it);
      } else {
        state.items = state.items.map(it => (
          String(it.category || '').toLowerCase() === name.toLowerCase()
            ? { ...it, category: 'Other' }
            : it
        ));
      }
      if (state.stockCategoryFilter.toLowerCase() === name.toLowerCase()) {
        state.stockCategoryFilter = 'all';
      }
      closeCategoryModal();
      if (modalCatsBackdrop?.classList.contains('open')) renderCategoriesManagerList();
      if (modalItemBackdrop?.classList.contains('open')) populateCategorySelectOptions('Other');
      renderActiveView();
      showToast(`Deleted "${name}" — items reassigned to Other.`, 'info');
    } catch (err) {
      showToast(`⚠️ ${err.message}`, 'error');
    }
  });
  trackingModeSeg?.addEventListener('click', (e) => {
    const btn = e.target.closest('.di-seg-btn[data-inv-track-mode]');
    if (!btn) return;
    state.itemFormTrackingMode = btn.getAttribute('data-inv-track-mode') || 'weight';
    syncItemFormModeUi();
  });
  [itemWeightUnit, itemQtyUnit, itemRatioInput].forEach(el => {
    el?.addEventListener('input', syncItemFormModeUi);
    el?.addEventListener('change', syncItemFormModeUi);
  });
  itemQtyVal?.addEventListener('input', () => {
    if (state.itemFormTrackingMode !== 'both') return;
    const autoW = computeAutoWeightFromQty(itemQtyVal.value, itemRatioInput?.value);
    if (autoW !== null && itemWeightVal) {
      itemWeightVal.value = String(autoW);
    }
  });
  itemRatioInput?.addEventListener('input', () => {
    if (state.itemFormTrackingMode !== 'both') return;
    const autoW = computeAutoWeightFromQty(itemQtyVal?.value, itemRatioInput.value);
    if (autoW !== null && itemWeightVal && itemQtyVal?.value !== '') {
      itemWeightVal.value = String(autoW);
    }
  });

  linkedDishSearch?.addEventListener('input', renderLinkedDishesPicker);
  linkedDishesGrid?.addEventListener('change', (e) => {
    const cb = e.target.closest('.inv-linked-dish-cb');
    if (!cb) return;
    const name = String(cb.value || '').trim();
    if (!name) return;
    if (cb.checked) {
      if (!state.itemFormLinkedDishes.some(d => d.toLowerCase() === name.toLowerCase())) {
        state.itemFormLinkedDishes.push(name);
      }
    } else {
      state.itemFormLinkedDishes = state.itemFormLinkedDishes.filter(d => d.toLowerCase() !== name.toLowerCase());
    }
    cb.closest('.inv-linked-option')?.classList.toggle('is-checked', cb.checked);
    if (linkedDishesSelectedCount) {
      linkedDishesSelectedCount.textContent = `${state.itemFormLinkedDishes.length} linked`;
    }
  });
  btnAddCustomLinkedDish?.addEventListener('click', () => {
    const customName = String(linkedDishCustom?.value || '').trim().slice(0, 120);
    if (!customName) return;
    if (!state.itemFormLinkedDishes.some(d => d.toLowerCase() === customName.toLowerCase())) {
      state.itemFormLinkedDishes.push(customName);
    }
    if (linkedDishCustom) linkedDishCustom.value = '';
    renderLinkedDishesPicker();
  });

  formItem?.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (state.isSubmittingItem) return;
    if (state.isUploadingItemImage) {
      showToast('Please wait a moment for the item photo upload to finish...', 'info');
      return;
    }
    state.isSubmittingItem = true;
    if (btnSaveItem) btnSaveItem.disabled = true;

    try {
      const mode = state.itemFormTrackingMode;
      const res = await callApi('save_item', {
        item: {
          id: itemEditId?.value || null,
          name: itemNameInput?.value.trim(),
          category: itemCategorySelect?.value || 'Vegs',
          image_url: sanitizeInventoryImageUrl(itemImageInput?.value) || null,
          tracking_mode: mode,
          weight_value: mode === 'quantity' ? 0 : Number(itemWeightVal?.value || 0),
          weight_unit: itemWeightUnit?.value || 'kg',
          min_par_weight: mode === 'quantity' ? 0 : Number(itemMinParWeight?.value || 0),
          full_weight_capacity: mode === 'quantity'
            ? 0
            : (itemFullWeightCapacity?.value !== '' ? Number(itemFullWeightCapacity.value) : Math.max(Number(itemWeightVal?.value || 0), Number(itemMinParWeight?.value || 0))),
          qty_value: mode === 'weight' ? 0 : Number(itemQtyVal?.value || 0),
          qty_unit: itemQtyUnit?.value || 'pcs',
          min_par_qty: mode === 'weight' ? 0 : Number(itemMinParQty?.value || 0),
          full_qty_capacity: mode === 'weight'
            ? 0
            : (itemFullQtyCapacity?.value !== '' ? Number(itemFullQtyCapacity.value) : Math.max(Number(itemQtyVal?.value || 0), Number(itemMinParQty?.value || 0))),
          unit_weight_ratio: mode === 'both' && itemRatioInput?.value ? Number(itemRatioInput.value) : null,
          supplier_name: itemSupplierNameInput?.value.trim() || null,
          supplier_phone: normalizeSupplierPhone(itemSupplierPhoneInput?.value) || null,
          avg_unit_cost: Number(itemAvgCostInput?.value || 0),
          linked_dish_names: [...state.itemFormLinkedDishes]
        }
      });
      if (res?.item) {
        state.items = applyRealtimeRowDelta(state.items, { eventType: 'UPSERT', new: res.item }, 'id');
      }
      if (Array.isArray(res?.categories)) {
        state.categories = res.categories;
      }
      state.pendingUploadedR2Key = '';
      closeItemModal({ preservePendingR2: true });
      syncBadges();
      renderActiveView();
      if (res?.warning) {
        showToast(`⚠️ ${res.warning}`, 'warning', { duration: 7000 });
      } else {
        showToast(`✓ Saved "${res?.item?.name || 'Item'}"`, 'success');
      }
    } catch (err) {
      showToast(`⚠️ ${err.message}`, 'error');
    } finally {
      state.isSubmittingItem = false;
      if (btnSaveItem) btnSaveItem.disabled = false;
    }
  });

  btnDeleteItem?.addEventListener('click', async () => {
    const id = itemEditId?.value;
    if (!id || !window.confirm('Delete this inventory item and its ledger history?')) return;
    try {
      await callApi('delete_item', { id });
      state.items = state.items.filter(it => String(it.id) !== String(id));
      state.transactions = state.transactions.filter(tx => String(tx.item_id) !== String(id));
      closeItemModal();
      syncBadges();
      renderActiveView();
      showToast('✓ Inventory item deleted', 'info');
    } catch (err) {
      showToast(`⚠️ ${err.message}`, 'error');
    }
  });

  // Purchase Modal listeners
  btnPurModalClose?.addEventListener('click', closePurchaseModal);
  btnPurCancel?.addEventListener('click', closePurchaseModal);
  purItemSelect?.addEventListener('change', () => {
    if (purQtyAdd) purQtyAdd.value = '';
    if (purWeightAdd) purWeightAdd.value = '';
    syncPurchaseModalFields();
  });
  purQtyAdd?.addEventListener('input', () => {
    const item = state.items.find(it => String(it.id) === String(purItemSelect?.value || ''));
    if (!item || normalizeTrackingMode(item.tracking_mode) !== 'both') return;
    const autoW = computeAutoWeightFromQty(purQtyAdd.value, item.unit_weight_ratio);
    if (autoW !== null && purWeightAdd) {
      purWeightAdd.value = String(autoW);
    }
  });
  purPayModeGroup?.addEventListener('click', (e) => {
    const btn = e.target.closest('.di-pay-mode-btn[data-inv-pay]');
    if (!btn) return;
    state.purchasePayMode = btn.getAttribute('data-inv-pay') || 'cash_drawer';
    purPayModeGroup.querySelectorAll('.di-pay-mode-btn').forEach(b => b.classList.toggle('active', b === btn));
  });

  formPurchase?.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (state.isSubmittingPurchase) return;
    const itemId = String(purItemSelect?.value || '').trim();
    if (!itemId) return;
    state.isSubmittingPurchase = true;
    if (btnPurSubmit) btnPurSubmit.disabled = true;

    try {
      const res = await callApi('record_purchase', {
        itemId,
        weightAdd: Number(purWeightAdd?.value || 0),
        qtyAdd: Number(purQtyAdd?.value || 0),
        totalCost: Number(purTotalCost?.value || 0),
        paymentMode: state.purchasePayMode,
        supplierName: purSupplier?.value.trim() || null,
        supplierPhone: normalizeSupplierPhone(purSupplierPhone?.value) || null,
        note: purNote?.value.trim() || null
      });
      if (res?.item) {
        state.items = applyRealtimeRowDelta(state.items, { eventType: 'UPSERT', new: res.item }, 'id');
      }
      if (res?.transaction) {
        state.transactions = [res.transaction, ...state.transactions.filter(t => String(t.id) !== String(res.transaction.id))];
      }
      closePurchaseModal();
      syncBadges();
      renderActiveView();
      showToast(`✓ Purchase logged for ${res?.item?.name || 'item'} (${formatInventoryStock(res?.item)})`, 'success');
    } catch (err) {
      showToast(`⚠️ ${err.message}`, 'error');
    } finally {
      state.isSubmittingPurchase = false;
      if (btnPurSubmit) btnPurSubmit.disabled = false;
    }
  });

  // Wastage Modal listeners
  btnWasteModalClose?.addEventListener('click', closeWasteModal);
  btnWasteCancel?.addEventListener('click', closeWasteModal);
  wasteItemSelect?.addEventListener('change', () => {
    if (wasteQtySub) wasteQtySub.value = '';
    if (wasteWeightSub) wasteWeightSub.value = '';
    syncWasteModalFields();
  });
  wasteQtySub?.addEventListener('input', () => {
    const item = state.items.find(it => String(it.id) === String(wasteItemSelect?.value || ''));
    if (!item || normalizeTrackingMode(item.tracking_mode) !== 'both') return;
    const autoW = computeAutoWeightFromQty(wasteQtySub.value, item.unit_weight_ratio);
    if (autoW !== null && wasteWeightSub) {
      wasteWeightSub.value = String(autoW);
    }
  });
  wasteTypeGroup?.addEventListener('click', (e) => {
    const btn = e.target.closest('.di-seg-btn[data-inv-waste-type]');
    if (!btn) return;
    state.wasteTxType = btn.getAttribute('data-inv-waste-type') === 'usage' ? 'usage' : 'wastage';
    wasteTypeGroup.querySelectorAll('.di-seg-btn').forEach(b => b.classList.toggle('active', b === btn));
  });
  wasteReasonChips?.addEventListener('click', (e) => {
    const btn = e.target.closest('.di-pill[data-inv-reason]');
    if (!btn) return;
    const r = btn.getAttribute('data-inv-reason') || '';
    if (wasteReasonInput) wasteReasonInput.value = r;
    wasteReasonChips.querySelectorAll('.di-pill').forEach(b => b.classList.toggle('active', b === btn));
  });

  formWaste?.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (state.isSubmittingWaste) return;
    const itemId = String(wasteItemSelect?.value || '').trim();
    if (!itemId) return;
    state.isSubmittingWaste = true;
    if (btnWasteSubmit) btnWasteSubmit.disabled = true;

    try {
      const res = await callApi('record_deduction', {
        itemId,
        txType: state.wasteTxType,
        weightSub: Number(wasteWeightSub?.value || 0),
        qtySub: Number(wasteQtySub?.value || 0),
        reason: wasteReasonInput?.value.trim() || null
      });
      if (res?.item) {
        state.items = applyRealtimeRowDelta(state.items, { eventType: 'UPSERT', new: res.item }, 'id');
      }
      if (res?.transaction) {
        state.transactions = [res.transaction, ...state.transactions.filter(t => String(t.id) !== String(res.transaction.id))];
      }
      closeWasteModal();
      syncBadges();
      renderActiveView();
      showToast(
        `${state.wasteTxType === 'wastage' ? '⚠️ Wastage logged' : '✓ Usage deducted'}: ${res?.item?.name || 'item'}`,
        state.wasteTxType === 'wastage' ? 'warning' : 'success'
      );
    } catch (err) {
      showToast(`⚠️ ${err.message}`, 'error');
    } finally {
      state.isSubmittingWaste = false;
      if (btnWasteSubmit) btnWasteSubmit.disabled = false;
    }
  });

  // =========================================================================
  // BOOTSTRAP & REALTIME (ZERO POLLING)
  // =========================================================================
  async function bootstrap(silent = false) {
    if (state.isBootstrapping) return;
    if (!isStaffSessionActive('admin') && !isStaffSessionActive('owner')) return;
    state.isBootstrapping = true;
    try {
      const data = await callApi('bootstrap', {});
      state.initialized = true;
      state.migrationRequired = Boolean(data.migrationRequired);
      state.migrationV44Required = Boolean(data.migrationV44Required);
      state.items = Array.isArray(data.items) ? data.items : [];
      state.categories = Array.isArray(data.categories) ? data.categories : [];
      state.transactions = Array.isArray(data.transactions) ? data.transactions : [];
      syncBadges();
      renderActiveView();
    } catch (err) {
      if (!silent) showToast(`⚠️ ${err?.message || 'Could not load Inventory'}`, 'error');
    } finally {
      state.isBootstrapping = false;
    }
  }

  function handleModalStepClick(e) {
    const btn = e.target.closest('[data-inv-modal-step]');
    if (!btn) return;
    const rawSpec = String(btn.getAttribute('data-inv-modal-step') || '');
    const [targetKey, rawDir] = rawSpec.split(':');
    const dir = Number(rawDir) >= 0 ? 1 : -1;
    const isPurchase = targetKey.startsWith('pur-');
    const selectEl = isPurchase ? purItemSelect : wasteItemSelect;
    const item = state.items.find(it => String(it.id) === String(selectEl?.value || ''));
    const isQty = targetKey.endsWith('-qty');
    const stepAmt = isQty ? 1 : getWeightUnitStep(item?.weight_unit || 'kg');
    const inputEl = isPurchase
      ? (isQty ? purQtyAdd : purWeightAdd)
      : (isQty ? wasteQtySub : wasteWeightSub);
    if (!inputEl) return;
    const curVal = Number(inputEl.value) || 0;
    const nextVal = round2(Math.max(0, curVal + (dir * stepAmt)));
    inputEl.value = nextVal > 0 ? String(nextVal) : '0';
    if (isQty && item && normalizeTrackingMode(item.tracking_mode) === 'both') {
      const autoW = computeAutoWeightFromQty(nextVal, item.unit_weight_ratio);
      const pairedWeightEl = isPurchase ? purWeightAdd : wasteWeightSub;
      if (autoW !== null && pairedWeightEl) {
        pairedWeightEl.value = String(autoW);
      }
    }
  }
  modalPurchaseBackdrop?.addEventListener('click', handleModalStepClick);
  modalWasteBackdrop?.addEventListener('click', handleModalStepClick);

  if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
    window.addEventListener('pagehide', () => flushPendingAdminSteps({ useKeepalive: true }));
  }
  if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'hidden') {
        flushPendingAdminSteps({ useKeepalive: true });
      }
    });
  }

  function startRealtime() {
    if (typeof dataService?.setupInventoryRealtime !== 'function') return;
    dataService.setupInventoryRealtime(({ source, table, payload }) => {
      if (source === 'broadcast') {
        bootstrap(true);
        return;
      }
      if (table === 'inventory_categories') {
        state.categories = applyRealtimeRowDelta(state.categories, payload, 'id');
        if (modalCatsBackdrop?.classList.contains('open')) renderCategoriesManagerList();
        if (modalItemBackdrop?.classList.contains('open')) populateCategorySelectOptions(itemCategorySelect?.value);
        renderActiveView();
        return;
      }
      if (table !== 'inventory_items') return;
      const evt = String(payload?.eventType || '').toUpperCase();
      const next = payload?.new;
      const prev = next?.id ? state.items.find(it => String(it.id) === String(next.id)) : null;

      if (next?.id && (pendingStepMap.has(String(next.id)) || inFlightStepIds.has(String(next.id)))) {
        const pend = pendingStepMap.get(String(next.id));
        if (pend && evt !== 'DELETE') {
          pend.baselineItem = next;
          const merged = applyStepDeltaOptimistic(next, pend.weightDelta, pend.qtyDelta);
          state.items = applyRealtimeRowDelta(state.items, { eventType: evt, new: merged }, 'id');
          syncBadges();
          renderActiveView();
        }
        return;
      }

      state.items = applyRealtimeRowDelta(state.items, payload, 'id');
      syncBadges();
      renderActiveView();

      if (next && evt !== 'DELETE' && next.chef_alert_active === true && ['low', 'out_of_stock'].includes(next.stock_status)) {
        const isNewAlert = !prev ||
          !prev.chef_alert_active ||
          prev.stock_status !== next.stock_status ||
          String(prev.chef_alert_at || '') !== String(next.chef_alert_at || '');
        if (isNewAlert) {
          playInventoryAlertChime();
          if (typeof onChefAlert === 'function') {
            onChefAlert(next);
          }
        }
      }
    });
  }

  function renderActiveView() {
    if (!canRenderWorkspaceDom()) {
      allViews.forEach(v => {
        if (v) v.classList.remove('active');
      });
      return;
    }
    allViews.forEach(v => {
      if (v) v.classList.toggle('active', v.id === state.activeView);
    });
    navBtns.forEach(btn => {
      btn.classList.toggle('active', btn.getAttribute('data-inventory-target') === state.activeView);
    });
    if (state.activeView === 'view-inventory-stock') renderStockView();
    else if (state.activeView === 'view-inventory-purchases') renderPurchasesView();
    else if (state.activeView === 'view-inventory-wastage') renderWastageView();
    else if (state.activeView === 'view-inventory-alerts') renderAlertsView();
  }

    return {
    bootstrap,
    startRealtime,
    renderActiveView,
    switchInventoryView,
    getActiveView: () => state.activeView,
    openPurchaseModal,
    queueAdminStepAdjustment,
    flushPendingAdminSteps,
    isAnyModalOpen: () => Boolean(
      modalCatBackdrop?.classList.contains('open') ||
      modalCatsBackdrop?.classList.contains('open') ||
      modalItemBackdrop?.classList.contains('open') ||
      modalPurchaseBackdrop?.classList.contains('open') ||
      modalWasteBackdrop?.classList.contains('open')
    ),
    closeTopModal: () => {
      if (modalCatBackdrop?.classList.contains('open')) return closeCategoryModal();
      if (modalCatsBackdrop?.classList.contains('open')) return closeCategoriesManagerModal();
      if (modalWasteBackdrop?.classList.contains('open')) return closeWasteModal();
      if (modalPurchaseBackdrop?.classList.contains('open')) return closePurchaseModal();
      if (modalItemBackdrop?.classList.contains('open')) return closeItemModal();
    }
  };
}
