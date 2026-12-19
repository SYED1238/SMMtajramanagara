/**
 * SMM Taj Imperia — Dine-In Workspace Controller (Phase 1, 1.5 & 1.6)
 * Manages:
 * - Tables & Floor Sections + Slide-Over Table Order Drawer (KOT + Billing + Settle)
 * - Standalone Dine-In Menu (Categories CRUD, Dishes CRUD with R2 uploads, Copy from Delivery)
 * - GST, Service Charge, Extra Charges, UPI QR & Receipt Footer + Live Sample Thermal Receipt Preview
 * - Bill It Cashier Desk (Fast Table Picker, Sequential Tax Invoices, Dynamic UPI QR Receipt, Settled History, CSV Export)
 * Zero Polling: uses Supabase Realtime WebSocket subscriptions via dataService.
 */
import QRCode from 'qrcode';
import {
  DINE_IN_STATIONS,
  DINE_IN_GST_SCHEMES,
  DEFAULT_DINE_IN_CHARGE_SETTINGS,
  sanitizeDineInChargeSettings,
  calculateDineInBill,
  resolveDineInDishPrice,
  normalizeKotStation,
  inferKotStationFromDish,
  buildUpiPaymentUri,
  formatConsolidatedBillItems,
  detectColdFoodAlerts,
  getIstDateKey,
  applyKitchenStockPatchToList,
  normalizeKotItemStatus,
  round2
} from './api/_dineIn.js';

const SAMPLE_PREVIEW_ITEMS = Object.freeze([
  { item_name: 'Hyderabadi Chicken Dum Biryani', unit_price: 340, qty: 1 },
  { item_name: 'Mutton Pepper Fry', unit_price: 330, qty: 2 }
]);

const DISH_BADGE_PRESETS = Object.freeze([
  '🔥 Bestseller',
  '👑 House Signature',
  '✨ Chef Specialty',
  '🔥 Value Combo',
  '🌿 Vegetarian'
]);

function formatRs(num, forceDecimals = false) {
  const val = Number(num) || 0;
  const rounded = Math.round((val + Number.EPSILON) * 100) / 100;
  if (!forceDecimals && Math.abs(rounded - Math.round(rounded)) < 0.005) {
    return `₹${Math.round(rounded).toLocaleString('en-IN')}`;
  }
  return `₹${rounded.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

function formatElapsedLabel(createdAt) {
  if (!createdAt) return '0m';
  const ts = new Date(createdAt).getTime();
  if (!Number.isFinite(ts) || ts <= 0) return '0m';
  const mins = Math.max(0, Math.floor((Date.now() - ts) / 60000));
  if (mins < 60) return `${mins}m`;
  const hrs = Math.floor(mins / 60);
  const rem = mins % 60;
  return rem > 0 ? `${hrs}h ${rem}m` : `${hrs}h`;
}

function formatShortTime(tsInput) {
  if (!tsInput) return '';
  const d = new Date(tsInput);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit', hour12: true });
}

function csvCell(val) {
  const s = String(val ?? '');
  return `"${s.replace(/"/g, '""')}"`;
}

export function createDineInController({
  dataService,
  cloudflareR2Service = null,
  compressImageFile = null,
  cleanCategoryIconDataUrl = null,
  normalizePortionVariants = null,
  normalizeComboItems = null,
  showToast,
  escapeHtml,
  sanitizeUrl,
  backNav,
  ensureAdminToken,
  isStaffSessionActive,
  isActiveWorkspace = () => true,
  onOccupiedCountChange
} = {}) {
  const state = {
    initialized: false,
    isBootstrapping: false,
    migrationRequired: false,
    menuMigrationRequired: false,
    activeView: 'view-dinein-tables',
    sections: [],
    tables: [],
    sessions: [],
    kotBatches: [],
    kotItems: [],
    menuOverrides: [],
    overridesMap: new Map(),
    dineInCategories: [],
    dineInMenuItems: [],
    settledTodaySessions: [],
    settledTodayItemsBySession: {},
    settledListSessions: [],
    settledListItemsBySession: {},
    settledListDateKey: getIstDateKey(),
    waiters: [],
    waitersMigrationRequired: false,
    settledTodayBatches: [],
    revealedWaiterPins: new Set(),
    chargeSettings: sanitizeDineInChargeSettings(DEFAULT_DINE_IN_CHARGE_SETTINGS),
    draftChargeSettings: sanitizeDineInChargeSettings(DEFAULT_DINE_IN_CHARGE_SETTINGS),
    chargeSettingsDirty: false,
    activeSectionFilter: 'all',
    menuSearchQuery: '',
    menuCategoryFilter: 'all',
    menuStationFilter: 'all',
    drawerTableId: null,
    drawerMenuSearch: '',
    drawerCatFilter: 'all',
    drawerCart: [],
    drawerDraftScWaived: false,
    firedKotsExpanded: true,
    settleMode: 'cash',
    // Bill It state
    billActiveTab: 'active',
    billTableSearch: '',
    billStatusFilter: 'all',
    billSelectedTableId: null,
    billShowRounds: false,
    billDiscountType: 'flat',
    billDiscountValue: 0,
    billDiscountReason: '',
    billRemoveSc: false,
    billPayMode: 'cash',
    billSplitCash: 0,
    billSplitUpi: 0,
    billDateFilter: 'today',
    billCustomDate: getIstDateKey(),
    // Modal editing state
    editingDishComboItems: [],
    editingDishVariants: [],
    pendingDishR2Key: '',
    pendingCatR2Key: '',
    activeReceiptData: null,
    qrDataUrlCache: new Map(),
    isSubmittingAction: false
  };

  let elapsedRefreshTimer = null;

  // Navigation & Badges
  const viewTables = document.getElementById('view-dinein-tables');
  const viewMenu = document.getElementById('view-dinein-menu');
  const viewGst = document.getElementById('view-dinein-gst');
  const viewBill = document.getElementById('view-dinein-bill');
  const viewWaiters = document.getElementById('view-dinein-waiters');
  const dineInCapsuleBtns = document.querySelectorAll('.di-nav-btn[data-dinein-target]');
  const capsuleTablesBadge = document.getElementById('capsule-dinein-tables-badge');
  const capsuleBillBadge = document.getElementById('capsule-dinein-bill-badge');

  // View 1 Elements (Tables)
  const coldFoodAlertStrip = document.getElementById('di-cold-food-alert-strip');
  const migrationBanner = document.getElementById('di-migration-banner');
  const btnRetryBootstrap = document.getElementById('btn-di-retry-bootstrap');
  const btnRefreshFloor = document.getElementById('btn-di-refresh');
  const kpiFree = document.getElementById('di-kpi-free');
  const kpiOccupied = document.getElementById('di-kpi-occupied');
  const kpiBilled = document.getElementById('di-kpi-billed');
  const kpiFloorValue = document.getElementById('di-kpi-floor-value');
  const btnAddSection = document.getElementById('btn-di-add-section');
  const btnAddTable = document.getElementById('btn-di-add-table');
  const sectionFilterPills = document.getElementById('di-section-filter-pills');
  const sectionsContainer = document.getElementById('di-sections-container');

  // View 2 Elements (Standalone Dine-In Menu)
  const btnCopyFromDelivery = document.getElementById('btn-di-copy-from-delivery');
  const btnAddDish = document.getElementById('btn-di-add-dish');
  const btnAddCategory = document.getElementById('btn-di-add-category');
  const btnManageCategories = document.getElementById('btn-di-manage-categories');
  const menuSearchInput = document.getElementById('di-menu-search-input');
  const btnMenuClearSearch = document.getElementById('btn-di-menu-clear-search');
  const menuStationPills = document.getElementById('di-menu-station-pills');
  const menuCategoryPills = document.getElementById('di-menu-category-pills');
  const menuEmptyState = document.getElementById('di-menu-empty-state');
  const menuEmptyTitle = document.getElementById('di-menu-empty-title');
  const menuEmptySub = document.getElementById('di-menu-empty-sub');
  const btnEmptyCopyDelivery = document.getElementById('btn-di-empty-copy-delivery');
  const btnEmptyCreateScratch = document.getElementById('btn-di-empty-create-scratch');
  const menuListCard = document.getElementById('di-menu-list-card');
  const menuRowsContainer = document.getElementById('di-menu-rows');

  // View 3 Elements (GST & Charges + UPI QR)
  const gstEnabledInput = document.getElementById('di-gst-enabled');
  const gstSchemeSelect = document.getElementById('di-gst-scheme');
  const gstModeGroup = document.getElementById('di-gst-mode-group');
  const cgstInput = document.getElementById('di-cgst-percent');
  const sgstInput = document.getElementById('di-sgst-percent');
  const gstinInput = document.getElementById('di-gstin');
  const fssaiInput = document.getElementById('di-fssai');
  const sacCodeInput = document.getElementById('di-sac-code');
  const invoicePrefixInput = document.getElementById('di-invoice-prefix');
  const scEnabledInput = document.getElementById('di-sc-enabled');
  const scPercentInput = document.getElementById('di-sc-percent');
  const scRemovableInput = document.getElementById('di-sc-removable');
  const btnAddExtraCharge = document.getElementById('btn-di-add-extra-charge');
  const extraChargesList = document.getElementById('di-extra-charges-list');
  const autoRoundOffInput = document.getElementById('di-auto-round-off');
  const qrEnabledInput = document.getElementById('di-qr-enabled');
  const upiIdInput = document.getElementById('di-upi-id');
  const upiPayeeNameInput = document.getElementById('di-upi-payee-name');
  const billFooterNoteInput = document.getElementById('di-bill-footer-note');
  const btnSaveGst = document.getElementById('btn-di-save-gst');
  const btnSaveGstTop = document.getElementById('btn-di-save-gst-top');
  const liveBillPreview = document.getElementById('di-live-bill-preview');

  // View 4 Elements (Bill It)
  const billHeroPendingCount = document.getElementById('di-bill-hero-pending-count');
  const billHeroPendingValue = document.getElementById('di-bill-hero-pending-value');
  const billHeroSettledTotal = document.getElementById('di-bill-hero-settled-total');
  const billHeroCash = document.getElementById('di-bill-hero-cash');
  const billHeroUpi = document.getElementById('di-bill-hero-upi');
  const billHeroCard = document.getElementById('di-bill-hero-card');
  const btnExportCsv = document.getElementById('btn-di-export-csv');
  const btnBillTabActive = document.getElementById('btn-di-bill-tab-active');
  const btnBillTabSettled = document.getElementById('btn-di-bill-tab-settled');
  const billActiveTabCount = document.getElementById('di-bill-active-tab-count');
  const billSettledTabCount = document.getElementById('di-bill-settled-tab-count');
  const billPaneActive = document.getElementById('di-bill-pane-active');
  const billPaneSettled = document.getElementById('di-bill-pane-settled');
  const billTableSearch = document.getElementById('di-bill-table-search');
  const btnBillClearSearch = document.getElementById('btn-di-bill-clear-search');
  const billStatusPills = document.getElementById('di-bill-status-pills');
  const billTableList = document.getElementById('di-bill-table-list');
  const billEmptySelection = document.getElementById('di-bill-empty-selection');
  const billSelectedWrap = document.getElementById('di-bill-selected-wrap');
  const billSelectedTableLabel = document.getElementById('di-bill-selected-table-label');
  const billSelectedStatus = document.getElementById('di-bill-selected-status');
  const billSelectedInvoice = document.getElementById('di-bill-selected-invoice');
  const billSelectedMeta = document.getElementById('di-bill-selected-meta');
  const btnBillToggleRounds = document.getElementById('btn-di-bill-toggle-rounds');
  const billItemsBox = document.getElementById('di-bill-items-box');
  const billDiscountType = document.getElementById('di-bill-discount-type');
  const billDiscountValue = document.getElementById('di-bill-discount-value');
  const billDiscountReason = document.getElementById('di-bill-discount-reason');
  const billScWaiveRow = document.getElementById('di-bill-sc-waive-row');
  const billRemoveScInput = document.getElementById('di-bill-remove-sc');
  const billTotalsBox = document.getElementById('di-bill-totals-box');
  const btnFireBillQr = document.getElementById('btn-di-fire-bill-qr');
  const billPayModes = document.getElementById('di-bill-pay-modes');
  const billSplitWrap = document.getElementById('di-bill-split-wrap');
  const billSplitCash = document.getElementById('di-bill-split-cash');
  const billSplitUpi = document.getElementById('di-bill-split-upi');
  const billSplitCheck = document.getElementById('di-bill-split-check');
  const btnMarkPaid = document.getElementById('btn-di-mark-paid');
  const billDatePills = document.getElementById('di-bill-date-pills');
  const billDateInput = document.getElementById('di-bill-date-input');
  const billSettledList = document.getElementById('di-bill-settled-list');

  // Section & Table Modal Elements
  const modalSectionBackdrop = document.getElementById('modal-di-section-backdrop');
  const btnSectionModalClose = document.getElementById('btn-di-section-modal-close');
  const btnCancelSection = document.getElementById('btn-di-cancel-section');
  const formSection = document.getElementById('form-di-section');
  const sectionModalTitle = document.getElementById('di-section-modal-title');
  const sectionEditIdInput = document.getElementById('di-section-edit-id');
  const sectionNameInput = document.getElementById('di-section-name-input');
  const sectionDescInput = document.getElementById('di-section-desc-input');
  const sectionSortInput = document.getElementById('di-section-sort-input');
  const btnDeleteSection = document.getElementById('btn-di-delete-section');

  const modalTableBackdrop = document.getElementById('modal-di-table-backdrop');
  const btnTableModalClose = document.getElementById('btn-di-table-modal-close');
  const btnCancelTable = document.getElementById('btn-di-cancel-table');
  const formTable = document.getElementById('form-di-table');
  const tableModalTitle = document.getElementById('di-table-modal-title');
  const tableEditIdInput = document.getElementById('di-table-edit-id');
  const tableSectionSelect = document.getElementById('di-table-section-select');
  const tableNumberInput = document.getElementById('di-table-number-input');
  const tableCapacityInput = document.getElementById('di-table-capacity-input');
  const tableSortInput = document.getElementById('di-table-sort-input');
  const tableActiveInput = document.getElementById('di-table-active-input');
  const btnDeleteTable = document.getElementById('btn-di-delete-table');

  // Copy Menu Modal Elements
  const modalCopyMenuBackdrop = document.getElementById('modal-di-copy-menu-backdrop');
  const btnCopyModalClose = document.getElementById('btn-di-copy-modal-close');
  const btnCancelCopy = document.getElementById('btn-di-cancel-copy');
  const formCopyMenu = document.getElementById('form-di-copy-menu');
  const copySourceSummary = document.getElementById('di-copy-source-summary');
  const copyReplaceWarn = document.getElementById('di-copy-replace-warn');
  const copyConfirmReplace = document.getElementById('di-copy-confirm-replace');
  const btnConfirmCopyMenu = document.getElementById('btn-di-confirm-copy-menu');

  // Manage Categories & Category CRUD Modal Elements
  const modalCatsBackdrop = document.getElementById('modal-di-categories-backdrop');
  const btnCatsModalClose = document.getElementById('btn-di-cats-modal-close');
  const btnCatsDone = document.getElementById('btn-di-cats-done');
  const btnCatsModalAdd = document.getElementById('btn-di-cats-modal-add');
  const catsManagerList = document.getElementById('di-cats-manager-list');

  const modalCatBackdrop = document.getElementById('modal-di-category-backdrop');
  const btnCatModalClose = document.getElementById('btn-di-cat-modal-close');
  const btnCancelCat = document.getElementById('btn-di-cancel-cat');
  const formCat = document.getElementById('form-di-category');
  const catModalTitle = document.getElementById('di-cat-modal-title');
  const catEditIdInput = document.getElementById('di-cat-edit-id');
  const catNameInput = document.getElementById('di-cat-name-input');
  const catSortInput = document.getElementById('di-cat-sort-input');
  const catSubtitleInput = document.getElementById('di-cat-subtitle-input');
  const catEmojiInput = document.getElementById('di-cat-emoji-input');
  const catImageInput = document.getElementById('di-cat-image-input');
  const catImagePreview = document.getElementById('di-cat-image-preview');
  const catFallbackEmoji = document.getElementById('di-cat-image-fallback-emoji');
  const catFileUpload = document.getElementById('di-cat-file-upload');
  const btnPasteCatImage = document.getElementById('btn-di-paste-cat-image');
  const catActiveInput = document.getElementById('di-cat-active-input');
  const btnDeleteCategory = document.getElementById('btn-di-delete-category');

  // Dine-In Dish CRUD Modal Elements
  const modalDishBackdrop = document.getElementById('modal-di-dish-backdrop');
  const btnDishModalClose = document.getElementById('btn-di-dish-modal-close');
  const btnCancelDish = document.getElementById('btn-di-cancel-dish');
  const formDish = document.getElementById('form-di-dish');
  const dishModalTitle = document.getElementById('di-dish-modal-title');
  const dishEditIdInput = document.getElementById('di-dish-edit-id');
  const dishAvailableInput = document.getElementById('di-dish-available-input');
  const dishIsComboInput = document.getElementById('di-dish-is-combo-input');
  const dishHasPortionsInput = document.getElementById('di-dish-has-portions-input');
  const dishNameInput = document.getElementById('di-dish-name-input');
  const dishCategorySelect = document.getElementById('di-dish-category-select');
  const dishStationSelect = document.getElementById('di-dish-station-select');
  const dishDietInput = document.getElementById('di-dish-diet-input');
  const dishPortionsEditor = document.getElementById('di-dish-portions-editor');
  const dishDefaultPortionSelect = document.getElementById('di-dish-default-portion-select');
  const dishHalfInstock = document.getElementById('di-dish-half-instock');
  const dishHalfPriceInput = document.getElementById('di-dish-half-price-input');
  const dishHalfOrigPriceInput = document.getElementById('di-dish-half-original-price-input');
  const dishFullInstock = document.getElementById('di-dish-full-instock');
  const dishFullPriceInput = document.getElementById('di-dish-full-price-input');
  const dishFullOrigPriceInput = document.getElementById('di-dish-full-original-price-input');
  const dishPriceInput = document.getElementById('di-dish-price-input');
  const dishOrigPriceInput = document.getElementById('di-dish-original-price-input');
  const dishBadgeInput = document.getElementById('di-dish-badge-input');
  const dishBadgeCustomInput = document.getElementById('di-dish-badge-custom-input');
  const dishTimeInput = document.getElementById('di-dish-time-input');
  const dishCaloriesInput = document.getElementById('di-dish-calories-input');
  const dishSortInput = document.getElementById('di-dish-sort-input');
  const dishShortDescInput = document.getElementById('di-dish-short-desc-input');
  const dishDescInput = document.getElementById('di-dish-desc-input');
  const dishComboItemsGroup = document.getElementById('di-dish-combo-items-group');
  const dishComboItemInput = document.getElementById('di-dish-combo-item-input');
  const btnAddComboItem = document.getElementById('btn-di-add-combo-item');
  const dishComboChipsList = document.getElementById('di-dish-combo-chips-list');
  const btnPresetHalfFull = document.getElementById('btn-di-preset-half-full');
  const btnAddVariant = document.getElementById('btn-di-add-variant');
  const dishVariantsList = document.getElementById('di-dish-variants-list');
  const dishAddonsInput = document.getElementById('di-dish-addons-input');
  const dishImageInput = document.getElementById('di-dish-image-input');
  const dishPreviewImg = document.getElementById('di-dish-preview-img');
  const dishEmptyPreview = document.getElementById('di-dish-empty-preview');
  const dishFileUpload = document.getElementById('di-dish-file-upload');
  const btnPasteDishImage = document.getElementById('btn-di-paste-dish-image');
  const btnClearDishImage = document.getElementById('btn-di-clear-dish-image');
  const dishUploadStatus = document.getElementById('di-dish-upload-status');
  const btnDeleteDishModal = document.getElementById('btn-di-delete-dish');

  // Receipt Modal Elements
  const modalReceiptBackdrop = document.getElementById('modal-di-receipt-backdrop');
  const btnReceiptModalClose = document.getElementById('btn-di-receipt-modal-close');
  const btnCloseReceiptFooter = document.getElementById('btn-di-close-receipt-footer');
  const receiptModalTitle = document.getElementById('di-receipt-modal-title');
  const receiptModalSub = document.getElementById('di-receipt-modal-sub');
  const receiptModalBody = document.getElementById('di-receipt-modal-body');
  const btnPrintReceipt = document.getElementById('btn-di-print-receipt');
  const btnCopyWhatsapp = document.getElementById('btn-di-copy-whatsapp');

  // Slide-Over Table Drawer Elements
  const drawerBackdrop = document.getElementById('di-table-drawer-backdrop');
  const btnDrawerClose = document.getElementById('btn-di-drawer-close');
  const drawerTitle = document.getElementById('di-drawer-table-title');
  const drawerStatusPill = document.getElementById('di-drawer-status-pill');
  const drawerInvoicePill = document.getElementById('di-drawer-invoice-pill');
  const drawerSub = document.getElementById('di-drawer-table-sub');
  const btnDrawerPrintBill = document.getElementById('btn-di-drawer-print-bill');
  const btnDrawerVoidSession = document.getElementById('btn-di-drawer-void-session');
  const drawerMenuSearchInput = document.getElementById('di-drawer-menu-search');
  const btnDrawerClearSearch = document.getElementById('btn-di-drawer-clear-search');
  const drawerCatPills = document.getElementById('di-drawer-cat-pills');
  const drawerMenuGrid = document.getElementById('di-drawer-menu-grid');
  const btnClearCart = document.getElementById('btn-di-clear-cart');
  const drawerCartList = document.getElementById('di-drawer-cart-list');
  const btnToggleFiredKots = document.getElementById('btn-di-toggle-fired-kots');
  const firedKotsCount = document.getElementById('di-fired-kots-count');
  const firedKotsChevron = document.getElementById('di-fired-kots-chevron');
  const firedKotsList = document.getElementById('di-fired-kots-list');
  const drawerBillDocTag = document.getElementById('di-drawer-bill-doc-tag');
  const drawerBillBreakdown = document.getElementById('di-drawer-bill-breakdown');
  const settlePanel = document.getElementById('di-settle-panel');
  const settleAmountLabel = document.getElementById('di-settle-amount-label');
  const btnSettleCancel = document.getElementById('btn-di-settle-cancel');
  const splitInputsWrap = document.getElementById('di-split-inputs');
  const splitCashInput = document.getElementById('di-split-cash-input');
  const splitUpiInput = document.getElementById('di-split-upi-input');
  const btnConfirmSettle = document.getElementById('btn-di-confirm-settle');
  const btnFireKot = document.getElementById('btn-di-fire-kot');
  const btnGenerateBill = document.getElementById('btn-di-generate-bill');
  const btnOpenSettle = document.getElementById('btn-di-open-settle');

  // Cashier / Admin Cancel / Void KOT Item Modal Elements
  const modalCancelItemBackdrop = document.getElementById('modal-di-cancel-item-backdrop');
  const btnCancelItemClose = document.getElementById('btn-di-cancel-item-close');
  const btnCancelItemDismiss = document.getElementById('btn-di-cancel-item-dismiss');
  const formCancelItem = document.getElementById('form-di-cancel-item');
  const cancelItemTitle = document.getElementById('di-cancel-item-title');
  const cancelItemSub = document.getElementById('di-cancel-item-sub');
  const cancelItemIdInput = document.getElementById('di-cancel-item-id');
  const cancelSessionIdInput = document.getElementById('di-cancel-session-id');
  const cancelPrepWarn = document.getElementById('di-cancel-prep-warn');
  const cancelQtyWrap = document.getElementById('di-cancel-qty-wrap');
  const cancelQtySummary = document.getElementById('di-cancel-qty-summary');
  const cancelQtyVal = document.getElementById('di-cancel-qty-val');
  const btnCancelQtyDec = document.getElementById('btn-di-cancel-qty-dec');
  const btnCancelQtyInc = document.getElementById('btn-di-cancel-qty-inc');
  const btnCancelQtyAll = document.getElementById('btn-di-cancel-qty-all');
  const cancelReasonChips = document.getElementById('di-cancel-reason-chips');
  const cancelReasonInput = document.getElementById('di-cancel-reason-input');
  const btnConfirmCancelItem = document.getElementById('btn-di-confirm-cancel-item');

  let cancelModalMaxQty = 1;
  let cancelModalQty = 1;

  async function callApi(action, payload = {}) {
    if (!isStaffSessionActive('admin') && !isStaffSessionActive('owner')) {
      throw new Error('Staff session required');
    }
    const token = await ensureAdminToken('admin');
    if (!token) {
      throw new Error('Admin session expired. Please unlock with your PIN.');
    }
    const res = await fetch('/api/dine-in', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
        'x-admin-token': token
      },
      body: JSON.stringify({ action, ...payload })
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      const err = new Error(data?.error || `Request failed (${res.status})`);
      err.migrationRequired = Boolean(data?.migrationRequired);
      err.menuMigrationRequired = Boolean(data?.menuMigrationRequired);
      err.status = res.status;
      throw err;
    }
    return data;
  }

  function rebuildOverridesMap() {
    state.overridesMap = new Map(
      (state.menuOverrides || []).map(o => [String(o.menu_item_id), o])
    );
  }

  function getOccupiedTablesCount() {
    return (state.tables || []).filter(t => t && t.is_active !== false && (t.status === 'occupied' || t.status === 'billed')).length;
  }

  function syncOccupiedCountBadges() {
    const count = getOccupiedTablesCount();
    [capsuleTablesBadge, capsuleBillBadge].forEach(el => {
      if (!el) return;
      el.textContent = String(count);
      el.style.display = count > 0 ? 'inline-flex' : 'none';
    });
    if (typeof onOccupiedCountChange === 'function') {
      onOccupiedCountChange(count);
    }
  }

  function getSessionForTable(table) {
    if (!table) return null;
    if (table.active_session_id) {
      const match = state.sessions.find(s => s.id === table.active_session_id);
      if (match) return match;
    }
    return state.sessions.find(s => s.table_id === table.id && (s.status === 'open' || s.status === 'billed')) || null;
  }

  function getBatchesForSession(sessionId) {
    if (!sessionId) return [];
    return (state.kotBatches || []).filter(b => b.session_id === sessionId);
  }

  function getItemsForSession(sessionId) {
    if (!sessionId) return [];
    return (state.kotItems || []).filter(i => i.session_id === sessionId);
  }

  function scheduleElapsedRefresh() {
    if (elapsedRefreshTimer) {
      clearTimeout(elapsedRefreshTimer);
      elapsedRefreshTimer = null;
    }
    if (typeof document !== 'undefined' && document.hidden) return;
    if (!viewTables?.classList.contains('active') && !viewBill?.classList.contains('active')) return;
    elapsedRefreshTimer = setTimeout(() => {
      document.querySelectorAll('.di-elapsed-label[data-created-at]').forEach(el => {
        el.textContent = formatElapsedLabel(el.getAttribute('data-created-at'));
      });
      scheduleElapsedRefresh();
    }, 60000);
  }

  async function ensureQrDataUrl(upiUri) {
    if (!upiUri) return '';
    if (state.qrDataUrlCache.has(upiUri)) return state.qrDataUrlCache.get(upiUri);
    try {
      const dataUrl = await QRCode.toDataURL(upiUri, {
        width: 220,
        margin: 1,
        errorCorrectionLevel: 'M'
      });
      state.qrDataUrlCache.set(upiUri, dataUrl);
      return dataUrl;
    } catch {
      return '';
    }
  }

  function hydrateQrPlaceholders(rootEl) {
    if (!rootEl) return;
    const holders = rootEl.querySelectorAll('.di-rcpt-qr-placeholder[data-qr-upi]');
    holders.forEach(holder => {
      const upiUri = holder.getAttribute('data-qr-upi') || '';
      if (!upiUri) return;
      ensureQrDataUrl(upiUri).then(url => {
        if (!url || !holder.isConnected) return;
        holder.innerHTML = `<img class="di-rcpt-qr-img" src="${escapeHtml(url)}" alt="UPI Payment QR">`;
      });
    });
  }

  async function bootstrap(silent = false) {
    if (state.isBootstrapping) return;
    if (!isStaffSessionActive('admin') && !isStaffSessionActive('owner')) return;
    state.isBootstrapping = true;
    try {
      const data = await callApi('bootstrap');
      state.migrationRequired = Boolean(data.migrationRequired);
      state.menuMigrationRequired = Boolean(data.menuMigrationRequired);
      state.sections = Array.isArray(data.sections) ? data.sections : [];
      state.tables = Array.isArray(data.tables) ? data.tables : [];
      state.sessions = Array.isArray(data.sessions) ? data.sessions : [];
      state.kotBatches = Array.isArray(data.kotBatches) ? data.kotBatches : [];
      state.kotItems = Array.isArray(data.kotItems) ? data.kotItems : [];
      state.menuOverrides = Array.isArray(data.menuOverrides) ? data.menuOverrides : [];
      state.dineInCategories = Array.isArray(data.dineInCategories) ? data.dineInCategories : [];
      state.dineInMenuItems = Array.isArray(data.dineInMenuItems) ? data.dineInMenuItems : [];
      state.settledTodaySessions = Array.isArray(data.settledTodaySessions) ? data.settledTodaySessions : [];
      state.settledTodayItemsBySession = data.settledTodayItemsBySession && typeof data.settledTodayItemsBySession === 'object'
        ? data.settledTodayItemsBySession
        : {};
      state.waiters = Array.isArray(data.waiters) ? data.waiters : [];
      state.waitersMigrationRequired = Boolean(data.waitersMigrationRequired);
      state.settledTodayBatches = Array.isArray(data.settledTodayBatches) ? data.settledTodayBatches : [];
      if (state.billDateFilter === 'today') {
        state.settledListSessions = state.settledTodaySessions;
        state.settledListItemsBySession = state.settledTodayItemsBySession;
        state.settledListDateKey = getIstDateKey();
      }
      rebuildOverridesMap();
      state.chargeSettings = sanitizeDineInChargeSettings(data.chargeSettings || DEFAULT_DINE_IN_CHARGE_SETTINGS);
      if (!state.chargeSettingsDirty) {
        state.draftChargeSettings = sanitizeDineInChargeSettings(state.chargeSettings);
        syncGstEditorInputs();
      }
      state.initialized = true;
      if (migrationBanner) {
        migrationBanner.style.display = state.migrationRequired ? 'flex' : 'none';
      }
      syncOccupiedCountBadges();
      renderActiveView();
      if (state.drawerTableId && drawerBackdrop?.classList.contains('open')) {
        renderDrawer();
      }
    } catch (err) {
      if (!silent) {
        showToast(`⚠️ Could not sync Dine-In workspace: ${err?.message || err}`, 'error');
      }
    } finally {
      state.isBootstrapping = false;
    }
  }

  function startRealtime() {
    if (typeof dataService?.setupDineInRealtime === 'function') {
      dataService.setupDineInRealtime(() => {
        bootstrap(true);
      });
    }
  }

  function broadcastMutation(actionName) {
    if (typeof dataService?.broadcastDineInSync === 'function') {
      dataService.broadcastDineInSync({ action: actionName });
    }
  }

  // =========================================================================
  // VIEW SWITCHING INSIDE DINE-IN WORKSPACE
  // =========================================================================
  function canRenderWorkspaceDom() {
    return typeof isActiveWorkspace === 'function' ? Boolean(isActiveWorkspace()) : true;
  }

  function switchDineInView(targetView) {
    const valid = ['view-dinein-tables', 'view-dinein-menu', 'view-dinein-gst', 'view-dinein-bill', 'view-dinein-waiters'];
    const next = valid.includes(targetView) ? targetView : 'view-dinein-tables';
    state.activeView = next;

    dineInCapsuleBtns.forEach(btn => {
      btn.classList.toggle('active', btn.getAttribute('data-dinein-target') === next);
    });

    if (!canRenderWorkspaceDom()) {
      [viewTables, viewMenu, viewGst, viewBill, viewWaiters].forEach(v => v && v.classList.remove('active'));
      return;
    }

    [viewTables, viewMenu, viewGst, viewBill, viewWaiters].forEach(v => v && v.classList.remove('active'));
    if (next === 'view-dinein-tables' && viewTables) viewTables.classList.add('active');
    if (next === 'view-dinein-menu' && viewMenu) viewMenu.classList.add('active');
    if (next === 'view-dinein-gst' && viewGst) viewGst.classList.add('active');
    if (next === 'view-dinein-bill' && viewBill) viewBill.classList.add('active');
    if (next === 'view-dinein-waiters' && viewWaiters) viewWaiters.classList.add('active');

    renderActiveView();
    scheduleElapsedRefresh();
  }

  function renderActiveView() {
    const views = [viewTables, viewMenu, viewGst, viewBill, viewWaiters];
    if (!canRenderWorkspaceDom()) {
      views.forEach(v => v && v.classList.remove('active'));
      return;
    }
    views.forEach(v => {
      if (v) v.classList.toggle('active', v.id === state.activeView);
    });
    dineInCapsuleBtns.forEach(btn => {
      btn.classList.toggle('active', btn.getAttribute('data-dinein-target') === state.activeView);
    });
    if (state.activeView === 'view-dinein-tables') renderTablesView();
    else if (state.activeView === 'view-dinein-menu') renderMenuView();
    else if (state.activeView === 'view-dinein-gst') renderGstView();
    else if (state.activeView === 'view-dinein-bill') renderBillItView();
    else if (state.activeView === 'view-dinein-waiters') renderWaitersView();
  }

  dineInCapsuleBtns.forEach(btn => {
    btn.addEventListener('click', () => {
      const target = btn.getAttribute('data-dinein-target');
      if (target) switchDineInView(target);
    });
  });

  // =========================================================================
  // VIEW 1: TABLES FLOOR GRID & KPI SUMMARY
  // =========================================================================
  function renderColdFoodAlertBanner() {
    if (!coldFoodAlertStrip) return;
    const alerts = detectColdFoodAlerts(state.kotItems, state.sessions);
    if (alerts.length === 0) {
      coldFoodAlertStrip.style.display = 'none';
      coldFoodAlertStrip.innerHTML = '';
      return;
    }
    coldFoodAlertStrip.style.display = 'flex';
    coldFoodAlertStrip.innerHTML = `
      <span><i class="fa-solid fa-triangle-exclamation"></i> Waiting at Kitchen Pass (3m+):</span>
      ${alerts.slice(0, 6).map(a => `
        <span class="di-cold-food-chip">
          Table ${escapeHtml(a.table_label)} — ${a.qty}x ${escapeHtml(a.item_name)} (${a.elapsedMins}m${a.waiter_name ? `, ${escapeHtml(a.waiter_name)}` : ''})
        </span>
      `).join('')}
    `;
  }

  function renderTablesView() {
    renderColdFoodAlertBanner();
    const activeTables = (state.tables || []).filter(t => t && t.is_active !== false);
    const freeCount = activeTables.filter(t => t.status === 'free').length;
    const occupiedCount = activeTables.filter(t => t.status === 'occupied').length;
    const billedCount = activeTables.filter(t => t.status === 'billed').length;
    const runningValue = (state.sessions || [])
      .filter(s => s && (s.status === 'open' || s.status === 'billed'))
      .reduce((acc, s) => acc + (Number(s.grand_total) || 0), 0);

    if (kpiFree) kpiFree.textContent = String(freeCount);
    if (kpiOccupied) kpiOccupied.textContent = String(occupiedCount);
    if (kpiBilled) kpiBilled.textContent = String(billedCount);
    if (kpiFloorValue) kpiFloorValue.textContent = formatRs(runningValue);

    const activeSections = (state.sections || []).filter(s => s && s.is_active !== false);
    if (state.activeSectionFilter !== 'all' && !activeSections.some(s => s.id === state.activeSectionFilter)) {
      state.activeSectionFilter = 'all';
    }

    if (sectionFilterPills) {
      sectionFilterPills.innerHTML = [
        `<button type="button" class="di-pill ${state.activeSectionFilter === 'all' ? 'active' : ''}" data-section-id="all">All Sections (${activeTables.length})</button>`,
        ...activeSections.map(sec => {
          const cnt = activeTables.filter(t => t.section_id === sec.id).length;
          return `<button type="button" class="di-pill ${state.activeSectionFilter === sec.id ? 'active' : ''}" data-section-id="${escapeHtml(sec.id)}">${escapeHtml(sec.name)} (${cnt})</button>`;
        })
      ].join('');
    }

    if (!sectionsContainer) return;
    if (activeSections.length === 0) {
      sectionsContainer.innerHTML = `
        <div class="di-floor-section-card" style="text-align: center; padding: 36px 20px;">
          <h3 style="margin: 0 0 8px;">No Floor Sections Found</h3>
          <p style="margin: 0 0 16px; color: var(--kv-muted);">
            ${state.migrationRequired
              ? 'Run supabase_migration_36_dine_in_architecture.sql in Supabase SQL Editor to seed Main Hall & A/C Section.'
              : 'Click "+ Add Section" above to create your first dining section.'}
          </p>
          <button type="button" class="btn btn-brand-primary" id="btn-di-empty-add-section">+ Add Section</button>
        </div>
      `;
      document.getElementById('btn-di-empty-add-section')?.addEventListener('click', () => openSectionModal());
      return;
    }

    const visibleSections = state.activeSectionFilter === 'all'
      ? activeSections
      : activeSections.filter(s => s.id === state.activeSectionFilter);

    sectionsContainer.innerHTML = visibleSections.map(sec => {
      const secTables = (state.tables || []).filter(t => t.section_id === sec.id);
      const cardsHtml = secTables.length > 0 ? secTables.map(tbl => {
        const ses = getSessionForTable(tbl);
        const sesItems = ses ? getItemsForSession(ses.id).filter(i => !i.is_voided) : [];
        const sesBatches = ses ? getBatchesForSession(ses.id) : [];
        const itemCount = sesItems.reduce((sum, it) => sum + (Number(it.qty) || 0), 0);
        const kotCount = sesBatches.length;
        const statusCls = tbl.is_active === false
          ? 'is-inactive'
          : (tbl.status === 'billed' ? 'is-billed' : (tbl.status === 'occupied' ? 'is-occupied' : 'is-free'));
        const statusLabel = tbl.is_active === false
          ? 'Disabled'
          : (tbl.status === 'billed' ? 'Bill Printed — Awaiting Payment' : (tbl.status === 'occupied' ? 'Occupied' : 'Available'));

        const liveFooterHtml = (tbl.status === 'occupied' || tbl.status === 'billed') && ses
          ? `
            <div class="di-table-live-stats">
              <div>
                <div style="font-weight: 700; color: var(--kv-muted);">${itemCount} Item${itemCount === 1 ? '' : 's'} &bull; ${kotCount} KOT${kotCount === 1 ? '' : 's'}</div>
                <div class="di-elapsed-label" data-created-at="${escapeHtml(ses.created_at || '')}" style="font-size: 0.74rem; color: var(--kv-muted); margin-top: 2px;">⏱ ${formatElapsedLabel(ses.created_at)}</div>
              </div>
              <div class="di-table-amount">${formatRs(ses.grand_total)}</div>
            </div>
          `
          : `
            <div class="di-table-live-stats">
              <span class="di-table-status-badge is-free">Tap to Seat &amp; Order</span>
            </div>
          `;

        return `
          <div class="di-table-card ${statusCls}" data-table-id="${escapeHtml(tbl.id)}" role="button" tabindex="0">
            <div>
              <div class="di-table-card-top">
                <div class="di-table-number-row">
                  <span class="di-status-dot"></span>
                  <span class="di-table-number">${escapeHtml(tbl.table_number)}</span>
                </div>
                <button type="button" class="di-table-edit-btn" data-edit-table-id="${escapeHtml(tbl.id)}" title="Edit ${escapeHtml(tbl.table_number)}">
                  <i class="fa-solid fa-pen"></i>
                </button>
              </div>
              <div class="di-table-meta" style="margin-top: 6px;">
                <span><i class="fa-solid fa-chair"></i> ${Number(tbl.capacity) || 4} Seats</span>
                ${tbl.status !== 'free' ? `<span class="di-table-status-badge ${statusCls}">${escapeHtml(statusLabel)}</span>` : '<span>Available</span>'}
              </div>
            </div>
            ${liveFooterHtml}
          </div>
        `;
      }).join('') : `<div style="color: var(--kv-muted); font-size: 0.88rem; padding: 12px 4px;">No tables in this section yet. Click "+ Add Table" to add one.</div>`;

      return `
        <div class="di-floor-section-card" data-section-card-id="${escapeHtml(sec.id)}">
          <div class="di-section-head">
            <div class="di-section-title-wrap">
              <h2 class="di-section-title">${escapeHtml(sec.name)}</h2>
              <span class="di-section-count">${secTables.length} Table${secTables.length === 1 ? '' : 's'}</span>
              ${sec.description ? `<span class="di-section-desc">&bull; ${escapeHtml(sec.description)}</span>` : ''}
            </div>
            <button type="button" class="di-icon-btn" data-edit-section-id="${escapeHtml(sec.id)}" title="Rename or Edit ${escapeHtml(sec.name)}">
              <i class="fa-solid fa-pen"></i>
            </button>
          </div>
          <div class="di-tables-grid">${cardsHtml}</div>
        </div>
      `;
    }).join('');
  }

  sectionFilterPills?.addEventListener('click', (e) => {
    const btn = e.target.closest('button[data-section-id]');
    if (!btn) return;
    state.activeSectionFilter = btn.getAttribute('data-section-id') || 'all';
    renderTablesView();
  });

  sectionsContainer?.addEventListener('click', (e) => {
    const editSecBtn = e.target.closest('button[data-edit-section-id]');
    if (editSecBtn) {
      e.stopPropagation();
      const sec = state.sections.find(s => s.id === editSecBtn.getAttribute('data-edit-section-id'));
      if (sec) openSectionModal(sec);
      return;
    }
    const editTblBtn = e.target.closest('button[data-edit-table-id]');
    if (editTblBtn) {
      e.stopPropagation();
      const tbl = state.tables.find(t => t.id === editTblBtn.getAttribute('data-edit-table-id'));
      if (tbl) openTableModal(tbl);
      return;
    }
    const card = e.target.closest('.di-table-card[data-table-id]');
    if (card) {
      const tblId = card.getAttribute('data-table-id');
      if (tblId) openTableDrawer(tblId);
    }
  });

  btnRefreshFloor?.addEventListener('click', async () => {
    await bootstrap(false);
    showToast('🟢 Dine-In floor synchronized', 'success');
  });
  btnRetryBootstrap?.addEventListener('click', () => bootstrap(false));

  // Section Modal CRUD
  function openSectionModal(section = null) {
    if (!modalSectionBackdrop) return;
    if (sectionEditIdInput) sectionEditIdInput.value = section ? section.id : '';
    if (sectionNameInput) sectionNameInput.value = section ? section.name : '';
    if (sectionDescInput) sectionDescInput.value = section ? (section.description || '') : '';
    if (sectionSortInput) sectionSortInput.value = section ? String(section.sort_order ?? 0) : String(state.sections.length + 1);
    if (sectionModalTitle) sectionModalTitle.textContent = section ? 'Edit Floor Section' : 'Add Floor Section';
    if (btnDeleteSection) btnDeleteSection.style.display = section ? 'inline-flex' : 'none';
    modalSectionBackdrop.classList.add('open');
    backNav?.pushStep?.('modal-di-section', () => closeSectionModal());
    setTimeout(() => sectionNameInput?.focus(), 60);
  }

  function closeSectionModal() {
    modalSectionBackdrop?.classList.remove('open');
    backNav?.removeStep?.('modal-di-section');
  }

  btnAddSection?.addEventListener('click', () => openSectionModal());
  btnSectionModalClose?.addEventListener('click', closeSectionModal);
  btnCancelSection?.addEventListener('click', closeSectionModal);

  formSection?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const id = sectionEditIdInput?.value?.trim() || null;
    const name = sectionNameInput?.value?.trim() || '';
    const description = sectionDescInput?.value?.trim() || '';
    const sortOrder = Number(sectionSortInput?.value || 0);
    if (!name) {
      showToast('Please enter a section name.', 'warning');
      return;
    }
    try {
      await callApi('save_section', { id, name, description, sort_order: sortOrder, is_active: true });
      broadcastMutation('save_section');
      closeSectionModal();
      await bootstrap(true);
      showToast(`✓ Section "${name}" saved`, 'success');
    } catch (err) {
      showToast(`⚠️ ${err?.message || 'Could not save section'}`, 'error');
    }
  });

  btnDeleteSection?.addEventListener('click', async () => {
    const id = sectionEditIdInput?.value?.trim();
    if (!id || !confirm('Delete this floor section and any free tables inside it?')) return;
    try {
      await callApi('delete_section', { id });
      broadcastMutation('delete_section');
      closeSectionModal();
      await bootstrap(true);
      showToast('Section removed', 'info');
    } catch (err) {
      showToast(`⚠️ ${err?.message || 'Could not delete section'}`, 'error');
    }
  });

  // Table Modal CRUD
  function openTableModal(table = null) {
    if (!modalTableBackdrop) return;
    if (state.sections.length === 0) {
      showToast('Add a floor section first before adding a table.', 'warning');
      openSectionModal();
      return;
    }
    if (tableSectionSelect) {
      tableSectionSelect.innerHTML = state.sections.map(s => (
        `<option value="${escapeHtml(s.id)}">${escapeHtml(s.name)}</option>`
      )).join('');
      if (table?.section_id) tableSectionSelect.value = table.section_id;
      else if (state.activeSectionFilter !== 'all') tableSectionSelect.value = state.activeSectionFilter;
    }
    if (tableEditIdInput) tableEditIdInput.value = table ? table.id : '';
    if (tableNumberInput) tableNumberInput.value = table ? table.table_number : '';
    if (tableCapacityInput) tableCapacityInput.value = table ? String(table.capacity || 4) : '4';
    if (tableSortInput) tableSortInput.value = table ? String(table.sort_order ?? 0) : String(state.tables.length + 1);
    if (tableActiveInput) tableActiveInput.checked = table ? table.is_active !== false : true;
    if (tableModalTitle) tableModalTitle.textContent = table ? `Edit Table ${table.table_number}` : 'Add Dining Table';
    if (btnDeleteTable) btnDeleteTable.style.display = (table && table.status === 'free') ? 'inline-flex' : 'none';
    modalTableBackdrop.classList.add('open');
    backNav?.pushStep?.('modal-di-table', () => closeTableModal());
    setTimeout(() => tableNumberInput?.focus(), 60);
  }

  function closeTableModal() {
    modalTableBackdrop?.classList.remove('open');
    backNav?.removeStep?.('modal-di-table');
  }

  btnAddTable?.addEventListener('click', () => openTableModal());
  btnTableModalClose?.addEventListener('click', closeTableModal);
  btnCancelTable?.addEventListener('click', closeTableModal);

  formTable?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const id = tableEditIdInput?.value?.trim() || null;
    const section_id = tableSectionSelect?.value || '';
    const table_number = tableNumberInput?.value?.trim() || '';
    const capacity = Number(tableCapacityInput?.value || 4);
    const sort_order = Number(tableSortInput?.value || 0);
    const is_active = tableActiveInput ? tableActiveInput.checked : true;
    if (!table_number) {
      showToast('Please enter a table number / label.', 'warning');
      return;
    }
    try {
      await callApi('save_table', { id, section_id, table_number, capacity, sort_order, is_active });
      broadcastMutation('save_table');
      closeTableModal();
      await bootstrap(true);
      showToast(`✓ Table "${table_number}" saved`, 'success');
    } catch (err) {
      showToast(`⚠️ ${err?.message || 'Could not save table'}`, 'error');
    }
  });

  btnDeleteTable?.addEventListener('click', async () => {
    const id = tableEditIdInput?.value?.trim();
    if (!id || !confirm('Delete this dining table permanently?')) return;
    try {
      await callApi('delete_table', { id });
      broadcastMutation('delete_table');
      closeTableModal();
      await bootstrap(true);
      showToast('Table removed', 'info');
    } catch (err) {
      showToast(`⚠️ ${err?.message || 'Could not delete table'}`, 'error');
    }
  });

  // =========================================================================
  // SHARED IMAGE COMPRESSION & CLOUDFLARE R2 UPLOAD (DINE-IN ASSETS)
  // =========================================================================
  async function handleDineInImageUpload({
    file,
    folder,
    inputEl,
    previewImgEl,
    placeholderEl,
    statusEl,
    cleanIcon = false,
    modalEl,
    onKeySaved
  }) {
    if (!file) return;
    const safeName = `${folder === 'categories' ? 'di_cat' : 'di_dish'}_${(file.name || `img_${Date.now()}.png`).replace(/[^a-zA-Z0-9._-]/g, '_')}`;
    if (statusEl) statusEl.style.display = 'inline-flex';
    try {
      let dataUrl = typeof compressImageFile === 'function'
        ? await compressImageFile(file, 640, 0.72, cleanIcon ? { circularIcon: true } : {})
        : '';
      if (!dataUrl) {
        dataUrl = await new Promise((resolve) => {
          const r = new FileReader();
          r.onload = (ev) => resolve(ev?.target?.result || '');
          r.onerror = () => resolve('');
          r.readAsDataURL(file);
        });
      }
      if (cleanIcon && dataUrl && typeof cleanCategoryIconDataUrl === 'function') {
        dataUrl = await cleanCategoryIconDataUrl(dataUrl, 640, 0.72);
      }
      if (!dataUrl || !modalEl?.classList.contains('open')) return;

      if (previewImgEl) {
        previewImgEl.src = dataUrl;
        previewImgEl.style.display = 'block';
      }
      if (placeholderEl) placeholderEl.style.display = 'none';

      if (cloudflareR2Service && typeof cloudflareR2Service.uploadImage === 'function') {
        const res = await cloudflareR2Service.uploadImage(dataUrl, safeName, folder);
        if (!modalEl?.classList.contains('open')) return;
        if (res && res.success && (res.key || res.url)) {
          const finalUrl = res.key
            ? `/api/r2-image?key=${encodeURIComponent(res.key)}`
            : res.url;
          if (inputEl) inputEl.value = finalUrl;
          if (previewImgEl) previewImgEl.src = finalUrl;
          if (typeof onKeySaved === 'function') onKeySaved(res.key || '');
          showToast('✓ Photo uploaded cleanly for Dine-In!', 'success');
          return;
        }
        throw new Error(res?.error || 'Could not upload photo to Cloudflare R2');
      } else if (inputEl) {
        inputEl.value = dataUrl;
      }
    } catch (err) {
      showToast(`⚠️ ${err?.message || 'Image upload failed'}`, 'error');
    } finally {
      if (statusEl) statusEl.style.display = 'none';
    }
  }

  async function pasteImageFromClipboard(handler) {
    if (!navigator.clipboard || typeof navigator.clipboard.read !== 'function') {
      showToast('Press Ctrl+V directly while this modal is open to paste an image.', 'info');
      return;
    }
    try {
      const items = await navigator.clipboard.read();
      for (const item of items) {
        const imgType = item.types.find(t => t.startsWith('image/'));
        if (imgType) {
          const blob = await item.getType(imgType);
          const ext = imgType.split('/')[1] || 'png';
          const file = new File([blob], `clipboard_${Date.now()}.${ext}`, { type: imgType });
          await handler(file);
          return;
        }
      }
      showToast('No image found in clipboard.', 'warning');
    } catch {
      showToast('Press Ctrl+V while this modal is focused to paste your screenshot or image.', 'info');
    }
  }

  // =========================================================================
  // VIEW 2: STANDALONE DINE-IN MENU, CATEGORIES CRUD & COPY FROM DELIVERY
  // =========================================================================
  function getCategoryMap() {
    const map = new Map();
    (state.dineInCategories || []).forEach(c => {
      if (c && c.id) map.set(String(c.id), c);
    });
    return map;
  }

  function renderMenuView() {
    const categories = [...(state.dineInCategories || [])].sort((a, b) => (Number(a.sort_order) || 0) - (Number(b.sort_order) || 0));
    const catById = getCategoryMap();
    const allItems = [...(state.dineInMenuItems || [])].sort((a, b) => (Number(a.sort_order) || 0) - (Number(b.sort_order) || 0));

    if (menuCategoryPills) {
      menuCategoryPills.innerHTML = [
        `<button type="button" class="di-cat-pill ${state.menuCategoryFilter === 'all' ? 'active' : ''}" data-category="all">All Categories (${allItems.length})</button>`,
        ...categories.map(c => {
          const cnt = allItems.filter(i => String(i.category_id || '') === String(c.id)).length;
          return `<button type="button" class="di-cat-pill ${state.menuCategoryFilter === String(c.id) ? 'active' : ''}" data-category="${escapeHtml(c.id)}">${escapeHtml(c.emoji || '🍽️')} ${escapeHtml(c.name)} (${cnt})</button>`;
        })
      ].join('');
    }

    if (menuStationPills) {
      menuStationPills.querySelectorAll('.di-pill').forEach(btn => {
        btn.classList.toggle('active', btn.getAttribute('data-station') === state.menuStationFilter);
      });
    }

    if (state.menuMigrationRequired) {
      if (menuEmptyState) menuEmptyState.style.display = 'block';
      if (menuListCard) menuListCard.style.display = 'none';
      if (menuEmptyTitle) menuEmptyTitle.textContent = 'Run Migration 37 for Standalone Dine-In Menu';
      if (menuEmptySub) menuEmptySub.textContent = 'Run supabase_migration_37_dine_in_menu_and_bill_it.sql in Supabase SQL Editor to enable standalone Dine-In categories, dishes, and Bill It receipts.';
      return;
    }

    if (allItems.length === 0 && categories.length === 0) {
      if (menuEmptyState) menuEmptyState.style.display = 'block';
      if (menuListCard) menuListCard.style.display = 'none';
      if (menuEmptyTitle) menuEmptyTitle.textContent = 'Set Up Your Independent Dine-In Menu';
      if (menuEmptySub) menuEmptySub.textContent = 'Start instantly by cloning your existing Delivery menu (prices, photos, portions & categories) or build a fresh Dine-In menu from scratch.';
      return;
    }

    if (menuEmptyState) menuEmptyState.style.display = 'none';
    if (menuListCard) menuListCard.style.display = 'block';
    if (!menuRowsContainer) return;

    const q = state.menuSearchQuery.trim().toLowerCase();
    const filtered = allItems.filter(item => {
      if (!item || !item.id) return false;
      const station = normalizeKotStation(item.kot_station || 'Main Kitchen');
      if (state.menuStationFilter !== 'all' && station !== state.menuStationFilter) return false;
      if (state.menuCategoryFilter !== 'all' && String(item.category_id || '') !== String(state.menuCategoryFilter)) return false;
      if (q) {
        const catName = String(catById.get(String(item.category_id || ''))?.name || '').toLowerCase();
        if (!String(item.name || '').toLowerCase().includes(q) && !catName.includes(q)) return false;
      }
      return true;
    });

    if (filtered.length === 0) {
      menuRowsContainer.innerHTML = `<div style="padding: 36px 20px; text-align: center; color: var(--kv-muted);">No Dine-In dishes match your search or filter. Click "+ Add Dish" above to add one.</div>`;
      return;
    }

    menuRowsContainer.innerHTML = filtered.map(item => {
      const cat = catById.get(String(item.category_id || ''));
      const catName = cat?.name || 'Uncategorized';
      const price = resolveDineInDishPrice(item, null);
      const station = normalizeKotStation(item.kot_station || 'Main Kitchen');
      const isAvailable = item.is_available !== false;
      const safeImg = sanitizeUrl(item.image_url || '') || '/images/taj-logo.png';
      const isStandaloneOnly = !item.source_delivery_item_id;
      const deliveryRefHint = item.source_delivery_item_id && item.source_delivery_price != null
        ? `<span class="di-delivery-hint-sub">Delivery ref: ${formatRs(item.source_delivery_price)}</span>`
        : '';

      const pv = item.portion_variants;
      const portionHint = pv && pv.enabled && Array.isArray(pv.portions) && pv.portions.length > 0
        ? ` &bull; ${pv.portions.map(p => `${escapeHtml(p.label)} ${formatRs(p.price)}`).join(' / ')}`
        : '';

      return `
        <div class="di-menu-row" data-item-id="${escapeHtml(item.id)}">
          <div class="di-menu-dish-cell">
            <img src="${escapeHtml(safeImg)}" alt="${escapeHtml(item.name)}" class="di-menu-dish-thumb" loading="lazy">
            <div style="min-width: 0;">
              <div class="di-menu-dish-name">
                ${escapeHtml(item.name)}
                ${isStandaloneOnly ? `<span class="di-badge-standalone">Dine-In Only</span>` : ''}
                ${item.is_combo ? `<span class="di-badge-combo">Combo</span>` : ''}
              </div>
              <div class="di-menu-dish-cat">
                <span style="color:${item.is_veg !== false ? '#059669' : '#DC2626'}; font-weight:800;">●</span>
                ${escapeHtml(catName)}${portionHint}
                ${deliveryRefHint}
              </div>
            </div>
          </div>
          <div class="di-price-editor-cell">
            <div class="di-price-input-wrap">
              <span>₹</span>
              <input type="number" min="0" step="1" class="di-item-price-input" value="${price}" aria-label="Dine-In price for ${escapeHtml(item.name)}">
            </div>
          </div>
          <div>
            <select class="di-station-select" aria-label="Kitchen station for ${escapeHtml(item.name)}">
              ${DINE_IN_STATIONS.map(st => `<option value="${st}" ${st === station ? 'selected' : ''}>${st}</option>`).join('')}
            </select>
          </div>
          <div>
            <label class="dinein-toggle-switch" title="Toggle dish availability in Dine-In">
              <input type="checkbox" class="di-item-avail-toggle" ${isAvailable ? 'checked' : ''}>
              <span class="dinein-toggle-track"><span class="dinein-toggle-knob"></span></span>
            </label>
          </div>
          <div class="di-row-actions">
            <button type="button" class="di-row-action-btn" data-action="edit-dish" title="Edit ${escapeHtml(item.name)}">
              <i class="fa-solid fa-pen"></i>
            </button>
            <button type="button" class="di-row-action-btn is-delete" data-action="delete-dish" title="Delete ${escapeHtml(item.name)} from Dine-In">
              <i class="fa-solid fa-trash"></i>
            </button>
          </div>
        </div>
      `;
    }).join('');
  }

  async function patchDineInItemInline(itemId, patch = {}) {
    const existing = state.dineInMenuItems.find(i => String(i.id) === String(itemId));
    if (!existing) return;
    const merged = { ...existing, ...patch, id: existing.id };
    try {
      const res = await callApi('save_dinein_item', { item: merged });
      if (res?.item) {
        const idx = state.dineInMenuItems.findIndex(i => String(i.id) === String(itemId));
        if (idx >= 0) state.dineInMenuItems[idx] = res.item;
      }
      broadcastMutation('save_dinein_item');
      renderMenuView();
      if (state.drawerTableId && drawerBackdrop?.classList.contains('open')) renderDrawerMenu();
      showToast('✓ Dine-In dish updated', 'success');
    } catch (err) {
      showToast(`⚠️ ${err?.message || 'Could not update Dine-In dish'}`, 'error');
      renderMenuView();
    }
  }

  menuSearchInput?.addEventListener('input', () => {
    state.menuSearchQuery = menuSearchInput.value || '';
    if (btnMenuClearSearch) btnMenuClearSearch.style.display = state.menuSearchQuery ? 'inline-flex' : 'none';
    renderMenuView();
  });
  btnMenuClearSearch?.addEventListener('click', () => {
    state.menuSearchQuery = '';
    if (menuSearchInput) menuSearchInput.value = '';
    btnMenuClearSearch.style.display = 'none';
    renderMenuView();
  });
  menuStationPills?.addEventListener('click', (e) => {
    const btn = e.target.closest('button[data-station]');
    if (!btn) return;
    state.menuStationFilter = btn.getAttribute('data-station') || 'all';
    renderMenuView();
  });
  menuCategoryPills?.addEventListener('click', (e) => {
    const btn = e.target.closest('button[data-category]');
    if (!btn) return;
    state.menuCategoryFilter = btn.getAttribute('data-category') || 'all';
    renderMenuView();
  });

  menuRowsContainer?.addEventListener('change', (e) => {
    const row = e.target.closest('.di-menu-row[data-item-id]');
    if (!row) return;
    const itemId = row.getAttribute('data-item-id');
    if (e.target.classList.contains('di-item-price-input')) {
      const val = Number(e.target.value);
      if (!Number.isFinite(val) || val < 0) {
        showToast('Enter a valid non-negative Dine-In price.', 'warning');
        renderMenuView();
        return;
      }
      patchDineInItemInline(itemId, { price: round2(val) });
    } else if (e.target.classList.contains('di-station-select')) {
      patchDineInItemInline(itemId, { kot_station: e.target.value });
    } else if (e.target.classList.contains('di-item-avail-toggle')) {
      patchDineInItemInline(itemId, { is_available: Boolean(e.target.checked) });
    }
  });
  menuRowsContainer?.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && e.target.classList.contains('di-item-price-input')) {
      e.preventDefault();
      e.target.blur();
    }
  });
  menuRowsContainer?.addEventListener('click', async (e) => {
    const btn = e.target.closest('button[data-action]');
    if (!btn) return;
    const row = btn.closest('.di-menu-row[data-item-id]');
    if (!row) return;
    const itemId = row.getAttribute('data-item-id');
    const item = state.dineInMenuItems.find(i => String(i.id) === String(itemId));
    if (!item) return;

    const act = btn.getAttribute('data-action');
    if (act === 'edit-dish') {
      openDishModal(item);
    } else if (act === 'delete-dish') {
      if (!confirm(`Delete "${item.name}" from the Dine-In Menu? Online Delivery menu will NOT be affected.`)) return;
      try {
        await callApi('delete_dinein_item', { id: item.id });
        broadcastMutation('delete_dinein_item');
        await bootstrap(true);
        showToast(`Deleted "${item.name}" from Dine-In Menu`, 'info');
      } catch (err) {
        showToast(`⚠️ ${err?.message || 'Could not delete dish'}`, 'error');
      }
    }
  });

  // =========================================================================
  // COPY FROM DELIVERY MODAL
  // =========================================================================
  function openCopyMenuModal() {
    if (!modalCopyMenuBackdrop) return;
    const delDishes = dataService.getDishes() || [];
    const delCats = (dataService.getCategories() || []).filter(c => c && c.id !== 'all' && c.slug !== 'all');
    if (copySourceSummary) {
      copySourceSummary.textContent = `Delivery Menu Source: ${delDishes.length} dishes across ${delCats.length} categories ready to copy (Delivery menu remains untouched).`;
    }
    const mergeRadio = formCopyMenu?.querySelector('input[name="di-copy-mode"][value="merge"]');
    if (mergeRadio) mergeRadio.checked = true;
    if (copyReplaceWarn) copyReplaceWarn.style.display = 'none';
    if (copyConfirmReplace) copyConfirmReplace.checked = false;
    modalCopyMenuBackdrop.classList.add('open');
    backNav?.pushStep?.('modal-di-copy-menu', () => closeCopyMenuModal());
  }

  function closeCopyMenuModal() {
    modalCopyMenuBackdrop?.classList.remove('open');
    backNav?.removeStep?.('modal-di-copy-menu');
  }

  btnCopyFromDelivery?.addEventListener('click', openCopyMenuModal);
  btnEmptyCopyDelivery?.addEventListener('click', openCopyMenuModal);
  btnCopyModalClose?.addEventListener('click', closeCopyMenuModal);
  btnCancelCopy?.addEventListener('click', closeCopyMenuModal);

  formCopyMenu?.addEventListener('change', (e) => {
    if (e.target.name === 'di-copy-mode') {
      const isReplace = e.target.value === 'replace';
      if (copyReplaceWarn) copyReplaceWarn.style.display = isReplace ? 'block' : 'none';
    }
  });

  formCopyMenu?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const selectedMode = formCopyMenu.querySelector('input[name="di-copy-mode"]:checked')?.value === 'replace'
      ? 'replace'
      : 'merge';
    if (selectedMode === 'replace' && copyConfirmReplace && !copyConfirmReplace.checked) {
      showToast('Please tick the confirmation checkbox to replace the Dine-In menu.', 'warning');
      return;
    }
    if (btnConfirmCopyMenu) btnConfirmCopyMenu.disabled = true;
    try {
      const res = await callApi('copy_menu_from_delivery', { mode: selectedMode, source: 'delivery' });
      broadcastMutation('copy_menu_from_delivery');
      closeCopyMenuModal();
      await bootstrap(true);
      const addedItems = Number(res?.itemsAdded || 0);
      const addedCats = Number(res?.categoriesAdded || 0);
      const skipped = Number(res?.itemsSkipped || 0);
      if (selectedMode === 'merge' && addedItems === 0 && addedCats === 0) {
        showToast(`✓ Dine-In menu is already up to date (${skipped} Delivery items already present).`, 'info');
      } else {
        showToast(`✓ Copied ${addedItems} dish${addedItems === 1 ? '' : 'es'} across ${addedCats} categor${addedCats === 1 ? 'y' : 'ies'} from Delivery`, 'success');
      }
    } catch (err) {
      showToast(`⚠️ ${err?.message || 'Could not copy menu from Delivery'}`, 'error');
    } finally {
      if (btnConfirmCopyMenu) btnConfirmCopyMenu.disabled = false;
    }
  });

  // =========================================================================
  // MANAGE CATEGORIES & CATEGORY CRUD MODALS
  // =========================================================================
  function renderCatsManagerList() {
    if (!catsManagerList) return;
    const sorted = [...(state.dineInCategories || [])].sort((a, b) => (Number(a.sort_order) || 0) - (Number(b.sort_order) || 0));
    if (sorted.length === 0) {
      catsManagerList.innerHTML = `<div style="text-align: center; padding: 28px; color: var(--kv-muted);">No Dine-In categories yet. Click "+ Add Category" above.</div>`;
      return;
    }
    catsManagerList.innerHTML = sorted.map((cat, idx) => {
      const count = (state.dineInMenuItems || []).filter(i => String(i.category_id || '') === String(cat.id)).length;
      return `
        <div class="di-cats-manager-row" data-cat-id="${escapeHtml(cat.id)}">
          <div style="display: flex; align-items: center; gap: 10px; min-width: 0;">
            <span style="font-size: 1.3rem;">${escapeHtml(cat.emoji || '🍽️')}</span>
            <div style="min-width: 0;">
              <div style="font-weight: 800; font-size: 0.92rem;">${escapeHtml(cat.name)}</div>
              <div style="font-size: 0.75rem; color: var(--kv-muted);">${count} dish${count === 1 ? '' : 'es'} &bull; Order #${cat.sort_order ?? idx + 1}</div>
            </div>
          </div>
          <div style="display: flex; align-items: center; gap: 8px;">
            <div class="di-cat-order-btns">
              <button type="button" class="di-row-action-btn" data-action="move-up" ${idx === 0 ? 'disabled' : ''} title="Move up"><i class="fa-solid fa-arrow-up"></i></button>
              <button type="button" class="di-row-action-btn" data-action="move-down" ${idx === sorted.length - 1 ? 'disabled' : ''} title="Move down"><i class="fa-solid fa-arrow-down"></i></button>
            </div>
            <label class="dinein-toggle-switch" title="Active in Dine-In">
              <input type="checkbox" class="di-cat-row-toggle" ${cat.is_active !== false ? 'checked' : ''}>
              <span class="dinein-toggle-track"><span class="dinein-toggle-knob"></span></span>
            </label>
            <button type="button" class="di-row-action-btn" data-action="edit-cat" title="Edit category"><i class="fa-solid fa-pen"></i></button>
            <button type="button" class="di-row-action-btn is-delete" data-action="del-cat" title="Delete category"><i class="fa-solid fa-trash"></i></button>
          </div>
        </div>
      `;
    }).join('');
  }

  function openCatsManagerModal() {
    if (!modalCatsBackdrop) return;
    renderCatsManagerList();
    modalCatsBackdrop.classList.add('open');
    backNav?.pushStep?.('modal-di-cats', () => closeCatsManagerModal());
  }

  function closeCatsManagerModal() {
    modalCatsBackdrop?.classList.remove('open');
    backNav?.removeStep?.('modal-di-cats');
  }

  btnManageCategories?.addEventListener('click', openCatsManagerModal);
  btnCatsModalClose?.addEventListener('click', closeCatsManagerModal);
  btnCatsDone?.addEventListener('click', closeCatsManagerModal);
  btnCatsModalAdd?.addEventListener('click', () => openCatModal(null));

  catsManagerList?.addEventListener('change', async (e) => {
    if (!e.target.classList.contains('di-cat-row-toggle')) return;
    const row = e.target.closest('.di-cats-manager-row[data-cat-id]');
    const cat = state.dineInCategories.find(c => String(c.id) === String(row?.getAttribute('data-cat-id')));
    if (!cat) return;
    try {
      await callApi('save_dinein_category', { category: { ...cat, is_active: Boolean(e.target.checked) } });
      broadcastMutation('save_dinein_category');
      await bootstrap(true);
      renderCatsManagerList();
    } catch (err) {
      showToast(`⚠️ ${err?.message || 'Could not update category'}`, 'error');
    }
  });

  catsManagerList?.addEventListener('click', async (e) => {
    const btn = e.target.closest('button[data-action]');
    if (!btn) return;
    const row = btn.closest('.di-cats-manager-row[data-cat-id]');
    const catId = row?.getAttribute('data-cat-id');
    const sorted = [...(state.dineInCategories || [])].sort((a, b) => (Number(a.sort_order) || 0) - (Number(b.sort_order) || 0));
    const idx = sorted.findIndex(c => String(c.id) === String(catId));
    if (idx < 0) return;

    const act = btn.getAttribute('data-action');
    if (act === 'edit-cat') {
      openCatModal(sorted[idx]);
    } else if (act === 'del-cat') {
      if (!confirm(`Delete category "${sorted[idx].name}"? Dishes inside it will stay intact as Uncategorized. Delivery categories are untouched.`)) return;
      try {
        await callApi('delete_dinein_category', { id: catId });
        broadcastMutation('delete_dinein_category');
        await bootstrap(true);
        renderCatsManagerList();
        showToast('Category deleted from Dine-In', 'info');
      } catch (err) {
        showToast(`⚠️ ${err?.message || 'Could not delete category'}`, 'error');
      }
    } else if (act === 'move-up' || act === 'move-down') {
      const targetIdx = act === 'move-up' ? idx - 1 : idx + 1;
      if (targetIdx < 0 || targetIdx >= sorted.length) return;
      const reordered = [...sorted];
      const [moved] = reordered.splice(idx, 1);
      reordered.splice(targetIdx, 0, moved);
      const items = reordered.map((c, i) => ({ id: c.id, sort_order: i + 1 }));
      try {
        await callApi('reorder_dinein_categories', { items });
        broadcastMutation('reorder_dinein_categories');
        await bootstrap(true);
        renderCatsManagerList();
      } catch (err) {
        showToast(`⚠️ ${err?.message || 'Could not reorder categories'}`, 'error');
      }
    }
  });

  function syncCatPreview(url, emoji) {
    const clean = sanitizeUrl(url || '');
    if (catImagePreview && catFallbackEmoji) {
      if (clean || (url && url.startsWith('data:image/'))) {
        catImagePreview.src = clean || url;
        catImagePreview.style.display = 'block';
        catFallbackEmoji.style.display = 'none';
      } else {
        catImagePreview.style.display = 'none';
        catFallbackEmoji.style.display = 'inline';
        catFallbackEmoji.textContent = emoji || '🍽️';
      }
    }
  }

  function openCatModal(cat = null) {
    if (!modalCatBackdrop) return;
    state.pendingCatR2Key = '';
    if (catEditIdInput) catEditIdInput.value = cat ? cat.id : '';
    if (catNameInput) catNameInput.value = cat ? cat.name : '';
    if (catSortInput) catSortInput.value = cat ? String(cat.sort_order ?? 1) : String(state.dineInCategories.length + 1);
    if (catSubtitleInput) catSubtitleInput.value = cat ? (cat.subtitle || '') : '';
    if (catEmojiInput) catEmojiInput.value = cat ? (cat.emoji || '🍽️') : '🍽️';
    if (catImageInput) catImageInput.value = cat ? (cat.image || '') : '';
    if (catActiveInput) catActiveInput.checked = cat ? cat.is_active !== false : true;
    if (catModalTitle) catModalTitle.textContent = cat ? `Edit "${cat.name}"` : 'Add Dine-In Category';
    if (btnDeleteCategory) btnDeleteCategory.style.display = cat ? 'inline-flex' : 'none';
    syncCatPreview(cat?.image || '', cat?.emoji || '🍽️');
    modalCatBackdrop.classList.add('open');
    backNav?.pushStep?.('modal-di-cat', () => closeCatModal());
    setTimeout(() => catNameInput?.focus(), 60);
  }

  function closeCatModal() {
    modalCatBackdrop?.classList.remove('open');
    backNav?.removeStep?.('modal-di-cat');
  }

  btnAddCategory?.addEventListener('click', () => openCatModal(null));
  btnEmptyCreateScratch?.addEventListener('click', () => openCatModal(null));
  btnCatModalClose?.addEventListener('click', closeCatModal);
  btnCancelCat?.addEventListener('click', closeCatModal);

  document.getElementById('di-cat-quick-emojis')?.addEventListener('click', (e) => {
    const btn = e.target.closest('.di-quick-emoji');
    if (!btn || !catEmojiInput) return;
    catEmojiInput.value = btn.textContent.trim();
    syncCatPreview(catImageInput?.value || '', catEmojiInput.value);
  });
  catImageInput?.addEventListener('input', () => syncCatPreview(catImageInput.value, catEmojiInput?.value));
  catEmojiInput?.addEventListener('input', () => syncCatPreview(catImageInput?.value, catEmojiInput.value));

  catFileUpload?.addEventListener('change', (e) => {
    const file = e.target.files?.[0];
    if (file) {
      handleDineInImageUpload({
        file,
        folder: 'categories',
        inputEl: catImageInput,
        previewImgEl: catImagePreview,
        placeholderEl: catFallbackEmoji,
        cleanIcon: true,
        modalEl: modalCatBackdrop,
        onKeySaved: (k) => { state.pendingCatR2Key = k; }
      });
    }
    e.target.value = '';
  });
  btnPasteCatImage?.addEventListener('click', () => {
    pasteImageFromClipboard((file) => handleDineInImageUpload({
      file,
      folder: 'categories',
      inputEl: catImageInput,
      previewImgEl: catImagePreview,
      placeholderEl: catFallbackEmoji,
      cleanIcon: true,
      modalEl: modalCatBackdrop,
      onKeySaved: (k) => { state.pendingCatR2Key = k; }
    }));
  });

  formCat?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const id = catEditIdInput?.value?.trim() || null;
    const name = catNameInput?.value?.trim() || '';
    if (!name) {
      showToast('Category name is required.', 'warning');
      return;
    }
    try {
      await callApi('save_dinein_category', {
        category: {
          id,
          name,
          subtitle: catSubtitleInput?.value?.trim() || '',
          emoji: catEmojiInput?.value?.trim() || '🍽️',
          image: catImageInput?.value?.trim() || '',
          sort_order: Number(catSortInput?.value || 0),
          is_active: catActiveInput ? catActiveInput.checked : true
        }
      });
      broadcastMutation('save_dinein_category');
      closeCatModal();
      await bootstrap(true);
      if (modalCatsBackdrop?.classList.contains('open')) renderCatsManagerList();
      showToast(`✓ Dine-In Category "${name}" saved`, 'success');
    } catch (err) {
      showToast(`⚠️ ${err?.message || 'Could not save category'}`, 'error');
    }
  });

  btnDeleteCategory?.addEventListener('click', async () => {
    const id = catEditIdInput?.value?.trim();
    if (!id || !confirm('Delete this Dine-In category? Dishes inside will become Uncategorized.')) return;
    try {
      await callApi('delete_dinein_category', { id });
      broadcastMutation('delete_dinein_category');
      closeCatModal();
      await bootstrap(true);
      if (modalCatsBackdrop?.classList.contains('open')) renderCatsManagerList();
      showToast('Category deleted from Dine-In', 'info');
    } catch (err) {
      showToast(`⚠️ ${err?.message || 'Could not delete category'}`, 'error');
    }
  });

  // =========================================================================
  // DINE-IN DISH CRUD MODAL (FULL DELIVERY PARITY + KOT STATION)
  // =========================================================================
  function syncDishPreview(url) {
    const clean = sanitizeUrl(url || '');
    const displaySrc = clean || (url && url.startsWith('data:image/') ? url : '');
    if (dishPreviewImg && dishEmptyPreview) {
      if (displaySrc) {
        dishPreviewImg.src = displaySrc;
        dishPreviewImg.style.display = 'block';
        dishEmptyPreview.style.display = 'none';
      } else {
        dishPreviewImg.style.display = 'none';
        dishEmptyPreview.style.display = 'flex';
      }
    }
  }

  function renderDishComboChips() {
    if (!dishComboChipsList) return;
    if (state.editingDishComboItems.length === 0) {
      dishComboChipsList.innerHTML = `<span style="font-size:0.78rem; color:var(--kv-muted);">No combo items added yet.</span>`;
      return;
    }
    dishComboChipsList.innerHTML = state.editingDishComboItems.map((txt, idx) => `
      <span class="combo-chip-item">
        <span>${escapeHtml(txt)}</span>
        <button type="button" data-remove-combo-idx="${idx}" aria-label="Remove item">✕</button>
      </span>
    `).join('');
  }

  function renderDishVariantsList() {
    if (!dishVariantsList) return;
    if (state.editingDishVariants.length === 0) {
      dishVariantsList.innerHTML = `<div style="font-size: 0.8rem; color: var(--kv-muted);">No custom variants configured.</div>`;
      return;
    }
    dishVariantsList.innerHTML = state.editingDishVariants.map((v, idx) => `
      <div class="dish-variant-row" data-var-idx="${idx}">
        <input type="text" class="di-var-label" value="${escapeHtml(v.label || '')}" placeholder="Label (e.g. Regular, Large)">
        <input type="number" class="di-var-price" min="0" step="1" value="${Number(v.price) || 0}" placeholder="₹ Price">
        <button type="button" class="di-row-action-btn is-delete" data-remove-var-idx="${idx}" title="Remove variant"><i class="fa-solid fa-trash"></i></button>
      </div>
    `).join('');
  }

  function openDishModal(item = null) {
    if (!modalDishBackdrop) return;
    state.pendingDishR2Key = '';
    const cats = [...(state.dineInCategories || [])].sort((a, b) => (Number(a.sort_order) || 0) - (Number(b.sort_order) || 0));
    if (dishCategorySelect) {
      dishCategorySelect.innerHTML = [
        `<option value="">Uncategorized</option>`,
        ...cats.map(c => `<option value="${escapeHtml(c.id)}">${escapeHtml(c.emoji || '🍽️')} ${escapeHtml(c.name)}</option>`)
      ].join('');
      if (item?.category_id) {
        dishCategorySelect.value = item.category_id;
      } else if (state.menuCategoryFilter !== 'all') {
        dishCategorySelect.value = state.menuCategoryFilter;
      }
    }

    if (dishEditIdInput) dishEditIdInput.value = item ? item.id : '';
    if (dishAvailableInput) dishAvailableInput.checked = item ? item.is_available !== false : true;
    if (dishIsComboInput) dishIsComboInput.checked = Boolean(item?.is_combo);
    if (dishNameInput) dishNameInput.value = item ? item.name : '';
    if (dishStationSelect) dishStationSelect.value = normalizeKotStation(item?.kot_station || 'Main Kitchen');
    if (dishDietInput) dishDietInput.value = item ? (item.is_veg === false ? 'Non-Veg' : 'Veg') : 'Veg';

    const pv = item?.portion_variants;
    const hasPv = Boolean(pv && pv.enabled && Array.isArray(pv.portions) && pv.portions.length > 0);
    if (dishHasPortionsInput) dishHasPortionsInput.checked = hasPv;
    if (dishPortionsEditor) dishPortionsEditor.style.display = hasPv ? 'block' : 'none';
    const halfP = hasPv ? pv.portions.find(p => p.key === 'half') : null;
    const fullP = hasPv ? pv.portions.find(p => p.key === 'full') : null;
    if (dishDefaultPortionSelect) dishDefaultPortionSelect.value = pv?.defaultPortion === 'half' ? 'half' : 'full';
    if (dishHalfInstock) dishHalfInstock.checked = halfP ? halfP.inStock !== false : true;
    if (dishHalfPriceInput) dishHalfPriceInput.value = halfP?.price ?? '';
    if (dishHalfOrigPriceInput) dishHalfOrigPriceInput.value = halfP?.originalPrice ?? '';
    if (dishFullInstock) dishFullInstock.checked = fullP ? fullP.inStock !== false : true;
    if (dishFullPriceInput) dishFullPriceInput.value = fullP?.price ?? '';
    if (dishFullOrigPriceInput) dishFullOrigPriceInput.value = fullP?.originalPrice ?? '';

    if (dishPriceInput) dishPriceInput.value = item ? String(item.price ?? 0) : '';
    if (dishOrigPriceInput) dishOrigPriceInput.value = item?.original_price != null ? String(item.original_price) : '';

    const badgeVal = String(item?.badge || '').trim();
    if (dishBadgeInput && dishBadgeCustomInput) {
      if (!badgeVal || DISH_BADGE_PRESETS.includes(badgeVal)) {
        dishBadgeInput.value = badgeVal;
        dishBadgeCustomInput.style.display = 'none';
        dishBadgeCustomInput.value = '';
      } else {
        dishBadgeInput.value = 'Custom';
        dishBadgeCustomInput.style.display = 'block';
        dishBadgeCustomInput.value = badgeVal;
      }
    }
    if (dishTimeInput) dishTimeInput.value = item?.time || '15 Min';
    if (dishCaloriesInput) dishCaloriesInput.value = item?.calories || '';
    if (dishSortInput) dishSortInput.value = item ? String(item.sort_order ?? 0) : String(state.dineInMenuItems.length + 1);
    if (dishShortDescInput) dishShortDescInput.value = item?.short_desc || '';
    if (dishDescInput) dishDescInput.value = item?.description || '';

    state.editingDishComboItems = Array.isArray(item?.combo_items)
      ? item.combo_items.map(x => (typeof x === 'string' ? x : (x?.name || x?.label || ''))).filter(Boolean)
      : [];
    if (dishComboItemsGroup) dishComboItemsGroup.style.display = dishIsComboInput?.checked ? 'block' : 'none';
    renderDishComboChips();

    state.editingDishVariants = Array.isArray(item?.variants)
      ? item.variants.map(v => ({ label: v?.label || v?.name || '', price: Number(v?.price) || 0 })).filter(v => v.label)
      : [];
    renderDishVariantsList();

    const addonLabels = Array.isArray(item?.addons)
      ? item.addons.map(a => (typeof a === 'string' ? a : (a?.label || a?.name || ''))).filter(Boolean).join(', ')
      : '';
    if (dishAddonsInput) dishAddonsInput.value = addonLabels;
    if (dishImageInput) dishImageInput.value = item?.image_url || '';
    syncDishPreview(item?.image_url || '');

    if (dishModalTitle) dishModalTitle.textContent = item ? `Edit "${item.name}"` : 'Add Dine-In Dish';
    if (btnDeleteDishModal) btnDeleteDishModal.style.display = item ? 'inline-flex' : 'none';

    modalDishBackdrop.classList.add('open');
    backNav?.pushStep?.('modal-di-dish', () => closeDishModal());
    setTimeout(() => dishNameInput?.focus(), 60);
  }

  function closeDishModal() {
    modalDishBackdrop?.classList.remove('open');
    backNav?.removeStep?.('modal-di-dish');
  }

  btnAddDish?.addEventListener('click', () => openDishModal(null));
  btnDishModalClose?.addEventListener('click', closeDishModal);
  btnCancelDish?.addEventListener('click', closeDishModal);

  dishIsComboInput?.addEventListener('change', () => {
    if (dishComboItemsGroup) dishComboItemsGroup.style.display = dishIsComboInput.checked ? 'block' : 'none';
  });
  dishHasPortionsInput?.addEventListener('change', () => {
    if (dishPortionsEditor) dishPortionsEditor.style.display = dishHasPortionsInput.checked ? 'block' : 'none';
  });
  dishBadgeInput?.addEventListener('change', () => {
    if (dishBadgeCustomInput) {
      dishBadgeCustomInput.style.display = dishBadgeInput.value === 'Custom' ? 'block' : 'none';
    }
  });
  dishNameInput?.addEventListener('blur', () => {
    if (!dishEditIdInput?.value && dishNameInput.value.trim()) {
      const catName = dishCategorySelect?.options[dishCategorySelect.selectedIndex]?.text || '';
      if (dishStationSelect) {
        dishStationSelect.value = inferKotStationFromDish(dishNameInput.value, catName);
      }
    }
  });

  function appendComboItemFromInput() {
    const val = dishComboItemInput?.value?.trim() || '';
    if (!val) return;
    state.editingDishComboItems.push(val);
    if (dishComboItemInput) dishComboItemInput.value = '';
    renderDishComboChips();
  }
  btnAddComboItem?.addEventListener('click', appendComboItemFromInput);
  dishComboItemInput?.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      appendComboItemFromInput();
    }
  });
  dishComboChipsList?.addEventListener('click', (e) => {
    const btn = e.target.closest('button[data-remove-combo-idx]');
    if (!btn) return;
    state.editingDishComboItems.splice(Number(btn.getAttribute('data-remove-combo-idx')), 1);
    renderDishComboChips();
  });

  btnAddVariant?.addEventListener('click', () => {
    state.editingDishVariants.push({ label: '', price: Number(dishPriceInput?.value || 0) || 0 });
    renderDishVariantsList();
  });
  btnPresetHalfFull?.addEventListener('click', () => {
    const full = Number(dishPriceInput?.value || 0) || 240;
    state.editingDishVariants = [
      { label: 'Half', price: Math.round(full * 0.6) },
      { label: 'Full', price: full }
    ];
    renderDishVariantsList();
  });
  dishVariantsList?.addEventListener('input', (e) => {
    const row = e.target.closest('.dish-variant-row[data-var-idx]');
    const idx = Number(row?.getAttribute('data-var-idx'));
    if (!row || !state.editingDishVariants[idx]) return;
    if (e.target.classList.contains('di-var-label')) state.editingDishVariants[idx].label = e.target.value;
    if (e.target.classList.contains('di-var-price')) state.editingDishVariants[idx].price = Number(e.target.value) || 0;
  });
  dishVariantsList?.addEventListener('click', (e) => {
    const btn = e.target.closest('button[data-remove-var-idx]');
    if (!btn) return;
    state.editingDishVariants.splice(Number(btn.getAttribute('data-remove-var-idx')), 1);
    renderDishVariantsList();
  });

  dishImageInput?.addEventListener('input', () => syncDishPreview(dishImageInput.value));
  btnClearDishImage?.addEventListener('click', () => {
    if (dishImageInput) dishImageInput.value = '';
    syncDishPreview('');
  });
  dishFileUpload?.addEventListener('change', (e) => {
    const file = e.target.files?.[0];
    if (file) {
      handleDineInImageUpload({
        file,
        folder: 'dishes',
        inputEl: dishImageInput,
        previewImgEl: dishPreviewImg,
        placeholderEl: dishEmptyPreview,
        statusEl: dishUploadStatus,
        modalEl: modalDishBackdrop,
        onKeySaved: (k) => { state.pendingDishR2Key = k; }
      });
    }
    e.target.value = '';
  });
  btnPasteDishImage?.addEventListener('click', () => {
    pasteImageFromClipboard((file) => handleDineInImageUpload({
      file,
      folder: 'dishes',
      inputEl: dishImageInput,
      previewImgEl: dishPreviewImg,
      placeholderEl: dishEmptyPreview,
      statusEl: dishUploadStatus,
      modalEl: modalDishBackdrop,
      onKeySaved: (k) => { state.pendingDishR2Key = k; }
    }));
  });

  // Ctrl+V paste support inside active Dine-In Category or Dish modals
  document.addEventListener('paste', (e) => {
    const clipFiles = e.clipboardData?.files;
    if (!clipFiles || clipFiles.length === 0) return;
    const file = Array.from(clipFiles).find(f => f.type?.startsWith('image/'));
    if (!file) return;
    if (modalDishBackdrop?.classList.contains('open')) {
      e.preventDefault();
      handleDineInImageUpload({
        file,
        folder: 'dishes',
        inputEl: dishImageInput,
        previewImgEl: dishPreviewImg,
        placeholderEl: dishEmptyPreview,
        statusEl: dishUploadStatus,
        modalEl: modalDishBackdrop,
        onKeySaved: (k) => { state.pendingDishR2Key = k; }
      });
    } else if (modalCatBackdrop?.classList.contains('open')) {
      e.preventDefault();
      handleDineInImageUpload({
        file,
        folder: 'categories',
        inputEl: catImageInput,
        previewImgEl: catImagePreview,
        placeholderEl: catFallbackEmoji,
        cleanIcon: true,
        modalEl: modalCatBackdrop,
        onKeySaved: (k) => { state.pendingCatR2Key = k; }
      });
    }
  });

  formDish?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const id = dishEditIdInput?.value?.trim() || null;
    const name = dishNameInput?.value?.trim() || '';
    if (!name) {
      showToast('Dish name is required.', 'warning');
      return;
    }

    const hasPortions = Boolean(dishHasPortionsInput?.checked);
    let portionVariants = null;
    let basePrice = Number(dishPriceInput?.value);

    if (hasPortions) {
      const halfPrice = Number(dishHalfPriceInput?.value);
      const fullPrice = Number(dishFullPriceInput?.value);
      if (!Number.isFinite(halfPrice) || halfPrice < 0 || !Number.isFinite(fullPrice) || fullPrice < 0) {
        showToast('Enter valid prices for both Half & Full portions.', 'warning');
        return;
      }
      const rawPv = {
        enabled: true,
        defaultPortion: dishDefaultPortionSelect?.value === 'half' ? 'half' : 'full',
        portions: [
          {
            key: 'half',
            label: 'Half',
            price: round2(halfPrice),
            originalPrice: dishHalfOrigPriceInput?.value ? round2(Number(dishHalfOrigPriceInput.value)) : null,
            inStock: dishHalfInstock ? dishHalfInstock.checked : true
          },
          {
            key: 'full',
            label: 'Full',
            price: round2(fullPrice),
            originalPrice: dishFullOrigPriceInput?.value ? round2(Number(dishFullOrigPriceInput.value)) : null,
            inStock: dishFullInstock ? dishFullInstock.checked : true
          }
        ]
      };
      portionVariants = typeof normalizePortionVariants === 'function'
        ? normalizePortionVariants(rawPv)
        : rawPv;
      if (!Number.isFinite(basePrice) || basePrice <= 0) {
        basePrice = rawPv.defaultPortion === 'half' ? halfPrice : fullPrice;
      }
    }

    if (!Number.isFinite(basePrice) || basePrice < 0) {
      showToast('Enter a valid Dine-In price.', 'warning');
      return;
    }

    const rawVariants = (state.editingDishVariants || [])
      .map(v => ({ label: String(v.label || '').trim(), price: round2(Number(v.price) || 0) }))
      .filter(v => v.label && v.price >= 0);

    const badge = dishBadgeInput?.value === 'Custom'
      ? (dishBadgeCustomInput?.value?.trim() || '')
      : (dishBadgeInput?.value || '');

    const isCombo = Boolean(dishIsComboInput?.checked);
    const comboItems = isCombo
      ? (typeof normalizeComboItems === 'function' ? normalizeComboItems(state.editingDishComboItems) : state.editingDishComboItems)
      : null;

    const addons = String(dishAddonsInput?.value || '')
      .split(',')
      .map(s => s.trim())
      .filter(Boolean);

    const diet = dishDietInput?.value === 'Non-Veg' ? 'Non-Veg' : 'Veg';
    const existingItem = id ? state.dineInMenuItems.find(i => String(i.id) === String(id)) : null;

    try {
      await callApi('save_dinein_item', {
        item: {
          id,
          category_id: dishCategorySelect?.value || null,
          name,
          description: dishDescInput?.value?.trim() || '',
          short_desc: dishShortDescInput?.value?.trim() || '',
          price: round2(basePrice),
          original_price: dishOrigPriceInput?.value ? round2(Number(dishOrigPriceInput.value)) : null,
          image_url: dishImageInput?.value?.trim() || '',
          r2_key: state.pendingDishR2Key || existingItem?.r2_key || '',
          is_veg: diet === 'Veg',
          diet,
          badge,
          time: dishTimeInput?.value?.trim() || '15 Min',
          calories: dishCaloriesInput?.value?.trim() || '',
          variants: rawVariants,
          portion_variants: portionVariants,
          addons,
          combo_items: comboItems,
          is_combo: isCombo,
          sort_order: Number(dishSortInput?.value || 0),
          kot_station: dishStationSelect?.value || 'Main Kitchen',
          is_available: dishAvailableInput ? dishAvailableInput.checked : true
        }
      });
      broadcastMutation('save_dinein_item');
      closeDishModal();
      await bootstrap(true);
      if (state.drawerTableId && drawerBackdrop?.classList.contains('open')) renderDrawerMenu();
      showToast(`✓ Saved "${name}" to Dine-In Menu`, 'success');
    } catch (err) {
      showToast(`⚠️ ${err?.message || 'Could not save Dine-In dish'}`, 'error');
    }
  });

  btnDeleteDishModal?.addEventListener('click', async () => {
    const id = dishEditIdInput?.value?.trim();
    const name = dishNameInput?.value?.trim() || 'dish';
    if (!id || !confirm(`Delete "${name}" from the Dine-In Menu? Online Delivery menu will NOT be affected.`)) return;
    try {
      await callApi('delete_dinein_item', { id });
      broadcastMutation('delete_dinein_item');
      closeDishModal();
      await bootstrap(true);
      showToast(`Deleted "${name}" from Dine-In Menu`, 'info');
    } catch (err) {
      showToast(`⚠️ ${err?.message || 'Could not delete dish'}`, 'error');
    }
  });

  // =========================================================================
  // VIEW 3: GST, CHARGES, UPI QR SETTINGS + LIVE THERMAL RECEIPT PREVIEW
  // =========================================================================
  function renderGstEditorChargesList() {
    if (!extraChargesList) return;
    const charges = state.draftChargeSettings.extra_charges || [];
    if (charges.length === 0) {
      extraChargesList.innerHTML = `<div style="font-size: 0.84rem; color: var(--kv-muted); padding: 8px 2px;">No custom charges added yet (e.g. A/C Hall Charge, Water Bottle).</div>`;
      return;
    }
    extraChargesList.innerHTML = charges.map((chg, idx) => `
      <div class="di-extra-charge-row" data-charge-idx="${idx}">
        <input type="text" class="di-chg-label" value="${escapeHtml(chg.label)}" placeholder="Charge label (e.g. A/C Hall)" maxlength="60">
        <select class="di-chg-type" aria-label="Charge type">
          <option value="flat" ${chg.type === 'flat' ? 'selected' : ''}>₹ Flat</option>
          <option value="percent" ${chg.type === 'percent' ? 'selected' : ''}>% Rate</option>
        </select>
        <input type="number" class="di-chg-value" min="0" step="0.5" value="${chg.value}" aria-label="Charge amount">
        <label class="di-checkbox-label" title="Apply GST on this extra charge">
          <input type="checkbox" class="di-chg-taxable" ${chg.taxable ? 'checked' : ''}>
          <span>Taxable</span>
        </label>
        <label class="dinein-toggle-switch" title="Active">
          <input type="checkbox" class="di-chg-enabled" ${chg.enabled ? 'checked' : ''}>
          <span class="dinein-toggle-track"><span class="dinein-toggle-knob"></span></span>
        </label>
        <button type="button" class="di-icon-btn" data-action="remove-charge" title="Delete charge">
          <i class="fa-solid fa-trash"></i>
        </button>
      </div>
    `).join('');
  }

  function syncGstEditorInputs() {
    const s = state.draftChargeSettings;
    if (gstEnabledInput) gstEnabledInput.checked = Boolean(s.gst_enabled);
    if (gstSchemeSelect) gstSchemeSelect.value = s.gst_scheme === 'none' ? 'custom' : s.gst_scheme;
    if (gstModeGroup) {
      gstModeGroup.querySelectorAll('.di-seg-btn').forEach(b => {
        b.classList.toggle('active', b.getAttribute('data-gst-mode') === s.gst_mode);
      });
    }
    if (cgstInput) cgstInput.value = String(s.cgst_percent);
    if (sgstInput) sgstInput.value = String(s.sgst_percent);
    if (gstinInput) gstinInput.value = s.gstin || '';
    if (fssaiInput) fssaiInput.value = s.fssai_number || '';
    if (sacCodeInput) sacCodeInput.value = s.sac_code || '996331';
    if (invoicePrefixInput) invoicePrefixInput.value = s.invoice_prefix || 'SMM-DIN-';
    if (scEnabledInput) scEnabledInput.checked = Boolean(s.service_charge_enabled);
    if (scPercentInput) scPercentInput.value = String(s.service_charge_percent);
    if (scRemovableInput) scRemovableInput.checked = Boolean(s.service_charge_removable);
    if (autoRoundOffInput) autoRoundOffInput.checked = Boolean(s.auto_round_off);
    if (qrEnabledInput) qrEnabledInput.checked = s.qr_enabled_on_bill !== false;
    if (upiIdInput) upiIdInput.value = s.upi_id || '';
    if (upiPayeeNameInput) upiPayeeNameInput.value = s.upi_payee_name || 'SMM Taj Imperia';
    if (billFooterNoteInput) billFooterNoteInput.value = s.bill_footer_note || 'Thank you for dining with us!';
    renderGstEditorChargesList();
    renderLiveBillPreview();
  }

  function buildThermalReceiptHtml(items, settings, bill, meta = {}) {
    const prefix = settings.invoice_prefix || 'SMM-DIN-';
    const invNo = meta.invoiceNumber || `${prefix}0001`;
    const tableLabel = meta.tableLabel || 'AC-2';
    const dateStr = meta.dateStr || new Date().toLocaleString('en-IN', { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });
    const consolidated = formatConsolidatedBillItems((items || []).filter(i => !i.is_voided));
    const rowsHtml = consolidated.map(it => `
      <div class="di-rcpt-row">
        <span>${Number(it.qty) || 1}x ${escapeHtml(it.item_name)}</span>
        <span>${formatRs(it.line_total, true)}</span>
      </div>
    `).join('');

    const extrasHtml = (bill.extraChargesBreakdown || []).map(chg => `
      <div class="di-rcpt-row">
        <span>${escapeHtml(chg.label)}${chg.type === 'percent' ? ` (${chg.rateOrFlat}%)` : ''}${chg.taxable && bill.gstActive ? ' *' : ''}</span>
        <span>${formatRs(chg.amount, true)}</span>
      </div>
    `).join('');

    const upiUri = settings.qr_enabled_on_bill !== false
      ? buildUpiPaymentUri({
          upiId: settings.upi_id,
          payeeName: settings.upi_payee_name,
          amount: bill.grandTotal,
          invoiceNumber: invNo,
          tableLabel
        })
      : '';
    const cachedQr = upiUri ? (meta.qrDataUrl || state.qrDataUrlCache.get(upiUri) || '') : '';
    const qrHtml = settings.qr_enabled_on_bill === false
      ? ''
      : (upiUri
          ? `
            <div class="di-rcpt-divider"></div>
            <div class="di-rcpt-qr-box">
              <div class="di-rcpt-qr-placeholder" data-qr-upi="${escapeHtml(upiUri)}">
                ${cachedQr ? `<img class="di-rcpt-qr-img" src="${escapeHtml(cachedQr)}" alt="UPI Payment QR">` : `<div style="font-size:11px; color:#71717A; padding:12px 0;">Generating UPI QR...</div>`}
              </div>
              <div class="di-rcpt-qr-caption">Scan to Pay ${formatRs(bill.grandTotal, !settings.auto_round_off)} via GPay / PhonePe / Paytm</div>
            </div>
          `
          : `
            <div class="di-rcpt-divider"></div>
            <div class="di-rcpt-qr-box">
              <button type="button" class="di-rcpt-qr-setup-link" data-action="goto-gst-upi">Set UPI ID in GST &amp; Charges to show QR</button>
            </div>
          `);

    return `
      <div class="di-rcpt-center">
        <div class="di-rcpt-brand">SMM TAJ IMPERIA</div>
        <div>Ramanagara &bull; Dine-In Counter</div>
        ${settings.gstin ? `<div>GSTIN: ${escapeHtml(settings.gstin)}</div>` : ''}
        ${settings.fssai_number ? `<div>FSSAI: ${escapeHtml(settings.fssai_number)}</div>` : ''}
        ${settings.sac_code ? `<div>SAC: ${escapeHtml(settings.sac_code)}</div>` : ''}
      </div>
      <div class="di-rcpt-divider"></div>
      <div class="di-rcpt-center di-rcpt-title">${escapeHtml(bill.documentTitle)}</div>
      <div class="di-rcpt-row" style="margin-top:4px;"><span>Inv: ${escapeHtml(invNo)}</span><span>Table: ${escapeHtml(tableLabel)}</span></div>
      <div style="font-size:11px; color:#52525B;">${escapeHtml(dateStr)}</div>
      <div class="di-rcpt-divider"></div>
      ${rowsHtml}
      <div class="di-rcpt-divider"></div>
      ${bill.isInclusive
        ? `<div class="di-rcpt-row"><span>Item Total (Incl. GST)</span><span>${formatRs(bill.rawItemsTotal, true)}</span></div>
           ${bill.discountAmount > 0 ? `<div class="di-rcpt-row"><span>Discount</span><span>-${formatRs(bill.discountAmount, true)}</span></div>` : ''}
           <div class="di-rcpt-row"><span>Taxable Value</span><span>${formatRs(bill.taxableValue, true)}</span></div>`
        : `<div class="di-rcpt-row"><span>Items Gross</span><span>${formatRs(bill.rawItemsTotal, true)}</span></div>
           ${bill.discountAmount > 0 ? `<div class="di-rcpt-row"><span>Discount</span><span>-${formatRs(bill.discountAmount, true)}</span></div>` : ''}
           <div class="di-rcpt-row"><span>Item Subtotal</span><span>${formatRs(bill.subtotal, true)}</span></div>`
      }
      ${bill.serviceChargeApplied ? `<div class="di-rcpt-row"><span>Service Charge (${settings.service_charge_percent}%)</span><span>${formatRs(bill.serviceCharge, true)}</span></div>` : ''}
      ${extrasHtml}
      ${bill.gstActive ? `
        <div class="di-rcpt-row"><span>CGST (${bill.cgstRate}%${bill.isInclusive ? ' incl.' : ''})</span><span>${formatRs(bill.cgst, true)}</span></div>
        <div class="di-rcpt-row"><span>SGST (${bill.sgstRate}%${bill.isInclusive ? ' incl.' : ''})</span><span>${formatRs(bill.sgst, true)}</span></div>
      ` : `<div class="di-rcpt-row"><span>Tax (${settings.gst_scheme === 'composition' ? 'Composition 0%' : 'GST Off'})</span><span>₹0.00</span></div>`}
      ${settings.auto_round_off ? `<div class="di-rcpt-row"><span>Round Off</span><span>${bill.roundOff >= 0 ? '+' : ''}${bill.roundOff.toFixed(2)}</span></div>` : ''}
      <div class="di-rcpt-divider"></div>
      <div class="di-rcpt-row di-rcpt-total">
        <span>GRAND TOTAL</span>
        <span>${formatRs(bill.grandTotal, !settings.auto_round_off)}</span>
      </div>
      ${meta.paymentMode ? `<div class="di-rcpt-row" style="font-size:11px; margin-top:4px;"><span>Payment</span><span>${escapeHtml(String(meta.paymentMode).toUpperCase())}</span></div>` : ''}
      ${qrHtml}
      <div class="di-rcpt-divider"></div>
      <div class="di-rcpt-center" style="font-size:11px; color:#52525B;">
        ${bill.isBillOfSupply ? 'Composition Taxable Person / Exempt Supply<br>' : ''}${escapeHtml(settings.bill_footer_note || 'Thank you for dining with us!')}
      </div>
    `;
  }

  function renderLiveBillPreview() {
    if (!liveBillPreview) return;
    const settings = sanitizeDineInChargeSettings(state.draftChargeSettings);
    const bill = calculateDineInBill(SAMPLE_PREVIEW_ITEMS, settings);
    liveBillPreview.innerHTML = buildThermalReceiptHtml(SAMPLE_PREVIEW_ITEMS, settings, bill, {
      invoiceNumber: `${settings.invoice_prefix || 'SMM-DIN-'}0001`,
      tableLabel: 'AC-2'
    });
    hydrateQrPlaceholders(liveBillPreview);
  }

  function renderGstView() {
    syncGstEditorInputs();
  }

  function updateDraftFromGstInputs(sourceField = '') {
    state.chargeSettingsDirty = true;
    const d = { ...state.draftChargeSettings };
    d.gst_enabled = gstEnabledInput ? gstEnabledInput.checked : d.gst_enabled;

    if (sourceField === 'scheme' && gstSchemeSelect) {
      d.gst_scheme = gstSchemeSelect.value;
      const preset = DINE_IN_GST_SCHEMES[d.gst_scheme];
      if (preset && d.gst_scheme !== 'custom') {
        d.cgst_percent = preset.cgstPercent;
        d.sgst_percent = preset.sgstPercent;
        if (cgstInput) cgstInput.value = String(d.cgst_percent);
        if (sgstInput) sgstInput.value = String(d.sgst_percent);
      }
    } else if (sourceField === 'rate') {
      d.cgst_percent = Number(cgstInput?.value || 0);
      d.sgst_percent = Number(sgstInput?.value || 0);
      d.gst_scheme = 'custom';
      if (gstSchemeSelect) gstSchemeSelect.value = 'custom';
    } else {
      if (gstSchemeSelect) d.gst_scheme = gstSchemeSelect.value;
      if (cgstInput) d.cgst_percent = Number(cgstInput.value || 0);
      if (sgstInput) d.sgst_percent = Number(sgstInput.value || 0);
    }

    if (gstinInput) d.gstin = gstinInput.value.toUpperCase();
    if (fssaiInput) d.fssai_number = fssaiInput.value;
    if (sacCodeInput) d.sac_code = sacCodeInput.value;
    if (invoicePrefixInput) d.invoice_prefix = invoicePrefixInput.value;
    if (scEnabledInput) d.service_charge_enabled = scEnabledInput.checked;
    if (scPercentInput) d.service_charge_percent = Number(scPercentInput.value || 0);
    if (scRemovableInput) d.service_charge_removable = scRemovableInput.checked;
    if (autoRoundOffInput) d.auto_round_off = autoRoundOffInput.checked;
    if (qrEnabledInput) d.qr_enabled_on_bill = qrEnabledInput.checked;
    if (upiIdInput) d.upi_id = upiIdInput.value;
    if (upiPayeeNameInput) d.upi_payee_name = upiPayeeNameInput.value;
    if (billFooterNoteInput) d.bill_footer_note = billFooterNoteInput.value;

    state.draftChargeSettings = sanitizeDineInChargeSettings(d);
    renderLiveBillPreview();
  }

  [gstEnabledInput, scEnabledInput, scRemovableInput, autoRoundOffInput, qrEnabledInput].forEach(el => {
    el?.addEventListener('change', () => updateDraftFromGstInputs());
  });
  gstSchemeSelect?.addEventListener('change', () => updateDraftFromGstInputs('scheme'));
  [cgstInput, sgstInput].forEach(el => el?.addEventListener('input', () => updateDraftFromGstInputs('rate')));
  [gstinInput, fssaiInput, sacCodeInput, invoicePrefixInput, scPercentInput, upiIdInput, upiPayeeNameInput, billFooterNoteInput].forEach(el => {
    el?.addEventListener('input', () => updateDraftFromGstInputs());
  });

  gstModeGroup?.addEventListener('click', (e) => {
    const btn = e.target.closest('.di-seg-btn[data-gst-mode]');
    if (!btn) return;
    state.chargeSettingsDirty = true;
    state.draftChargeSettings.gst_mode = btn.getAttribute('data-gst-mode') === 'inclusive' ? 'inclusive' : 'exclusive';
    gstModeGroup.querySelectorAll('.di-seg-btn').forEach(b => b.classList.toggle('active', b === btn));
    renderLiveBillPreview();
  });

  btnAddExtraCharge?.addEventListener('click', () => {
    state.chargeSettingsDirty = true;
    const list = [...(state.draftChargeSettings.extra_charges || [])];
    list.push({
      id: `chg_${Date.now().toString(36)}`,
      label: list.length === 0 ? 'A/C Hall Charge' : 'Cover Charge',
      type: 'flat',
      value: 50,
      taxable: true,
      enabled: true
    });
    state.draftChargeSettings = { ...state.draftChargeSettings, extra_charges: list };
    renderGstEditorChargesList();
    renderLiveBillPreview();
  });

  extraChargesList?.addEventListener('input', (e) => {
    const row = e.target.closest('.di-extra-charge-row[data-charge-idx]');
    const idx = Number(row?.getAttribute('data-charge-idx'));
    const list = [...(state.draftChargeSettings.extra_charges || [])];
    if (!list[idx]) return;
    state.chargeSettingsDirty = true;
    const cur = { ...list[idx] };
    if (e.target.classList.contains('di-chg-label')) cur.label = e.target.value;
    if (e.target.classList.contains('di-chg-value')) cur.value = Math.max(0, Number(e.target.value) || 0);
    list[idx] = cur;
    state.draftChargeSettings.extra_charges = list;
    renderLiveBillPreview();
  });

  extraChargesList?.addEventListener('change', (e) => {
    const row = e.target.closest('.di-extra-charge-row[data-charge-idx]');
    const idx = Number(row?.getAttribute('data-charge-idx'));
    const list = [...(state.draftChargeSettings.extra_charges || [])];
    if (!list[idx]) return;
    state.chargeSettingsDirty = true;
    const cur = { ...list[idx] };
    if (e.target.classList.contains('di-chg-type')) cur.type = e.target.value === 'percent' ? 'percent' : 'flat';
    if (e.target.classList.contains('di-chg-taxable')) cur.taxable = Boolean(e.target.checked);
    if (e.target.classList.contains('di-chg-enabled')) cur.enabled = Boolean(e.target.checked);
    list[idx] = cur;
    state.draftChargeSettings.extra_charges = list;
    renderLiveBillPreview();
  });

  extraChargesList?.addEventListener('click', (e) => {
    const delBtn = e.target.closest('button[data-action="remove-charge"]');
    if (!delBtn) return;
    const idx = Number(delBtn.closest('.di-extra-charge-row[data-charge-idx]')?.getAttribute('data-charge-idx'));
    state.chargeSettingsDirty = true;
    const list = [...(state.draftChargeSettings.extra_charges || [])];
    list.splice(idx, 1);
    state.draftChargeSettings.extra_charges = list;
    renderGstEditorChargesList();
    renderLiveBillPreview();
  });

  async function saveChargeSettings() {
    try {
      const clean = sanitizeDineInChargeSettings(state.draftChargeSettings);
      const res = await callApi('save_charge_settings', { settings: clean });
      state.chargeSettings = sanitizeDineInChargeSettings(res?.settings || clean);
      state.draftChargeSettings = sanitizeDineInChargeSettings(state.chargeSettings);
      state.chargeSettingsDirty = false;
      broadcastMutation('save_charge_settings');
      await bootstrap(true);
      showToast('✓ GST, Charges & UPI QR settings saved!', 'success');
    } catch (err) {
      showToast(`⚠️ ${err?.message || 'Could not save GST & Charges'}`, 'error');
    }
  }

  btnSaveGst?.addEventListener('click', saveChargeSettings);
  btnSaveGstTop?.addEventListener('click', saveChargeSettings);

  // =========================================================================
  // 80MM THERMAL RECEIPT + DYNAMIC UPI QR MODAL & PRINT ENGINE
  // =========================================================================
  async function printReceiptHtml({ items, settings, bill, meta }) {
    const printArea = document.getElementById('kot-print-area');
    if (!printArea) return;
    const upiUri = settings.qr_enabled_on_bill !== false
      ? buildUpiPaymentUri({
          upiId: settings.upi_id,
          payeeName: settings.upi_payee_name,
          amount: bill.grandTotal,
          invoiceNumber: meta.invoiceNumber,
          tableLabel: meta.tableLabel
        })
      : '';
    const qrDataUrl = upiUri ? await ensureQrDataUrl(upiUri) : '';
    printArea.innerHTML = buildThermalReceiptHtml(items, settings, bill, { ...meta, qrDataUrl });
    window.print();
  }

  async function openReceiptModal({ session, items, bill, settings }) {
    if (!modalReceiptBackdrop || !receiptModalBody) return;
    const prefix = settings.invoice_prefix || 'SMM-DIN-';
    const invNo = session?.invoice_number || `${prefix}DRAFT`;
    const tableLabel = session?.table_label || 'Table';
    const dateStr = new Date(session?.billed_at || session?.settled_at || session?.created_at || Date.now())
      .toLocaleString('en-IN', { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });
    const meta = {
      invoiceNumber: invNo,
      tableLabel,
      dateStr,
      paymentMode: session?.status === 'settled' ? session.payment_mode : ''
    };
    const upiUri = settings.qr_enabled_on_bill !== false
      ? buildUpiPaymentUri({
          upiId: settings.upi_id,
          payeeName: settings.upi_payee_name,
          amount: bill.grandTotal,
          invoiceNumber: invNo,
          tableLabel
        })
      : '';
    const qrDataUrl = upiUri ? await ensureQrDataUrl(upiUri) : '';
    state.activeReceiptData = { items, settings, bill, meta: { ...meta, qrDataUrl } };

    if (receiptModalTitle) receiptModalTitle.textContent = `${bill.documentTitle} · ${invNo}`;
    if (receiptModalSub) receiptModalSub.textContent = `Table ${tableLabel} • ${dateStr}`;
    receiptModalBody.innerHTML = buildThermalReceiptHtml(items, settings, bill, state.activeReceiptData.meta);

    modalReceiptBackdrop.classList.add('open');
    backNav?.pushStep?.('modal-di-receipt', () => closeReceiptModal());
  }

  function closeReceiptModal() {
    modalReceiptBackdrop?.classList.remove('open');
    backNav?.removeStep?.('modal-di-receipt');
  }

  btnReceiptModalClose?.addEventListener('click', closeReceiptModal);
  btnCloseReceiptFooter?.addEventListener('click', closeReceiptModal);
  btnPrintReceipt?.addEventListener('click', () => {
    if (state.activeReceiptData) printReceiptHtml(state.activeReceiptData);
  });

  receiptModalBody?.addEventListener('click', (e) => {
    if (e.target.closest('[data-action="goto-gst-upi"]')) {
      closeReceiptModal();
      switchDineInView('view-dinein-gst');
      setTimeout(() => upiIdInput?.focus(), 100);
    }
  });
  liveBillPreview?.addEventListener('click', (e) => {
    if (e.target.closest('[data-action="goto-gst-upi"]')) {
      upiIdInput?.focus();
    }
  });

  btnCopyWhatsapp?.addEventListener('click', async () => {
    const rec = state.activeReceiptData;
    if (!rec) return;
    const consolidated = formatConsolidatedBillItems(rec.items);
    const lines = [
      `*SMM Taj Imperia — ${rec.bill.documentTitle}*`,
      `Invoice: ${rec.meta.invoiceNumber} | Table: ${rec.meta.tableLabel}`,
      `${rec.meta.dateStr}`,
      '------------------------',
      ...consolidated.map(i => `${i.qty}x ${i.item_name} — ${formatRs(i.line_total, true)}`),
      '------------------------',
      `Subtotal: ${formatRs(rec.bill.subtotal, true)}`
    ];
    if (rec.bill.discountAmount > 0) lines.push(`Discount: -${formatRs(rec.bill.discountAmount, true)}`);
    if (rec.bill.serviceChargeApplied) lines.push(`Service Charge: ${formatRs(rec.bill.serviceCharge, true)}`);
    if (rec.bill.gstActive) {
      lines.push(`CGST (${rec.bill.cgstRate}%): ${formatRs(rec.bill.cgst, true)}`);
      lines.push(`SGST (${rec.bill.sgstRate}%): ${formatRs(rec.bill.sgst, true)}`);
    }
    lines.push(`*GRAND TOTAL: ${formatRs(rec.bill.grandTotal, !rec.settings.auto_round_off)}*`);
    if (rec.settings.bill_footer_note) lines.push(`\n${rec.settings.bill_footer_note}`);
    try {
      await navigator.clipboard.writeText(lines.join('\n'));
      showToast('✓ Bill summary copied for WhatsApp!', 'success');
    } catch {
      showToast('Clipboard permission unavailable in browser.', 'warning');
    }
  });

  // =========================================================================
  // VIEW 4: BILL IT (CASHIER CHECKOUT DESK & SETTLED INVOICES LOG)
  // =========================================================================
  function getActiveBillingEntries() {
    const secById = new Map((state.sections || []).map(s => [String(s.id), s]));
    const list = [];
    for (const tbl of state.tables || []) {
      if (!tbl || tbl.is_active === false) continue;
      if (tbl.status !== 'occupied' && tbl.status !== 'billed') continue;
      const ses = getSessionForTable(tbl);
      if (!ses || !['open', 'billed'].includes(ses.status)) continue;
      const sesItems = getItemsForSession(ses.id).filter(i => !i.is_voided);
      const sesBatches = getBatchesForSession(ses.id);
      const bill = calculateDineInBill(sesItems, state.chargeSettings, {
        serviceChargeWaived: Boolean(ses.service_charge_removed || ses.service_charge_waived),
        discountAmount: Number(ses.discount_amount || 0)
      });
      list.push({
        table: tbl,
        section: secById.get(String(tbl.section_id)) || null,
        session: ses,
        items: sesItems,
        batches: sesBatches,
        bill
      });
    }
    return list;
  }

  function selectBillTable(tableId) {
    state.billSelectedTableId = tableId;
    const entry = getActiveBillingEntries().find(e => e.table.id === tableId);
    if (entry) {
      state.billDiscountType = 'flat';
      state.billDiscountValue = Number(entry.session.discount_amount || 0);
      state.billDiscountReason = String(entry.session.discount_reason || '');
      state.billRemoveSc = Boolean(entry.session.service_charge_removed || entry.session.service_charge_waived);
      if (billDiscountType) billDiscountType.value = 'flat';
      if (billDiscountValue) billDiscountValue.value = String(state.billDiscountValue);
      if (billDiscountReason) billDiscountReason.value = state.billDiscountReason;
      if (billRemoveScInput) billRemoveScInput.checked = state.billRemoveSc;
    }
    renderBillSelectedPanel();
    renderBillTableList();
  }

  function getSelectedBillPreview() {
    const entry = getActiveBillingEntries().find(e => e.table.id === state.billSelectedTableId);
    if (!entry) return null;
    const bill = calculateDineInBill(entry.items, state.chargeSettings, {
      serviceChargeWaived: state.billRemoveSc,
      discountType: state.billDiscountType,
      discountValue: Number(state.billDiscountValue) || 0
    });
    return { ...entry, liveBill: bill };
  }

  function updateBillSplitCheck(grandTotal) {
    if (!billSplitCheck) return;
    const total = round2((Number(state.billSplitCash) || 0) + (Number(state.billSplitUpi) || 0));
    const diff = round2(grandTotal - total);
    if (Math.abs(diff) <= 0.01) {
      billSplitCheck.textContent = `✓ Split matches ${formatRs(grandTotal)}`;
      billSplitCheck.classList.remove('is-mismatch');
    } else {
      billSplitCheck.textContent = `Remaining: ${formatRs(diff, true)} to match ${formatRs(grandTotal)}`;
      billSplitCheck.classList.add('is-mismatch');
    }
  }

  function renderBillTotalsOnly() {
    const selected = getSelectedBillPreview();
    if (!selected || !billTotalsBox) return;
    const bill = selected.liveBill;
    const s = state.chargeSettings;
    billTotalsBox.innerHTML = `
      <div class="di-bill-tot-line"><span>Items Total</span><span>${formatRs(bill.rawItemsTotal, true)}</span></div>
      ${bill.discountAmount > 0 ? `<div class="di-bill-tot-line" style="color:#059669; font-weight:700;"><span>Discount${state.billDiscountType === 'percent' ? ` (${state.billDiscountValue}%)` : ''}</span><span>-${formatRs(bill.discountAmount, true)}</span></div>` : ''}
      ${bill.isInclusive ? `<div class="di-bill-tot-line"><span>Taxable Value</span><span>${formatRs(bill.taxableValue, true)}</span></div>` : `<div class="di-bill-tot-line"><span>Net Subtotal</span><span>${formatRs(bill.subtotal, true)}</span></div>`}
      ${s.service_charge_enabled ? `<div class="di-bill-tot-line"><span>Service Charge (${s.service_charge_percent}%)${bill.serviceChargeWaived ? ' (Removed)' : ''}</span><span>${formatRs(bill.serviceCharge, true)}</span></div>` : ''}
      ${(bill.extraChargesBreakdown || []).map(c => `<div class="di-bill-tot-line"><span>${escapeHtml(c.label)}</span><span>${formatRs(c.amount, true)}</span></div>`).join('')}
      ${bill.gstActive ? `
        <div class="di-bill-tot-line"><span>CGST (${bill.cgstRate}%)</span><span>${formatRs(bill.cgst, true)}</span></div>
        <div class="di-bill-tot-line"><span>SGST (${bill.sgstRate}%)</span><span>${formatRs(bill.sgst, true)}</span></div>
      ` : `<div class="di-bill-tot-line"><span>GST (${s.gst_scheme === 'composition' ? 'Composition' : 'Off'})</span><span>₹0.00</span></div>`}
      ${s.auto_round_off ? `<div class="di-bill-tot-line"><span>Round Off</span><span>${bill.roundOff >= 0 ? '+' : ''}${bill.roundOff.toFixed(2)}</span></div>` : ''}
      <div class="di-bill-tot-grand"><span>Grand Total</span><span>${formatRs(bill.grandTotal, !s.auto_round_off)}</span></div>
    `;
    if (state.billPayMode === 'split') updateBillSplitCheck(bill.grandTotal);
  }

  function renderBillSelectedPanel() {
    const selected = getSelectedBillPreview();
    if (!billEmptySelection || !billSelectedWrap) return;
    if (!selected) {
      billEmptySelection.style.display = 'block';
      billSelectedWrap.style.display = 'none';
      return;
    }
    billEmptySelection.style.display = 'none';
    billSelectedWrap.style.display = 'block';

    const { table, section, session, items, batches, liveBill } = selected;
    if (billSelectedTableLabel) billSelectedTableLabel.textContent = `Table ${table.table_number}`;
    if (billSelectedStatus) {
      billSelectedStatus.textContent = table.status === 'billed' ? 'Bill Printed' : 'Running';
      billSelectedStatus.className = `di-bill-status-badge ${table.status === 'billed' ? 'is-billed' : 'is-open'}`;
    }
    if (billSelectedInvoice) {
      if (session.invoice_number) {
        billSelectedInvoice.textContent = session.invoice_number;
        billSelectedInvoice.style.display = 'inline-flex';
      } else {
        billSelectedInvoice.style.display = 'none';
      }
    }
    if (billSelectedMeta) {
      const itemCount = items.reduce((s, it) => s + (Number(it.qty) || 1), 0);
      billSelectedMeta.textContent = `${section?.name || 'Floor'} • Seated ${formatElapsedLabel(session.created_at)} • ${itemCount} item${itemCount === 1 ? '' : 's'} across ${batches.length} KOT${batches.length === 1 ? '' : 's'}`;
    }
    if (btnBillToggleRounds) {
      btnBillToggleRounds.innerHTML = state.billShowRounds
        ? `<i class="fa-solid fa-compress"></i> Consolidated View`
        : `<i class="fa-solid fa-layer-group"></i> View by KOT Rounds`;
    }

    if (billItemsBox) {
      if (items.length === 0) {
        billItemsBox.innerHTML = `<div style="font-size:0.84rem; color:var(--kv-muted); padding:10px;">No KOT items on this table yet.</div>`;
      } else if (state.billShowRounds) {
        billItemsBox.innerHTML = batches.map((b, i) => {
          const bItems = items.filter(it => it.kot_batch_id === b.id);
          if (bItems.length === 0) return '';
          return `
            <div class="di-bill-round-group">
              <div class="di-bill-round-title">Round ${i + 1} · KOT #${escapeHtml(b.kot_number || '—')} (${escapeHtml(b.station)})</div>
              ${bItems.map(it => `
                <div class="di-bill-item-row">
                  <span><strong>${Number(it.qty) || 1}×</strong> ${escapeHtml(it.item_name)}</span>
                  <div style="display:flex; align-items:center; gap:8px;">
                    <strong>${formatRs((Number(it.unit_price) || 0) * (Number(it.qty) || 1), true)}</strong>
                    <button type="button" class="di-void-trigger-btn" data-bill-void-item-id="${escapeHtml(it.id)}" title="Void / Cancel Dish">Void</button>
                  </div>
                </div>
              `).join('')}
            </div>
          `;
        }).join('');
      } else {
        const consolidated = formatConsolidatedBillItems(items);
        billItemsBox.innerHTML = consolidated.map(it => {
          const matchingRows = items.filter(raw => (
            String(raw.item_name || '').trim().toLowerCase() === it.item_name.toLowerCase() &&
            round2(Number(raw.unit_price) || 0) === round2(Number(it.unit_price) || 0)
          ));
          const latestRow = matchingRows[matchingRows.length - 1] || matchingRows[0];
          return `
            <div class="di-bill-item-row">
              <span><strong>${it.qty}×</strong> ${escapeHtml(it.item_name)}${it.notes ? ` <em style="color:var(--kv-muted);">(${escapeHtml(it.notes)})</em>` : ''}</span>
              <div style="display:flex; align-items:center; gap:8px;">
                <strong>${formatRs(it.line_total, true)}</strong>
                ${latestRow ? `<button type="button" class="di-void-trigger-btn" data-bill-void-item-id="${escapeHtml(latestRow.id)}" title="Void / Cancel Dish">Void</button>` : ''}
              </div>
            </div>
          `;
        }).join('');
      }
    }

    const canWaiveSc = Boolean(state.chargeSettings.service_charge_enabled && state.chargeSettings.service_charge_removable);
    if (billScWaiveRow) billScWaiveRow.style.display = canWaiveSc ? 'flex' : 'none';
    if (billRemoveScInput) billRemoveScInput.checked = state.billRemoveSc;

    if (billPayModes) {
      billPayModes.querySelectorAll('.di-pay-mode-btn').forEach(b => {
        b.classList.toggle('active', b.getAttribute('data-pay-mode') === state.billPayMode);
      });
    }
    if (billSplitWrap) {
      billSplitWrap.style.display = state.billPayMode === 'split' ? 'grid' : 'none';
    }

    renderBillTotalsOnly();

    const hasItems = items.length > 0 && !state.isSubmittingAction;
    if (btnFireBillQr) btnFireBillQr.disabled = !hasItems;
    if (btnMarkPaid) btnMarkPaid.disabled = !hasItems;
  }

  function matchesBillTableQuery(entry, rawQuery) {
    const q = String(rawQuery || '').trim().toLowerCase();
    if (!q) return true;
    const tblNum = String(entry.table.table_number || '').toLowerCase();
    const secName = String(entry.section?.name || '').toLowerCase();
    if (tblNum.includes(q) || secName.includes(q)) return true;
    if (/^\d+$/.test(q)) {
      const normalized = tblNum.replace(/[^0-9]/g, '');
      return normalized === q || tblNum.endsWith(q);
    }
    return false;
  }

  function renderBillTableList() {
    if (!billTableList) return;
    const entries = getActiveBillingEntries();
    if (billActiveTabCount) billActiveTabCount.textContent = String(entries.length);

    if (billStatusPills) {
      billStatusPills.querySelectorAll('.di-pill').forEach(b => {
        b.classList.toggle('active', b.getAttribute('data-bill-filter') === state.billStatusFilter);
      });
    }

    const filtered = entries.filter(e => {
      if (state.billStatusFilter !== 'all' && e.session.status !== state.billStatusFilter) return false;
      return matchesBillTableQuery(e, state.billTableSearch);
    });

    if (filtered.length === 0) {
      billTableList.innerHTML = `<div style="padding: 28px 16px; text-align: center; color: var(--kv-muted); font-size: 0.88rem;">${entries.length === 0 ? 'All tables are currently settled and free.' : 'No active tables match your search.'}</div>`;
      return;
    }

    billTableList.innerHTML = filtered.map(e => {
      const isSelected = e.table.id === state.billSelectedTableId;
      const itemCount = e.items.reduce((sum, it) => sum + (Number(it.qty) || 1), 0);
      return `
        <button type="button" class="di-bill-table-card ${isSelected ? 'is-selected' : ''}" data-bill-table-id="${escapeHtml(e.table.id)}">
          <div>
            <div>
              <span class="di-bill-table-title">${escapeHtml(e.table.table_number)}</span>
              <span class="di-bill-section-chip">${escapeHtml(e.section?.name || 'Floor')}</span>
            </div>
            <div style="margin-top: 5px; display: flex; align-items: center; gap: 8px; font-size: 0.78rem; color: var(--kv-muted);">
              <span class="di-bill-status-badge ${e.table.status === 'billed' ? 'is-billed' : 'is-open'}">${e.table.status === 'billed' ? 'Bill Printed' : 'Running'}</span>
              <span class="di-elapsed-label" data-created-at="${escapeHtml(e.session.created_at || '')}">⏱ ${formatElapsedLabel(e.session.created_at)}</span>
              <span>${itemCount} item${itemCount === 1 ? '' : 's'}</span>
            </div>
          </div>
          <div style="text-align: right;">
            <strong style="font-size: 1.05rem;">${formatRs(e.bill.grandTotal)}</strong>
            ${e.session.invoice_number ? `<div style="font-size:0.72rem; color:var(--kv-muted);">${escapeHtml(e.session.invoice_number)}</div>` : ''}
          </div>
        </button>
      `;
    }).join('');
  }

  function computeSettledBreakdown(sessions = []) {
    let total = 0;
    let cash = 0;
    let upi = 0;
    let card = 0;
    for (const s of sessions) {
      const g = Number(s?.grand_total) || 0;
      total += g;
      const mode = String(s?.payment_mode || 'cash').toLowerCase();
      if (mode === 'upi') upi += g;
      else if (mode === 'card') card += g;
      else if (mode === 'split') {
        const sp = s.payment_split || s.payment_details || {};
        cash += Number(sp.cash ?? sp.cashAmount ?? 0) || 0;
        upi += Number(sp.upi ?? sp.upiAmount ?? 0) || 0;
      } else {
        cash += g;
      }
    }
    return {
      total: round2(total),
      cash: round2(cash),
      upi: round2(upi),
      card: round2(card)
    };
  }

  function renderBillSettledPane() {
    if (!billSettledList) return;
    if (billDatePills) {
      billDatePills.querySelectorAll('.di-pill').forEach(b => {
        b.classList.toggle('active', b.getAttribute('data-date-filter') === state.billDateFilter);
      });
    }
    if (billDateInput) billDateInput.value = state.settledListDateKey || getIstDateKey();

    const list = state.settledListSessions || [];
    const itemsMap = state.settledListItemsBySession || {};

    if (list.length === 0) {
      billSettledList.innerHTML = `<div style="padding: 36px 20px; text-align: center; color: var(--kv-muted); background: rgba(255,255,255,0.65); border-radius: 20px;">No settled Dine-In invoices found for ${escapeHtml(state.settledListDateKey)}.</div>`;
      return;
    }

    billSettledList.innerHTML = list.map(s => {
      const sItems = (itemsMap[s.id] || []).filter(i => !i.is_voided);
      const count = sItems.reduce((sum, it) => sum + (Number(it.qty) || 1), 0);
      const mode = String(s.payment_mode || 'cash').toUpperCase();
      return `
        <div class="di-settled-row-card" data-settled-ses-id="${escapeHtml(s.id)}">
          <div>
            <strong>${escapeHtml(s.invoice_number || 'INV')}</strong>
            <div style="font-size:0.74rem; color:var(--kv-muted);">${escapeHtml(formatShortTime(s.settled_at || s.created_at))}</div>
          </div>
          <div><strong>Table ${escapeHtml(s.table_label || '--')}</strong></div>
          <div>${count} item${count === 1 ? '' : 's'}</div>
          <div><span class="di-bill-status-badge is-billed">${escapeHtml(mode)}</span></div>
          <div><strong>${formatRs(s.grand_total, !state.chargeSettings.auto_round_off)}</strong></div>
          <div style="font-size:0.76rem; color:var(--kv-muted);">${s.cgst || s.sgst ? `GST ${formatRs((Number(s.cgst) || 0) + (Number(s.sgst) || 0), true)}` : 'No GST'}</div>
          <div>
            <button type="button" class="btn btn-secondary-admin btn-di-sm" data-action="reprint-settled" data-session-id="${escapeHtml(s.id)}">
              <i class="fa-solid fa-print"></i> Reprint Receipt
            </button>
          </div>
        </div>
      `;
    }).join('');
  }

  function renderBillItView() {
    const activeEntries = getActiveBillingEntries();
    const pendingTotal = round2(activeEntries.reduce((sum, e) => sum + (Number(e.bill.grandTotal) || 0), 0));
    const settledStats = computeSettledBreakdown(state.settledTodaySessions);

    if (billHeroPendingCount) billHeroPendingCount.textContent = String(activeEntries.length);
    if (billHeroPendingValue) billHeroPendingValue.textContent = formatRs(pendingTotal);
    if (billHeroSettledTotal) billHeroSettledTotal.textContent = formatRs(settledStats.total);
    if (billHeroCash) billHeroCash.textContent = formatRs(settledStats.cash);
    if (billHeroUpi) billHeroUpi.textContent = formatRs(settledStats.upi);
    if (billHeroCard) billHeroCard.textContent = formatRs(settledStats.card);

    if (billActiveTabCount) billActiveTabCount.textContent = String(activeEntries.length);
    if (billSettledTabCount) billSettledTabCount.textContent = String((state.settledTodaySessions || []).length);

    if (btnBillTabActive) btnBillTabActive.classList.toggle('active', state.billActiveTab === 'active');
    if (btnBillTabSettled) btnBillTabSettled.classList.toggle('active', state.billActiveTab === 'settled');
    if (billPaneActive) billPaneActive.style.display = state.billActiveTab === 'active' ? 'grid' : 'none';
    if (billPaneSettled) billPaneSettled.style.display = state.billActiveTab === 'settled' ? 'block' : 'none';

    if (state.billSelectedTableId && !activeEntries.some(e => e.table.id === state.billSelectedTableId)) {
      state.billSelectedTableId = activeEntries[0]?.table?.id || null;
      if (state.billSelectedTableId) selectBillTable(state.billSelectedTableId);
    } else if (!state.billSelectedTableId && activeEntries.length > 0) {
      selectBillTable(activeEntries[0].table.id);
    }

    renderBillTableList();
    renderBillSelectedPanel();
    if (state.billActiveTab === 'settled') renderBillSettledPane();
  }

  async function loadSettledBillsForDate(dateFilter, customDate = '') {
    state.billDateFilter = dateFilter;
    if (dateFilter === 'custom' && customDate) state.billCustomDate = customDate;
    try {
      const res = await callApi('list_settled_bills', { dateFilter, customDate });
      state.settledListSessions = Array.isArray(res?.sessions) ? res.sessions : [];
      state.settledListItemsBySession = res?.itemsBySession && typeof res.itemsBySession === 'object' ? res.itemsBySession : {};
      state.settledListDateKey = res?.dateKey || getIstDateKey();
      renderBillSettledPane();
    } catch (err) {
      showToast(`⚠️ ${err?.message || 'Could not load settled bills'}`, 'error');
    }
  }

  btnBillTabActive?.addEventListener('click', () => {
    state.billActiveTab = 'active';
    renderBillItView();
  });
  btnBillTabSettled?.addEventListener('click', () => {
    state.billActiveTab = 'settled';
    renderBillItView();
  });

  billTableSearch?.addEventListener('input', () => {
    state.billTableSearch = billTableSearch.value || '';
    if (btnBillClearSearch) btnBillClearSearch.style.display = state.billTableSearch ? 'inline-flex' : 'none';
    renderBillTableList();
  });
  billTableSearch?.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      const firstMatch = getActiveBillingEntries().find(entry => (
        (state.billStatusFilter === 'all' || entry.session.status === state.billStatusFilter) &&
        matchesBillTableQuery(entry, state.billTableSearch)
      ));
      if (firstMatch) selectBillTable(firstMatch.table.id);
    }
  });
  btnBillClearSearch?.addEventListener('click', () => {
    state.billTableSearch = '';
    if (billTableSearch) billTableSearch.value = '';
    btnBillClearSearch.style.display = 'none';
    renderBillTableList();
  });
  billStatusPills?.addEventListener('click', (e) => {
    const btn = e.target.closest('button[data-bill-filter]');
    if (!btn) return;
    state.billStatusFilter = btn.getAttribute('data-bill-filter') || 'all';
    renderBillTableList();
  });
  billTableList?.addEventListener('click', (e) => {
    const card = e.target.closest('.di-bill-table-card[data-bill-table-id]');
    if (!card) return;
    selectBillTable(card.getAttribute('data-bill-table-id'));
  });
  btnBillToggleRounds?.addEventListener('click', () => {
    state.billShowRounds = !state.billShowRounds;
    renderBillSelectedPanel();
  });

  [billDiscountType, billDiscountValue, billDiscountReason].forEach(el => {
    el?.addEventListener('input', () => {
      state.billDiscountType = billDiscountType?.value === 'percent' ? 'percent' : 'flat';
      state.billDiscountValue = Math.max(0, Number(billDiscountValue?.value || 0) || 0);
      state.billDiscountReason = billDiscountReason?.value || '';
      renderBillTotalsOnly();
    });
  });
  billDiscountType?.addEventListener('change', () => {
    state.billDiscountType = billDiscountType.value === 'percent' ? 'percent' : 'flat';
    renderBillTotalsOnly();
  });
  billRemoveScInput?.addEventListener('change', () => {
    state.billRemoveSc = Boolean(billRemoveScInput.checked);
    renderBillTotalsOnly();
  });

  billPayModes?.addEventListener('click', (e) => {
    const btn = e.target.closest('.di-pay-mode-btn[data-pay-mode]');
    if (!btn) return;
    state.billPayMode = btn.getAttribute('data-pay-mode') || 'cash';
    const selected = getSelectedBillPreview();
    if (state.billPayMode === 'split' && selected) {
      const half = Math.floor(selected.liveBill.grandTotal / 2);
      state.billSplitCash = half;
      state.billSplitUpi = round2(Math.max(0, selected.liveBill.grandTotal - half));
      if (billSplitCash) billSplitCash.value = String(state.billSplitCash);
      if (billSplitUpi) billSplitUpi.value = String(state.billSplitUpi);
    }
    renderBillSelectedPanel();
  });

  billSplitCash?.addEventListener('input', () => {
    const selected = getSelectedBillPreview();
    const g = selected?.liveBill?.grandTotal || 0;
    const cashVal = Math.max(0, Number(billSplitCash.value) || 0);
    state.billSplitCash = cashVal;
    state.billSplitUpi = round2(Math.max(0, g - cashVal));
    if (billSplitUpi) billSplitUpi.value = String(state.billSplitUpi);
    updateBillSplitCheck(g);
  });
  billSplitUpi?.addEventListener('input', () => {
    const selected = getSelectedBillPreview();
    state.billSplitUpi = Math.max(0, Number(billSplitUpi.value) || 0);
    updateBillSplitCheck(selected?.liveBill?.grandTotal || 0);
  });

  function syncCancelQtyUi() {
    if (cancelQtyVal) cancelQtyVal.textContent = String(cancelModalQty);
    if (cancelQtySummary) cancelQtySummary.textContent = `Cancel ${cancelModalQty} of ${cancelModalMaxQty}`;
  }

  function openCancelItemModal(item, session) {
    if (!item || !session || !modalCancelItemBackdrop) return;
    cancelModalMaxQty = Math.max(1, Math.round(Number(item.qty) || 1));
    cancelModalQty = cancelModalMaxQty;
    if (cancelItemIdInput) cancelItemIdInput.value = item.id;
    if (cancelSessionIdInput) cancelSessionIdInput.value = session.id;
    if (cancelItemTitle) cancelItemTitle.textContent = `Cancel / Void: ${item.item_name}`;
    if (cancelItemSub) {
      const st = normalizeKotItemStatus(item.item_status);
      cancelItemSub.textContent = `Table ${session.table_label || ''} • Round ${item.round_number || 1} • Current Status: ${st.toUpperCase()}`;
    }
    if (cancelPrepWarn) {
      const st = normalizeKotItemStatus(item.item_status);
      cancelPrepWarn.style.display = ['preparing', 'ready', 'served'].includes(st) ? 'block' : 'none';
    }
    if (cancelQtyWrap) cancelQtyWrap.style.display = cancelModalMaxQty > 1 ? 'flex' : 'none';
    syncCancelQtyUi();
    if (cancelReasonInput) cancelReasonInput.value = 'Customer Changed Mind';
    cancelReasonChips?.querySelectorAll('.di-pill').forEach((b, i) => b.classList.toggle('active', i === 0));
    modalCancelItemBackdrop.classList.add('open');
  }

  function closeCancelItemModal() {
    modalCancelItemBackdrop?.classList.remove('open');
  }

  btnCancelItemClose?.addEventListener('click', closeCancelItemModal);
  btnCancelItemDismiss?.addEventListener('click', closeCancelItemModal);
  modalCancelItemBackdrop?.addEventListener('click', (e) => {
    if (e.target === modalCancelItemBackdrop) closeCancelItemModal();
  });
  btnCancelQtyDec?.addEventListener('click', () => {
    cancelModalQty = Math.max(1, cancelModalQty - 1);
    syncCancelQtyUi();
  });
  btnCancelQtyInc?.addEventListener('click', () => {
    cancelModalQty = Math.min(cancelModalMaxQty, cancelModalQty + 1);
    syncCancelQtyUi();
  });
  btnCancelQtyAll?.addEventListener('click', () => {
    cancelModalQty = cancelModalMaxQty;
    syncCancelQtyUi();
  });
  cancelReasonChips?.addEventListener('click', (e) => {
    const chip = e.target.closest('button[data-reason]');
    if (!chip) return;
    cancelReasonChips.querySelectorAll('.di-pill').forEach(b => b.classList.toggle('active', b === chip));
    if (cancelReasonInput) cancelReasonInput.value = chip.getAttribute('data-reason') || '';
  });

  formCancelItem?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const itemId = cancelItemIdInput?.value || '';
    const reason = (cancelReasonInput?.value || '').trim();
    if (!itemId) return;
    if (!reason) {
      showToast('Please enter a cancellation reason.', 'warning');
      return;
    }
    if (btnConfirmCancelItem) btnConfirmCancelItem.disabled = true;
    try {
      await callApi('cancel_dine_in_kot_item', {
        itemId,
        cancelQty: cancelModalQty,
        reason
      });
      broadcastMutation('cancel_dine_in_kot_item');
      closeCancelItemModal();
      await bootstrap(true);
      showToast('✓ Dish cancelled — kitchen alerted & bill updated', 'success');
    } catch (err) {
      showToast(`⚠️ ${err?.message || 'Could not cancel item'}`, 'error');
    } finally {
      if (btnConfirmCancelItem) btnConfirmCancelItem.disabled = false;
    }
  });

  billItemsBox?.addEventListener('click', (e) => {
    const voidBtn = e.target.closest('button[data-bill-void-item-id]');
    if (!voidBtn) return;
    const itemId = voidBtn.getAttribute('data-bill-void-item-id');
    const selected = getSelectedBillPreview();
    if (!selected) return;
    const targetItem = (state.kotItems || []).find(i => String(i.id) === String(itemId));
    if (targetItem) openCancelItemModal(targetItem, selected.session);
  });

  btnFireBillQr?.addEventListener('click', async () => {
    const selected = getSelectedBillPreview();
    if (!selected || state.isSubmittingAction) return;
    state.isSubmittingAction = true;
    renderBillSelectedPanel();
    try {
      const res = await callApi('generate_bill', {
        sessionId: selected.session.id,
        tableId: selected.table.id,
        discountType: state.billDiscountType,
        discountValue: state.billDiscountValue,
        discountReason: state.billDiscountReason,
        removeServiceCharge: state.billRemoveSc
      });
      broadcastMutation('generate_bill');
      await bootstrap(true);
      await openReceiptModal({
        session: res.session,
        items: res.items || selected.items,
        bill: res.bill,
        settings: state.chargeSettings
      });
      showToast(`🧾 Invoice ${res?.session?.invoice_number || ''} ready!`, 'success');
    } catch (err) {
      showToast(`⚠️ ${err?.message || 'Could not generate bill'}`, 'error');
    } finally {
      state.isSubmittingAction = false;
      renderBillItView();
    }
  });

  btnMarkPaid?.addEventListener('click', async () => {
    const selected = getSelectedBillPreview();
    if (!selected || state.isSubmittingAction) return;
    const g = selected.liveBill.grandTotal;
    let paymentSplit = null;
    if (state.billPayMode === 'split') {
      const cashAmt = round2(Math.max(0, Number(billSplitCash?.value || 0) || 0));
      const upiAmt = round2(Math.max(0, Number(billSplitUpi?.value || 0) || 0));
      if (Math.abs(round2(cashAmt + upiAmt) - g) > 0.01) {
        showToast(`Split amounts (Cash ${formatRs(cashAmt, true)} + UPI ${formatRs(upiAmt, true)}) must equal ${formatRs(g, true)}.`, 'warning');
        return;
      }
      paymentSplit = { cash: cashAmt, upi: upiAmt, cashAmount: cashAmt, upiAmount: upiAmt };
    }

    state.isSubmittingAction = true;
    renderBillSelectedPanel();
    try {
      const res = await callApi('settle_session', {
        sessionId: selected.session.id,
        tableId: selected.table.id,
        paymentMode: state.billPayMode,
        paymentSplit,
        paymentDetails: paymentSplit || {},
        discountType: state.billDiscountType,
        discountValue: state.billDiscountValue,
        discountReason: state.billDiscountReason,
        removeServiceCharge: state.billRemoveSc
      });
      broadcastMutation('settle_session');
      state.billSelectedTableId = null;
      await bootstrap(true);
      showToast(`✓ Table ${selected.table.table_number} settled (${res?.session?.invoice_number || state.billPayMode.toUpperCase()}) & freed!`, 'success');
    } catch (err) {
      showToast(`⚠️ ${err?.message || 'Could not settle table'}`, 'error');
    } finally {
      state.isSubmittingAction = false;
      renderBillItView();
    }
  });

  billDatePills?.addEventListener('click', (e) => {
    const btn = e.target.closest('button[data-date-filter]');
    if (!btn) return;
    loadSettledBillsForDate(btn.getAttribute('data-date-filter') || 'today');
  });
  billDateInput?.addEventListener('change', () => {
    if (billDateInput.value) loadSettledBillsForDate('custom', billDateInput.value);
  });

  billSettledList?.addEventListener('click', async (e) => {
    const btn = e.target.closest('button[data-action="reprint-settled"]');
    if (!btn) return;
    const sessionId = btn.getAttribute('data-session-id');
    if (!sessionId) return;
    try {
      const res = await callApi('get_session_receipt', { sessionId });
      await openReceiptModal({
        session: res.session,
        items: res.items,
        bill: res.bill,
        settings: res.chargeSettings || state.chargeSettings
      });
    } catch (err) {
      showToast(`⚠️ ${err?.message || 'Could not load receipt'}`, 'error');
    }
  });

  btnExportCsv?.addEventListener('click', () => {
    const rows = state.billActiveTab === 'settled' ? state.settledListSessions : state.settledTodaySessions;
    const itemsMap = state.billActiveTab === 'settled' ? state.settledListItemsBySession : state.settledTodayItemsBySession;
    const dateKey = state.billActiveTab === 'settled' ? state.settledListDateKey : getIstDateKey();
    if (!rows || rows.length === 0) {
      showToast('No settled Dine-In invoices available to export for this date.', 'info');
      return;
    }
    const headers = ['Invoice #', 'Date Key', 'Settled Time', 'Table', 'Items Count', 'Subtotal', 'Discount', 'Service Charge', 'Extra Charges', 'CGST', 'SGST', 'Round Off', 'Grand Total', 'Payment Mode'];
    const csvLines = [headers.map(csvCell).join(',')];
    for (const s of rows) {
      const itemCount = (itemsMap[s.id] || []).filter(i => !i.is_voided).reduce((sum, it) => sum + (Number(it.qty) || 1), 0);
      csvLines.push([
        s.invoice_number || '',
        dateKey,
        formatShortTime(s.settled_at || s.created_at),
        s.table_label || '',
        itemCount,
        Number(s.subtotal || 0).toFixed(2),
        Number(s.discount_amount || 0).toFixed(2),
        Number(s.service_charge || 0).toFixed(2),
        Number(s.extra_charges_total || 0).toFixed(2),
        Number(s.cgst || 0).toFixed(2),
        Number(s.sgst || 0).toFixed(2),
        Number(s.round_off || 0).toFixed(2),
        Number(s.grand_total || 0).toFixed(2),
        String(s.payment_mode || '').toUpperCase()
      ].map(csvCell).join(','));
    }
    const blob = new Blob([csvLines.join('\n')], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `SMM-DineIn-Bills-${dateKey}.csv`;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
    showToast(`✓ Exported ${rows.length} invoices to CSV`, 'success');
  });

  // =========================================================================
  // SLIDE-OVER TABLE ORDER DRAWER (READS FROM STANDALONE DINE-IN MENU)
  // =========================================================================
  function getDrawerMenuCatalog() {
    if (!state.menuMigrationRequired && (state.dineInMenuItems.length > 0 || state.dineInCategories.length > 0)) {
      const categories = [...state.dineInCategories]
        .filter(c => c && c.is_active !== false)
        .sort((a, b) => (Number(a.sort_order) || 0) - (Number(b.sort_order) || 0));
      const items = [...state.dineInMenuItems]
        .filter(i => i && i.is_available !== false)
        .sort((a, b) => (Number(a.sort_order) || 0) - (Number(b.sort_order) || 0));
      return { standalone: true, categories, items };
    }
    // Pre-Migration 37 legacy fallback
    const categories = (dataService.getCategories() || []).filter(c => c && c.id !== 'all' && c.slug !== 'all');
    const items = (dataService.getDishes() || []).filter(dish => {
      if (!dish || !dish.id) return false;
      const ov = state.overridesMap.get(String(dish.id));
      return !(ov && ov.is_available_dine_in === false);
    });
    return { standalone: false, categories, items };
  }

  function openTableDrawer(tableId) {
    const tbl = state.tables.find(t => t.id === tableId);
    if (!tbl) return;
    state.drawerTableId = tableId;
    state.drawerCart = [];
    state.drawerDraftScWaived = false;
    state.drawerMenuSearch = '';
    state.drawerCatFilter = 'all';
    state.settleMode = 'cash';
    if (drawerMenuSearchInput) drawerMenuSearchInput.value = '';
    if (btnDrawerClearSearch) btnDrawerClearSearch.style.display = 'none';
    if (settlePanel) settlePanel.style.display = 'none';
    renderDrawer();
    if (drawerBackdrop) {
      drawerBackdrop.classList.add('open');
      drawerBackdrop.setAttribute('aria-hidden', 'false');
    }
    backNav?.pushStep?.('di-table-drawer', () => closeTableDrawer());
  }

  function closeTableDrawer() {
    if (!drawerBackdrop) return;
    drawerBackdrop.classList.remove('open');
    drawerBackdrop.setAttribute('aria-hidden', 'true');
    state.drawerTableId = null;
    state.drawerCart = [];
    if (settlePanel) settlePanel.style.display = 'none';
    backNav?.removeStep?.('di-table-drawer');
  }

  btnDrawerClose?.addEventListener('click', closeTableDrawer);
  drawerBackdrop?.addEventListener('click', (e) => {
    if (e.target === drawerBackdrop) closeTableDrawer();
  });

  function renderDrawerMenu() {
    const catalog = getDrawerMenuCatalog();
    if (drawerCatPills) {
      drawerCatPills.innerHTML = [
        `<button type="button" class="di-cat-pill ${state.drawerCatFilter === 'all' ? 'active' : ''}" data-category="all">All</button>`,
        ...catalog.categories.map(c => {
          const key = catalog.standalone ? String(c.id) : (c.slug || c.id);
          return `<button type="button" class="di-cat-pill ${state.drawerCatFilter === key ? 'active' : ''}" data-category="${escapeHtml(key)}">${escapeHtml(c.emoji || '')} ${escapeHtml(c.name)}</button>`;
        })
      ].join('');
    }
    if (!drawerMenuGrid) return;

    if (catalog.standalone && catalog.items.length === 0) {
      drawerMenuGrid.innerHTML = `
        <div style="grid-column: 1 / -1; text-align: center; padding: 28px; color: var(--kv-muted);">
          <p style="margin: 0 0 12px;">Your Dine-In Menu has no dishes yet.</p>
          <button type="button" class="btn btn-brand-primary btn-di-sm" id="btn-di-drawer-goto-menu">Open Dine-In Menu Setup</button>
        </div>
      `;
      document.getElementById('btn-di-drawer-goto-menu')?.addEventListener('click', () => {
        closeTableDrawer();
        switchDineInView('view-dinein-menu');
      });
      return;
    }

    const q = state.drawerMenuSearch.trim().toLowerCase();
    const visibleItems = catalog.items.filter(item => {
      if (state.drawerCatFilter !== 'all') {
        if (catalog.standalone) {
          if (String(item.category_id || '') !== String(state.drawerCatFilter)) return false;
        } else if (item.category !== state.drawerCatFilter && item.categoryId !== state.drawerCatFilter) {
          return false;
        }
      }
      if (q && !String(item.name || '').toLowerCase().includes(q)) return false;
      return true;
    });

    if (visibleItems.length === 0) {
      drawerMenuGrid.innerHTML = `<div style="grid-column: 1 / -1; text-align: center; padding: 24px; color: var(--kv-muted);">No Dine-In dishes match your search.</div>`;
      return;
    }

    drawerMenuGrid.innerHTML = visibleItems.map(item => {
      const ov = catalog.standalone ? null : state.overridesMap.get(String(item.id));
      const station = normalizeKotStation(item.kot_station || ov?.kot_station || 'Main Kitchen');
      const pv = item.portionVariants || item.portion_variants;
      const hasCustomLegacy = ov && ov.dine_in_price !== null && ov.dine_in_price !== undefined && ov.dine_in_price !== '';
      const hasPortions = Boolean(pv && pv.enabled && Array.isArray(pv.portions) && pv.portions.length > 0 && !hasCustomLegacy);
      const variants = Array.isArray(item.variants) ? item.variants.filter(v => v && (v.label || v.name)) : [];

      if (hasPortions) {
        return `
          <div class="di-drawer-dish-card">
            <div>
              <div class="di-drawer-dish-name">${escapeHtml(item.name)}</div>
              <div class="di-drawer-dish-station">${escapeHtml(station)}</div>
            </div>
            <div style="display: flex; gap: 6px; flex-wrap: wrap;">
              ${pv.portions.filter(p => p.inStock !== false).map(p => `
                <button type="button" class="di-drawer-add-btn" data-add-dish-id="${escapeHtml(item.id)}" data-portion-key="${escapeHtml(p.key)}" data-portion-label="${escapeHtml(p.label)}">
                  + ${escapeHtml(p.label)} ₹${Math.round(Number(p.price) || 0)}
                </button>
              `).join('')}
            </div>
          </div>
        `;
      }

      if (variants.length > 0) {
        return `
          <div class="di-drawer-dish-card">
            <div>
              <div class="di-drawer-dish-name">${escapeHtml(item.name)}</div>
              <div class="di-drawer-dish-station">${escapeHtml(station)}</div>
            </div>
            <div style="display: flex; gap: 6px; flex-wrap: wrap;">
              ${variants.map(v => {
                const lbl = String(v.label || v.name || '').trim();
                return `
                  <button type="button" class="di-drawer-add-btn" data-add-dish-id="${escapeHtml(item.id)}" data-variant-label="${escapeHtml(lbl)}">
                    + ${escapeHtml(lbl)} ₹${Math.round(Number(v.price) || 0)}
                  </button>
                `;
              }).join('')}
            </div>
          </div>
        `;
      }

      const price = resolveDineInDishPrice(item, ov);
      const inCartQty = state.drawerCart.filter(c => String(c.menuItemId) === String(item.id)).reduce((s, c) => s + c.qty, 0);
      return `
        <div class="di-drawer-dish-card">
          <div>
            <div class="di-drawer-dish-name">${escapeHtml(item.name)}</div>
            <div class="di-drawer-dish-station">${escapeHtml(station)}</div>
          </div>
          <div class="di-drawer-dish-bottom">
            <span class="di-drawer-dish-price">${formatRs(price)}</span>
            <button type="button" class="di-drawer-add-btn" data-add-dish-id="${escapeHtml(item.id)}">
              ${inCartQty > 0 ? `+ (${inCartQty})` : '+ Add'}
            </button>
          </div>
        </div>
      `;
    }).join('');
  }

  function renderDrawerOrderPane(table, session) {
    if (btnClearCart) btnClearCart.style.display = state.drawerCart.length > 0 ? 'inline-flex' : 'none';
    if (drawerCartList) {
      if (state.drawerCart.length === 0) {
        drawerCartList.innerHTML = `<div style="font-size: 0.82rem; color: var(--kv-muted);">Tap dishes on the left to add to the next KOT.</div>`;
      } else {
        drawerCartList.innerHTML = state.drawerCart.map((it, idx) => `
          <div class="di-cart-item-row" data-cart-idx="${idx}">
            <div class="di-cart-item-main">
              <div style="min-width: 0; flex: 1;">
                <strong style="font-size: 0.85rem;">${escapeHtml(it.itemName)}</strong>
                <div style="font-size: 0.74rem; color: var(--kv-muted);">${escapeHtml(it.station)} &bull; ${formatRs(it.unitPrice)} each</div>
              </div>
              <div class="di-qty-stepper">
                <button type="button" data-cart-op="dec">-</button>
                <span style="min-width: 18px; text-align: center; font-weight: 800; font-size: 0.82rem;">${it.qty}</span>
                <button type="button" data-cart-op="inc">+</button>
              </div>
              <strong style="min-width: 56px; text-align: right; font-size: 0.85rem;">${formatRs(it.unitPrice * it.qty)}</strong>
            </div>
            <input type="text" class="di-cart-note-input" value="${escapeHtml(it.notes || '')}" placeholder="Kitchen note (e.g. Less spicy, No onion)" maxlength="140">
          </div>
        `).join('');
      }
    }

    const batches = session ? getBatchesForSession(session.id) : [];
    const sessionItems = session ? getItemsForSession(session.id) : [];
    const activeFiredItems = sessionItems.filter(i => !i.is_voided);
    if (firedKotsCount) firedKotsCount.textContent = String(batches.length);
    if (firedKotsList) {
      firedKotsList.style.display = state.firedKotsExpanded ? 'flex' : 'none';
      if (firedKotsChevron) {
        firedKotsChevron.style.transform = state.firedKotsExpanded ? 'rotate(0deg)' : 'rotate(-90deg)';
      }
      if (batches.length === 0) {
        firedKotsList.innerHTML = `<div style="font-size: 0.8rem; color: var(--kv-muted);">No KOTs fired for this table yet.</div>`;
      } else {
        firedKotsList.innerHTML = batches.map(batch => {
          const batchItems = sessionItems.filter(i => i.kot_batch_id === batch.id);
          return `
            <div class="di-kot-batch-card">
              <div class="di-kot-batch-head">
                <span>KOT #${escapeHtml(batch.kot_number || '—')} &bull; ${escapeHtml(batch.station)}</span>
                <span>${escapeHtml(formatShortTime(batch.created_at))}</span>
              </div>
              ${batchItems.map(it => `
                <div class="di-kot-item-line ${it.is_voided ? 'is-voided' : ''}">
                  <span>${it.qty}x ${escapeHtml(it.item_name)}${it.notes ? ` <em style="color:var(--kv-muted);">(${escapeHtml(it.notes)})</em>` : ''}</span>
                  <div style="display:flex; align-items:center; gap:6px;">
                    <span>${formatRs(Number(it.unit_price) * Number(it.qty))}</span>
                    ${!it.is_voided && session ? `<button type="button" class="di-link-btn di-void-trigger-btn" data-void-item-id="${escapeHtml(it.id)}" title="Cancel / Void item">Cancel / Void</button>` : `<span style="font-size:0.7rem; color:#B91C1C; font-weight:700;">Cancelled${it.cancel_reason ? ` (${escapeHtml(it.cancel_reason)})` : ''}</span>`}
                  </div>
                </div>
              `).join('')}
            </div>
          `;
        }).join('');
      }
    }

    const previewItems = [
      ...activeFiredItems,
      ...state.drawerCart.map(c => ({ unit_price: c.unitPrice, qty: c.qty, is_voided: false }))
    ];
    const scWaived = session ? Boolean(session.service_charge_removed || session.service_charge_waived) : Boolean(state.drawerDraftScWaived);
    const settings = state.chargeSettings;
    const bill = calculateDineInBill(previewItems, settings, {
      serviceChargeWaived: scWaived,
      discountAmount: Number(session?.discount_amount || 0)
    });

    if (drawerBillDocTag) drawerBillDocTag.textContent = bill.documentTitle;
    if (drawerBillBreakdown) {
      const scToggleBtn = settings.service_charge_enabled && settings.service_charge_removable
        ? `<button type="button" class="di-link-btn" id="btn-di-toggle-sc" style="color: #2563EB;">${scWaived ? 'Restore SC' : 'Remove SC'}</button>`
        : '';
      drawerBillBreakdown.innerHTML = `
        ${state.drawerCart.length > 0 && activeFiredItems.length > 0
          ? `<div style="font-size:0.74rem; color:#B45309; font-weight:700;">Preview includes ${state.drawerCart.reduce((s, c) => s + c.qty, 0)} unsent cart item(s)</div>`
          : ''}
        <div class="di-bill-line">
          <span>${bill.isInclusive ? 'Item Total (Incl. GST)' : 'Subtotal'}</span>
          <span>${formatRs(bill.isInclusive ? bill.menuItemsTotal : bill.subtotal, true)}</span>
        </div>
        ${bill.discountAmount > 0 ? `<div class="di-bill-line"><span>Discount</span><span>-${formatRs(bill.discountAmount, true)}</span></div>` : ''}
        ${bill.isInclusive ? `<div class="di-bill-line"><span>Taxable Value</span><span>${formatRs(bill.taxableValue, true)}</span></div>` : ''}
        ${settings.service_charge_enabled ? `
          <div class="di-bill-line">
            <span>Service Charge (${settings.service_charge_percent}%)${scWaived ? ' <em>(Waived)</em>' : ''} ${scToggleBtn}</span>
            <span>${formatRs(bill.serviceCharge, true)}</span>
          </div>
        ` : ''}
        ${(bill.extraChargesBreakdown || []).map(chg => `
          <div class="di-bill-line">
            <span>${escapeHtml(chg.label)}</span>
            <span>${formatRs(chg.amount, true)}</span>
          </div>
        `).join('')}
        ${bill.gstActive ? `
          <div class="di-bill-line"><span>CGST (${bill.cgstRate}%)</span><span>${formatRs(bill.cgst, true)}</span></div>
          <div class="di-bill-line"><span>SGST (${bill.sgstRate}%)</span><span>${formatRs(bill.sgst, true)}</span></div>
        ` : `<div class="di-bill-line"><span>GST (${settings.gst_scheme === 'composition' ? 'Composition 0%' : 'Off'})</span><span>₹0.00</span></div>`}
        ${settings.auto_round_off ? `<div class="di-bill-line"><span>Round Off</span><span>${bill.roundOff >= 0 ? '+' : ''}${bill.roundOff.toFixed(2)}</span></div>` : ''}
        <div class="di-bill-line di-bill-grand">
          <span>Grand Total</span>
          <span>${formatRs(bill.grandTotal, !settings.auto_round_off)}</span>
        </div>
      `;
    }

    if (btnFireKot) {
      btnFireKot.disabled = state.drawerCart.length === 0 || state.isSubmittingAction;
      btnFireKot.innerHTML = state.drawerCart.length > 0
        ? `<i class="fa-solid fa-fire"></i> Fire KOT (${state.drawerCart.reduce((s, c) => s + c.qty, 0)})`
        : `<i class="fa-solid fa-fire"></i> Fire KOT`;
    }
    const hasFiredBillableItems = Boolean(session && activeFiredItems.length > 0);
    if (btnGenerateBill) btnGenerateBill.disabled = !hasFiredBillableItems || state.isSubmittingAction;
    if (btnOpenSettle) btnOpenSettle.disabled = !hasFiredBillableItems || state.isSubmittingAction;
    if (btnDrawerPrintBill) btnDrawerPrintBill.style.display = hasFiredBillableItems ? 'inline-flex' : 'none';
    if (btnDrawerVoidSession) btnDrawerVoidSession.style.display = session ? 'inline-flex' : 'none';

    if (settleAmountLabel) settleAmountLabel.textContent = formatRs(bill.grandTotal);
  }

  function renderDrawer() {
    const tbl = state.tables.find(t => t.id === state.drawerTableId);
    if (!tbl) return;
    const sec = state.sections.find(s => s.id === tbl.section_id);
    const ses = getSessionForTable(tbl);

    if (drawerTitle) drawerTitle.textContent = `Table ${tbl.table_number}`;
    if (drawerSub) {
      const elapsedPart = ses ? ` • Seated ${formatElapsedLabel(ses.created_at)}` : '';
      drawerSub.textContent = `${sec?.name || 'Floor'} • ${tbl.capacity || 4} Seats${elapsedPart}`;
    }
    if (drawerStatusPill) {
      drawerStatusPill.textContent = tbl.status === 'billed' ? 'Billed' : (tbl.status === 'occupied' ? 'Occupied' : 'Available');
    }
    if (drawerInvoicePill) {
      if (ses?.invoice_number) {
        drawerInvoicePill.textContent = ses.invoice_number;
        drawerInvoicePill.style.display = 'inline-flex';
      } else {
        drawerInvoicePill.style.display = 'none';
      }
    }

    renderDrawerMenu();
    renderDrawerOrderPane(tbl, ses);
  }

  drawerMenuSearchInput?.addEventListener('input', () => {
    state.drawerMenuSearch = drawerMenuSearchInput.value || '';
    if (btnDrawerClearSearch) btnDrawerClearSearch.style.display = state.drawerMenuSearch ? 'inline-flex' : 'none';
    renderDrawerMenu();
  });
  btnDrawerClearSearch?.addEventListener('click', () => {
    state.drawerMenuSearch = '';
    if (drawerMenuSearchInput) drawerMenuSearchInput.value = '';
    btnDrawerClearSearch.style.display = 'none';
    renderDrawerMenu();
  });
  drawerCatPills?.addEventListener('click', (e) => {
    const btn = e.target.closest('button[data-category]');
    if (!btn) return;
    state.drawerCatFilter = btn.getAttribute('data-category') || 'all';
    renderDrawerMenu();
  });

  drawerMenuGrid?.addEventListener('click', (e) => {
    const addBtn = e.target.closest('button[data-add-dish-id]');
    if (!addBtn) return;
    const dishId = addBtn.getAttribute('data-add-dish-id');
    const portionKey = addBtn.getAttribute('data-portion-key') || null;
    const portionLabel = addBtn.getAttribute('data-portion-label') || '';
    const variantLabel = addBtn.getAttribute('data-variant-label') || '';

    const catalog = getDrawerMenuCatalog();
    const item = catalog.items.find(d => String(d.id) === String(dishId));
    if (!item) return;

    const ov = catalog.standalone ? null : state.overridesMap.get(String(item.id));
    const unitPrice = resolveDineInDishPrice(item, ov, portionKey, variantLabel);
    const station = normalizeKotStation(item.kot_station || ov?.kot_station || 'Main Kitchen');
    const subLabel = portionLabel || variantLabel;
    const itemName = subLabel ? `${item.name} (${subLabel})` : item.name;
    const cartKey = `${item.id}::${portionKey || variantLabel || 'std'}`;

    const existing = state.drawerCart.find(c => c.key === cartKey && !c.notes);
    if (existing) {
      existing.qty += 1;
    } else {
      state.drawerCart.push({
        key: cartKey,
        menuItemId: item.id,
        itemName,
        unitPrice,
        qty: 1,
        notes: '',
        station,
        portionKey,
        portionLabel,
        variantLabel
      });
    }
    renderDrawer();
  });

  btnClearCart?.addEventListener('click', () => {
    state.drawerCart = [];
    renderDrawer();
  });

  drawerCartList?.addEventListener('click', (e) => {
    const opBtn = e.target.closest('button[data-cart-op]');
    if (!opBtn) return;
    const idx = Number(opBtn.closest('.di-cart-item-row[data-cart-idx]')?.getAttribute('data-cart-idx'));
    const item = state.drawerCart[idx];
    if (!item) return;
    if (opBtn.getAttribute('data-cart-op') === 'inc') {
      item.qty = Math.min(99, item.qty + 1);
    } else {
      item.qty -= 1;
      if (item.qty <= 0) state.drawerCart.splice(idx, 1);
    }
    renderDrawer();
  });

  drawerCartList?.addEventListener('input', (e) => {
    if (!e.target.classList.contains('di-cart-note-input')) return;
    const idx = Number(e.target.closest('.di-cart-item-row[data-cart-idx]')?.getAttribute('data-cart-idx'));
    if (state.drawerCart[idx]) state.drawerCart[idx].notes = e.target.value;
  });

  btnToggleFiredKots?.addEventListener('click', () => {
    state.firedKotsExpanded = !state.firedKotsExpanded;
    const tbl = state.tables.find(t => t.id === state.drawerTableId);
    const ses = tbl ? getSessionForTable(tbl) : null;
    if (tbl) renderDrawerOrderPane(tbl, ses);
  });

  firedKotsList?.addEventListener('click', (e) => {
    const voidBtn = e.target.closest('button[data-void-item-id]');
    if (!voidBtn) return;
    const tbl = state.tables.find(t => t.id === state.drawerTableId);
    const ses = tbl ? getSessionForTable(tbl) : null;
    if (!ses) return;
    const item = (state.kotItems || []).find(i => String(i.id) === String(voidBtn.getAttribute('data-void-item-id')));
    if (item) openCancelItemModal(item, ses);
  });

  drawerBillBreakdown?.addEventListener('click', async (e) => {
    if (e.target.id !== 'btn-di-toggle-sc') return;
    const tbl = state.tables.find(t => t.id === state.drawerTableId);
    const ses = tbl ? getSessionForTable(tbl) : null;
    if (!ses) {
      state.drawerDraftScWaived = !state.drawerDraftScWaived;
      renderDrawer();
      return;
    }
    try {
      await callApi('toggle_service_charge', { sessionId: ses.id });
      broadcastMutation('toggle_service_charge');
      await bootstrap(true);
    } catch (err) {
      showToast(`⚠️ ${err?.message || 'Could not update Service Charge'}`, 'error');
    }
  });

  btnFireKot?.addEventListener('click', async () => {
    if (!state.drawerTableId || state.drawerCart.length === 0 || state.isSubmittingAction) return;
    state.isSubmittingAction = true;
    renderDrawer();
    try {
      const payloadItems = state.drawerCart.map(c => ({
        menuItemId: c.menuItemId,
        itemName: c.itemName,
        unitPrice: c.unitPrice,
        qty: c.qty,
        notes: c.notes,
        station: c.station,
        portionKey: c.portionKey,
        portionLabel: c.portionLabel,
        variantLabel: c.variantLabel
      }));
      const res = await callApi('fire_kot', {
        tableId: state.drawerTableId,
        items: payloadItems,
        serviceChargeWaived: state.drawerDraftScWaived
      });
      state.drawerCart = [];
      broadcastMutation('fire_kot');
      await bootstrap(true);
      const stations = [...new Set((res?.createdBatches || []).map(b => b.station).filter(Boolean))];
      showToast(`🔥 KOT fired to ${stations.join(', ') || 'Kitchen'}!`, 'success');
    } catch (err) {
      showToast(`⚠️ ${err?.message || 'Could not fire KOT'}`, 'error');
    } finally {
      state.isSubmittingAction = false;
      if (state.drawerTableId) renderDrawer();
    }
  });

  btnGenerateBill?.addEventListener('click', async () => {
    const tbl = state.tables.find(t => t.id === state.drawerTableId);
    const ses = tbl ? getSessionForTable(tbl) : null;
    if (!tbl || !ses || state.isSubmittingAction) return;
    if (state.drawerCart.length > 0 && !confirm('You have unsent items in the cart. Click OK to generate bill for already-fired KOTs only.')) {
      return;
    }
    state.isSubmittingAction = true;
    renderDrawer();
    try {
      const res = await callApi('generate_bill', { sessionId: ses.id, tableId: tbl.id });
      broadcastMutation('generate_bill');
      await bootstrap(true);
      await openReceiptModal({
        session: res.session,
        items: res.items || getItemsForSession(ses.id).filter(i => !i.is_voided),
        bill: res.bill,
        settings: state.chargeSettings
      });
      showToast(`🧾 Bill ${res?.session?.invoice_number || ''} ready for Table ${tbl.table_number}`, 'success');
    } catch (err) {
      showToast(`⚠️ ${err?.message || 'Could not generate bill'}`, 'error');
    } finally {
      state.isSubmittingAction = false;
      if (state.drawerTableId) renderDrawer();
    }
  });

  btnOpenSettle?.addEventListener('click', () => {
    const tbl = state.tables.find(t => t.id === state.drawerTableId);
    const ses = tbl ? getSessionForTable(tbl) : null;
    if (!tbl || !ses || !settlePanel) return;
    const sesItems = getItemsForSession(ses.id).filter(i => !i.is_voided);
    const bill = calculateDineInBill(sesItems, state.chargeSettings, {
      serviceChargeWaived: Boolean(ses.service_charge_removed || ses.service_charge_waived),
      discountAmount: Number(ses.discount_amount || 0)
    });
    if (settleAmountLabel) settleAmountLabel.textContent = formatRs(bill.grandTotal);
    if (splitCashInput) splitCashInput.value = String(Math.floor(bill.grandTotal / 2));
    if (splitUpiInput) splitUpiInput.value = String(Math.max(0, round2(bill.grandTotal - Math.floor(bill.grandTotal / 2))));
    settlePanel.style.display = 'flex';
  });

  btnSettleCancel?.addEventListener('click', () => {
    if (settlePanel) settlePanel.style.display = 'none';
  });

  settlePanel?.addEventListener('click', (e) => {
    const modeBtn = e.target.closest('button[data-pay-mode]');
    if (!modeBtn) return;
    state.settleMode = modeBtn.getAttribute('data-pay-mode') || 'cash';
    settlePanel.querySelectorAll('.di-settle-mode-btn').forEach(b => b.classList.toggle('active', b === modeBtn));
    if (splitInputsWrap) splitInputsWrap.style.display = state.settleMode === 'split' ? 'grid' : 'none';
  });

  splitCashInput?.addEventListener('input', () => {
    const tbl = state.tables.find(t => t.id === state.drawerTableId);
    const ses = tbl ? getSessionForTable(tbl) : null;
    if (!ses || !splitUpiInput) return;
    const sesItems = getItemsForSession(ses.id).filter(i => !i.is_voided);
    const bill = calculateDineInBill(sesItems, state.chargeSettings, {
      serviceChargeWaived: Boolean(ses.service_charge_removed || ses.service_charge_waived),
      discountAmount: Number(ses.discount_amount || 0)
    });
    const cashVal = Math.max(0, Math.min(bill.grandTotal, Number(splitCashInput.value) || 0));
    splitUpiInput.value = String(round2(Math.max(0, bill.grandTotal - cashVal)));
  });

  btnConfirmSettle?.addEventListener('click', async () => {
    const tbl = state.tables.find(t => t.id === state.drawerTableId);
    const ses = tbl ? getSessionForTable(tbl) : null;
    if (!tbl || !ses || state.isSubmittingAction) return;
    state.isSubmittingAction = true;
    try {
      const paymentDetails = state.settleMode === 'split'
        ? { cashAmount: Number(splitCashInput?.value || 0), upiAmount: Number(splitUpiInput?.value || 0) }
        : {};
      await callApi('settle_session', {
        sessionId: ses.id,
        tableId: tbl.id,
        paymentMode: state.settleMode,
        paymentDetails,
        paymentSplit: paymentDetails
      });
      broadcastMutation('settle_session');
      closeTableDrawer();
      await bootstrap(true);
      showToast(`✓ Table ${tbl.table_number} settled via ${state.settleMode.toUpperCase()} & freed!`, 'success');
    } catch (err) {
      showToast(`⚠️ ${err?.message || 'Could not settle table'}`, 'error');
    } finally {
      state.isSubmittingAction = false;
    }
  });

  btnDrawerVoidSession?.addEventListener('click', async () => {
    const tbl = state.tables.find(t => t.id === state.drawerTableId);
    const ses = tbl ? getSessionForTable(tbl) : null;
    if (!tbl || !ses || !confirm(`Void and free Table ${tbl.table_number}? All open KOT items on this table will be cancelled.`)) return;
    try {
      await callApi('void_session', { sessionId: ses.id, tableId: tbl.id });
      broadcastMutation('void_session');
      closeTableDrawer();
      await bootstrap(true);
      showToast(`Table ${tbl.table_number} voided & freed`, 'info');
    } catch (err) {
      showToast(`⚠️ ${err?.message || 'Could not void table'}`, 'error');
    }
  });

  btnDrawerPrintBill?.addEventListener('click', async () => {
    const tbl = state.tables.find(t => t.id === state.drawerTableId);
    const ses = tbl ? getSessionForTable(tbl) : null;
    if (!tbl || !ses) return;
    const items = getItemsForSession(ses.id).filter(i => !i.is_voided);
    const bill = calculateDineInBill(items, state.chargeSettings, {
      serviceChargeWaived: Boolean(ses.service_charge_removed || ses.service_charge_waived),
      discountAmount: Number(ses.discount_amount || 0)
    });
    await printReceiptHtml({
      items,
      settings: state.chargeSettings,
      bill,
      meta: {
        invoiceNumber: ses.invoice_number || `${state.chargeSettings.invoice_prefix || 'SMM-DIN-'}DRAFT`,
        tableLabel: tbl.table_number,
        dateStr: new Date(ses.created_at || Date.now()).toLocaleString('en-IN')
      }
    });
  });

  // =========================================================================
  // VIEW 5: WAITERS STAFF MANAGEMENT & FLOOR PORTAL LAUNCHERS
  // =========================================================================
  const waitersListEl = document.getElementById('di-waiters-list');
  const btnAddWaiter = document.getElementById('btn-di-add-waiter');
  const btnCopyWaiterUrl = document.getElementById('btn-di-copy-waiter-url');
  const btnCopyKitchenUrl = document.getElementById('btn-di-copy-kitchen-url');
  const modalWaiterBackdrop = document.getElementById('modal-di-waiter-backdrop');
  const btnWaiterModalClose = document.getElementById('btn-di-waiter-modal-close');
  const btnCancelWaiter = document.getElementById('btn-di-cancel-waiter');
  const formWaiter = document.getElementById('form-di-waiter');
  const waiterModalTitle = document.getElementById('di-waiter-modal-title');
  const waiterEditIdInput = document.getElementById('di-waiter-edit-id');
  const waiterNameInput = document.getElementById('di-waiter-name-input');
  const waiterPinInput = document.getElementById('di-waiter-pin-input');
  const btnGenWaiterPin = document.getElementById('btn-di-gen-waiter-pin');
  const waiterPhoneInput = document.getElementById('di-waiter-phone-input');
  const waiterSectionSelect = document.getElementById('di-waiter-section-select');
  const waiterActiveInput = document.getElementById('di-waiter-active-input');
  const btnDeleteWaiter = document.getElementById('btn-di-delete-waiter');

  function generateUniqueFourDigitPin(excludeWaiterId = null) {
    const used = new Set(
      (state.waiters || [])
        .filter(w => !excludeWaiterId || String(w.id) !== String(excludeWaiterId))
        .map(w => String(w.pin_code || ''))
    );
    for (let i = 0; i < 120; i++) {
      const candidate = String(1000 + Math.floor(Math.random() * 9000));
      if (!used.has(candidate)) return candidate;
    }
    return String(1000 + Math.floor(Math.random() * 9000));
  }

  function renderWaitersView() {
    if (!waitersListEl) return;
    if (state.waitersMigrationRequired) {
      waitersListEl.innerHTML = `
        <div class="di-menu-empty-state" style="grid-column: 1 / -1;">
          <h3>Run Migration 38 for Waiters &amp; Kitchen-In</h3>
          <p>Execute <code>supabase_migration_38_waiters_and_kitchen_in.sql</code> in Supabase SQL Editor to manage 4-digit Waiter PINs, targeted Ready alarms, and the unified Kitchen-In KDS.</p>
        </div>
      `;
      return;
    }

    const waiters = state.waiters || [];
    if (waiters.length === 0) {
      waitersListEl.innerHTML = `
        <div class="di-menu-empty-state" style="grid-column: 1 / -1;">
          <div class="di-menu-empty-icon"><i class="fa-solid fa-user-plus"></i></div>
          <h3>No Waiter Accounts Yet</h3>
          <p>Add your floor captains &amp; stewards (with unique 4-digit PINs) so they can punch orders at <code>/waiter</code> and receive private dish Ready alerts.</p>
          <button type="button" class="btn btn-brand-primary" id="btn-di-empty-add-waiter">+ Add First Waiter</button>
        </div>
      `;
      document.getElementById('btn-di-empty-add-waiter')?.addEventListener('click', () => openWaiterModal(null));
      return;
    }

    const secById = new Map((state.sections || []).map(s => [String(s.id), s]));
    const activeSessions = (state.sessions || []).filter(s => s && ['open', 'billed'].includes(s.status));
    const todayBatches = [...(state.kotBatches || []), ...(state.settledTodayBatches || [])];
    const todaySessions = [...activeSessions, ...(state.settledTodaySessions || [])];

    waitersListEl.innerHTML = waiters.map(w => {
      const sec = w.assigned_section_id ? secById.get(String(w.assigned_section_id)) : null;
      const isPinVisible = state.revealedWaiterPins.has(String(w.id));
      const activeTableCount = activeSessions.filter(s => String(s.waiter_id || '') === String(w.id)).length;
      const roundsCount = todayBatches.filter(b => String(b.waiter_id || '') === String(w.id)).length;
      const salesHandled = round2(
        todaySessions
          .filter(s => String(s.waiter_id || '') === String(w.id))
          .reduce((sum, s) => sum + (Number(s.grand_total) || 0), 0)
      );

      return `
        <div class="di-waiter-card ${w.is_active === false ? 'is-inactive' : ''}" data-waiter-id="${escapeHtml(w.id)}">
          <div class="di-waiter-head">
            <div>
              <h3 class="di-waiter-name">${escapeHtml(w.name)}</h3>
              <div class="di-waiter-meta">
                <span><i class="fa-solid fa-layer-group"></i> ${escapeHtml(sec?.name || 'All Sections')}</span>
                ${w.phone ? `<span>&bull; ${escapeHtml(w.phone)}</span>` : ''}
              </div>
            </div>
            <label class="dinein-toggle-switch" title="Active / Block login">
              <input type="checkbox" class="di-waiter-active-toggle" ${w.is_active !== false ? 'checked' : ''}>
              <span class="dinein-toggle-track"><span class="dinein-toggle-knob"></span></span>
            </label>
          </div>

          <div class="di-waiter-pin-bar">
            <div>
              <span style="font-size:0.72rem; color:var(--kv-muted); display:block; font-weight:700;">4-Digit Login PIN</span>
              <span class="di-waiter-pin-code">${isPinVisible ? escapeHtml(w.pin_code || '----') : '••••'}</span>
            </div>
            <div style="display:flex; gap:6px;">
              <button type="button" class="di-row-action-btn" data-action="toggle-pin" title="${isPinVisible ? 'Hide PIN' : 'Show PIN'}">
                <i class="fa-regular ${isPinVisible ? 'fa-eye-slash' : 'fa-eye'}"></i>
              </button>
              <button type="button" class="btn btn-secondary-admin btn-di-sm" data-action="reset-pin">Reset PIN</button>
            </div>
          </div>

          <div class="di-waiter-stats-row">
            <div class="di-waiter-stat-box">
              <strong>${activeTableCount}</strong>
              <span>Active Tables</span>
            </div>
            <div class="di-waiter-stat-box">
              <strong>${roundsCount}</strong>
              <span>KOT Rounds</span>
            </div>
            <div class="di-waiter-stat-box">
              <strong>${formatRs(salesHandled)}</strong>
              <span>Sales Today</span>
            </div>
          </div>

          <div class="di-waiter-footer">
            <span class="di-table-status-badge ${w.is_active !== false ? 'is-free' : 'is-inactive'}">
              ${w.is_active !== false ? 'Login Enabled' : 'Blocked'}
            </span>
            <div class="di-row-actions">
              <button type="button" class="di-row-action-btn" data-action="edit-waiter" title="Edit waiter"><i class="fa-solid fa-pen"></i></button>
              <button type="button" class="di-row-action-btn is-delete" data-action="del-waiter" title="Remove waiter"><i class="fa-solid fa-trash"></i></button>
            </div>
          </div>
        </div>
      `;
    }).join('');
  }

  function openWaiterModal(waiter = null) {
    if (!modalWaiterBackdrop) return;
    if (waiterSectionSelect) {
      waiterSectionSelect.innerHTML = [
        `<option value="">All Sections</option>`,
        ...(state.sections || []).map(s => `<option value="${escapeHtml(s.id)}">${escapeHtml(s.name)}</option>`)
      ].join('');
      waiterSectionSelect.value = waiter?.assigned_section_id || '';
    }
    if (waiterEditIdInput) waiterEditIdInput.value = waiter ? waiter.id : '';
    if (waiterNameInput) waiterNameInput.value = waiter ? waiter.name : '';
    if (waiterPinInput) waiterPinInput.value = waiter ? (waiter.pin_code || '') : generateUniqueFourDigitPin(null);
    if (waiterPhoneInput) waiterPhoneInput.value = waiter ? (waiter.phone || '') : '';
    if (waiterActiveInput) waiterActiveInput.checked = waiter ? waiter.is_active !== false : true;
    if (waiterModalTitle) waiterModalTitle.textContent = waiter ? `Edit Waiter — ${waiter.name}` : 'Add Waiter Staff';
    if (btnDeleteWaiter) btnDeleteWaiter.style.display = waiter ? 'inline-flex' : 'none';
    modalWaiterBackdrop.classList.add('open');
    backNav?.pushStep?.('modal-di-waiter', () => closeWaiterModal());
    setTimeout(() => waiterNameInput?.focus(), 60);
  }

  function closeWaiterModal() {
    modalWaiterBackdrop?.classList.remove('open');
    backNav?.removeStep?.('modal-di-waiter');
  }

  btnAddWaiter?.addEventListener('click', () => openWaiterModal(null));
  btnWaiterModalClose?.addEventListener('click', closeWaiterModal);
  btnCancelWaiter?.addEventListener('click', closeWaiterModal);
  btnGenWaiterPin?.addEventListener('click', () => {
    if (waiterPinInput) waiterPinInput.value = generateUniqueFourDigitPin(waiterEditIdInput?.value || null);
  });

  [btnCopyWaiterUrl, btnCopyKitchenUrl].forEach((btn, idx) => {
    btn?.addEventListener('click', async () => {
      const targetUrl = `${window.location.origin}${idx === 0 ? '/waiter' : '/kitchen-in'}`;
      try {
        await navigator.clipboard.writeText(targetUrl);
        showToast(`✓ Copied ${targetUrl}`, 'success');
      } catch {
        showToast(`URL: ${targetUrl}`, 'info');
      }
    });
  });

  formWaiter?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const id = waiterEditIdInput?.value?.trim() || null;
    const name = waiterNameInput?.value?.trim() || '';
    const pinCode = waiterPinInput?.value?.trim() || '';
    const phone = waiterPhoneInput?.value?.trim() || null;
    const assignedSectionId = waiterSectionSelect?.value?.trim() || null;
    const isActive = waiterActiveInput ? waiterActiveInput.checked : true;
    if (!name || !/^\d{4}$/.test(pinCode)) {
      showToast('Enter a valid name and 4-digit numeric PIN.', 'warning');
      return;
    }
    try {
      await callApi('save_waiter', {
        waiter: { id, name, pin_code: pinCode, phone, assigned_section_id: assignedSectionId, is_active: isActive }
      });
      broadcastMutation('save_waiter');
      closeWaiterModal();
      await bootstrap(true);
      showToast(`✓ Waiter "${name}" saved (PIN: ${pinCode})`, 'success');
    } catch (err) {
      showToast(`⚠️ ${err?.message || 'Could not save waiter'}`, 'error');
    }
  });

  btnDeleteWaiter?.addEventListener('click', async () => {
    const id = waiterEditIdInput?.value?.trim();
    if (!id || !confirm('Remove this waiter account permanently?')) return;
    try {
      await callApi('delete_waiter', { id });
      broadcastMutation('delete_waiter');
      closeWaiterModal();
      await bootstrap(true);
      showToast('Waiter removed', 'info');
    } catch (err) {
      showToast(`⚠️ ${err?.message || 'Could not remove waiter'}`, 'error');
    }
  });

  waitersListEl?.addEventListener('change', async (e) => {
    if (!e.target.classList.contains('di-waiter-active-toggle')) return;
    const card = e.target.closest('.di-waiter-card[data-waiter-id]');
    const w = state.waiters.find(x => String(x.id) === String(card?.getAttribute('data-waiter-id')));
    if (!w) return;
    try {
      await callApi('save_waiter', { waiter: { ...w, is_active: Boolean(e.target.checked) } });
      broadcastMutation('save_waiter');
      await bootstrap(true);
      showToast(`${w.name} ${e.target.checked ? 'activated' : 'blocked'}`, 'info');
    } catch (err) {
      showToast(`⚠️ ${err?.message || 'Could not update waiter status'}`, 'error');
      renderWaitersView();
    }
  });

  waitersListEl?.addEventListener('click', async (e) => {
    const btn = e.target.closest('button[data-action]');
    if (!btn) return;
    const card = btn.closest('.di-waiter-card[data-waiter-id]');
    const w = state.waiters.find(x => String(x.id) === String(card?.getAttribute('data-waiter-id')));
    if (!w) return;
    const act = btn.getAttribute('data-action');
    if (act === 'toggle-pin') {
      const k = String(w.id);
      if (state.revealedWaiterPins.has(k)) state.revealedWaiterPins.delete(k);
      else state.revealedWaiterPins.add(k);
      renderWaitersView();
    } else if (act === 'reset-pin') {
      const nextPin = generateUniqueFourDigitPin(w.id);
      if (!confirm(`Reset ${w.name}'s PIN to ${nextPin}?`)) return;
      try {
        await callApi('save_waiter', { waiter: { ...w, pin_code: nextPin } });
        state.revealedWaiterPins.add(String(w.id));
        broadcastMutation('save_waiter');
        await bootstrap(true);
        showToast(`✓ New PIN for ${w.name}: ${nextPin}`, 'success');
      } catch (err) {
        showToast(`⚠️ ${err?.message || 'Could not reset PIN'}`, 'error');
      }
    } else if (act === 'edit-waiter') {
      openWaiterModal(w);
    } else if (act === 'del-waiter') {
      if (!confirm(`Delete waiter "${w.name}"?`)) return;
      try {
        await callApi('delete_waiter', { id: w.id });
        broadcastMutation('delete_waiter');
        await bootstrap(true);
        showToast('Waiter removed', 'info');
      } catch (err) {
        showToast(`⚠️ ${err?.message || 'Could not remove waiter'}`, 'error');
      }
    }
  });

  // =========================================================================
  // MODAL STACK / ESCAPE / VISIBILITY LIFECYCLE
  // =========================================================================
  function isAnyModalOpen() {
    return Boolean(
      modalCancelItemBackdrop?.classList.contains('open') ||
      modalWaiterBackdrop?.classList.contains('open') ||
      modalReceiptBackdrop?.classList.contains('open') ||
      modalDishBackdrop?.classList.contains('open') ||
      modalCatBackdrop?.classList.contains('open') ||
      modalCatsBackdrop?.classList.contains('open') ||
      modalCopyMenuBackdrop?.classList.contains('open') ||
      modalTableBackdrop?.classList.contains('open') ||
      modalSectionBackdrop?.classList.contains('open')
    );
  }

  function closeTopModal() {
    if (modalCancelItemBackdrop?.classList.contains('open')) { closeCancelItemModal(); return true; }
    if (modalWaiterBackdrop?.classList.contains('open')) { closeWaiterModal(); return true; }
    if (modalReceiptBackdrop?.classList.contains('open')) { closeReceiptModal(); return true; }
    if (modalDishBackdrop?.classList.contains('open')) { closeDishModal(); return true; }
    if (modalCatBackdrop?.classList.contains('open')) { closeCatModal(); return true; }
    if (modalCatsBackdrop?.classList.contains('open')) { closeCatsManagerModal(); return true; }
    if (modalCopyMenuBackdrop?.classList.contains('open')) { closeCopyMenuModal(); return true; }
    if (modalTableBackdrop?.classList.contains('open')) { closeTableModal(); return true; }
    if (modalSectionBackdrop?.classList.contains('open')) { closeSectionModal(); return true; }
    return false;
  }

  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape') return;
    if (closeTopModal()) return;
    if (drawerBackdrop?.classList.contains('open')) closeTableDrawer();
  });

  document.addEventListener('visibilitychange', () => {
    if (!document.hidden && (viewTables?.classList.contains('active') || viewBill?.classList.contains('active'))) {
      scheduleElapsedRefresh();
    }
  });

  return {
    bootstrap,
    startRealtime,
    switchDineInView,
    renderActiveView,
    getOccupiedTablesCount,
    openTableDrawer,
    closeTableDrawer,
    isDrawerOpen: () => Boolean(drawerBackdrop?.classList.contains('open')),
    isAnyModalOpen,
    closeTopModal,
    hasActiveModal: isAnyModalOpen,
    onDishesUpdated: () => {
      if (state.activeView === 'view-dinein-menu') renderMenuView();
      if (state.drawerTableId && drawerBackdrop?.classList.contains('open')) renderDrawerMenu();
    },
    applyKitchenStockPatch: ({ ids = [], isAvailable = true, stockOutMode = null, stockOutDate = null } = {}) => {
      const cleanIds = Array.isArray(ids) ? ids : [];
      if (cleanIds.length === 0) return 0;
      const prev = state.dineInMenuItems;
      const next = applyKitchenStockPatchToList(prev, { ids: cleanIds, isAvailable, availField: 'is_available', stockOutMode, stockOutDate });
      if (next === prev) return 0;
      state.dineInMenuItems = next;
      if (state.activeView === 'view-dinein-menu') renderMenuView();
      if (state.drawerTableId && drawerBackdrop?.classList.contains('open')) renderDrawerMenu();
      return cleanIds.length;
    },
    teardown: () => {
      if (elapsedRefreshTimer) clearTimeout(elapsedRefreshTimer);
      elapsedRefreshTimer = null;
      dataService.teardownDineInRealtime?.();
    }
  };
}
