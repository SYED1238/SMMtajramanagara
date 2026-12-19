/**
 * SMM Taj Imperia — Walk-In Parcel POS Controller (Phase 3)
 * Manages:
 * - Orders Counter (Menu Picker, Current Cart, Compact Top Parcel Fee Box, Ready/Rejected Alerts)
 * - Independent Parcel Menu (Categories/Dishes CRUD + 1-Click Copy from Delivery or Dine-In)
 * - GST & Charges + Dedicated Parcel Fee Config + Live Sample Bill Preview
 * - Bill It Cashier Desk (Sequential SMM-PRC-XXXX Invoices, Dynamic UPI QR 80mm Print, Settled History, CSV)
 * Zero Polling: uses Supabase Realtime on parcel_orders / parcel_order_items / parcel_* patching payload.new.
 */
import {
  PARCEL_STATIONS,
  PARCEL_GST_SCHEMES,
  DEFAULT_PARCEL_CHARGE_SETTINGS,
  sanitizeParcelChargeSettings,
  calculateParcelBill,
  normalizeKotStation,
  inferKotStationFromDish,
  buildUpiPaymentUri,
  applyRealtimeRowDelta
} from './api/_parcel.js';
import { getIstDateKey, applyKitchenStockPatchToList, round2 } from './api/_dineIn.js';
import {
  formatRs,
  ensureQrDataUrl,
  hydrateQrPlaceholders,
  buildThermalReceiptHtml,
  buildWhatsappReceiptSummary
} from './adminReceipt.js';

const SAMPLE_PARCEL_PREVIEW_ITEMS = Object.freeze([
  { item_name: 'Chicken Dum Biryani', unit_price: 340, qty: 2 },
  { item_name: 'Paneer Tikka', unit_price: 280, qty: 1 }
]);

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

function formatParcelStatusLabel(status) {
  const s = String(status || 'pending').toLowerCase();
  if (s === 'preparing') return 'Preparing';
  if (s === 'ready') return 'Ready';
  if (s === 'collected') return 'Collected';
  if (s === 'rejected') return 'Rejected';
  if (s === 'cancelled') return 'Cancelled';
  return 'Pending';
}

const PARCEL_CHANGEABLE_STATUSES = Object.freeze([
  { id: 'pending', label: 'Pending' },
  { id: 'preparing', label: 'Preparing' },
  { id: 'ready', label: 'Ready' },
  { id: 'collected', label: 'Collected' },
  { id: 'cancelled', label: 'Cancelled' }
]);

function csvCell(val) {
  return `"${String(val ?? '').replace(/"/g, '""')}"`;
}

function playParcelTone(kind = 'ready') {
  if (typeof window === 'undefined') return;
  try {
    const AudioCtor = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtor) return;
    const ctx = new AudioCtor();
    const tones = kind === 'rejected'
      ? [[440, 0, 0.16], [330, 0.18, 0.25], [330, 0.45, 0.25]]
      : [[880, 0, 0.16], [1174.66, 0.17, 0.26]];
    for (const [freq, off, dur] of tones) {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      const start = ctx.currentTime + off;
      osc.type = kind === 'rejected' ? 'sawtooth' : 'triangle';
      osc.frequency.setValueAtTime(freq, start);
      gain.gain.setValueAtTime(0.001, start);
      gain.gain.exponentialRampToValueAtTime(0.18, start + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.001, start + dur);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(start);
      osc.stop(start + dur + 0.02);
    }
    setTimeout(() => { try { ctx.close(); } catch {} }, 1200);
  } catch {}
}

export function createParcelController({
  dataService,
  cloudflareR2Service = null,
  compressImageFile = null,
  showToast,
  escapeHtml,
  sanitizeUrl,
  backNav,
  ensureAdminToken,
  isStaffSessionActive,
  isActiveWorkspace = () => true,
  onBadgeCountChange
} = {}) {
  const state = {
    initialized: false,
    isBootstrapping: false,
    migrationRequired: false,
    activeView: 'view-parcel',
    parcelCategories: [],
    parcelMenuItems: [],
    chargeSettings: sanitizeParcelChargeSettings(DEFAULT_PARCEL_CHARGE_SETTINGS),
    draftChargeSettings: sanitizeParcelChargeSettings(DEFAULT_PARCEL_CHARGE_SETTINGS),
    chargeSettingsDirty: false,
    orders: [],
    itemsByOrder: {},
    settledTodayOrders: [],
    settledListOrders: [],
    // Orders Counter Cart & Filter + Create Order / Order Subtabs
    ordersSubTab: 'create',
    ordersSearch: '',
    ordersCategoryFilter: 'all',
    createdOrdersSearch: '',
    createdOrdersStatusFilter: 'all',
    createdOrderPayMode: 'cash',
    selectedCreatedOrderId: null,
    isUpdatingCreatedStatus: false,
    isSettlingCreatedOrder: false,
    isPrintingCreatedOrder: false,
    cart: [], // [{ key, menu_item_id, item_name, unit_price, qty, notes, kot_station }]
    customerName: '',
    customerPhone: '',
    lastSentOrder: null,
    // Menu View Filters
    menuSearch: '',
    menuStationFilter: 'all',
    menuCategoryFilter: 'all',
    // Bill It Desk State
    billSubTab: 'active',
    billSearch: '',
    billStatusFilter: 'all',
    selectedBillOrderId: null,
    billDiscountType: 'flat',
    billDiscountValue: 0,
    billDiscountReason: '',
    billPayMode: 'cash',
    billSplitCash: 0,
    billSplitUpi: 0,
    billDateFilter: 'today',
    billCustomDate: getIstDateKey(),
    // Modals & Helpers
    copySourceChannel: 'delivery',
    qrDataUrlCache: new Map(),
    activeReceiptData: null,
    feeSaveTimer: null,
    feeSavedTimer: null
  };

  // DOM References
  const viewOrders = document.getElementById('view-parcel');
  const viewMenu = document.getElementById('view-parcel-menu');
  const viewGst = document.getElementById('view-parcel-gst');
  const viewBill = document.getElementById('view-parcel-bill');
  const allViews = [viewOrders, viewMenu, viewGst, viewBill];

  const parcelNavBtns = Array.from(document.querySelectorAll('.prc-nav-btn[data-parcel-target]'));
  const ordersBadgeEl = document.getElementById('capsule-parcel-orders-badge');
  const billBadgeEl = document.getElementById('capsule-parcel-bill-badge');

  // Orders View
  const kpiKitchen = document.getElementById('prc-kpi-kitchen');
  const kpiReady = document.getElementById('prc-kpi-ready');
  const kpiRejected = document.getElementById('prc-kpi-rejected');
  const kpiCollected = document.getElementById('prc-kpi-collected');
  const urgentBannerEl = document.getElementById('prc-urgent-alert-banner');
  const migrationBannerEl = document.getElementById('prc-migration-banner');

  const ordersSearchInput = document.getElementById('prc-orders-search');
  const btnOrdersClearSearch = document.getElementById('btn-prc-orders-clear-search');
  const ordersCatPills = document.getElementById('prc-orders-cat-pills');
  const ordersEmptyMenu = document.getElementById('prc-orders-empty-menu');
  const pickerGrid = document.getElementById('prc-picker-grid');
  const btnEmptyCopyDelOrders = document.getElementById('btn-prc-empty-copy-delivery');
  const btnEmptyCopyDiOrders = document.getElementById('btn-prc-empty-copy-dinein');

  const custNameInput = document.getElementById('prc-cust-name');
  const custPhoneInput = document.getElementById('prc-cust-phone');
  const cartCountSub = document.getElementById('prc-cart-count-sub');
  const cartItemsList = document.getElementById('prc-cart-items-list');
  const cartBreakdown = document.getElementById('prc-cart-breakdown');
  const btnClearCart = document.getElementById('btn-prc-clear-cart');
  const btnCreateOrder = document.getElementById('btn-prc-create-order');
  const recentSentStrip = document.getElementById('prc-recent-sent-strip');

  const btnSubtabCreate = document.getElementById('btn-prc-subtab-create');
  const btnSubtabOrders = document.getElementById('btn-prc-subtab-orders');
  const ordersListTabCount = document.getElementById('prc-orders-list-tab-count');
  const ordersPaneCreate = document.getElementById('prc-orders-pane-create');
  const ordersPaneList = document.getElementById('prc-orders-pane-list');
  const createdOrdersSearchInput = document.getElementById('prc-created-orders-search');
  const createdStatusPills = document.getElementById('prc-created-status-pills');
  const createdOrdersList = document.getElementById('prc-created-orders-list');
  const createdOrderDetail = document.getElementById('prc-created-order-detail');

  // Compact Top Fee Box controls (across both Orders & Menu)
  const quickFeeEnabledInputs = Array.from(document.querySelectorAll('.prc-quick-fee-enabled'));
  const quickFeeAmountInputs = Array.from(document.querySelectorAll('.prc-quick-fee-amount'));
  const quickFeeModePills = Array.from(document.querySelectorAll('.prc-fee-mode-pill[data-prc-fee-mode]'));
  const quickFeeHints = [document.getElementById('prc-fee-hint-orders'), document.getElementById('prc-fee-hint-menu')];
  const quickFeeSavedPills = [document.getElementById('prc-fee-saved-orders'), document.getElementById('prc-fee-saved-menu')];

  // Menu View
  const btnAddDish = document.getElementById('btn-prc-add-dish');
  const btnOpenCopyMenu = document.getElementById('btn-prc-open-copy-menu');
  const menuSearchInput = document.getElementById('prc-menu-search');
  const btnMenuClearSearch = document.getElementById('btn-prc-menu-clear-search');
  const menuStationPills = document.getElementById('prc-menu-station-pills');
  const menuCatPills = document.getElementById('prc-menu-category-pills');
  const btnAddCategory = document.getElementById('btn-prc-add-category');
  const btnManageCategories = document.getElementById('btn-prc-manage-categories');
  const menuEmptyState = document.getElementById('prc-menu-empty-state');
  const menuListCard = document.getElementById('prc-menu-list-card');
  const menuRowsEl = document.getElementById('prc-menu-rows');
  const btnMenuEmptyCopyDel = document.getElementById('btn-prc-menu-empty-copy-delivery');
  const btnMenuEmptyCopyDi = document.getElementById('btn-prc-menu-empty-copy-dinein');
  const btnMenuEmptyCreateScratch = document.getElementById('btn-prc-menu-empty-create-scratch');

  // GST & Charges View
  const gstEnabledInput = document.getElementById('prc-gst-enabled');
  const gstSchemeSelect = document.getElementById('prc-gst-scheme');
  const gstModeGroup = document.getElementById('prc-gst-mode-group');
  const cgstInput = document.getElementById('prc-cgst-percent');
  const sgstInput = document.getElementById('prc-sgst-percent');
  const gstinInput = document.getElementById('prc-gstin');
  const fssaiInput = document.getElementById('prc-fssai');
  const sacCodeInput = document.getElementById('prc-sac-code');
  const invoicePrefixInput = document.getElementById('prc-invoice-prefix');
  const gstFeeEnabledInput = document.getElementById('prc-fee-enabled');
  const gstFeeModeGroup = document.getElementById('prc-gst-fee-mode-group');
  const gstFeeAmountInput = document.getElementById('prc-fee-amount');
  const gstFeeTaxableInput = document.getElementById('prc-fee-taxable');
  const extraChargesListEl = document.getElementById('prc-extra-charges-list');
  const btnAddExtraCharge = document.getElementById('btn-prc-add-extra-charge');
  const autoRoundOffInput = document.getElementById('prc-auto-round-off');
  const qrEnabledInput = document.getElementById('prc-qr-enabled');
  const upiIdInput = document.getElementById('prc-upi-id');
  const upiPayeeNameInput = document.getElementById('prc-upi-payee-name');
  const billFooterNoteInput = document.getElementById('prc-bill-footer-note');
  const btnSaveGstTop = document.getElementById('btn-prc-save-gst-top');
  const btnSaveGstBottom = document.getElementById('btn-prc-save-gst');
  const liveBillPreview = document.getElementById('prc-live-bill-preview');

  // Bill It View
  const billHeroUnpaidCount = document.getElementById('prc-bill-hero-unpaid-count');
  const billHeroUnpaidVal = document.getElementById('prc-bill-hero-unpaid-value');
  const billHeroSettledTotal = document.getElementById('prc-bill-hero-settled-total');
  const billHeroCash = document.getElementById('prc-bill-hero-cash');
  const billHeroUpi = document.getElementById('prc-bill-hero-upi');
  const billHeroCard = document.getElementById('prc-bill-hero-card');
  const btnExportCsv = document.getElementById('btn-prc-export-csv');
  const btnBillTabActive = document.getElementById('btn-prc-bill-tab-active');
  const btnBillTabSettled = document.getElementById('btn-prc-bill-tab-settled');
  const billActiveTabCount = document.getElementById('prc-bill-active-tab-count');
  const billSettledTabCount = document.getElementById('prc-bill-settled-tab-count');
  const billPaneActive = document.getElementById('prc-bill-pane-active');
  const billPaneSettled = document.getElementById('prc-bill-pane-settled');
  const billTokenSearch = document.getElementById('prc-bill-token-search');
  const btnBillClearSearch = document.getElementById('btn-prc-bill-clear-search');
  const billStatusPills = document.getElementById('prc-bill-status-pills');
  const billOrderList = document.getElementById('prc-bill-order-list');
  const billEmptySelection = document.getElementById('prc-bill-empty-selection');
  const billSelectedWrap = document.getElementById('prc-bill-selected-wrap');
  const billSelectedToken = document.getElementById('prc-bill-selected-token');
  const billSelectedStatus = document.getElementById('prc-bill-selected-status');
  const billSelectedPayStatus = document.getElementById('prc-bill-selected-pay-status');
  const billSelectedInvoice = document.getElementById('prc-bill-selected-invoice');
  const billSelectedMeta = document.getElementById('prc-bill-selected-meta');
  const btnBillMarkCollected = document.getElementById('btn-prc-bill-mark-collected');
  const billRejectedPanel = document.getElementById('prc-bill-rejected-panel');
  const billItemsBox = document.getElementById('prc-bill-items-box');
  const billCashierControls = document.getElementById('prc-bill-cashier-controls');
  const billDiscountType = document.getElementById('prc-bill-discount-type');
  const billDiscountVal = document.getElementById('prc-bill-discount-value');
  const billDiscountReason = document.getElementById('prc-bill-discount-reason');
  const billTotalsBox = document.getElementById('prc-bill-totals-box');
  const billActionsCard = document.getElementById('prc-bill-actions-card');
  const btnFireBillQr = document.getElementById('btn-prc-fire-bill-qr');
  const billPayModes = document.getElementById('prc-bill-pay-modes');
  const billSplitWrap = document.getElementById('prc-bill-split-wrap');
  const billSplitCash = document.getElementById('prc-bill-split-cash');
  const billSplitUpi = document.getElementById('prc-bill-split-upi');
  const billSplitCheck = document.getElementById('prc-bill-split-check');
  const btnMarkPaid = document.getElementById('btn-prc-mark-paid');
  const btnMarkPaidCollected = document.getElementById('btn-prc-mark-paid-collected');
  const billDatePills = document.getElementById('prc-bill-date-pills');
  const billDateInput = document.getElementById('prc-bill-date-input');
  const billSettledList = document.getElementById('prc-bill-settled-list');

  // Modals
  const modalCopyBackdrop = document.getElementById('modal-prc-copy-menu-backdrop');
  const btnCopyClose = document.getElementById('btn-prc-copy-modal-close');
  const btnCopyCancel = document.getElementById('btn-prc-cancel-copy-menu');
  const btnCopyConfirm = document.getElementById('btn-prc-confirm-copy-menu');
  const copySourceGroup = document.getElementById('prc-copy-source-group');
  const copyModesList = document.getElementById('prc-copy-modes-list');
  const copyReplaceWarning = document.getElementById('prc-copy-replace-warning');

  const modalCatsBackdrop = document.getElementById('modal-prc-categories-backdrop');
  const btnCatsClose = document.getElementById('btn-prc-cats-modal-close');
  const btnCatsOpenNew = document.getElementById('btn-prc-cats-open-new');
  const catsManageList = document.getElementById('prc-cats-manage-list');

  const modalCatFormBackdrop = document.getElementById('modal-prc-cat-form-backdrop');
  const btnCatFormClose = document.getElementById('btn-prc-cat-form-close');
  const btnCatCancel = document.getElementById('btn-prc-cancel-cat');
  const formCat = document.getElementById('form-prc-category');
  const catModalTitle = document.getElementById('prc-cat-modal-title');
  const catEditId = document.getElementById('prc-cat-edit-id');
  const catNameInput = document.getElementById('prc-cat-name-input');
  const catSortInput = document.getElementById('prc-cat-sort-input');
  const catSubInput = document.getElementById('prc-cat-subtitle-input');
  const catEmojiInput = document.getElementById('prc-cat-emoji-input');
  const catActiveInput = document.getElementById('prc-cat-active-input');
  const btnDeleteCat = document.getElementById('btn-prc-delete-category');

  const modalDishBackdrop = document.getElementById('modal-prc-dish-backdrop');
  const btnDishClose = document.getElementById('btn-prc-dish-modal-close');
  const btnDishCancel = document.getElementById('btn-prc-cancel-dish');
  const formDish = document.getElementById('form-prc-dish');
  const dishModalTitle = document.getElementById('prc-dish-modal-title');
  const dishEditId = document.getElementById('prc-dish-edit-id');
  const dishAvailInput = document.getElementById('prc-dish-available-input');
  const dishComboInput = document.getElementById('prc-dish-is-combo-input');
  const dishPortionsInput = document.getElementById('prc-dish-has-portions-input');
  const dishNameInput = document.getElementById('prc-dish-name-input');
  const dishCatSelect = document.getElementById('prc-dish-category-select');
  const dishStationSelect = document.getElementById('prc-dish-station-select');
  const dishDietInput = document.getElementById('prc-dish-diet-input');
  const dishPortionsEditor = document.getElementById('prc-dish-portions-editor');
  const dishDefaultPortionSelect = document.getElementById('prc-dish-default-portion-select');
  const dishHalfInStock = document.getElementById('prc-dish-half-instock');
  const dishHalfPrice = document.getElementById('prc-dish-half-price-input');
  const dishFullInStock = document.getElementById('prc-dish-full-instock');
  const dishFullPrice = document.getElementById('prc-dish-full-price-input');
  const dishPriceInput = document.getElementById('prc-dish-price-input');
  const dishSortInput = document.getElementById('prc-dish-sort-input');
  const dishDescInput = document.getElementById('prc-dish-desc-input');
  const dishImageInput = document.getElementById('prc-dish-image-input');
  const dishFileUpload = document.getElementById('prc-dish-file-upload');
  const dishPreviewImg = document.getElementById('prc-dish-preview-img');
  const dishEmptyPreview = document.getElementById('prc-dish-empty-preview');
  const dishUploadStatus = document.getElementById('prc-dish-upload-status');
  const btnClearDishImg = document.getElementById('btn-prc-clear-dish-image');
  const btnDeleteDish = document.getElementById('btn-prc-delete-dish');

  const modalReceiptBackdrop = document.getElementById('modal-prc-receipt-backdrop');
  const btnReceiptClose = document.getElementById('btn-prc-receipt-modal-close');
  const btnReceiptCloseFooter = document.getElementById('btn-prc-close-receipt-footer');
  const receiptTitle = document.getElementById('prc-receipt-modal-title');
  const receiptSub = document.getElementById('prc-receipt-modal-sub');
  const receiptBody = document.getElementById('prc-receipt-modal-body');
  const btnPrintReceipt = document.getElementById('btn-prc-print-receipt');
  const btnCopyWhatsapp = document.getElementById('btn-prc-copy-whatsapp');

  async function callApi(action, payload = {}) {
    const token = await ensureAdminToken('admin');
    if (!token) throw new Error('Admin session expired. Please unlock with your PIN.');
    const res = await fetch('/api/parcel', {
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
      throw err;
    }
    return data;
  }

  function getActiveOrUnpaidOrders() {
    return (state.orders || []).filter(o => (
      o && (['pending', 'preparing', 'ready', 'rejected'].includes(o.status) || o.payment_status === 'unpaid') && o.status !== 'cancelled'
    ));
  }

  function getReadyAndRejectedAlerts() {
    const alerts = [];
    for (const o of state.orders || []) {
      if (!o || o.status === 'cancelled') continue;
      if (o.status === 'rejected' || o.status === 'ready') alerts.push(o);
    }
    return alerts;
  }

  function syncBadges() {
    const activeOrders = getActiveOrUnpaidOrders();
    const readyCount = activeOrders.filter(o => o.status === 'ready').length;
    const rejectedCount = activeOrders.filter(o => o.status === 'rejected').length;
    const unpaidCount = activeOrders.filter(o => o.payment_status === 'unpaid' && o.status !== 'rejected').length;
    const topBadge = readyCount + rejectedCount > 0
      ? (readyCount + rejectedCount)
      : activeOrders.filter(o => !['collected', 'cancelled'].includes(o.status)).length;

    if (ordersBadgeEl) {
      ordersBadgeEl.textContent = String(readyCount + rejectedCount);
      ordersBadgeEl.style.display = (readyCount + rejectedCount) > 0 ? 'inline-flex' : 'none';
    }
    if (billBadgeEl) {
      billBadgeEl.textContent = String(unpaidCount);
      billBadgeEl.style.display = unpaidCount > 0 ? 'inline-flex' : 'none';
    }
    if (typeof onBadgeCountChange === 'function') {
      onBadgeCountChange(topBadge);
    }
  }

  // =========================================================================
  // COMPACT TOP PARCEL FEE BAR SYNC (Orders, Menu, GST & Charges, Bill It)
  // =========================================================================
  function syncTopParcelFeeBar() {
    const s = state.chargeSettings;
    const mode = s.parcel_fee_mode === 'per_item' ? 'per_item' : 'per_order';
    const enabled = s.parcel_fee_enabled !== false;
    const amt = round2(Number(s.parcel_fee_amount) || 0);

    quickFeeEnabledInputs.forEach(inp => { inp.checked = enabled; });
    quickFeeAmountInputs.forEach(inp => {
      if (document.activeElement !== inp) inp.value = String(amt);
    });
    quickFeeModePills.forEach(btn => {
      btn.classList.toggle('active', btn.getAttribute('data-prc-fee-mode') === mode);
    });

    const hint = !enabled || amt <= 0
      ? 'Parcel Fee is OFF for new orders'
      : (mode === 'per_item'
          ? `₹${amt} added per item qty (₹${amt} × total qty)`
          : `Flat ₹${amt} added once per parcel order`);
    quickFeeHints.forEach(el => { if (el) el.textContent = hint; });
  }

  async function persistQuickParcelFee(immediate = false) {
    if (state.feeSaveTimer) {
      clearTimeout(state.feeSaveTimer);
      state.feeSaveTimer = null;
    }
    const runSave = async () => {
      try {
        const res = await callApi('save_parcel_fee_quick', {
          parcel_fee_enabled: state.chargeSettings.parcel_fee_enabled,
          parcel_fee_mode: state.chargeSettings.parcel_fee_mode,
          parcel_fee_amount: state.chargeSettings.parcel_fee_amount,
          parcel_fee_taxable: state.chargeSettings.parcel_fee_taxable
        });
        if (res?.settings) {
          state.chargeSettings = sanitizeParcelChargeSettings(res.settings);
          if (!state.chargeSettingsDirty) {
            state.draftChargeSettings = sanitizeParcelChargeSettings(res.settings);
          }
          syncTopParcelFeeBar();
          if (state.activeView === 'view-parcel') renderCart();
        }
        quickFeeSavedPills.forEach(el => { if (el) el.style.display = 'inline-flex'; });
        if (state.feeSavedTimer) clearTimeout(state.feeSavedTimer);
        state.feeSavedTimer = setTimeout(() => {
          quickFeeSavedPills.forEach(el => { if (el) el.style.display = 'none'; });
        }, 1600);
      } catch (err) {
        if (!err?.migrationRequired) showToast(`⚠️ ${err?.message || 'Could not update Parcel Fee'}`, 'error');
      }
    };
    if (immediate) await runSave();
    else state.feeSaveTimer = setTimeout(runSave, 450);
  }

  function applyQuickParcelFeePatch(patch, immediate = false) {
    state.chargeSettings = sanitizeParcelChargeSettings({ ...state.chargeSettings, ...patch });
    if (!state.chargeSettingsDirty) {
      state.draftChargeSettings = sanitizeParcelChargeSettings(state.chargeSettings);
    }
    syncTopParcelFeeBar();
    renderCart();
    if (state.activeView === 'view-parcel-gst') syncGstInputs();
    persistQuickParcelFee(immediate);
  }

  quickFeeEnabledInputs.forEach(inp => {
    inp.addEventListener('change', () => applyQuickParcelFeePatch({ parcel_fee_enabled: Boolean(inp.checked) }, true));
  });
  quickFeeAmountInputs.forEach(inp => {
    inp.addEventListener('input', () => {
      const val = Math.max(0, Number(inp.value) || 0);
      applyQuickParcelFeePatch({ parcel_fee_amount: val }, false);
    });
  });
  quickFeeModePills.forEach(pill => {
    pill.addEventListener('click', () => {
      const nextMode = pill.getAttribute('data-prc-fee-mode') === 'per_item' ? 'per_item' : 'per_order';
      applyQuickParcelFeePatch({ parcel_fee_mode: nextMode }, true);
    });
  });

  // =========================================================================
  // VIEW SWITCHING & BOOTSTRAP
  // =========================================================================
  function canRenderWorkspaceDom() {
    return typeof isActiveWorkspace === 'function' ? Boolean(isActiveWorkspace()) : true;
  }

  function switchParcelView(targetView) {
    const clean = allViews.some(v => v && v.id === targetView) ? targetView : 'view-parcel';
    state.activeView = clean;
    parcelNavBtns.forEach(btn => {
      btn.classList.toggle('active', btn.getAttribute('data-parcel-target') === clean);
    });
    if (!canRenderWorkspaceDom()) {
      allViews.forEach(v => { if (v) v.classList.remove('active'); });
      return;
    }
    allViews.forEach(v => {
      if (v) v.classList.toggle('active', v.id === clean);
    });
    renderActiveView();
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }

  parcelNavBtns.forEach(btn => {
    btn.addEventListener('click', () => switchParcelView(btn.getAttribute('data-parcel-target')));
  });

  async function bootstrap(silent = false) {
    if (state.isBootstrapping) return;
    if (!isStaffSessionActive('admin') && !isStaffSessionActive('owner')) return;
    state.isBootstrapping = true;
    try {
      const data = await callApi('bootstrap', {
        dateFilter: state.billDateFilter,
        customDate: state.billCustomDate
      });
      state.initialized = true;
      state.migrationRequired = Boolean(data.migrationRequired);
      state.parcelCategories = Array.isArray(data.parcelCategories) ? data.parcelCategories : [];
      state.parcelMenuItems = Array.isArray(data.parcelMenuItems) ? data.parcelMenuItems : [];
      state.chargeSettings = sanitizeParcelChargeSettings(data.chargeSettings || DEFAULT_PARCEL_CHARGE_SETTINGS);
      if (!state.chargeSettingsDirty) {
        state.draftChargeSettings = sanitizeParcelChargeSettings(state.chargeSettings);
      }
      state.orders = Array.isArray(data.orders) ? data.orders : [];
      state.itemsByOrder = data.itemsByOrder && typeof data.itemsByOrder === 'object' ? data.itemsByOrder : {};
      state.settledTodayOrders = Array.isArray(data.settledTodayOrders) ? data.settledTodayOrders : [];
      state.settledListOrders = Array.isArray(data.settledListOrders) ? data.settledListOrders : [];
      syncBadges();
      syncTopParcelFeeBar();
      renderActiveView();
    } catch (err) {
      if (!silent) showToast(`⚠️ ${err?.message || 'Could not load Parcel workspace'}`, 'error');
    } finally {
      state.isBootstrapping = false;
    }
  }

  function startRealtime() {
    if (typeof dataService?.setupParcelRealtime !== 'function') return;
    dataService.setupParcelRealtime(({ table, payload }) => {
      const evt = String(payload?.eventType || '').toUpperCase();
      const next = payload?.new;
      const old = payload?.old;

      if (table === 'parcel_orders') {
        const prevRow = next?.id ? state.orders.find(o => String(o.id) === String(next.id)) : null;
        state.orders = applyRealtimeRowDelta(state.orders, payload, 'id');
        if (next && evt !== 'DELETE') {
          if (next.payment_status === 'paid') {
            state.settledTodayOrders = applyRealtimeRowDelta(state.settledTodayOrders, payload, 'id');
            state.settledListOrders = applyRealtimeRowDelta(state.settledListOrders, payload, 'id');
          }
          if (next.status === 'ready' && prevRow?.status !== 'ready') {
            playParcelTone('ready');
            showToast(`🛍️ PARCEL #${next.order_code || ''} is READY for Pickup!`, 'success');
          } else if (next.status === 'rejected' && prevRow?.status !== 'rejected') {
            playParcelTone('rejected');
            const oosNames = (Array.isArray(next.out_of_stock_items) ? next.out_of_stock_items : []).map(x => x.item_name).filter(Boolean).join(', ');
            showToast(`❌ PARCEL #${next.order_code || ''} Rejected${oosNames ? ` (${oosNames})` : ''}`, 'error');
            const oosIds = new Set((Array.isArray(next.out_of_stock_items) ? next.out_of_stock_items : []).map(x => x.menu_item_id).filter(Boolean).map(String));
            if (oosIds.size > 0) {
              state.parcelMenuItems = state.parcelMenuItems.map(it => (oosIds.has(String(it.id)) ? { ...it, is_available: false } : it));
            }
          }
          if (!state.itemsByOrder[next.id]) {
            bootstrap(true);
            return;
          }
        }
        syncBadges();
        renderActiveView();
        return;
      }

      if (table === 'parcel_order_items') {
        const orderId = String(next?.parcel_order_id || old?.parcel_order_id || '');
        if (orderId) {
          const cur = state.itemsByOrder[orderId] || [];
          state.itemsByOrder[orderId] = applyRealtimeRowDelta(cur, payload, 'id');
        }
        if (state.activeView === 'view-parcel-bill') renderBillItView();
        else if (state.activeView === 'view-parcel' && state.ordersSubTab === 'orders') renderCreatedOrdersPane();
        return;
      }

      if (table === 'parcel_menu_items') {
        state.parcelMenuItems = applyRealtimeRowDelta(state.parcelMenuItems, payload, 'id');
        renderActiveView();
        return;
      }

      if (table === 'parcel_categories') {
        state.parcelCategories = applyRealtimeRowDelta(state.parcelCategories, payload, 'id');
        renderActiveView();
        return;
      }

      if (table === 'parcel_charge_settings' && next) {
        state.chargeSettings = sanitizeParcelChargeSettings(next);
        if (!state.chargeSettingsDirty) state.draftChargeSettings = sanitizeParcelChargeSettings(next);
        syncTopParcelFeeBar();
        renderActiveView();
      }
    });
  }

  // =========================================================================
  // VIEW 1: WALK-IN ORDERS COUNTER
  // =========================================================================
  function renderUrgentAlertsBanner() {
    if (!urgentBannerEl) return;
    const alerts = getReadyAndRejectedAlerts();
    if (alerts.length === 0) {
      urgentBannerEl.style.display = 'none';
      urgentBannerEl.innerHTML = '';
      return;
    }

    urgentBannerEl.innerHTML = alerts.map(ord => {
      if (ord.status === 'rejected') {
        const oosNames = (Array.isArray(ord.out_of_stock_items) ? ord.out_of_stock_items : [])
          .map(x => x.item_name)
          .filter(Boolean)
          .join(', ');
        return `
          <div class="prc-alert-row is-rejected">
            <div>
              <i class="fa-solid fa-triangle-exclamation"></i>
              <strong>PARCEL #${escapeHtml(ord.order_code || ord.id)} Rejected</strong>
              — ${escapeHtml(ord.rejection_reason || 'Out of Stock')}${oosNames ? `: <u>${escapeHtml(oosNames)}</u>` : ''}
            </div>
            <div class="prc-alert-actions">
              <button type="button" class="btn btn-brand-primary btn-di-sm" data-alert-action="modify-resend" data-order-id="${escapeHtml(ord.id)}">
                Modify &amp; Re-Send
              </button>
              <button type="button" class="btn di-btn-danger btn-di-sm" data-alert-action="cancel-refund" data-order-id="${escapeHtml(ord.id)}">
                ${ord.payment_status === 'paid' ? 'Cancel / Refund' : 'Cancel Order'}
              </button>
            </div>
          </div>
        `;
      }
        return `
        <div class="prc-alert-row is-ready">
          <div>
            <i class="fa-solid fa-circle-check"></i>
            <strong>PARCEL #${escapeHtml(ord.order_code || ord.id)} is READY for Pickup</strong>
            ${ord.customer_name ? ` • ${escapeHtml(ord.customer_name)}` : ''}
          </div>
          <div class="prc-alert-actions">
            <button type="button" class="btn btn-secondary-admin btn-di-sm" data-alert-action="print-bill" data-order-id="${escapeHtml(ord.id)}">
              <i class="fa-solid fa-print"></i> Print Bill
            </button>
            <button type="button" class="btn btn-brand-primary btn-di-sm" data-alert-action="mark-collected" data-order-id="${escapeHtml(ord.id)}">
              Mark Collected
            </button>
          </div>
        </div>
      `;
    }).join('');
    urgentBannerEl.style.display = 'flex';
  }

  function renderCart() {
    if (!cartItemsList || !cartBreakdown) return;
    const totalQty = state.cart.reduce((s, c) => s + (Number(c.qty) || 1), 0);
    if (cartCountSub) cartCountSub.textContent = `${totalQty} ${totalQty === 1 ? 'item' : 'items'}`;

    if (state.cart.length === 0) {
      cartItemsList.innerHTML = `<div class="prc-cart-empty">Tap dishes on the left to build a Walk-In Parcel order.</div>`;
      cartBreakdown.innerHTML = `
        <div class="prc-bk-row"><span>Subtotal</span><strong>₹0.00</strong></div>
        <div class="prc-bk-row is-grand"><span>Grand Total</span><span>₹0</span></div>
      `;
    } else {
      cartItemsList.innerHTML = state.cart.map((c, idx) => `
        <div class="prc-cart-row" data-cart-idx="${idx}">
          <div class="prc-cart-row-top">
            <div style="min-width: 0; flex: 1;">
              <strong style="font-size: 0.86rem;">${escapeHtml(c.item_name)}</strong>
              <div style="font-size: 0.74rem; color: #6B7280;">${formatRs(c.unit_price, true)} &times; ${c.qty} = ${formatRs(c.unit_price * c.qty, true)}</div>
            </div>
            <div class="di-qty-stepper">
              <button type="button" data-cart-op="dec" aria-label="Decrease">−</button>
              <span>${c.qty}</span>
              <button type="button" data-cart-op="inc" aria-label="Increase">+</button>
            </div>
          </div>
          <input type="text" class="di-cart-note-input prc-cart-note-input" value="${escapeHtml(c.notes || '')}" placeholder="Note (e.g. Pack gravy separate)" maxlength="100">
        </div>
      `).join('');

      const bill = calculateParcelBill(state.cart, state.chargeSettings);
      cartBreakdown.innerHTML = `
        <div class="prc-bk-row"><span>Item Subtotal</span><span>${formatRs(bill.subtotal, true)}</span></div>
        ${bill.parcelFeeTotal > 0 ? `<div class="prc-bk-row"><span>${escapeHtml(bill.parcelFeeLabel)}</span><span>${formatRs(bill.parcelFeeTotal, true)}</span></div>` : ''}
        ${bill.extraChargesTotal > 0 ? `<div class="prc-bk-row"><span>Extra Charges</span><span>${formatRs(bill.extraChargesTotal, true)}</span></div>` : ''}
        ${bill.gstActive ? `<div class="prc-bk-row"><span>GST (${round2(bill.cgstRate + bill.sgstRate)}%)</span><span>${formatRs(bill.totalGst, true)}</span></div>` : ''}
        ${state.chargeSettings.auto_round_off ? `<div class="prc-bk-row"><span>Round Off</span><span>${bill.roundOff >= 0 ? '+' : ''}${bill.roundOff.toFixed(2)}</span></div>` : ''}
        <div class="prc-bk-row is-grand"><span>Grand Total</span><span>${formatRs(bill.grandTotal, !state.chargeSettings.auto_round_off)}</span></div>
      `;
    }

    if (recentSentStrip) {
      if (state.lastSentOrder) {
        recentSentStrip.style.display = 'flex';
        recentSentStrip.innerHTML = `
          <span>✓ <strong>${escapeHtml(state.lastSentOrder.order_code)}</strong> sent to Kitchen</span>
          <button type="button" class="btn btn-secondary-admin btn-di-sm" id="btn-prc-goto-bill-recent">Go to Bill It →</button>
        `;
      } else {
        recentSentStrip.style.display = 'none';
      }
    }
  }

  function buildParcelTotalsRowsHtml(liveBill, roundToRupee) {
    return `
      <div class="di-bill-tot-row"><span>Item Subtotal</span><span>${formatRs(liveBill.subtotal, true)}</span></div>
      ${liveBill.discountAmount > 0 ? `<div class="di-bill-tot-row is-discount"><span>Discount</span><span>-${formatRs(liveBill.discountAmount, true)}</span></div>` : ''}
      ${liveBill.parcelFeeTotal > 0 ? `<div class="di-bill-tot-row"><span>${escapeHtml(liveBill.parcelFeeLabel)}</span><span>${formatRs(liveBill.parcelFeeTotal, true)}</span></div>` : ''}
      ${liveBill.extraChargesTotal > 0 ? `<div class="di-bill-tot-row"><span>Extra Charges</span><span>${formatRs(liveBill.extraChargesTotal, true)}</span></div>` : ''}
      ${liveBill.gstActive ? `
        <div class="di-bill-tot-row"><span>CGST (${liveBill.cgstRate}%)</span><span>${formatRs(liveBill.cgst, true)}</span></div>
        <div class="di-bill-tot-row"><span>SGST (${liveBill.sgstRate}%)</span><span>${formatRs(liveBill.sgst, true)}</span></div>
      ` : ''}
      ${roundToRupee ? `<div class="di-bill-tot-row"><span>Round Off</span><span>${liveBill.roundOff >= 0 ? '+' : ''}${liveBill.roundOff.toFixed(2)}</span></div>` : ''}
      <div class="di-bill-tot-row di-bill-tot-grand"><span>GRAND TOTAL</span><span>${formatRs(liveBill.grandTotal, !roundToRupee)}</span></div>
    `;
  }

  function syncOrdersSubTabUi() {
    const isOrdersTab = state.ordersSubTab === 'orders';
    btnSubtabCreate?.classList.toggle('active', !isOrdersTab);
    btnSubtabOrders?.classList.toggle('active', isOrdersTab);
    if (ordersPaneCreate) ordersPaneCreate.style.display = isOrdersTab ? 'none' : 'block';
    if (ordersPaneList) ordersPaneList.style.display = isOrdersTab ? 'block' : 'none';
  }

  function renderCreatedOrderDetailPanel(ord) {
    if (!createdOrderDetail) return;
    if (!ord) {
      createdOrderDetail.innerHTML = `
        <div class="di-bill-empty-selection" style="display: flex;">
          <i class="fa-solid fa-clipboard-list"></i>
          <h3>Select a Created Parcel Order</h3>
          <p>Tap any Parcel order on the left to inspect its dishes, fee breakdown, and change its status — or create a new Parcel order.</p>
          <button type="button" class="btn btn-brand-primary btn-di-sm" data-prc-switch-create="true">
            <i class="fa-solid fa-circle-plus"></i> Create Order
          </button>
        </div>
      `;
      return;
    }

    const ordItems = state.itemsByOrder[ord.id] || [];
    const liveBill = computeBillForOrder(ord, { useCashierDiscount: false });
    const roundToRupee = state.chargeSettings.auto_round_off !== false;
    const isRejected = ord.status === 'rejected';
    const isCancelled = ord.status === 'cancelled';
    const isPaid = ord.payment_status === 'paid';
    const isBusyPay = Boolean(state.isSettlingCreatedOrder);
    const isBusyPrint = Boolean(state.isPrintingCreatedOrder);
    const oosNames = (Array.isArray(ord.out_of_stock_items) ? ord.out_of_stock_items : [])
      .map(x => x.item_name).filter(Boolean).join(', ');

    createdOrderDetail.innerHTML = `
      <div class="di-bill-selected-header">
        <div>
          <div class="di-bill-selected-title-row">
            <h2>${escapeHtml(ord.order_code || `PRC-${ord.token_number || ''}`)}</h2>
            <span class="prc-badge-pill is-${escapeHtml(ord.status)}">${escapeHtml(formatParcelStatusLabel(ord.status))}</span>
            ${ord.invoice_number ? `<span class="di-bill-inv-pill">${escapeHtml(ord.invoice_number)}</span>` : ''}
          </div>
          <span class="di-bill-selected-meta">
            ${escapeHtml(formatShortTime(ord.created_at) || 'Just now')} (${formatElapsedLabel(ord.created_at)} ago)
            ${ord.customer_name ? ` • ${escapeHtml(ord.customer_name)}` : ' • Walk-in Counter'}
            ${ord.customer_phone ? ` • ${escapeHtml(ord.customer_phone)}` : ''}
          </span>
        </div>
      </div>

      <div class="prc-status-control-box">
        <div class="prc-status-control-head">
          <span>CHANGE PARCEL STATUS</span>
          <small>${state.isUpdatingCreatedStatus ? 'Saving status...' : 'Updates Kitchen & Admin Desk live'}</small>
        </div>
        <div class="prc-status-btn-row">
          ${PARCEL_CHANGEABLE_STATUSES.map(st => `
            <button
              type="button"
              class="prc-status-choice-btn is-${st.id} ${ord.status === st.id ? 'active' : ''}"
              data-prc-change-status="${st.id}"
              data-order-id="${escapeHtml(ord.id)}"
              ${state.isUpdatingCreatedStatus ? 'disabled' : ''}
            >
              ${escapeHtml(st.label)}
            </button>
          `).join('')}
        </div>
      </div>

      ${isRejected ? `
        <div class="prc-bill-rejected-panel">
          <div><strong>Kitchen Rejected:</strong> ${escapeHtml(ord.rejection_reason || 'Out of Stock')}${oosNames ? ` (${escapeHtml(oosNames)})` : ''}</div>
          <div style="display:flex; gap:8px; flex-wrap:wrap;">
            <button type="button" class="btn btn-brand-primary btn-di-sm" data-alert-action="modify-resend" data-order-id="${escapeHtml(ord.id)}">
              Modify &amp; Re-Send
            </button>
            <button type="button" class="btn di-btn-danger btn-di-sm" data-alert-action="cancel-refund" data-order-id="${escapeHtml(ord.id)}">
              ${isPaid ? 'Cancel / Refund' : 'Cancel Order'}
            </button>
          </div>
        </div>
      ` : ''}

      <div class="di-bill-items-box prc-detail-items-box">
        ${ordItems.length === 0
          ? `<div class="di-empty-line">Loading ordered items...</div>`
          : ordItems.map(it => `
            <div class="di-bill-item-row">
              <div style="min-width:0; flex:1;">
                <strong>${Number(it.qty) || 1}x</strong> ${escapeHtml(it.item_name)}
                <span class="di-origin-pill" style="margin-left:6px;">${escapeHtml(it.kot_station || 'Main Kitchen')}</span>
                <span class="prc-badge-pill is-${escapeHtml(it.item_status || 'pending')}" style="margin-left:4px; font-size:0.65rem; padding:2px 7px;">${escapeHtml(formatParcelStatusLabel(it.item_status || 'pending'))}</span>
                ${it.notes ? `<div class="di-item-note">Note: ${escapeHtml(it.notes)}</div>` : ''}
              </div>
              <strong>${formatRs((Number(it.unit_price) || 0) * (Number(it.qty) || 1), true)}</strong>
            </div>
          `).join('')}
      </div>

      <div class="di-bill-totals-box">
        ${buildParcelTotalsRowsHtml(liveBill, roundToRupee)}
      </div>

      <div class="prc-detail-actions-row">
        <button type="button" class="btn btn-secondary-admin" data-prc-switch-create="true">
          <i class="fa-solid fa-circle-plus"></i> + Create New Order
        </button>
        ${(!isRejected && !isCancelled) ? `
          <div class="prc-detail-counter-actions">
            ${!isPaid ? `
              <div class="prc-quick-pay-modes" role="group" aria-label="Payment method">
                ${['cash', 'upi', 'card'].map(m => `
                  <button
                    type="button"
                    class="prc-quick-pay-pill ${state.createdOrderPayMode === m ? 'active' : ''}"
                    data-prc-detail-pay-mode="${m}"
                  >${m === 'upi' ? 'UPI' : (m === 'card' ? 'Card' : 'Cash')}</button>
                `).join('')}
              </div>
              <button
                type="button"
                class="btn di-btn-settle-primary prc-btn-paid-quick"
                data-prc-detail-mark-paid="${escapeHtml(ord.id)}"
                ${isBusyPay ? 'disabled' : ''}
              >
                <i class="fa-solid fa-circle-check"></i> ${isBusyPay ? 'Saving...' : 'Paid'}
              </button>
            ` : `
              <button type="button" class="btn prc-btn-paid-done" disabled>
                <i class="fa-solid fa-circle-check"></i> Paid (${escapeHtml(String(ord.payment_mode || 'cash').toUpperCase())})
              </button>
            `}
            <button
              type="button"
              class="btn btn-brand-primary prc-btn-print-direct"
              data-prc-detail-print-bill="${escapeHtml(ord.id)}"
              ${isBusyPrint ? 'disabled' : ''}
            >
              <i class="fa-solid fa-print"></i> ${isBusyPrint ? 'Printing...' : 'Print Bill'}
            </button>
          </div>
        ` : ''}
      </div>
    `;
  }

  function renderCreatedOrdersPane() {
    const allOrders = state.orders || [];
    const nonCancelledCount = allOrders.filter(o => o && o.status !== 'cancelled').length;
    if (ordersListTabCount) ordersListTabCount.textContent = String(nonCancelledCount);

    if (state.ordersSubTab !== 'orders') return;

    const q = state.createdOrdersSearch.trim().toLowerCase();
    const filtered = allOrders.filter(o => {
      if (!o) return false;
      if (state.createdOrdersStatusFilter !== 'all' && o.status !== state.createdOrdersStatusFilter) return false;
      if (q) {
        const hay = `${o.order_code || ''} ${o.token_number || ''} ${o.customer_name || ''} ${o.customer_phone || ''} ${o.invoice_number || ''}`.toLowerCase();
        if (!hay.includes(q) && String(o.token_number || '') !== q.replace(/^prc-0*/i, '')) return false;
      }
      return true;
    });

    let selectedOrder = filtered.find(o => String(o.id) === String(state.selectedCreatedOrderId)) || null;
    if (!selectedOrder && filtered.length > 0) {
      selectedOrder = filtered[0];
      state.selectedCreatedOrderId = selectedOrder.id;
    }

    if (createdOrdersList) {
      if (filtered.length === 0) {
        createdOrdersList.innerHTML = `<div class="di-empty-line">No Parcel orders found. Tap <strong>Create Order</strong> to punch a new parcel!</div>`;
      } else {
        createdOrdersList.innerHTML = filtered.map(o => {
          const items = state.itemsByOrder[o.id] || [];
          const qtyCount = items.reduce((s, i) => s + (Number(i.qty) || 1), 0);
          const totalAmt = Number(o.grand_total || computeBillForOrder(o).grandTotal || 0);
          const isSel = selectedOrder && String(o.id) === String(selectedOrder.id);
          return `
            <button type="button" class="di-bill-table-card ${isSel ? 'is-selected' : ''}" data-prc-created-id="${escapeHtml(o.id)}">
              <div class="di-bill-card-top">
                <strong class="di-bill-table-title">${escapeHtml(o.order_code || `PRC-${o.token_number || ''}`)}</strong>
                <span class="prc-badge-pill is-${escapeHtml(o.status)}">${escapeHtml(formatParcelStatusLabel(o.status))}</span>
              </div>
              <div class="di-bill-card-meta">
                <span>${escapeHtml(o.customer_name || 'Walk-in')} • ${qtyCount} ${qtyCount === 1 ? 'item' : 'items'} • ${formatElapsedLabel(o.created_at)}</span>
                <strong class="prc-card-inline-total">${formatRs(totalAmt)}</strong>
              </div>
            </button>
          `;
        }).join('');
      }
    }

    renderCreatedOrderDetailPanel(selectedOrder);
  }

  function renderOrdersView() {
    if (migrationBannerEl) migrationBannerEl.style.display = state.migrationRequired ? 'flex' : 'none';
    const inKitchenCount = (state.orders || []).filter(o => o.status === 'pending' || o.status === 'preparing').length;
    const readyCount = (state.orders || []).filter(o => o.status === 'ready').length;
    const rejectedCount = (state.orders || []).filter(o => o.status === 'rejected').length;
    const collectedTodayCount = (state.orders || []).filter(o => o.status === 'collected').length;

    if (kpiKitchen) kpiKitchen.textContent = String(inKitchenCount);
    if (kpiReady) kpiReady.textContent = String(readyCount);
    if (kpiRejected) kpiRejected.textContent = String(rejectedCount);
    if (kpiCollected) kpiCollected.textContent = String(collectedTodayCount);

    syncTopParcelFeeBar();
    syncOrdersSubTabUi();
    renderUrgentAlertsBanner();

    if (ordersListTabCount) {
      const nonCancelledCount = (state.orders || []).filter(o => o && o.status !== 'cancelled').length;
      ordersListTabCount.textContent = String(nonCancelledCount);
    }

    if (ordersCatPills) {
      const cats = state.parcelCategories.filter(c => c && c.is_active !== false);
      ordersCatPills.innerHTML = [
        `<button type="button" class="di-cat-pill ${state.ordersCategoryFilter === 'all' ? 'active' : ''}" data-category="all">All Categories</button>`,
        ...cats.map(c => `<button type="button" class="di-cat-pill ${state.ordersCategoryFilter === String(c.id) ? 'active' : ''}" data-category="${escapeHtml(c.id)}">${escapeHtml(c.emoji || '🛍️')} ${escapeHtml(c.name)}</button>`)
      ].join('');
    }

    const hasItems = state.parcelMenuItems.length > 0;
    if (ordersEmptyMenu) ordersEmptyMenu.style.display = hasItems ? 'none' : 'block';
    if (pickerGrid) pickerGrid.style.display = hasItems ? 'grid' : 'none';

    if (hasItems && pickerGrid) {
      const q = state.ordersSearch.trim().toLowerCase();
      const filtered = state.parcelMenuItems.filter(it => {
        if (!it) return false;
        if (state.ordersCategoryFilter !== 'all' && String(it.category_id || '') !== state.ordersCategoryFilter) return false;
        if (q && !String(it.name || '').toLowerCase().includes(q)) return false;
        return true;
      });

      if (filtered.length === 0) {
        pickerGrid.innerHTML = `<div class="di-empty-line" style="grid-column: 1 / -1;">No dishes match your filter.</div>`;
      } else {
        pickerGrid.innerHTML = filtered.map(it => {
          const outOfStock = it.is_available === false;
          const inCartQty = state.cart
            .filter(c => String(c.menu_item_id) === String(it.id))
            .reduce((s, c) => s + c.qty, 0);
          return `
            <div class="prc-picker-card ${outOfStock ? 'is-out-of-stock' : ''}" data-item-id="${escapeHtml(it.id)}">
              <div class="prc-picker-card-top">
                <div>
                  <div class="prc-picker-name">${escapeHtml(it.name)}</div>
                  <div class="prc-picker-cat">${escapeHtml(it.kot_station || 'Main Kitchen')}${inCartQty > 0 ? ` • <strong>${inCartQty} in cart</strong>` : ''}</div>
                </div>
                ${outOfStock ? `<span class="prc-out-of-stock-tag">OUT OF STOCK</span>` : ''}
              </div>
              <div class="prc-picker-bottom">
                <span class="prc-picker-price">${formatRs(it.price)}</span>
                ${outOfStock
                  ? `<span style="font-size:0.74rem; color:#991B1B; font-weight:700;">Unavailable</span>`
                  : `<button type="button" class="btn btn-brand-primary btn-di-sm" data-picker-add="${escapeHtml(it.id)}">+ Add</button>`}
              </div>
            </div>
          `;
        }).join('');
      }
    }

    renderCart();
    renderCreatedOrdersPane();
  }

  ordersSearchInput?.addEventListener('input', () => {
    state.ordersSearch = ordersSearchInput.value || '';
    if (btnOrdersClearSearch) btnOrdersClearSearch.style.display = state.ordersSearch ? 'inline-flex' : 'none';
    renderOrdersView();
  });
  btnOrdersClearSearch?.addEventListener('click', () => {
    state.ordersSearch = '';
    if (ordersSearchInput) ordersSearchInput.value = '';
    btnOrdersClearSearch.style.display = 'none';
    renderOrdersView();
  });
  ordersCatPills?.addEventListener('click', (e) => {
    const btn = e.target.closest('.di-cat-pill[data-category]');
    if (!btn) return;
    state.ordersCategoryFilter = btn.getAttribute('data-category') || 'all';
    renderOrdersView();
  });

  pickerGrid?.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-picker-add]');
    if (!btn) return;
    const itemId = btn.getAttribute('data-picker-add');
    const item = state.parcelMenuItems.find(i => String(i.id) === String(itemId));
    if (!item || item.is_available === false) return;

    const existing = state.cart.find(c => String(c.menu_item_id) === String(item.id) && !c.notes);
    if (existing) {
      existing.qty += 1;
    } else {
      state.cart.push({
        key: `${item.id}_${Date.now()}`,
        menu_item_id: item.id,
        item_name: item.name,
        unit_price: round2(Number(item.price) || 0),
        qty: 1,
        notes: '',
        kot_station: normalizeKotStation(item.kot_station || inferKotStationFromDish(item.name))
      });
    }
    renderOrdersView();
  });

  cartItemsList?.addEventListener('click', (e) => {
    const row = e.target.closest('.prc-cart-row[data-cart-idx]');
    const idx = Number(row?.getAttribute('data-cart-idx'));
    const entry = state.cart[idx];
    if (!entry) return;
    const op = e.target.closest('[data-cart-op]')?.getAttribute('data-cart-op');
    if (op === 'inc') entry.qty += 1;
    if (op === 'dec') {
      if (entry.qty > 1) entry.qty -= 1;
      else state.cart.splice(idx, 1);
    }
    renderOrdersView();
  });

  cartItemsList?.addEventListener('input', (e) => {
    const inp = e.target.closest('.prc-cart-note-input');
    if (!inp) return;
    const row = inp.closest('.prc-cart-row[data-cart-idx]');
    const idx = Number(row?.getAttribute('data-cart-idx'));
    if (state.cart[idx]) state.cart[idx].notes = inp.value;
  });

  btnClearCart?.addEventListener('click', () => {
    state.cart = [];
    renderOrdersView();
  });

  recentSentStrip?.addEventListener('click', (e) => {
    if (e.target.closest('#btn-prc-goto-bill-recent') && state.lastSentOrder) {
      state.selectedBillOrderId = state.lastSentOrder.id;
      switchParcelView('view-parcel-bill');
    }
  });

  btnCreateOrder?.addEventListener('click', async () => {
    if (state.cart.length === 0) {
      showToast('Add at least one dish to the Parcel cart first.', 'warning');
      return;
    }
    btnCreateOrder.disabled = true;
    try {
      const res = await callApi('create_parcel_order', {
        items: state.cart.map(c => ({
          menu_item_id: c.menu_item_id,
          item_name: c.item_name,
          unit_price: c.unit_price,
          qty: c.qty,
          notes: c.notes,
          kot_station: c.kot_station
        })),
        customerName: custNameInput?.value.trim() || '',
        customerPhone: custPhoneInput?.value.trim() || '',
        parcelFeeEnabled: state.chargeSettings.parcel_fee_enabled,
        parcelFeeMode: state.chargeSettings.parcel_fee_mode,
        parcelFeeAmount: state.chargeSettings.parcel_fee_amount
      });
      if (res?.order) {
        state.orders = [res.order, ...state.orders.filter(o => String(o.id) !== String(res.order.id))];
        state.itemsByOrder[res.order.id] = Array.isArray(res.items) ? res.items : [];
        state.lastSentOrder = res.order;
        state.selectedBillOrderId = res.order.id;
        state.selectedCreatedOrderId = res.order.id;
        state.ordersSubTab = 'orders';
        state.createdOrdersStatusFilter = 'all';
        createdStatusPills?.querySelectorAll('.di-pill').forEach(b => {
          b.classList.toggle('active', b.getAttribute('data-prc-list-status') === 'all');
        });
      }
      state.cart = [];
      if (custNameInput) custNameInput.value = '';
      if (custPhoneInput) custPhoneInput.value = '';
      syncBadges();
      renderOrdersView();
      dataService.broadcastParcelSync?.({ type: 'create_parcel_order', orderId: res?.order?.id });
      showToast(`✓ ${res?.order?.order_code || 'Parcel Order'} created & sent to Kitchen!`, 'success');
    } catch (err) {
      showToast(`⚠️ ${err?.message || 'Could not create parcel order'}`, 'error');
    } finally {
      btnCreateOrder.disabled = false;
    }
  });

  function buildParcelPrintMeta(order, settings = state.chargeSettings) {
    const prefix = settings.invoice_prefix || 'SMM-PRC-';
    const invNo = order?.invoice_number || `${prefix}DRAFT`;
    const tokenCode = order?.order_code || `PRC-${order?.token_number || '001'}`;
    const dateStr = new Date(order?.billed_at || order?.settled_at || order?.created_at || Date.now())
      .toLocaleString('en-IN', { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });
    return {
      invoiceNumber: invNo,
      refLabel: 'Token',
      refValue: tokenCode,
      channelLabel: 'Walk-In Parcel Counter',
      customerName: order?.customer_name || '',
      customerPhone: order?.customer_phone || '',
      dateStr,
      paymentMode: order?.payment_status === 'paid' ? order.payment_mode : ''
    };
  }

  async function handleCreatedOrderMarkPaid(orderId) {
    if (state.isSettlingCreatedOrder) return;
    const ord = state.orders.find(o => String(o.id) === String(orderId));
    if (!ord || ord.payment_status === 'paid' || ['rejected', 'cancelled'].includes(ord.status)) return;
    const payMode = ['cash', 'upi', 'card'].includes(state.createdOrderPayMode) ? state.createdOrderPayMode : 'cash';
    state.isSettlingCreatedOrder = true;
    renderCreatedOrdersPane();
    try {
      const res = await callApi('settle_parcel_bill', {
        orderId: ord.id,
        paymentMode: payMode,
        markCollected: ord.status === 'collected'
      });
      if (res?.order) {
        state.orders = applyRealtimeRowDelta(state.orders, { eventType: 'UPSERT', new: res.order }, 'id');
        state.settledTodayOrders = applyRealtimeRowDelta(state.settledTodayOrders, { eventType: 'UPSERT', new: res.order }, 'id');
        state.settledListOrders = applyRealtimeRowDelta(state.settledListOrders, { eventType: 'UPSERT', new: res.order }, 'id');
      }
      syncBadges();
      dataService.broadcastParcelSync?.({ type: 'settle_parcel_bill', orderId: ord.id, paymentMode: payMode });
      showToast(`✓ ${ord.order_code || 'Parcel'} marked Paid (${payMode.toUpperCase()})`, 'success');
    } catch (err) {
      showToast(`⚠️ ${err?.message || 'Could not mark parcel paid'}`, 'error');
    } finally {
      state.isSettlingCreatedOrder = false;
      renderOrdersView();
    }
  }

  async function handleParcelPrintBillDirect(orderId) {
    if (state.isPrintingCreatedOrder) return;
    const ord = state.orders.find(o => String(o.id) === String(orderId));
    if (!ord || ['rejected', 'cancelled'].includes(ord.status)) return;
    state.isPrintingCreatedOrder = true;
    renderCreatedOrdersPane();
    try {
      let targetOrd = ord;
      let targetItems = state.itemsByOrder[ord.id] || [];
      let targetBill = computeBillForOrder(ord, { useCashierDiscount: false });
      try {
        const res = await callApi('generate_parcel_bill', {
          orderId: ord.id,
          discountAmount: Number(ord.discount_amount || 0),
          discountReason: ord.discount_reason || null
        });
        if (res?.order) {
          targetOrd = res.order;
          state.orders = applyRealtimeRowDelta(state.orders, { eventType: 'UPSERT', new: res.order }, 'id');
          if (Array.isArray(res.items)) {
            targetItems = res.items;
            state.itemsByOrder[res.order.id] = res.items;
          }
          if (res.bill) targetBill = res.bill;
        }
      } catch (billErr) {
        if (!ord.invoice_number) {
          showToast(`⚠️ ${billErr?.message || 'Could not generate invoice number — printing counter slip.'}`, 'warning');
        }
      }
      const meta = buildParcelPrintMeta(targetOrd, state.chargeSettings);
      await printParcelReceipt({
        items: targetItems,
        settings: state.chargeSettings,
        bill: targetBill,
        meta
      });
    } catch (err) {
      showToast(`⚠️ ${err?.message || 'Could not print parcel bill'}`, 'error');
    } finally {
      state.isPrintingCreatedOrder = false;
      renderOrdersView();
    }
  }

  async function handleUrgentOrderAction(act, orderId) {
    const ord = state.orders.find(o => String(o.id) === String(orderId));
    if (!ord) return;

    if (act === 'print-bill') {
      await handleParcelPrintBillDirect(ord.id);
      return;
    }

    if (act === 'open-bill') {
      state.selectedBillOrderId = ord.id;
      switchParcelView('view-parcel-bill');
      return;
    }

    if (act === 'mark-collected') {
      try {
        const res = await callApi('update_parcel_status', { orderId: ord.id, status: 'collected' });
        if (res?.order) state.orders = applyRealtimeRowDelta(state.orders, { eventType: 'UPSERT', new: res.order }, 'id');
        if (Array.isArray(res?.items)) state.itemsByOrder[ord.id] = res.items;
        syncBadges();
        renderOrdersView();
        showToast(`✓ ${ord.order_code} marked Collected`, 'success');
      } catch (err) {
        showToast(`⚠️ ${err.message}`, 'error');
      }
      return;
    }

    if (act === 'modify-resend') {
      const oosIds = new Set((Array.isArray(ord.out_of_stock_items) ? ord.out_of_stock_items : []).map(x => String(x.menu_item_id || '')).filter(Boolean));
      const oosNames = new Set((Array.isArray(ord.out_of_stock_items) ? ord.out_of_stock_items : []).map(x => String(x.item_name || '').toLowerCase()).filter(Boolean));
      const ordItems = state.itemsByOrder[ord.id] || [];
      const availableMenuIds = new Set(state.parcelMenuItems.filter(i => i.is_available !== false).map(i => String(i.id)));

      const remainingCart = [];
      for (const it of ordItems) {
        if (it.menu_item_id && (oosIds.has(String(it.menu_item_id)) || !availableMenuIds.has(String(it.menu_item_id)))) continue;
        if (oosNames.has(String(it.item_name || '').toLowerCase())) continue;
        remainingCart.push({
          key: `${it.menu_item_id || it.item_name}_${Date.now()}_${remainingCart.length}`,
          menu_item_id: it.menu_item_id,
          item_name: it.item_name,
          unit_price: round2(Number(it.unit_price) || 0),
          qty: Number(it.qty) || 1,
          notes: it.notes || '',
          kot_station: normalizeKotStation(it.kot_station)
        });
      }

      try {
        const res = await callApi('update_parcel_status', {
          orderId: ord.id,
          status: 'cancelled',
          refunded: ord.payment_status === 'paid'
        });
        if (res?.order) state.orders = applyRealtimeRowDelta(state.orders, { eventType: 'UPSERT', new: res.order }, 'id');
      } catch {}

      state.cart = remainingCart;
      state.ordersSubTab = 'create';
      if (custNameInput && ord.customer_name) custNameInput.value = ord.customer_name;
      if (custPhoneInput && ord.customer_phone) custPhoneInput.value = ord.customer_phone;
      syncBadges();
      renderOrdersView();
      showToast(remainingCart.length > 0
        ? `Loaded ${remainingCart.length} in-stock item(s) back into cart. Add replacements & tap Create!`
        : 'All items in that parcel were out of stock — add replacement items cleanly.', 'info');
      return;
    }

    if (act === 'cancel-refund') {
      try {
        const res = await callApi('update_parcel_status', {
          orderId: ord.id,
          status: 'cancelled',
          refunded: ord.payment_status === 'paid'
        });
        if (res?.order) state.orders = applyRealtimeRowDelta(state.orders, { eventType: 'UPSERT', new: res.order }, 'id');
        syncBadges();
        renderActiveView();
        showToast(`✓ ${ord.order_code} ${ord.payment_status === 'paid' ? 'refunded & ' : ''}cancelled`, 'success');
      } catch (err) {
        showToast(`⚠️ ${err.message}`, 'error');
      }
    }
  }

  urgentBannerEl?.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-alert-action][data-order-id]');
    if (!btn) return;
    handleUrgentOrderAction(btn.getAttribute('data-alert-action'), btn.getAttribute('data-order-id'));
  });

  btnSubtabCreate?.addEventListener('click', () => {
    state.ordersSubTab = 'create';
    renderOrdersView();
  });
  btnSubtabOrders?.addEventListener('click', () => {
    state.ordersSubTab = 'orders';
    renderOrdersView();
  });
  createdOrdersSearchInput?.addEventListener('input', () => {
    state.createdOrdersSearch = createdOrdersSearchInput.value || '';
    renderCreatedOrdersPane();
  });
  createdStatusPills?.addEventListener('click', (e) => {
    const btn = e.target.closest('.di-pill[data-prc-list-status]');
    if (!btn) return;
    state.createdOrdersStatusFilter = btn.getAttribute('data-prc-list-status') || 'all';
    createdStatusPills.querySelectorAll('.di-pill').forEach(b => b.classList.toggle('active', b === btn));
    renderCreatedOrdersPane();
  });
  createdOrdersList?.addEventListener('click', (e) => {
    const card = e.target.closest('[data-prc-created-id]');
    if (!card) return;
    state.selectedCreatedOrderId = card.getAttribute('data-prc-created-id');
    renderCreatedOrdersPane();
  });
  createdOrderDetail?.addEventListener('click', async (e) => {
    if (e.target.closest('[data-prc-switch-create]')) {
      state.ordersSubTab = 'create';
      renderOrdersView();
      return;
    }
    const payModeBtn = e.target.closest('[data-prc-detail-pay-mode]');
    if (payModeBtn) {
      state.createdOrderPayMode = payModeBtn.getAttribute('data-prc-detail-pay-mode') || 'cash';
      renderCreatedOrdersPane();
      return;
    }
    const markPaidBtn = e.target.closest('[data-prc-detail-mark-paid]');
    if (markPaidBtn) {
      await handleCreatedOrderMarkPaid(markPaidBtn.getAttribute('data-prc-detail-mark-paid'));
      return;
    }
    const printBillBtn = e.target.closest('[data-prc-detail-print-bill]');
    if (printBillBtn) {
      await handleParcelPrintBillDirect(printBillBtn.getAttribute('data-prc-detail-print-bill'));
      return;
    }
    const openBillBtn = e.target.closest('[data-prc-detail-open-bill]');
    if (openBillBtn) {
      state.selectedBillOrderId = openBillBtn.getAttribute('data-prc-detail-open-bill');
      switchParcelView('view-parcel-bill');
      return;
    }
    const alertBtn = e.target.closest('[data-alert-action][data-order-id]');
    if (alertBtn) {
      handleUrgentOrderAction(alertBtn.getAttribute('data-alert-action'), alertBtn.getAttribute('data-order-id'));
      return;
    }
    const statusBtn = e.target.closest('[data-prc-change-status][data-order-id]');
    if (!statusBtn || state.isUpdatingCreatedStatus) return;
    const orderId = statusBtn.getAttribute('data-order-id');
    const nextStatus = statusBtn.getAttribute('data-prc-change-status');
    const targetOrd = state.orders.find(o => String(o.id) === String(orderId));
    if (!targetOrd || targetOrd.status === nextStatus) return;

    state.isUpdatingCreatedStatus = true;
    renderCreatedOrdersPane();
    try {
      const res = await callApi('update_parcel_status', { orderId, status: nextStatus });
      if (res?.order) state.orders = applyRealtimeRowDelta(state.orders, { eventType: 'UPSERT', new: res.order }, 'id');
      if (Array.isArray(res?.items)) state.itemsByOrder[orderId] = res.items;
      syncBadges();
      dataService.broadcastParcelSync?.({ type: 'update_parcel_status', orderId, status: nextStatus });
      showToast(`✓ ${targetOrd.order_code || 'Order'} marked ${formatParcelStatusLabel(nextStatus)}`, 'success');
    } catch (err) {
      showToast(`⚠️ ${err?.message || 'Could not update Parcel status'}`, 'error');
    } finally {
      state.isUpdatingCreatedStatus = false;
      renderOrdersView();
    }
  });

  // =========================================================================
  // VIEW 2: INDEPENDENT PARCEL MENU + COPY FROM DELIVERY / DINE-IN
  // =========================================================================
  function openCopyMenuModal(defaultSource = 'delivery') {
    state.copySourceChannel = defaultSource === 'dine-in' ? 'dine-in' : 'delivery';
    copySourceGroup?.querySelectorAll('.di-seg-btn').forEach(b => {
      b.classList.toggle('active', b.getAttribute('data-copy-source') === state.copySourceChannel);
    });
    modalCopyBackdrop?.classList.add('open');
    backNav?.pushStep?.('modal-prc-copy-menu', () => closeCopyMenuModal());
  }

  function closeCopyMenuModal() {
    modalCopyBackdrop?.classList.remove('open');
    backNav?.removeStep?.('modal-prc-copy-menu');
  }

  copySourceGroup?.addEventListener('click', (e) => {
    const btn = e.target.closest('.di-seg-btn[data-copy-source]');
    if (!btn) return;
    state.copySourceChannel = btn.getAttribute('data-copy-source') === 'dine-in' ? 'dine-in' : 'delivery';
    copySourceGroup.querySelectorAll('.di-seg-btn').forEach(b => b.classList.toggle('active', b === btn));
  });

  copyModesList?.addEventListener('change', (e) => {
    const radio = e.target.closest('input[name="prc-copy-mode"]');
    if (!radio) return;
    const isReplace = radio.value === 'replace';
    copyModesList.querySelectorAll('.di-copy-mode-card').forEach(card => {
      card.classList.toggle('active', card.contains(radio));
    });
    if (copyReplaceWarning) copyReplaceWarning.style.display = isReplace ? 'flex' : 'none';
  });

  btnOpenCopyMenu?.addEventListener('click', () => openCopyMenuModal('delivery'));
  btnEmptyCopyDelOrders?.addEventListener('click', () => openCopyMenuModal('delivery'));
  btnEmptyCopyDiOrders?.addEventListener('click', () => openCopyMenuModal('dine-in'));
  btnMenuEmptyCopyDel?.addEventListener('click', () => openCopyMenuModal('delivery'));
  btnMenuEmptyCopyDi?.addEventListener('click', () => openCopyMenuModal('dine-in'));
  btnCopyClose?.addEventListener('click', closeCopyMenuModal);
  btnCopyCancel?.addEventListener('click', closeCopyMenuModal);

  btnCopyConfirm?.addEventListener('click', async () => {
    const checked = copyModesList?.querySelector('input[name="prc-copy-mode"]:checked')?.value || 'merge';
    btnCopyConfirm.disabled = true;
    try {
      const res = await callApi('copy_menu', {
        sourceChannel: state.copySourceChannel,
        mode: checked === 'replace' ? 'replace' : 'merge'
      });
      state.parcelCategories = res.parcelCategories || [];
      state.parcelMenuItems = res.parcelMenuItems || [];
      closeCopyMenuModal();
      renderActiveView();
      const srcLabel = state.copySourceChannel === 'dine-in' ? 'Dine-In' : 'Delivery';
      showToast(`✓ Copied ${res.itemsAdded || 0} dishes across ${res.categoriesAdded || 0} categories from ${srcLabel}!`, 'success');
    } catch (err) {
      showToast(`⚠️ ${err?.message || 'Could not copy menu'}`, 'error');
    } finally {
      btnCopyConfirm.disabled = false;
    }
  });

  function renderMenuView() {
    syncTopParcelFeeBar();
    const cats = state.parcelCategories;
    if (menuCatPills) {
      menuCatPills.innerHTML = [
        `<button type="button" class="di-cat-pill ${state.menuCategoryFilter === 'all' ? 'active' : ''}" data-category="all">All Categories</button>`,
        ...cats.map(c => `<button type="button" class="di-cat-pill ${state.menuCategoryFilter === String(c.id) ? 'active' : ''}" data-category="${escapeHtml(c.id)}">${escapeHtml(c.emoji || '🛍️')} ${escapeHtml(c.name)}</button>`)
      ].join('');
    }

    const hasItems = state.parcelMenuItems.length > 0;
    if (menuEmptyState) menuEmptyState.style.display = hasItems ? 'none' : 'block';
    if (menuListCard) menuListCard.style.display = hasItems ? 'block' : 'none';
    if (!hasItems || !menuRowsEl) return;

    const catMap = new Map(cats.map(c => [String(c.id), c]));
    const q = state.menuSearch.trim().toLowerCase();
    const filtered = state.parcelMenuItems.filter(it => {
      if (!it) return false;
      if (state.menuStationFilter !== 'all' && normalizeKotStation(it.kot_station) !== state.menuStationFilter) return false;
      if (state.menuCategoryFilter !== 'all' && String(it.category_id || '') !== state.menuCategoryFilter) return false;
      if (q) {
        const catName = catMap.get(String(it.category_id || ''))?.name || '';
        if (!String(it.name || '').toLowerCase().includes(q) && !catName.toLowerCase().includes(q)) return false;
      }
      return true;
    });

    if (filtered.length === 0) {
      menuRowsEl.innerHTML = `<div class="di-empty-line">No Parcel dishes match the current filters.</div>`;
      return;
    }

    menuRowsEl.innerHTML = filtered.map(it => {
      const cat = catMap.get(String(it.category_id || ''));
      const originLabel = it.source_channel === 'delivery'
        ? `Delivery${it.source_price !== null && it.source_price !== undefined ? ` (${formatRs(it.source_price)})` : ''}`
        : (it.source_channel === 'dine-in' ? 'Dine-In' : 'Parcel Only');
      const imgTag = it.image_url
        ? `<img class="di-menu-dish-thumb di-menu-thumb" src="${escapeHtml(sanitizeUrl(it.image_url))}" alt="${escapeHtml(it.name)}" loading="lazy">`
        : `<div class="di-menu-dish-thumb di-menu-thumb di-menu-thumb-empty">${it.is_veg === false ? '🍖' : '🌿'}</div>`;

      return `
        <div class="di-menu-row ${it.is_available === false ? 'is-disabled' : ''}" data-item-id="${escapeHtml(it.id)}">
          <div class="di-menu-dish-cell">
            ${imgTag}
            <div style="min-width: 0; flex: 1;">
              <div class="di-menu-dish-name">${escapeHtml(it.name)}</div>
              <div class="di-menu-dish-meta">
                <span>${escapeHtml(cat?.name || 'Uncategorized')}</span>
                <span class="di-origin-pill">${escapeHtml(originLabel)}</span>
              </div>
            </div>
          </div>
          <div class="di-menu-price-cell">
            <div class="di-price-input-wrap">
              <span>₹</span>
              <input type="number" class="prc-inline-price" value="${round2(Number(it.price) || 0)}" min="0" step="1" aria-label="Parcel Price for ${escapeHtml(it.name)}">
            </div>
          </div>
          <div>
            <select class="di-station-select prc-inline-station" aria-label="KOT Station for ${escapeHtml(it.name)}">
              ${PARCEL_STATIONS.map(st => `<option value="${escapeHtml(st)}" ${normalizeKotStation(it.kot_station) === st ? 'selected' : ''}>${escapeHtml(st)}</option>`).join('')}
            </select>
          </div>
          <div>
            <label class="dinein-toggle-switch" title="In Stock for Parcel">
              <input type="checkbox" class="prc-inline-stock" ${it.is_available !== false ? 'checked' : ''}>
              <span class="dinein-toggle-track"><span class="dinein-toggle-knob"></span></span>
            </label>
          </div>
          <div class="di-menu-row-actions">
            <button type="button" class="di-icon-btn" data-menu-act="edit" title="Edit Dish"><i class="fa-solid fa-pen"></i></button>
            <button type="button" class="di-icon-btn is-danger" data-menu-act="delete" title="Delete Dish"><i class="fa-solid fa-trash"></i></button>
          </div>
        </div>
      `;
    }).join('');
  }

  menuSearchInput?.addEventListener('input', () => {
    state.menuSearch = menuSearchInput.value || '';
    if (btnMenuClearSearch) btnMenuClearSearch.style.display = state.menuSearch ? 'inline-flex' : 'none';
    renderMenuView();
  });
  btnMenuClearSearch?.addEventListener('click', () => {
    state.menuSearch = '';
    if (menuSearchInput) menuSearchInput.value = '';
    btnMenuClearSearch.style.display = 'none';
    renderMenuView();
  });
  menuStationPills?.addEventListener('click', (e) => {
    const btn = e.target.closest('.di-pill[data-station]');
    if (!btn) return;
    state.menuStationFilter = btn.getAttribute('data-station') || 'all';
    menuStationPills.querySelectorAll('.di-pill').forEach(b => b.classList.toggle('active', b === btn));
    renderMenuView();
  });
  menuCatPills?.addEventListener('click', (e) => {
    const btn = e.target.closest('.di-cat-pill[data-category]');
    if (!btn) return;
    state.menuCategoryFilter = btn.getAttribute('data-category') || 'all';
    renderMenuView();
  });

  menuRowsEl?.addEventListener('change', async (e) => {
    const row = e.target.closest('.di-menu-row[data-item-id]');
    const itemId = row?.getAttribute('data-item-id');
    if (!itemId) return;
    const payload = { id: itemId };
    if (e.target.classList.contains('prc-inline-price')) payload.price = Math.max(0, Number(e.target.value) || 0);
    if (e.target.classList.contains('prc-inline-station')) payload.kot_station = e.target.value;
    if (e.target.classList.contains('prc-inline-stock')) payload.is_available = Boolean(e.target.checked);
    try {
      const res = await callApi('update_menu_item_quick', payload);
      if (res?.item) {
        state.parcelMenuItems = applyRealtimeRowDelta(state.parcelMenuItems, { eventType: 'UPSERT', new: res.item }, 'id');
        renderMenuView();
        showToast('✓ Parcel menu item updated', 'success');
      }
    } catch (err) {
      showToast(`⚠️ ${err.message}`, 'error');
      bootstrap(true);
    }
  });

  menuRowsEl?.addEventListener('click', async (e) => {
    const btn = e.target.closest('[data-menu-act]');
    if (!btn) return;
    const row = btn.closest('.di-menu-row[data-item-id]');
    const itemId = row?.getAttribute('data-item-id');
    const item = state.parcelMenuItems.find(i => String(i.id) === String(itemId));
    if (!item) return;

    if (btn.getAttribute('data-menu-act') === 'edit') {
      openDishModal(item);
      return;
    }
    if (btn.getAttribute('data-menu-act') === 'delete') {
      if (!window.confirm(`Delete "${item.name}" from the Parcel menu? (Delivery and Dine-In menus stay untouched)`)) return;
      try {
        await callApi('delete_menu_item', { id: item.id });
        state.parcelMenuItems = state.parcelMenuItems.filter(i => String(i.id) !== String(item.id));
        renderActiveView();
        showToast(`Deleted "${item.name}" from Parcel menu`, 'success');
      } catch (err) {
        showToast(`⚠️ ${err.message}`, 'error');
      }
    }
  });

  // Categories CRUD Modals
  function renderCatsManagerList() {
    if (!catsManageList) return;
    if (state.parcelCategories.length === 0) {
      catsManageList.innerHTML = `<div class="di-empty-line">No Parcel categories yet. Click + Add Category to create one.</div>`;
      return;
    }
    catsManageList.innerHTML = state.parcelCategories.map(c => `
      <div class="di-cats-manager-row" data-cat-id="${escapeHtml(c.id)}">
        <div>
          <strong>${escapeHtml(c.emoji || '🛍️')} ${escapeHtml(c.name)}</strong>
          <div style="font-size:0.75rem; color:#6B7280;">Order: ${Number(c.sort_order || 0)} • ${c.is_active !== false ? 'Active' : 'Hidden'}</div>
        </div>
        <div style="display:flex; gap:6px;">
          <button type="button" class="di-icon-btn" data-cat-act="edit"><i class="fa-solid fa-pen"></i></button>
          <button type="button" class="di-icon-btn is-danger" data-cat-act="delete"><i class="fa-solid fa-trash"></i></button>
        </div>
      </div>
    `).join('');
  }

  function openCategoryFormModal(cat = null) {
    if (!modalCatFormBackdrop) return;
    if (catModalTitle) catModalTitle.textContent = cat ? 'Edit Parcel Category' : 'Add Parcel Category';
    if (catEditId) catEditId.value = cat?.id || '';
    if (catNameInput) catNameInput.value = cat?.name || '';
    if (catSortInput) catSortInput.value = String(cat?.sort_order ?? 0);
    if (catSubInput) catSubInput.value = cat?.subtitle || '';
    if (catEmojiInput) catEmojiInput.value = cat?.emoji || '🛍️';
    if (catActiveInput) catActiveInput.checked = cat ? cat.is_active !== false : true;
    if (btnDeleteCat) btnDeleteCat.style.display = cat?.id ? 'inline-flex' : 'none';
    modalCatFormBackdrop.classList.add('open');
    backNav?.pushStep?.('modal-prc-cat-form', () => closeCategoryFormModal());
  }

  function closeCategoryFormModal() {
    modalCatFormBackdrop?.classList.remove('open');
    backNav?.removeStep?.('modal-prc-cat-form');
  }

  btnAddCategory?.addEventListener('click', () => openCategoryFormModal(null));
  btnMenuEmptyCreateScratch?.addEventListener('click', () => openCategoryFormModal(null));
  btnCatsOpenNew?.addEventListener('click', () => {
    modalCatsBackdrop?.classList.remove('open');
    openCategoryFormModal(null);
  });
  btnManageCategories?.addEventListener('click', () => {
    renderCatsManagerList();
    modalCatsBackdrop?.classList.add('open');
    backNav?.pushStep?.('modal-prc-cats', () => modalCatsBackdrop?.classList.remove('open'));
  });
  btnCatsClose?.addEventListener('click', () => modalCatsBackdrop?.classList.remove('open'));
  btnCatFormClose?.addEventListener('click', closeCategoryFormModal);
  btnCatCancel?.addEventListener('click', closeCategoryFormModal);

  document.getElementById('prc-cat-quick-emojis')?.addEventListener('click', (e) => {
    const b = e.target.closest('.prc-quick-emoji');
    if (b && catEmojiInput) catEmojiInput.value = b.textContent.trim();
  });

  catsManageList?.addEventListener('click', async (e) => {
    const btn = e.target.closest('[data-cat-act]');
    if (!btn) return;
    const id = btn.closest('[data-cat-id]')?.getAttribute('data-cat-id');
    const cat = state.parcelCategories.find(c => String(c.id) === String(id));
    if (!cat) return;
    if (btn.getAttribute('data-cat-act') === 'edit') {
      modalCatsBackdrop?.classList.remove('open');
      openCategoryFormModal(cat);
    } else if (btn.getAttribute('data-cat-act') === 'delete') {
      if (!window.confirm(`Delete category "${cat.name}" from Parcel?`)) return;
      try {
        await callApi('delete_category', { id: cat.id });
        state.parcelCategories = state.parcelCategories.filter(c => String(c.id) !== String(cat.id));
        renderCatsManagerList();
        renderActiveView();
      } catch (err) {
        showToast(`⚠️ ${err.message}`, 'error');
      }
    }
  });

  formCat?.addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      const res = await callApi('save_category', {
        category: {
          id: catEditId?.value || null,
          name: catNameInput?.value.trim(),
          sort_order: Number(catSortInput?.value || 0),
          subtitle: catSubInput?.value.trim() || '',
          emoji: catEmojiInput?.value.trim() || '🛍️',
          icon: catEmojiInput?.value.trim() || '🛍️',
          is_active: Boolean(catActiveInput?.checked)
        }
      });
      if (res?.category) {
        state.parcelCategories = applyRealtimeRowDelta(state.parcelCategories, { eventType: 'UPSERT', new: res.category }, 'id');
      }
      closeCategoryFormModal();
      renderActiveView();
      showToast('✓ Parcel category saved', 'success');
    } catch (err) {
      showToast(`⚠️ ${err.message}`, 'error');
    }
  });

  btnDeleteCat?.addEventListener('click', async () => {
    const id = catEditId?.value;
    if (!id || !window.confirm('Delete this Parcel category?')) return;
    try {
      await callApi('delete_category', { id });
      state.parcelCategories = state.parcelCategories.filter(c => String(c.id) !== String(id));
      closeCategoryFormModal();
      renderActiveView();
    } catch (err) {
      showToast(`⚠️ ${err.message}`, 'error');
    }
  });

  // Dish CRUD Modal
  function syncDishPreview(url) {
    if (!dishPreviewImg || !dishEmptyPreview) return;
    if (url) {
      dishPreviewImg.src = sanitizeUrl(url);
      dishPreviewImg.style.display = 'block';
      dishEmptyPreview.style.display = 'none';
    } else {
      dishPreviewImg.src = '';
      dishPreviewImg.style.display = 'none';
      dishEmptyPreview.style.display = 'flex';
    }
  }

  function openDishModal(dish = null) {
    if (!modalDishBackdrop) return;
    if (dishModalTitle) dishModalTitle.textContent = dish ? 'Edit Parcel Dish' : 'Add Parcel Dish';
    if (dishEditId) dishEditId.value = dish?.id || '';
    if (dishAvailInput) dishAvailInput.checked = dish ? dish.is_available !== false : true;
    if (dishComboInput) dishComboInput.checked = Boolean(dish?.is_combo);
    const pv = dish?.portion_variants;
    const hasPortions = Boolean(pv?.enabled && Array.isArray(pv.portions) && pv.portions.length > 0);
    if (dishPortionsInput) dishPortionsInput.checked = hasPortions;
    if (dishPortionsEditor) dishPortionsEditor.style.display = hasPortions ? 'block' : 'none';
    if (dishNameInput) dishNameInput.value = dish?.name || '';
    if (dishCatSelect) {
      dishCatSelect.innerHTML = [
        '<option value="">Uncategorized</option>',
        ...state.parcelCategories.map(c => `<option value="${escapeHtml(c.id)}">${escapeHtml(c.name)}</option>`)
      ].join('');
      dishCatSelect.value = dish?.category_id || '';
    }
    if (dishStationSelect) dishStationSelect.value = normalizeKotStation(dish?.kot_station || 'Main Kitchen');
    if (dishDietInput) dishDietInput.value = (dish?.diet === 'Non-Veg' || dish?.is_veg === false) ? 'Non-Veg' : 'Veg';
    if (hasPortions) {
      const half = pv.portions.find(p => p.key === 'half');
      const full = pv.portions.find(p => p.key === 'full');
      if (dishDefaultPortionSelect) dishDefaultPortionSelect.value = pv.defaultPortion || 'full';
      if (dishHalfInStock) dishHalfInStock.checked = half ? half.inStock !== false : true;
      if (dishHalfPrice) dishHalfPrice.value = half ? String(half.price ?? '') : '';
      if (dishFullInStock) dishFullInStock.checked = full ? full.inStock !== false : true;
      if (dishFullPrice) dishFullPrice.value = full ? String(full.price ?? '') : '';
    } else {
      if (dishHalfPrice) dishHalfPrice.value = '';
      if (dishFullPrice) dishFullPrice.value = '';
    }
    if (dishPriceInput) dishPriceInput.value = dish ? String(dish.price ?? 0) : '';
    if (dishSortInput) dishSortInput.value = String(dish?.sort_order ?? 0);
    if (dishDescInput) dishDescInput.value = dish?.description || '';
    if (dishImageInput) dishImageInput.value = dish?.image_url || '';
    syncDishPreview(dish?.image_url || '');
    if (btnDeleteDish) btnDeleteDish.style.display = dish?.id ? 'inline-flex' : 'none';
    modalDishBackdrop.classList.add('open');
    backNav?.pushStep?.('modal-prc-dish', () => closeDishModal());
  }

  function closeDishModal() {
    modalDishBackdrop?.classList.remove('open');
    backNav?.removeStep?.('modal-prc-dish');
  }

  btnAddDish?.addEventListener('click', () => openDishModal(null));
  btnDishClose?.addEventListener('click', closeDishModal);
  btnDishCancel?.addEventListener('click', closeDishModal);
  dishPortionsInput?.addEventListener('change', () => {
    if (dishPortionsEditor) dishPortionsEditor.style.display = dishPortionsInput.checked ? 'block' : 'none';
  });
  dishImageInput?.addEventListener('input', () => syncDishPreview(dishImageInput.value.trim()));
  btnClearDishImg?.addEventListener('click', () => {
    if (dishImageInput) dishImageInput.value = '';
    syncDishPreview('');
  });

  dishFileUpload?.addEventListener('change', async () => {
    const file = dishFileUpload.files?.[0];
    if (!file || !cloudflareR2Service) return;
    if (dishUploadStatus) dishUploadStatus.style.display = 'block';
    try {
      const processed = compressImageFile ? await compressImageFile(file) : file;
      const uploaded = await cloudflareR2Service.uploadImage(processed, { folder: 'parcel-menu' });
      const url = uploaded?.url || uploaded?.publicUrl || '';
      if (url && dishImageInput) {
        dishImageInput.value = url;
        syncDishPreview(url);
      }
      showToast('✓ Photo uploaded to Cloudflare R2', 'success');
    } catch (err) {
      showToast(`⚠️ ${err?.message || 'Image upload failed'}`, 'error');
    } finally {
      if (dishUploadStatus) dishUploadStatus.style.display = 'none';
      dishFileUpload.value = '';
    }
  });

  formDish?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const hasPortions = Boolean(dishPortionsInput?.checked);
    const portionVariants = hasPortions
      ? {
          enabled: true,
          defaultPortion: dishDefaultPortionSelect?.value === 'half' ? 'half' : 'full',
          portions: [
            { key: 'half', label: 'Half', price: round2(Number(dishHalfPrice?.value || dishPriceInput?.value || 0)), inStock: Boolean(dishHalfInStock?.checked) },
            { key: 'full', label: 'Full', price: round2(Number(dishFullPrice?.value || dishPriceInput?.value || 0)), inStock: Boolean(dishFullInStock?.checked) }
          ]
        }
      : null;

    try {
      const res = await callApi('save_menu_item', {
        item: {
          id: dishEditId?.value || null,
          name: dishNameInput?.value.trim(),
          category_id: dishCatSelect?.value || null,
          kot_station: dishStationSelect?.value || 'Main Kitchen',
          diet: dishDietInput?.value || 'Veg',
          is_veg: (dishDietInput?.value || 'Veg') === 'Veg',
          price: Number(dishPriceInput?.value || 0),
          sort_order: Number(dishSortInput?.value || 0),
          description: dishDescInput?.value.trim() || '',
          image_url: dishImageInput?.value.trim() || '',
          is_available: Boolean(dishAvailInput?.checked),
          is_combo: Boolean(dishComboInput?.checked),
          portion_variants: portionVariants
        }
      });
      if (res?.item) {
        state.parcelMenuItems = applyRealtimeRowDelta(state.parcelMenuItems, { eventType: 'UPSERT', new: res.item }, 'id');
      }
      closeDishModal();
      renderActiveView();
      showToast('✓ Parcel dish saved', 'success');
    } catch (err) {
      showToast(`⚠️ ${err.message}`, 'error');
    }
  });

  btnDeleteDish?.addEventListener('click', async () => {
    const id = dishEditId?.value;
    if (!id || !window.confirm('Delete this dish from Parcel menu?')) return;
    try {
      await callApi('delete_menu_item', { id });
      state.parcelMenuItems = state.parcelMenuItems.filter(i => String(i.id) !== String(id));
      closeDishModal();
      renderActiveView();
    } catch (err) {
      showToast(`⚠️ ${err.message}`, 'error');
    }
  });

  // =========================================================================
  // VIEW 3: PARCEL GST & CHARGES + LIVE SAMPLE BILL PREVIEW
  // =========================================================================
  function renderGstExtraChargesList() {
    if (!extraChargesListEl) return;
    const list = state.draftChargeSettings.extra_charges || [];
    if (list.length === 0) {
      extraChargesListEl.innerHTML = `<div class="di-empty-line">No extra Parcel charges configured. Click + Add Charge if needed.</div>`;
      return;
    }
    extraChargesListEl.innerHTML = list.map((chg, idx) => `
      <div class="di-extra-charge-row" data-charge-idx="${idx}">
        <input type="text" class="prc-chg-label" value="${escapeHtml(chg.label)}" placeholder="Charge label" maxlength="60">
        <select class="prc-chg-type">
          <option value="flat" ${chg.type === 'flat' ? 'selected' : ''}>₹ Flat</option>
          <option value="percent" ${chg.type === 'percent' ? 'selected' : ''}>% of Subtotal</option>
        </select>
        <input type="number" class="prc-chg-value" value="${chg.value}" min="0" step="0.5">
        <label class="di-chg-taxable-wrap" title="Apply GST on this charge?">
          <input type="checkbox" class="prc-chg-taxable" ${chg.taxable ? 'checked' : ''}>
          <span>Taxable</span>
        </label>
        <label class="dinein-toggle-switch" title="Active">
          <input type="checkbox" class="prc-chg-enabled" ${chg.enabled ? 'checked' : ''}>
          <span class="dinein-toggle-track"><span class="dinein-toggle-knob"></span></span>
        </label>
        <button type="button" class="di-icon-btn" data-action="remove-charge" title="Delete charge">
          <i class="fa-solid fa-trash"></i>
        </button>
      </div>
    `).join('');
  }

  function renderLiveBillPreview() {
    if (!liveBillPreview) return;
    const s = sanitizeParcelChargeSettings(state.draftChargeSettings);
    const bill = calculateParcelBill(SAMPLE_PARCEL_PREVIEW_ITEMS, s);
    liveBillPreview.innerHTML = buildThermalReceiptHtml(SAMPLE_PARCEL_PREVIEW_ITEMS, s, bill, {
      invoiceNumber: `${s.invoice_prefix || 'SMM-PRC-'}0001`,
      refLabel: 'Token',
      refValue: 'PRC-001',
      channelLabel: 'Walk-In Parcel Counter'
    }, { escapeHtml, qrCache: state.qrDataUrlCache });
    hydrateQrPlaceholders(liveBillPreview, escapeHtml, state.qrDataUrlCache);
  }

  function syncGstInputs() {
    const s = state.draftChargeSettings;
    if (gstEnabledInput) gstEnabledInput.checked = Boolean(s.gst_enabled);
    if (gstSchemeSelect) gstSchemeSelect.value = s.gst_scheme === 'none' ? 'custom' : s.gst_scheme;
    gstModeGroup?.querySelectorAll('.di-seg-btn').forEach(b => {
      b.classList.toggle('active', b.getAttribute('data-gst-mode') === s.gst_mode);
    });
    if (cgstInput) cgstInput.value = String(s.cgst_percent);
    if (sgstInput) sgstInput.value = String(s.sgst_percent);
    if (gstinInput) gstinInput.value = s.gstin || '';
    if (fssaiInput) fssaiInput.value = s.fssai_number || '';
    if (sacCodeInput) sacCodeInput.value = s.sac_code || '996331';
    if (invoicePrefixInput) invoicePrefixInput.value = s.invoice_prefix || 'SMM-PRC-';
    if (gstFeeEnabledInput) gstFeeEnabledInput.checked = s.parcel_fee_enabled !== false;
    gstFeeModeGroup?.querySelectorAll('.di-seg-btn').forEach(b => {
      b.classList.toggle('active', b.getAttribute('data-prc-gst-fee-mode') === s.parcel_fee_mode);
    });
    if (gstFeeAmountInput) gstFeeAmountInput.value = String(s.parcel_fee_amount ?? 10);
    if (gstFeeTaxableInput) gstFeeTaxableInput.checked = s.parcel_fee_taxable !== false;
    if (autoRoundOffInput) autoRoundOffInput.checked = Boolean(s.auto_round_off);
    if (qrEnabledInput) qrEnabledInput.checked = s.qr_enabled_on_bill !== false;
    if (upiIdInput) upiIdInput.value = s.upi_id || '';
    if (upiPayeeNameInput) upiPayeeNameInput.value = s.upi_payee_name || 'SMM Taj Imperia';
    if (billFooterNoteInput) billFooterNoteInput.value = s.bill_footer_note || 'Thank you! Enjoy your takeaway!';
    renderGstExtraChargesList();
    renderLiveBillPreview();
  }

  function updateDraftFromGstInputs(sourceField = '') {
    state.chargeSettingsDirty = true;
    const d = { ...state.draftChargeSettings };
    if (gstEnabledInput) d.gst_enabled = gstEnabledInput.checked;
    if (sourceField === 'scheme' && gstSchemeSelect) {
      d.gst_scheme = gstSchemeSelect.value;
      const preset = PARCEL_GST_SCHEMES[d.gst_scheme];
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
    if (gstFeeEnabledInput) d.parcel_fee_enabled = gstFeeEnabledInput.checked;
    if (gstFeeAmountInput) d.parcel_fee_amount = Number(gstFeeAmountInput.value || 0);
    if (gstFeeTaxableInput) d.parcel_fee_taxable = gstFeeTaxableInput.checked;
    if (autoRoundOffInput) d.auto_round_off = autoRoundOffInput.checked;
    if (qrEnabledInput) d.qr_enabled_on_bill = qrEnabledInput.checked;
    if (upiIdInput) d.upi_id = upiIdInput.value;
    if (upiPayeeNameInput) d.upi_payee_name = upiPayeeNameInput.value;
    if (billFooterNoteInput) d.bill_footer_note = billFooterNoteInput.value;

    state.draftChargeSettings = sanitizeParcelChargeSettings(d);
    renderLiveBillPreview();
  }

  [gstEnabledInput, gstFeeEnabledInput, gstFeeTaxableInput, autoRoundOffInput, qrEnabledInput].forEach(el => {
    el?.addEventListener('change', () => updateDraftFromGstInputs());
  });
  gstSchemeSelect?.addEventListener('change', () => updateDraftFromGstInputs('scheme'));
  [cgstInput, sgstInput].forEach(el => el?.addEventListener('input', () => updateDraftFromGstInputs('rate')));
  [gstinInput, fssaiInput, sacCodeInput, invoicePrefixInput, gstFeeAmountInput, upiIdInput, upiPayeeNameInput, billFooterNoteInput].forEach(el => {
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

  gstFeeModeGroup?.addEventListener('click', (e) => {
    const btn = e.target.closest('.di-seg-btn[data-prc-gst-fee-mode]');
    if (!btn) return;
    state.chargeSettingsDirty = true;
    state.draftChargeSettings.parcel_fee_mode = btn.getAttribute('data-prc-gst-fee-mode') === 'per_item' ? 'per_item' : 'per_order';
    gstFeeModeGroup.querySelectorAll('.di-seg-btn').forEach(b => b.classList.toggle('active', b === btn));
    renderLiveBillPreview();
  });

  btnAddExtraCharge?.addEventListener('click', () => {
    state.chargeSettingsDirty = true;
    const list = [...(state.draftChargeSettings.extra_charges || [])];
    list.push({ id: `prc_chg_${Date.now().toString(36)}`, label: 'Carry Bag', type: 'flat', value: 10, taxable: true, enabled: true });
    state.draftChargeSettings = { ...state.draftChargeSettings, extra_charges: list };
    renderGstExtraChargesList();
    renderLiveBillPreview();
  });

  extraChargesListEl?.addEventListener('input', (e) => {
    const idx = Number(e.target.closest('.di-extra-charge-row[data-charge-idx]')?.getAttribute('data-charge-idx'));
    const list = [...(state.draftChargeSettings.extra_charges || [])];
    if (!list[idx]) return;
    state.chargeSettingsDirty = true;
    const cur = { ...list[idx] };
    if (e.target.classList.contains('prc-chg-label')) cur.label = e.target.value;
    if (e.target.classList.contains('prc-chg-value')) cur.value = Math.max(0, Number(e.target.value) || 0);
    list[idx] = cur;
    state.draftChargeSettings.extra_charges = list;
    renderLiveBillPreview();
  });

  extraChargesListEl?.addEventListener('change', (e) => {
    const idx = Number(e.target.closest('.di-extra-charge-row[data-charge-idx]')?.getAttribute('data-charge-idx'));
    const list = [...(state.draftChargeSettings.extra_charges || [])];
    if (!list[idx]) return;
    state.chargeSettingsDirty = true;
    const cur = { ...list[idx] };
    if (e.target.classList.contains('prc-chg-type')) cur.type = e.target.value === 'percent' ? 'percent' : 'flat';
    if (e.target.classList.contains('prc-chg-taxable')) cur.taxable = Boolean(e.target.checked);
    if (e.target.classList.contains('prc-chg-enabled')) cur.enabled = Boolean(e.target.checked);
    list[idx] = cur;
    state.draftChargeSettings.extra_charges = list;
    renderLiveBillPreview();
  });

  extraChargesListEl?.addEventListener('click', (e) => {
    const delBtn = e.target.closest('button[data-action="remove-charge"]');
    if (!delBtn) return;
    const idx = Number(delBtn.closest('.di-extra-charge-row[data-charge-idx]')?.getAttribute('data-charge-idx'));
    state.chargeSettingsDirty = true;
    const list = [...(state.draftChargeSettings.extra_charges || [])];
    list.splice(idx, 1);
    state.draftChargeSettings.extra_charges = list;
    renderGstExtraChargesList();
    renderLiveBillPreview();
  });

  async function saveGstChargeSettings() {
    try {
      const clean = sanitizeParcelChargeSettings(state.draftChargeSettings);
      const res = await callApi('save_charge_settings', { settings: clean });
      state.chargeSettings = sanitizeParcelChargeSettings(res?.settings || clean);
      state.draftChargeSettings = sanitizeParcelChargeSettings(state.chargeSettings);
      state.chargeSettingsDirty = false;
      syncTopParcelFeeBar();
      syncGstInputs();
      showToast('✓ Parcel GST, Fee & UPI QR settings saved!', 'success');
    } catch (err) {
      showToast(`⚠️ ${err?.message || 'Could not save Parcel settings'}`, 'error');
    }
  }

  btnSaveGstTop?.addEventListener('click', saveGstChargeSettings);
  btnSaveGstBottom?.addEventListener('click', saveGstChargeSettings);

  // =========================================================================
  // 80MM PARCEL RECEIPT MODAL + PRINT ENGINE
  // =========================================================================
  async function printParcelReceipt({ items, settings, bill, meta }) {
    const printArea = document.getElementById('kot-print-area');
    if (!printArea) return;
    const upiUri = settings.qr_enabled_on_bill !== false
      ? buildUpiPaymentUri({
          upiId: settings.upi_id,
          payeeName: settings.upi_payee_name,
          amount: bill.grandTotal,
          invoiceNumber: meta.invoiceNumber,
          tableLabel: meta.refValue
        })
      : '';
    const qrDataUrl = upiUri ? await ensureQrDataUrl(upiUri, state.qrDataUrlCache) : '';
    printArea.innerHTML = buildThermalReceiptHtml(items, settings, bill, { ...meta, qrDataUrl }, { escapeHtml, qrCache: state.qrDataUrlCache });
    await new Promise(resolve => setTimeout(resolve, 60));
    window.print();
  }

  async function openParcelReceiptModal({ order, items, bill, settings }) {
    if (!modalReceiptBackdrop || !receiptBody) return;
    const meta = buildParcelPrintMeta(order, settings);
    const upiUri = settings.qr_enabled_on_bill !== false
      ? buildUpiPaymentUri({
          upiId: settings.upi_id,
          payeeName: settings.upi_payee_name,
          amount: bill.grandTotal,
          invoiceNumber: meta.invoiceNumber,
          tableLabel: meta.refValue
        })
      : '';
    const qrDataUrl = upiUri ? await ensureQrDataUrl(upiUri, state.qrDataUrlCache) : '';
    state.activeReceiptData = { items, settings, bill, meta: { ...meta, qrDataUrl } };

    if (receiptTitle) receiptTitle.textContent = `${bill.documentTitle} · ${meta.invoiceNumber}`;
    if (receiptSub) receiptSub.textContent = `Parcel #${meta.refValue} • ${meta.dateStr}`;
    receiptBody.innerHTML = buildThermalReceiptHtml(items, settings, bill, state.activeReceiptData.meta, {
      escapeHtml,
      qrCache: state.qrDataUrlCache
    });
    modalReceiptBackdrop.classList.add('open');
    backNav?.pushStep?.('modal-prc-receipt', () => closeParcelReceiptModal());
  }

  function closeParcelReceiptModal() {
    modalReceiptBackdrop?.classList.remove('open');
    backNav?.removeStep?.('modal-prc-receipt');
  }

  btnReceiptClose?.addEventListener('click', closeParcelReceiptModal);
  btnReceiptCloseFooter?.addEventListener('click', closeParcelReceiptModal);
  btnPrintReceipt?.addEventListener('click', () => {
    if (state.activeReceiptData) printParcelReceipt(state.activeReceiptData);
  });
  receiptBody?.addEventListener('click', (e) => {
    if (e.target.closest('[data-action="goto-gst-upi"]')) {
      closeParcelReceiptModal();
      switchParcelView('view-parcel-gst');
      setTimeout(() => upiIdInput?.focus(), 100);
    }
  });
  liveBillPreview?.addEventListener('click', (e) => {
    if (e.target.closest('[data-action="goto-gst-upi"]')) upiIdInput?.focus();
  });
  btnCopyWhatsapp?.addEventListener('click', async () => {
    if (!state.activeReceiptData) return;
    try {
      await navigator.clipboard.writeText(buildWhatsappReceiptSummary(state.activeReceiptData));
      showToast('✓ Parcel bill summary copied for WhatsApp!', 'success');
    } catch {
      showToast('Clipboard permission unavailable in browser.', 'warning');
    }
  });

  // =========================================================================
  // VIEW 4: PARCEL BILL IT DESK
  // =========================================================================
  function computeBillForOrder(ord, { useCashierDiscount = false } = {}) {
    const items = state.itemsByOrder[ord.id] || [];
    const feeEnabled = ord.parcel_fee_mode && ord.parcel_fee_mode !== 'none';
    return calculateParcelBill(items, state.chargeSettings, {
      parcelFeeEnabled: feeEnabled,
      parcelFeeMode: ord.parcel_fee_mode || 'none',
      parcelFeeAmount: Number(ord.parcel_fee_rate || 0),
      parcelFeeTaxable: ord.parcel_fee_taxable !== false,
      discountType: useCashierDiscount ? state.billDiscountType : 'flat',
      discountValue: useCashierDiscount ? state.billDiscountValue : Number(ord.discount_amount || 0),
      discountAmount: useCashierDiscount ? undefined : Number(ord.discount_amount || 0)
    });
  }

  function renderBillItSelectedPanel(activeList) {
    const ord = activeList.find(o => String(o.id) === String(state.selectedBillOrderId)) || null;
    if (!ord) {
      if (billEmptySelection) billEmptySelection.style.display = 'flex';
      if (billSelectedWrap) billSelectedWrap.style.display = 'none';
      return;
    }

    if (billEmptySelection) billEmptySelection.style.display = 'none';
    if (billSelectedWrap) billSelectedWrap.style.display = 'block';

    const ordItems = state.itemsByOrder[ord.id] || [];
    const liveBill = computeBillForOrder(ord, { useCashierDiscount: true });
    const isRejected = ord.status === 'rejected';
    const isPaid = ord.payment_status === 'paid';

    if (billSelectedToken) billSelectedToken.textContent = ord.order_code || `PRC-${ord.token_number}`;
    if (billSelectedStatus) {
      const lbl = ord.status === 'ready' ? 'Ready' : (ord.status === 'rejected' ? 'Rejected' : (ord.status === 'collected' ? 'Collected' : 'In Kitchen'));
      billSelectedStatus.textContent = lbl;
      billSelectedStatus.className = `di-bill-status-badge prc-badge-pill is-${ord.status}`;
    }
    if (billSelectedPayStatus) {
      billSelectedPayStatus.textContent = ord.payment_status === 'paid' ? 'Paid' : (ord.payment_status === 'refunded' ? 'Refunded' : 'Unpaid');
      billSelectedPayStatus.className = `di-bill-status-badge prc-badge-pill is-${ord.payment_status || 'unpaid'}`;
    }
    if (billSelectedInvoice) {
      billSelectedInvoice.style.display = ord.invoice_number ? 'inline-flex' : 'none';
      billSelectedInvoice.textContent = ord.invoice_number || '';
    }
    if (billSelectedMeta) {
      billSelectedMeta.textContent = `${formatElapsedLabel(ord.created_at)} ago${ord.customer_name ? ` • ${ord.customer_name}` : ''}`;
    }
    if (btnBillMarkCollected) {
      btnBillMarkCollected.style.display = (!isRejected && ord.status !== 'collected' && isPaid) ? 'inline-flex' : 'none';
    }

    if (billRejectedPanel) {
      if (isRejected) {
        const oosNames = (Array.isArray(ord.out_of_stock_items) ? ord.out_of_stock_items : []).map(x => x.item_name).filter(Boolean).join(', ');
        billRejectedPanel.style.display = 'flex';
        billRejectedPanel.innerHTML = `
          <div><strong>Kitchen Rejected:</strong> ${escapeHtml(ord.rejection_reason || 'Out of Stock')}${oosNames ? ` (${escapeHtml(oosNames)})` : ''}</div>
          <div style="display:flex; gap:8px; flex-wrap:wrap;">
            ${isPaid
              ? `<button type="button" class="btn di-btn-danger btn-di-sm" id="btn-prc-bill-refund-close">Refund / Close</button>`
              : `<button type="button" class="btn di-btn-danger btn-di-sm" id="btn-prc-bill-cancel-rejected">Cancel Order</button>`}
          </div>
        `;
      } else {
        billRejectedPanel.style.display = 'none';
      }
    }

    if (billCashierControls) billCashierControls.style.display = isRejected ? 'none' : 'block';
    if (billActionsCard) billActionsCard.style.display = isRejected ? 'none' : 'block';

    if (billItemsBox) {
      billItemsBox.innerHTML = ordItems.map(it => `
        <div class="di-bill-item-row">
          <div><strong>${Number(it.qty) || 1}x</strong> ${escapeHtml(it.item_name)}${it.notes ? `<span class="di-item-note"> (${escapeHtml(it.notes)})</span>` : ''}</div>
          <span>${formatRs((Number(it.unit_price) || 0) * (Number(it.qty) || 1), true)}</span>
        </div>
      `).join('');
    }

    if (billTotalsBox) {
      billTotalsBox.innerHTML = buildParcelTotalsRowsHtml(liveBill, !state.chargeSettings.auto_round_off ? false : true);
    }

    if (billSplitWrap) billSplitWrap.style.display = state.billPayMode === 'split' ? 'flex' : 'none';
    if (btnMarkPaid) btnMarkPaid.disabled = isPaid;
    if (btnMarkPaidCollected) btnMarkPaidCollected.disabled = ord.status === 'collected';
  }

  function renderBillItView() {
    const unpaidOrders = (state.orders || []).filter(o => o.payment_status === 'unpaid' && !['rejected', 'cancelled'].includes(o.status));
    const unpaidValue = unpaidOrders.reduce((s, o) => s + Number(o.grand_total || computeBillForOrder(o).grandTotal || 0), 0);

    let cashTotal = 0;
    let upiTotal = 0;
    let cardTotal = 0;
    let settledTotal = 0;
    for (const o of state.settledTodayOrders || []) {
      const amt = Number(o.grand_total) || 0;
      settledTotal += amt;
      if (o.payment_mode === 'cash') cashTotal += amt;
      else if (o.payment_mode === 'upi') upiTotal += amt;
      else if (o.payment_mode === 'card') cardTotal += amt;
      else if (o.payment_mode === 'split' && o.payment_split) {
        cashTotal += Number(o.payment_split.cash ?? o.payment_split.cashAmount ?? 0) || 0;
        upiTotal += Number(o.payment_split.upi ?? o.payment_split.upiAmount ?? 0) || 0;
      }
    }

    if (billHeroUnpaidCount) billHeroUnpaidCount.textContent = String(unpaidOrders.length);
    if (billHeroUnpaidVal) billHeroUnpaidVal.textContent = formatRs(unpaidValue);
    if (billHeroSettledTotal) billHeroSettledTotal.textContent = formatRs(settledTotal);
    if (billHeroCash) billHeroCash.textContent = formatRs(cashTotal);
    if (billHeroUpi) billHeroUpi.textContent = formatRs(upiTotal);
    if (billHeroCard) billHeroCard.textContent = formatRs(cardTotal);

    const activeOrders = getActiveOrUnpaidOrders();
    if (billActiveTabCount) billActiveTabCount.textContent = String(activeOrders.length);
    if (billSettledTabCount) billSettledTabCount.textContent = String(state.settledListOrders.length);
    if (billPaneActive) billPaneActive.style.display = state.billSubTab === 'active' ? 'grid' : 'none';
    if (billPaneSettled) billPaneSettled.style.display = state.billSubTab === 'settled' ? 'block' : 'none';

    const q = state.billSearch.trim().toLowerCase();
    const filteredActive = activeOrders.filter(o => {
      if (state.billStatusFilter === 'unpaid' && o.payment_status !== 'unpaid') return false;
      if (state.billStatusFilter === 'ready' && o.status !== 'ready') return false;
      if (state.billStatusFilter === 'in_kitchen' && !['pending', 'preparing'].includes(o.status)) return false;
      if (state.billStatusFilter === 'rejected' && o.status !== 'rejected') return false;
      if (q) {
        const hay = `${o.order_code || ''} ${o.token_number || ''} ${o.customer_name || ''}`.toLowerCase();
        if (!hay.includes(q) && String(o.token_number) !== q.replace(/^prc-0*/i, '')) return false;
      }
      return true;
    });

    if (billOrderList) {
      if (filteredActive.length === 0) {
        billOrderList.innerHTML = `<div class="di-empty-line">No active or unpaid Parcel orders matching filter.</div>`;
      } else {
        billOrderList.innerHTML = filteredActive.map(o => {
          const items = state.itemsByOrder[o.id] || [];
          const qtyCount = items.reduce((s, i) => s + (Number(i.qty) || 1), 0);
          const totalAmt = Number(o.grand_total || computeBillForOrder(o).grandTotal || 0);
          const isSel = String(o.id) === String(state.selectedBillOrderId);
          return `
            <button type="button" class="di-bill-table-card ${isSel ? 'is-selected' : ''}" data-parcel-bill-id="${escapeHtml(o.id)}">
              <div class="di-bill-card-top">
                <strong class="di-bill-table-title">${escapeHtml(o.order_code || `PRC-${o.token_number}`)}</strong>
                <span class="prc-badge-pill is-${escapeHtml(o.status)}">${escapeHtml(o.status === 'ready' ? 'Ready' : (o.status === 'rejected' ? 'Rejected' : 'In Kitchen'))}</span>
              </div>
              <div class="di-bill-card-meta">
                <span>${qtyCount} ${qtyCount === 1 ? 'item' : 'items'} • ${formatElapsedLabel(o.created_at)}</span>
                <span class="prc-badge-pill is-${escapeHtml(o.payment_status || 'unpaid')}">${escapeHtml(o.payment_status === 'paid' ? 'Paid' : 'Unpaid')}</span>
              </div>
              <div class="di-bill-card-total">${formatRs(totalAmt)}</div>
            </button>
          `;
        }).join('');
      }
    }

    renderBillItSelectedPanel(activeOrders);

    if (billSettledList) {
      if (state.settledListOrders.length === 0) {
        billSettledList.innerHTML = `<div class="di-empty-line">No settled Parcel bills for this date.</div>`;
      } else {
        billSettledList.innerHTML = state.settledListOrders.map(o => `
          <div class="di-settled-row-card">
            <div>
              <strong>${escapeHtml(o.invoice_number || o.order_code)}</strong>
              <span style="margin-left:8px; color:#6B7280;">${escapeHtml(o.order_code || '')} • ${formatShortTime(o.settled_at || o.created_at)}</span>
            </div>
            <div style="display:flex; align-items:center; gap:10px;">
              <span class="prc-badge-pill is-paid">${escapeHtml(String(o.payment_mode || 'cash').toUpperCase())}</span>
              <strong>${formatRs(o.grand_total)}</strong>
              <button type="button" class="btn btn-secondary-admin btn-di-sm" data-reprint-parcel-id="${escapeHtml(o.id)}">
                <i class="fa-solid fa-print"></i> Reprint Receipt
              </button>
            </div>
          </div>
        `).join('');
      }
    }
  }

  btnBillTabActive?.addEventListener('click', () => { state.billSubTab = 'active'; renderBillItView(); });
  btnBillTabSettled?.addEventListener('click', () => { state.billSubTab = 'settled'; renderBillItView(); });
  billStatusPills?.addEventListener('click', (e) => {
    const btn = e.target.closest('.di-pill[data-prc-bill-filter]');
    if (!btn) return;
    state.billStatusFilter = btn.getAttribute('data-prc-bill-filter') || 'all';
    billStatusPills.querySelectorAll('.di-pill').forEach(b => b.classList.toggle('active', b === btn));
    renderBillItView();
  });
  billTokenSearch?.addEventListener('input', () => {
    state.billSearch = billTokenSearch.value || '';
    if (btnBillClearSearch) btnBillClearSearch.style.display = state.billSearch ? 'inline-flex' : 'none';
    renderBillItView();
  });
  billTokenSearch?.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter') return;
    e.preventDefault();
    const first = billOrderList?.querySelector('[data-parcel-bill-id]');
    if (first) {
      state.selectedBillOrderId = first.getAttribute('data-parcel-bill-id');
      renderBillItView();
    }
  });
  btnBillClearSearch?.addEventListener('click', () => {
    state.billSearch = '';
    if (billTokenSearch) billTokenSearch.value = '';
    btnBillClearSearch.style.display = 'none';
    renderBillItView();
  });
  billOrderList?.addEventListener('click', (e) => {
    const card = e.target.closest('[data-parcel-bill-id]');
    if (!card) return;
    state.selectedBillOrderId = card.getAttribute('data-parcel-bill-id');
    state.billDiscountType = 'flat';
    state.billDiscountValue = 0;
    state.billDiscountReason = '';
    if (billDiscountType) billDiscountType.value = 'flat';
    if (billDiscountVal) billDiscountVal.value = '0';
    if (billDiscountReason) billDiscountReason.value = '';
    renderBillItView();
  });

  [billDiscountType, billDiscountVal, billDiscountReason].forEach(el => {
    el?.addEventListener('input', () => {
      state.billDiscountType = billDiscountType?.value || 'flat';
      state.billDiscountValue = Math.max(0, Number(billDiscountVal?.value || 0));
      state.billDiscountReason = billDiscountReason?.value || '';
      renderBillItView();
    });
  });

  billPayModes?.addEventListener('click', (e) => {
    const btn = e.target.closest('.di-pay-mode-btn[data-prc-pay-mode]');
    if (!btn) return;
    state.billPayMode = btn.getAttribute('data-prc-pay-mode') || 'cash';
    billPayModes.querySelectorAll('.di-pay-mode-btn').forEach(b => b.classList.toggle('active', b === btn));
    if (state.billPayMode === 'split') {
      const ord = state.orders.find(o => String(o.id) === String(state.selectedBillOrderId));
      const g = ord ? computeBillForOrder(ord, { useCashierDiscount: true }).grandTotal : 0;
      const half = Math.floor(g / 2);
      state.billSplitCash = half;
      state.billSplitUpi = round2(Math.max(0, g - half));
      if (billSplitCash) billSplitCash.value = String(state.billSplitCash);
      if (billSplitUpi) billSplitUpi.value = String(state.billSplitUpi);
    }
    renderBillItView();
  });

  billSplitCash?.addEventListener('input', () => {
    const ord = state.orders.find(o => String(o.id) === String(state.selectedBillOrderId));
    const g = ord ? computeBillForOrder(ord, { useCashierDiscount: true }).grandTotal : 0;
    const cashVal = Math.max(0, Math.min(g, Number(billSplitCash.value) || 0));
    state.billSplitCash = cashVal;
    state.billSplitUpi = round2(Math.max(0, g - cashVal));
    if (billSplitUpi) billSplitUpi.value = String(state.billSplitUpi);
    if (billSplitCheck) billSplitCheck.textContent = `Cash + UPI = ${formatRs(round2(state.billSplitCash + state.billSplitUpi), true)}`;
  });

  btnFireBillQr?.addEventListener('click', async () => {
    const ord = state.orders.find(o => String(o.id) === String(state.selectedBillOrderId));
    if (!ord) return;
    try {
      const res = await callApi('generate_parcel_bill', {
        orderId: ord.id,
        discountType: state.billDiscountType,
        discountValue: state.billDiscountValue,
        discountReason: state.billDiscountReason
      });
      if (res?.order) {
        state.orders = applyRealtimeRowDelta(state.orders, { eventType: 'UPSERT', new: res.order }, 'id');
        if (Array.isArray(res.items)) state.itemsByOrder[res.order.id] = res.items;
        renderBillItView();
        openParcelReceiptModal({
          order: res.order,
          items: res.items || state.itemsByOrder[res.order.id] || [],
          bill: res.bill || computeBillForOrder(res.order),
          settings: state.chargeSettings
        });
      }
    } catch (err) {
      showToast(`⚠️ ${err.message}`, 'error');
    }
  });

  async function settleSelectedParcel(markCollected) {
    const ord = state.orders.find(o => String(o.id) === String(state.selectedBillOrderId));
    if (!ord) return;
    const bill = computeBillForOrder(ord, { useCashierDiscount: true });
    let paymentSplit = null;
    if (state.billPayMode === 'split') {
      const c = round2(Math.max(0, Number(billSplitCash?.value || 0)));
      const u = round2(Math.max(0, Number(billSplitUpi?.value || 0)));
      if (Math.abs(round2(c + u) - bill.grandTotal) > 0.01) {
        showToast(`Split amounts must equal ${formatRs(bill.grandTotal, true)}`, 'warning');
        return;
      }
      paymentSplit = { cash: c, upi: u };
    }
    try {
      const res = await callApi('settle_parcel_bill', {
        orderId: ord.id,
        paymentMode: state.billPayMode,
        paymentSplit,
        markCollected
      });
      if (res?.order) {
        state.orders = applyRealtimeRowDelta(state.orders, { eventType: 'UPSERT', new: res.order }, 'id');
        state.settledTodayOrders = applyRealtimeRowDelta(state.settledTodayOrders, { eventType: 'UPSERT', new: res.order }, 'id');
        state.settledListOrders = applyRealtimeRowDelta(state.settledListOrders, { eventType: 'UPSERT', new: res.order }, 'id');
      }
      syncBadges();
      renderBillItView();
      showToast(`✓ ${ord.order_code} marked Paid${markCollected ? ' & Collected' : ''}!`, 'success');
    } catch (err) {
      showToast(`⚠️ ${err.message}`, 'error');
    }
  }

  btnMarkPaid?.addEventListener('click', () => settleSelectedParcel(false));
  btnMarkPaidCollected?.addEventListener('click', () => settleSelectedParcel(true));
  btnBillMarkCollected?.addEventListener('click', async () => {
    const ord = state.orders.find(o => String(o.id) === String(state.selectedBillOrderId));
    if (!ord) return;
    try {
      const res = await callApi('update_parcel_status', { orderId: ord.id, status: 'collected' });
      if (res?.order) state.orders = applyRealtimeRowDelta(state.orders, { eventType: 'UPSERT', new: res.order }, 'id');
      syncBadges();
      renderBillItView();
      showToast(`✓ ${ord.order_code} marked Collected`, 'success');
    } catch (err) {
      showToast(`⚠️ ${err.message}`, 'error');
    }
  });

  billRejectedPanel?.addEventListener('click', async (e) => {
    const ord = state.orders.find(o => String(o.id) === String(state.selectedBillOrderId));
    if (!ord) return;
    if (e.target.closest('#btn-prc-bill-refund-close') || e.target.closest('#btn-prc-bill-cancel-rejected')) {
      try {
        const res = await callApi('update_parcel_status', {
          orderId: ord.id,
          status: 'cancelled',
          refunded: Boolean(e.target.closest('#btn-prc-bill-refund-close'))
        });
        if (res?.order) state.orders = applyRealtimeRowDelta(state.orders, { eventType: 'UPSERT', new: res.order }, 'id');
        syncBadges();
        renderBillItView();
      } catch (err) {
        showToast(`⚠️ ${err.message}`, 'error');
      }
    }
  });

  billDatePills?.addEventListener('click', (e) => {
    const btn = e.target.closest('.di-pill[data-prc-date-filter]');
    if (!btn) return;
    state.billDateFilter = btn.getAttribute('data-prc-date-filter') || 'today';
    billDatePills.querySelectorAll('.di-pill').forEach(b => b.classList.toggle('active', b === btn));
    bootstrap(true);
  });
  billDateInput?.addEventListener('change', () => {
    if (!billDateInput.value) return;
    state.billDateFilter = 'custom';
    state.billCustomDate = billDateInput.value;
    billDatePills?.querySelectorAll('.di-pill').forEach(b => b.classList.remove('active'));
    bootstrap(true);
  });

  billSettledList?.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-reprint-parcel-id]');
    if (!btn) return;
    const ord = state.settledListOrders.find(o => String(o.id) === String(btn.getAttribute('data-reprint-parcel-id')));
    if (!ord) return;
    const items = state.itemsByOrder[ord.id] || [];
    openParcelReceiptModal({
      order: ord,
      items,
      bill: computeBillForOrder(ord),
      settings: state.chargeSettings
    });
  });

  btnExportCsv?.addEventListener('click', () => {
    const headers = ['Invoice #', 'Token', 'Customer', 'Status', 'Payment Mode', 'Subtotal', 'Parcel Fee', 'CGST', 'SGST', 'Round Off', 'Grand Total', 'Settled At'];
    const rows = (state.settledTodayOrders || []).map(o => [
      o.invoice_number || '',
      o.order_code || '',
      o.customer_name || '',
      o.status || '',
      o.payment_mode || '',
      o.subtotal || 0,
      o.parcel_fee_total || 0,
      o.cgst || 0,
      o.sgst || 0,
      o.round_off || 0,
      o.grand_total || 0,
      o.settled_at || o.created_at || ''
    ].map(csvCell).join(','));
    const csv = [headers.map(csvCell).join(','), ...rows].join('\n');
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `SMM-Parcel-Bills-${getIstDateKey()}.csv`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1500);
  });

  function renderActiveView() {
    if (!canRenderWorkspaceDom()) {
      allViews.forEach(v => { if (v) v.classList.remove('active'); });
      return;
    }
    allViews.forEach(v => { if (v) v.classList.toggle('active', v.id === state.activeView); });
    parcelNavBtns.forEach(btn => {
      btn.classList.toggle('active', btn.getAttribute('data-parcel-target') === state.activeView);
    });
    if (state.activeView === 'view-parcel') renderOrdersView();
    else if (state.activeView === 'view-parcel-menu') renderMenuView();
    else if (state.activeView === 'view-parcel-gst') syncGstInputs();
    else if (state.activeView === 'view-parcel-bill') renderBillItView();
  }

  return {
    bootstrap,
    startRealtime,
    renderActiveView,
    switchParcelView,
    applyKitchenStockPatch: ({ ids = [], isAvailable = true, stockOutMode = null, stockOutDate = null } = {}) => {
      const cleanIds = Array.isArray(ids) ? ids : [];
      if (cleanIds.length === 0) return 0;
      const prev = state.parcelMenuItems;
      const next = applyKitchenStockPatchToList(prev, { ids: cleanIds, isAvailable, availField: 'is_available', stockOutMode, stockOutDate });
      if (next === prev) return 0;
      state.parcelMenuItems = next;
      if (state.activeView === 'view-parcel' || state.activeView === 'view-parcel-menu') {
        renderActiveView();
      }
      return cleanIds.length;
    },
    isAnyModalOpen: () => Boolean(
      modalCopyBackdrop?.classList.contains('open') ||
      modalCatsBackdrop?.classList.contains('open') ||
      modalCatFormBackdrop?.classList.contains('open') ||
      modalDishBackdrop?.classList.contains('open') ||
      modalReceiptBackdrop?.classList.contains('open')
    ),
    closeTopModal: () => {
      if (modalReceiptBackdrop?.classList.contains('open')) return closeParcelReceiptModal();
      if (modalDishBackdrop?.classList.contains('open')) return closeDishModal();
      if (modalCatFormBackdrop?.classList.contains('open')) return closeCategoryFormModal();
      if (modalCatsBackdrop?.classList.contains('open')) return modalCatsBackdrop.classList.remove('open');
      if (modalCopyBackdrop?.classList.contains('open')) return closeCopyMenuModal();
    }
  };
}
