/**
 * Shared Parcel Workspace Constants, Normalizers, Menu Clone Planner & GST/Fee Math
 * Used identically by Frontend (admin.js / adminParcel.js) and
 * Dual-API Backend (functions/api/_parcelService.js & api/_parcelService.js).
 */
import {
  DINE_IN_STATIONS,
  DINE_IN_GST_SCHEMES,
  round2,
  sanitizeExtraCharges,
  buildMenuClonePlan,
  inferKotStationFromDish,
  normalizeKotStation,
  formatConsolidatedBillItems,
  buildUpiPaymentUri,
  formatDineInInvoiceNumber,
  getIstDateKey,
  getIstDayBoundsIso,
  applyRealtimeRowDelta
} from './_dineIn.js';

export {
  DINE_IN_STATIONS as PARCEL_STATIONS,
  DINE_IN_GST_SCHEMES as PARCEL_GST_SCHEMES,
  round2,
  inferKotStationFromDish,
  normalizeKotStation,
  formatConsolidatedBillItems,
  buildUpiPaymentUri,
  getIstDateKey,
  getIstDayBoundsIso,
  applyRealtimeRowDelta
};

export const PARCEL_FEE_MODES = Object.freeze(['per_item', 'per_order']);
export const PARCEL_ORDER_STATUSES = Object.freeze(['pending', 'preparing', 'ready', 'collected', 'rejected', 'cancelled']);
export const PARCEL_ORDER_ITEM_STATUSES = Object.freeze(['pending', 'preparing', 'ready', 'rejected']);

export const DEFAULT_PARCEL_CHARGE_SETTINGS = Object.freeze({
  id: 1,
  gst_enabled: true,
  gst_scheme: 'regular_5',
  gst_mode: 'exclusive',
  cgst_percent: 2.5,
  sgst_percent: 2.5,
  gstin: '',
  fssai_number: '',
  sac_code: '996331',
  invoice_prefix: 'SMM-PRC-',
  parcel_fee_enabled: true,
  parcel_fee_mode: 'per_order',
  parcel_fee_amount: 10,
  parcel_fee_taxable: true,
  extra_charges: [],
  auto_round_off: true,
  upi_id: '',
  upi_payee_name: 'SMM Taj Imperia',
  qr_enabled_on_bill: true,
  bill_footer_note: 'Thank you! Enjoy your takeaway!'
});

function clampVal(val, min = 0, max = 100000, fallback = 0) {
  const n = Number(val);
  if (!Number.isFinite(n)) return fallback;
  return round2(Math.min(max, Math.max(min, n)));
}

export function sanitizeParcelChargeSettings(raw = {}) {
  const src = raw && typeof raw === 'object' ? raw : {};
  const gstEnabled = src.gst_enabled !== undefined
    ? Boolean(src.gst_enabled)
    : (src.gstEnabled !== undefined ? Boolean(src.gstEnabled) : DEFAULT_PARCEL_CHARGE_SETTINGS.gst_enabled);

  const rawScheme = String(src.gst_scheme ?? src.gstScheme ?? DEFAULT_PARCEL_CHARGE_SETTINGS.gst_scheme).trim();
  const gstScheme = Object.prototype.hasOwnProperty.call(DINE_IN_GST_SCHEMES, rawScheme)
    ? rawScheme
    : DEFAULT_PARCEL_CHARGE_SETTINGS.gst_scheme;

  const rawMode = String(src.gst_mode ?? src.gstMode ?? DEFAULT_PARCEL_CHARGE_SETTINGS.gst_mode).trim().toLowerCase();
  const gstMode = rawMode === 'inclusive' ? 'inclusive' : 'exclusive';

  let cgstPercent = clampVal(src.cgst_percent ?? src.cgstPercent, 0, 28, 2.5);
  let sgstPercent = clampVal(src.sgst_percent ?? src.sgstPercent, 0, 28, 2.5);

  if (gstScheme === 'regular_5') {
    cgstPercent = 2.5;
    sgstPercent = 2.5;
  } else if (gstScheme === 'specified_18') {
    cgstPercent = 9;
    sgstPercent = 9;
  } else if (gstScheme === 'composition' || gstScheme === 'none') {
    cgstPercent = 0;
    sgstPercent = 0;
  }

  const gstin = String(src.gstin ?? '').trim().toUpperCase().slice(0, 20);
  const fssaiNumber = String(src.fssai_number ?? src.fssaiNumber ?? '').trim().slice(0, 20);
  const sacCode = String(src.sac_code ?? src.sacCode ?? '996331').trim().slice(0, 16) || '996331';
  const invoicePrefix = String(src.invoice_prefix ?? src.invoicePrefix ?? 'SMM-PRC-').trim().slice(0, 24) || 'SMM-PRC-';

  const parcelFeeEnabled = src.parcel_fee_enabled !== undefined
    ? Boolean(src.parcel_fee_enabled)
    : (src.parcelFeeEnabled !== undefined ? Boolean(src.parcelFeeEnabled) : true);
  const rawFeeMode = String(src.parcel_fee_mode ?? src.parcelFeeMode ?? DEFAULT_PARCEL_CHARGE_SETTINGS.parcel_fee_mode).trim().toLowerCase();
  const parcelFeeMode = rawFeeMode === 'per_item' ? 'per_item' : 'per_order';
  const parcelFeeAmount = clampVal(src.parcel_fee_amount ?? src.parcelFeeAmount, 0, 10000, DEFAULT_PARCEL_CHARGE_SETTINGS.parcel_fee_amount);
  const parcelFeeTaxable = (src.parcel_fee_taxable ?? src.parcelFeeTaxable) !== false;

  const extraCharges = sanitizeExtraCharges(src.extra_charges ?? src.extraCharges ?? []);
  const autoRoundOff = (src.auto_round_off ?? src.autoRoundOff) !== false;

  const upiId = String(src.upi_id ?? src.upiId ?? '').trim().slice(0, 80);
  const upiPayeeName = String(src.upi_payee_name ?? src.upiPayeeName ?? 'SMM Taj Imperia').trim().slice(0, 60) || 'SMM Taj Imperia';
  const qrEnabledOnBill = (src.qr_enabled_on_bill ?? src.qrEnabledOnBill) !== false;
  const billFooterNote = String(src.bill_footer_note ?? src.billFooterNote ?? 'Thank you! Enjoy your takeaway!').trim().slice(0, 160) || 'Thank you! Enjoy your takeaway!';

  return {
    id: 1,
    gst_enabled: gstEnabled,
    gst_scheme: gstScheme,
    gst_mode: gstMode,
    cgst_percent: cgstPercent,
    sgst_percent: sgstPercent,
    gstin,
    fssai_number: fssaiNumber,
    sac_code: sacCode,
    invoice_prefix: invoicePrefix,
    parcel_fee_enabled: parcelFeeEnabled,
    parcel_fee_mode: parcelFeeMode,
    parcel_fee_amount: parcelFeeAmount,
    parcel_fee_taxable: parcelFeeTaxable,
    extra_charges: extraCharges,
    auto_round_off: autoRoundOff,
    upi_id: upiId,
    upi_payee_name: upiPayeeName,
    qr_enabled_on_bill: qrEnabledOnBill,
    bill_footer_note: billFooterNote
  };
}

export function normalizeParcelOrderStatus(status) {
  const clean = String(status || '').trim().toLowerCase();
  return PARCEL_ORDER_STATUSES.includes(clean) ? clean : 'pending';
}

export function normalizeParcelOrderItemStatus(status) {
  const clean = String(status || '').trim().toLowerCase();
  return PARCEL_ORDER_ITEM_STATUSES.includes(clean) ? clean : 'pending';
}

export function formatParcelCode(tokenNumber) {
  const n = Math.max(1, Math.round(Number(tokenNumber) || 1));
  return `PRC-${String(n).padStart(3, '0')}`;
}

export function formatParcelInvoiceNumber(prefix = 'SMM-PRC-', seqNum = 1) {
  return formatDineInInvoiceNumber(prefix || 'SMM-PRC-', seqNum);
}

/**
 * Authoritative rupee-exact calculation of a Walk-In Parcel order bill:
 * - Subtotal + Discount
 * - Parcel Fee: 'per_item' (rate * totalQty) or 'per_order' (flat rate), with taxable flag
 * - Custom Extra Charges (flat or % of item subtotal, taxable or non-taxable)
 * - GST Exclusive OR Tax Inclusive (back-calculating item base & CGST/SGST)
 * - Auto Round-Off to nearest ₹1
 */
export function calculateParcelBill(items = [], rawSettings = {}, options = {}) {
  const settings = sanitizeParcelChargeSettings(rawSettings);

  let rawItemsSum = 0;
  let totalQty = 0;
  for (const item of Array.isArray(items) ? items : []) {
    if (!item || item.is_voided || item.isVoided || item.item_status === 'rejected') continue;
    const price = Number(item.unit_price ?? item.unitPrice ?? item.price ?? 0);
    const qty = Math.max(1, Math.round(Number(item.qty ?? item.quantity ?? 1) || 1));
    if (Number.isFinite(price) && price >= 0 && Number.isFinite(qty) && qty > 0) {
      rawItemsSum += price * qty;
      totalQty += qty;
    }
  }
  rawItemsSum = round2(rawItemsSum);

  let discountAmount = 0;
  if (options.discountType === 'percent') {
    const pct = Math.min(100, Math.max(0, Number(options.discountValue) || 0));
    discountAmount = round2(rawItemsSum * (pct / 100));
  } else {
    discountAmount = round2(Math.min(rawItemsSum, Math.max(0, Number(options.discountAmount ?? options.discountValue ?? 0) || 0)));
  }

  const gstActive = Boolean(settings.gst_enabled) &&
    settings.gst_scheme !== 'none' &&
    settings.gst_scheme !== 'composition' &&
    (settings.cgst_percent > 0 || settings.sgst_percent > 0);
  const cgstRate = gstActive ? settings.cgst_percent : 0;
  const sgstRate = gstActive ? settings.sgst_percent : 0;
  const totalGstRate = round2(cgstRate + sgstRate);
  const isInclusive = gstActive && settings.gst_mode === 'inclusive' && totalGstRate > 0;

  const feeOverrideMode = options.parcelFeeMode !== undefined ? String(options.parcelFeeMode || '').trim().toLowerCase() : null;
  const feeEnabled = options.parcelFeeEnabled !== undefined
    ? Boolean(options.parcelFeeEnabled)
    : (feeOverrideMode ? feeOverrideMode !== 'none' : settings.parcel_fee_enabled);
  const feeMode = feeOverrideMode === 'per_item'
    ? 'per_item'
    : (feeOverrideMode === 'per_order'
        ? 'per_order'
        : (feeOverrideMode === 'none' ? 'none' : settings.parcel_fee_mode));
  const feeRate = options.parcelFeeAmount !== undefined
    ? clampVal(options.parcelFeeAmount, 0, 10000, settings.parcel_fee_amount)
    : settings.parcel_fee_amount;
  const feeTaxable = options.parcelFeeTaxable !== undefined
    ? Boolean(options.parcelFeeTaxable)
    : settings.parcel_fee_taxable;

  const emptyReturn = {
    menuItemsTotal: 0,
    rawItemsTotal: 0,
    totalQty: 0,
    discountAmount: 0,
    netMenuTotal: 0,
    subtotal: 0,
    taxableValue: 0,
    parcelFeeEnabled: feeEnabled,
    parcelFeeMode: feeEnabled ? feeMode : 'none',
    parcelFeeRate: feeEnabled ? feeRate : 0,
    parcelFeeTotal: 0,
    parcelFeeTaxable: feeTaxable,
    parcelFeeLabel: 'Parcel Fee (Off)',
    extraChargesBreakdown: [],
    extraChargesTotal: 0,
    cgstRate,
    sgstRate,
    cgst: 0,
    sgst: 0,
    totalGst: 0,
    preRoundTotal: 0,
    roundOff: 0,
    grandTotal: 0,
    gstActive,
    isInclusive,
    isBillOfSupply: !gstActive,
    documentTitle: gstActive ? 'TAX INVOICE' : 'BILL OF SUPPLY'
  };

  if (rawItemsSum <= 0 && totalQty <= 0) {
    return emptyReturn;
  }

  const netMenuTotal = round2(Math.max(0, rawItemsSum - discountAmount));
  let itemsBaseSubtotal = netMenuTotal;
  let itemsCgst = 0;
  let itemsSgst = 0;

  if (isInclusive) {
    const divisor = 1 + totalGstRate / 100;
    itemsBaseSubtotal = round2(netMenuTotal / divisor);
    const itemsIncludedGst = round2(netMenuTotal - itemsBaseSubtotal);
    if (totalGstRate > 0) {
      itemsCgst = round2(itemsIncludedGst * (cgstRate / totalGstRate));
      itemsSgst = round2(itemsIncludedGst - itemsCgst);
    }
  }

  let parcelFeeTotal = 0;
  let appliedFeeMode = 'none';
  let appliedFeeLabel = 'Parcel Fee (Off)';
  if (feeEnabled && feeMode !== 'none' && feeRate > 0) {
    appliedFeeMode = feeMode;
    if (feeMode === 'per_item') {
      parcelFeeTotal = round2(feeRate * totalQty);
      appliedFeeLabel = `Parcel Fee (₹${feeRate} × ${totalQty} ${totalQty === 1 ? 'item' : 'items'})`;
    } else {
      parcelFeeTotal = round2(feeRate);
      appliedFeeLabel = 'Parcel Fee (Full Parcel)';
    }
  }

  const extraChargesBreakdown = [];
  let extraChargesTotal = 0;
  let taxableExtraChargesTotal = 0;

  for (const chg of settings.extra_charges) {
    if (!chg.enabled || chg.value <= 0) continue;
    const amount = chg.type === 'percent'
      ? round2(itemsBaseSubtotal * (chg.value / 100))
      : round2(chg.value);
    if (amount <= 0) continue;
    extraChargesBreakdown.push({
      id: chg.id,
      label: chg.label,
      type: chg.type,
      rateOrFlat: chg.value,
      taxable: Boolean(chg.taxable),
      amount
    });
    extraChargesTotal = round2(extraChargesTotal + amount);
    if (chg.taxable) {
      taxableExtraChargesTotal = round2(taxableExtraChargesTotal + amount);
    }
  }

  const taxableParcelFee = feeTaxable ? parcelFeeTotal : 0;
  let cgst = 0;
  let sgst = 0;
  let taxableValue = 0;
  let preRoundTotal = 0;

  if (isInclusive) {
    const chargesTaxableBase = round2(taxableParcelFee + taxableExtraChargesTotal);
    const chargesCgst = gstActive ? round2(chargesTaxableBase * (cgstRate / 100)) : 0;
    const chargesSgst = gstActive ? round2(chargesTaxableBase * (sgstRate / 100)) : 0;
    cgst = round2(itemsCgst + chargesCgst);
    sgst = round2(itemsSgst + chargesSgst);
    taxableValue = round2(itemsBaseSubtotal + chargesTaxableBase);
    preRoundTotal = round2(netMenuTotal + parcelFeeTotal + extraChargesTotal + chargesCgst + chargesSgst);
  } else {
    taxableValue = round2(itemsBaseSubtotal + taxableParcelFee + taxableExtraChargesTotal);
    cgst = gstActive ? round2(taxableValue * (cgstRate / 100)) : 0;
    sgst = gstActive ? round2(taxableValue * (sgstRate / 100)) : 0;
    preRoundTotal = round2(itemsBaseSubtotal + parcelFeeTotal + extraChargesTotal + cgst + sgst);
  }

  let roundOff = 0;
  let grandTotal = preRoundTotal;
  if (settings.auto_round_off) {
    grandTotal = Math.round(preRoundTotal);
    roundOff = round2(grandTotal - preRoundTotal);
  }

  return {
    menuItemsTotal: rawItemsSum,
    rawItemsTotal: rawItemsSum,
    totalQty,
    discountAmount,
    netMenuTotal,
    subtotal: itemsBaseSubtotal,
    taxableValue,
    parcelFeeEnabled: appliedFeeMode !== 'none',
    parcelFeeMode: appliedFeeMode,
    parcelFeeRate: appliedFeeMode !== 'none' ? feeRate : 0,
    parcelFeeTotal,
    parcelFeeTaxable: feeTaxable,
    parcelFeeLabel: appliedFeeLabel,
    extraChargesBreakdown,
    extraChargesTotal,
    cgstRate,
    sgstRate,
    cgst,
    sgst,
    totalGst: round2(cgst + sgst),
    preRoundTotal,
    roundOff,
    grandTotal,
    gstActive,
    isInclusive,
    isBillOfSupply: !gstActive,
    documentTitle: gstActive ? 'TAX INVOICE' : 'BILL OF SUPPLY'
  };
}

/**
 * Reuses buildMenuClonePlan so Parcel can cleanly copy (Merge or Replace)
 * from EITHER Delivery ('delivery') OR Dine-In ('dine-in') without touching source menus.
 */
export function planParcelMenuCopy({
  sourceCategories = [],
  sourceItems = [],
  existingCategories = [],
  existingItems = [],
  mode = 'merge',
  sourceChannel = 'delivery'
} = {}) {
  const channel = sourceChannel === 'dine-in' ? 'dine-in' : 'delivery';
  const normalizedExistingCats = existingCategories.map(c => ({
    ...c,
    source_delivery_category_id: (c.source_channel === channel ? c.source_category_id : null)
  }));
  const normalizedExistingItems = existingItems.map(i => ({
    ...i,
    source_delivery_item_id: (i.source_channel === channel ? i.source_item_id : null)
  }));

  const rawPlan = buildMenuClonePlan({
    sourceCategories,
    sourceItems,
    existingCategories: normalizedExistingCats,
    existingItems: normalizedExistingItems,
    mode,
    sourceType: channel
  });

  const categoriesToInsert = rawPlan.categoriesToInsert.map(c => {
    const srcId = c.source_delivery_category_id || null;
    const clone = { ...c };
    delete clone.source_delivery_category_id;
    return {
      ...clone,
      emoji: clone.emoji || '🛍️',
      source_category_id: srcId,
      source_channel: channel
    };
  });

  const itemsToInsert = rawPlan.itemsToInsert.map(it => {
    const srcId = it.source_delivery_item_id || null;
    const srcPrice = it.source_delivery_price ?? it.price ?? 0;
    const clone = { ...it };
    delete clone.source_delivery_item_id;
    delete clone.source_delivery_price;
    return {
      ...clone,
      source_item_id: srcId,
      source_channel: channel,
      source_price: srcPrice
    };
  });

  return {
    categoriesToInsert,
    itemsToInsert,
    catLookup: rawPlan.catLookup,
    skippedItems: rawPlan.skippedItems,
    mode: rawPlan.mode,
    sourceChannel: channel
  };
}
