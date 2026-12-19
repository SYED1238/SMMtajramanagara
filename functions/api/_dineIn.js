/**
 * Shared Dine-In Constants, Normalizers, Menu Cloning, KOT Grouping & GST/Charges Billing Math
 * Used identically by Frontend (admin.js / adminDineIn.js) and
 * Dual-API Backend (functions/api/_dineInService.js & api/_dineInService.js).
 */

export const DINE_IN_STATIONS = Object.freeze([
  'Main Kitchen',
  'Tandoor',
  'Beverages',
  'Desserts'
]);

export const DINE_IN_GST_SCHEMES = Object.freeze({
  regular_5: {
    key: 'regular_5',
    label: 'Regular Standalone (5% — 2.5% CGST + 2.5% SGST)',
    cgstPercent: 2.5,
    sgstPercent: 2.5,
    taxable: true
  },
  specified_18: {
    key: 'specified_18',
    label: 'Specified Hotel Premises (18% — 9% CGST + 9% SGST)',
    cgstPercent: 9,
    sgstPercent: 9,
    taxable: true
  },
  composition: {
    key: 'composition',
    label: 'Composition Scheme (0% charged to customer — Bill of Supply)',
    cgstPercent: 0,
    sgstPercent: 0,
    taxable: false
  },
  custom: {
    key: 'custom',
    label: 'Custom Rate',
    cgstPercent: 2.5,
    sgstPercent: 2.5,
    taxable: true
  },
  none: {
    key: 'none',
    label: 'No GST',
    cgstPercent: 0,
    sgstPercent: 0,
    taxable: false
  }
});

export const DEFAULT_DINE_IN_CHARGE_SETTINGS = Object.freeze({
  id: 1,
  gst_enabled: true,
  gst_scheme: 'regular_5',
  gst_mode: 'exclusive',
  cgst_percent: 2.5,
  sgst_percent: 2.5,
  gstin: '',
  fssai_number: '',
  sac_code: '996331',
  invoice_prefix: 'SMM-DIN-',
  service_charge_enabled: false,
  service_charge_percent: 5.0,
  service_charge_removable: true,
  extra_charges: [],
  auto_round_off: true,
  upi_id: '',
  upi_payee_name: 'SMM Taj Imperia',
  qr_enabled_on_bill: true,
  bill_footer_note: 'Thank you for dining with us!'
});

export function round2(val) {
  const num = Number(val);
  if (!Number.isFinite(num)) return 0;
  return Math.round((num + Number.EPSILON) * 100) / 100;
}

function clampPercent(val, min = 0, max = 28, fallback = 0) {
  const n = Number(val);
  if (!Number.isFinite(n)) return fallback;
  return round2(Math.min(max, Math.max(min, n)));
}

export function sanitizeExtraCharges(rawList) {
  if (!Array.isArray(rawList)) return [];
  const seen = new Set();
  const out = [];
  for (let i = 0; i < rawList.length && out.length < 25; i++) {
    const item = rawList[i];
    if (!item || typeof item !== 'object') continue;
    const rawId = String(item.id || `chg_${i + 1}`).trim().replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 48);
    const id = rawId && !seen.has(rawId) ? rawId : `chg_${i + 1}_${out.length}`;
    seen.add(id);
    const label = String(item.label || '').trim().slice(0, 60);
    const type = String(item.type || 'flat').toLowerCase() === 'percent' ? 'percent' : 'flat';
    const rawVal = Number(item.value);
    const maxVal = type === 'percent' ? 100 : 100000;
    const value = Number.isFinite(rawVal) ? round2(Math.min(maxVal, Math.max(0, rawVal))) : 0;
    out.push({
      id,
      label: label || 'Extra Charge',
      type,
      value,
      taxable: item.taxable !== false,
      enabled: item.enabled !== false
    });
  }
  return out;
}

export function sanitizeDineInChargeSettings(raw = {}) {
  const src = raw && typeof raw === 'object' ? raw : {};
  const gstEnabled = src.gst_enabled !== undefined
    ? Boolean(src.gst_enabled)
    : (src.gstEnabled !== undefined ? Boolean(src.gstEnabled) : DEFAULT_DINE_IN_CHARGE_SETTINGS.gst_enabled);

  const rawScheme = String(src.gst_scheme ?? src.gstScheme ?? DEFAULT_DINE_IN_CHARGE_SETTINGS.gst_scheme).trim();
  const gstScheme = Object.prototype.hasOwnProperty.call(DINE_IN_GST_SCHEMES, rawScheme)
    ? rawScheme
    : DEFAULT_DINE_IN_CHARGE_SETTINGS.gst_scheme;

  const rawMode = String(src.gst_mode ?? src.gstMode ?? DEFAULT_DINE_IN_CHARGE_SETTINGS.gst_mode).trim().toLowerCase();
  const gstMode = rawMode === 'inclusive' ? 'inclusive' : 'exclusive';

  let cgstPercent = clampPercent(src.cgst_percent ?? src.cgstPercent, 0, 28, 2.5);
  let sgstPercent = clampPercent(src.sgst_percent ?? src.sgstPercent, 0, 28, 2.5);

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
  const rawPrefix = String(src.invoice_prefix ?? src.invoicePrefix ?? 'SMM-DIN-').trim().slice(0, 24);
  const invoicePrefix = rawPrefix || 'SMM-DIN-';

  const serviceChargeEnabled = Boolean(src.service_charge_enabled ?? src.serviceChargeEnabled ?? false);
  const serviceChargePercent = clampPercent(src.service_charge_percent ?? src.serviceChargePercent, 0, 25, 5.0);
  const serviceChargeRemovable = (src.service_charge_removable ?? src.serviceChargeRemovable) !== false;
  const extraCharges = sanitizeExtraCharges(src.extra_charges ?? src.extraCharges ?? []);
  const autoRoundOff = (src.auto_round_off ?? src.autoRoundOff) !== false;

  const upiId = String(src.upi_id ?? src.upiId ?? '').trim().slice(0, 80);
  const upiPayeeName = String(src.upi_payee_name ?? src.upiPayeeName ?? 'SMM Taj Imperia').trim().slice(0, 60) || 'SMM Taj Imperia';
  const qrEnabledOnBill = (src.qr_enabled_on_bill ?? src.qrEnabledOnBill) !== false;
  const billFooterNote = String(src.bill_footer_note ?? src.billFooterNote ?? 'Thank you for dining with us!').trim().slice(0, 160) || 'Thank you for dining with us!';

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
    service_charge_enabled: serviceChargeEnabled,
    service_charge_percent: serviceChargePercent,
    service_charge_removable: serviceChargeRemovable,
    extra_charges: extraCharges,
    auto_round_off: autoRoundOff,
    upi_id: upiId,
    upi_payee_name: upiPayeeName,
    qr_enabled_on_bill: qrEnabledOnBill,
    bill_footer_note: billFooterNote
  };
}

/**
 * Authoritative rupee-exact calculation of a Dine-In bill from line items and settings.
 * Supports Tax Exclusive, Tax Inclusive (back-calculating base + CGST/SGST cleanly),
 * Composition / GST-disabled Bill of Supply, Discount (flat ₹ or %),
 * Service Charge (with guest-request removal), taxable & non-taxable custom extra charges,
 * and ₹1 nearest Round-Off.
 */
export function calculateDineInBill(items = [], rawSettings = {}, options = {}) {
  const settings = sanitizeDineInChargeSettings(rawSettings);
  const serviceChargeWaived = Boolean(options.serviceChargeWaived ?? options.serviceChargeRemoved) && settings.service_charge_removable;

  let rawItemsSum = 0;
  for (const item of Array.isArray(items) ? items : []) {
    if (!item || item.is_voided || item.isVoided || normalizeKotItemStatus(item.item_status) === 'cancelled') continue;
    const price = Number(item.unit_price ?? item.unitPrice ?? item.price ?? 0);
    const qty = Number(item.qty ?? item.quantity ?? 1);
    if (Number.isFinite(price) && price > 0 && Number.isFinite(qty) && qty > 0) {
      rawItemsSum += price * qty;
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

  if (rawItemsSum <= 0) {
    return {
      menuItemsTotal: 0,
      rawItemsTotal: 0,
      discountAmount: 0,
      netMenuTotal: 0,
      subtotal: 0,
      taxableValue: 0,
      serviceCharge: 0,
      serviceChargeApplied: false,
      serviceChargeWaived,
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

  const scApplied = Boolean(settings.service_charge_enabled) && !serviceChargeWaived && settings.service_charge_percent > 0;
  const serviceCharge = scApplied
    ? round2(itemsBaseSubtotal * (settings.service_charge_percent / 100))
    : 0;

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

  let cgst = 0;
  let sgst = 0;
  let taxableValue = 0;
  let preRoundTotal = 0;

  if (isInclusive) {
    const chargesTaxableBase = round2(serviceCharge + taxableExtraChargesTotal);
    const chargesCgst = gstActive ? round2(chargesTaxableBase * (cgstRate / 100)) : 0;
    const chargesSgst = gstActive ? round2(chargesTaxableBase * (sgstRate / 100)) : 0;
    cgst = round2(itemsCgst + chargesCgst);
    sgst = round2(itemsSgst + chargesSgst);
    taxableValue = round2(itemsBaseSubtotal + chargesTaxableBase);
    preRoundTotal = round2(netMenuTotal + serviceCharge + extraChargesTotal + chargesCgst + chargesSgst);
  } else {
    taxableValue = round2(itemsBaseSubtotal + serviceCharge + taxableExtraChargesTotal);
    cgst = gstActive ? round2(taxableValue * (cgstRate / 100)) : 0;
    sgst = gstActive ? round2(taxableValue * (sgstRate / 100)) : 0;
    preRoundTotal = round2(itemsBaseSubtotal + serviceCharge + extraChargesTotal + cgst + sgst);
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
    discountAmount,
    netMenuTotal,
    subtotal: itemsBaseSubtotal,
    taxableValue,
    serviceCharge,
    serviceChargeApplied: scApplied,
    serviceChargeWaived,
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

export function resolveDineInDishPrice(dish, override = null, portionKey = null, variantLabel = null) {
  if (!dish) return 0;
  const baseRaw = Number(dish.price || 0);
  const base = Number.isFinite(baseRaw) && baseRaw >= 0 ? round2(baseRaw) : 0;
  if (override && override.dine_in_price !== null && override.dine_in_price !== undefined && override.dine_in_price !== '') {
    const ov = Number(override.dine_in_price);
    if (Number.isFinite(ov) && ov >= 0) return round2(ov);
  }
  const pv = dish.portionVariants || dish.portion_variants;
  if (pv && pv.enabled && Array.isArray(pv.portions) && pv.portions.length > 0) {
    const chosen = (portionKey && pv.portions.find(p => p.key === portionKey))
      || pv.portions.find(p => p.key === pv.defaultPortion)
      || pv.portions[0];
    if (chosen) {
      if (chosen.price !== null && chosen.price !== undefined && chosen.price !== '' && Number.isFinite(Number(chosen.price))) {
        return round2(Math.max(0, Number(chosen.price)));
      }
      if (chosen.delta !== null && chosen.delta !== undefined && chosen.delta !== '' && Number.isFinite(Number(chosen.delta))) {
        return round2(Math.max(0, base + Number(chosen.delta)));
      }
    }
  }
  const variants = Array.isArray(dish.variants) ? dish.variants : (Array.isArray(dish.portions) ? dish.portions : []);
  if (variantLabel && variants.length > 0) {
    const matched = variants.find(v => String(v?.label || v?.name || '').trim().toLowerCase() === String(variantLabel).trim().toLowerCase());
    if (matched) {
      if (matched.price !== null && matched.price !== undefined && matched.price !== '' && Number.isFinite(Number(matched.price))) {
        return round2(Math.max(0, Number(matched.price)));
      }
      if (matched.delta !== null && matched.delta !== undefined && matched.delta !== '' && Number.isFinite(Number(matched.delta))) {
        return round2(Math.max(0, base + Number(matched.delta)));
      }
    }
  }
  return base;
}

export function normalizeKotStation(station) {
  const clean = String(station || '').trim();
  return DINE_IN_STATIONS.includes(clean) ? clean : 'Main Kitchen';
}

export function inferKotStationFromDish(name = '', categoryName = '') {
  const text = `${name} ${categoryName}`.toLowerCase();
  if (/(beverage|drink|juice|shake|milkshake|lassi|mojito|soda|tea|coffee|chaas|buttermilk|water|cola|mocktail|falooda|smoothie)/.test(text)) {
    return 'Beverages';
  }
  if (/(dessert|sweet|ice\s*cream|kulfi|gulab|jamun|halwa|kheer|brownie|cake|pastry|pudding|payasam)/.test(text)) {
    return 'Desserts';
  }
  if (/(tandoor|tikka|kebab|kabab|alfaham|al-faham|grill|bbq|naan|roti|kulcha|paratha|sheekh|tangdi)/.test(text)) {
    return 'Tandoor';
  }
  return 'Main Kitchen';
}

export function groupKotItemsByStation(items = [], overridesByDishId = new Map()) {
  const groups = new Map();
  for (const item of Array.isArray(items) ? items : []) {
    if (!item) continue;
    const dishId = String(item.menuItemId || item.menu_item_id || '').trim();
    const override = dishId ? (overridesByDishId instanceof Map ? overridesByDishId.get(dishId) : overridesByDishId?.[dishId]) : null;
    const station = normalizeKotStation(item.station || override?.kot_station || 'Main Kitchen');
    if (!groups.has(station)) groups.set(station, []);
    groups.get(station).push(item);
  }
  return groups;
}

export function formatDineInInvoiceNumber(prefix = 'SMM-DIN-', sequenceNum = 1) {
  const cleanPrefix = String(prefix || 'SMM-DIN-').trim() || 'SMM-DIN-';
  const seq = Math.max(1, Math.floor(Number(sequenceNum) || 1));
  return `${cleanPrefix}${String(seq).padStart(4, '0')}`;
}

export function buildUpiPaymentUri({
  upiId = '',
  payeeName = 'SMM Taj Imperia',
  amount = 0,
  invoiceNumber = '',
  tableLabel = ''
} = {}) {
  const pa = String(upiId || '').trim();
  if (!pa) return '';
  const pn = String(payeeName || 'SMM Taj Imperia').trim() || 'SMM Taj Imperia';
  const am = Math.max(0, Number(amount) || 0).toFixed(2);
  const tnRaw = ['Bill', String(invoiceNumber || '').trim() || 'DRAFT', String(tableLabel || '').trim()]
    .filter(Boolean)
    .join('-');
  return `upi://pay?pa=${encodeURIComponent(pa)}&pn=${encodeURIComponent(pn)}&am=${am}&cu=INR&tn=${encodeURIComponent(tnRaw)}`;
}

export function formatConsolidatedBillItems(items = []) {
  const map = new Map();
  for (const it of Array.isArray(items) ? items : []) {
    if (!it || it.is_voided || it.isVoided || normalizeKotItemStatus(it.item_status) === 'cancelled') continue;
    const name = String(it.item_name ?? it.itemName ?? 'Item').trim();
    const unitPrice = round2(Number(it.unit_price ?? it.unitPrice ?? 0));
    const notes = String(it.notes || '').trim();
    const qty = Math.max(1, Math.round(Number(it.qty ?? it.quantity ?? 1) || 1));
    const key = `${name.toLowerCase()}::${unitPrice.toFixed(2)}::${notes.toLowerCase()}`;
    if (map.has(key)) {
      const existing = map.get(key);
      existing.qty += qty;
      existing.line_total = round2(existing.qty * existing.unit_price);
    } else {
      map.set(key, {
        item_name: name,
        unit_price: unitPrice,
        qty,
        notes,
        line_total: round2(qty * unitPrice)
      });
    }
  }
  return Array.from(map.values());
}

/**
 * Future-ready menu clone planner (Delivery -> Dine-In, and reusable for Parcel -> from Delivery or Dine-In).
 * Zero mutations on source arrays. Preserves images, variants, portions, addons, diet, descriptions, and sort_order.
 */
export function buildMenuClonePlan({
  sourceCategories = [],
  sourceItems = [],
  existingCategories = [],
  existingItems = [],
  mode = 'merge',
  sourceType = 'delivery',
  overridesByDishId = new Map()
} = {}) {
  const cleanMode = mode === 'replace' ? 'replace' : 'merge';
  const existingCatBySourceId = new Map();
  const existingCatByName = new Map();
  for (const c of existingCategories) {
    if (!c) continue;
    if (c.source_delivery_category_id) existingCatBySourceId.set(String(c.source_delivery_category_id), c);
    if (c.name) existingCatByName.set(String(c.name).trim().toLowerCase(), c);
  }

  const existingItemSourceIds = new Set(
    existingItems.map(i => i?.source_delivery_item_id).filter(Boolean).map(String)
  );

  const catLookup = new Map();
  const categoriesToInsert = [];

  for (let idx = 0; idx < sourceCategories.length; idx++) {
    const src = sourceCategories[idx];
    if (!src) continue;
    const srcId = String(src.id || '').trim();
    const srcSlug = String(src.slug || '').trim();
    if (srcId.toLowerCase() === 'all' || srcSlug.toLowerCase() === 'all') continue;

    const existingMatch = cleanMode === 'merge'
      ? (existingCatBySourceId.get(srcId) || existingCatByName.get(String(src.name || '').trim().toLowerCase()))
      : null;

    if (existingMatch) {
      if (srcId) catLookup.set(srcId, existingMatch);
      if (srcSlug) catLookup.set(srcSlug, existingMatch);
      continue;
    }

    const row = {
      name: String(src.name || 'Category').trim().slice(0, 80),
      slug: srcSlug || String(src.name || '').trim().toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, ''),
      emoji: String(src.emoji || src.icon || '🍽️').trim() || '🍽️',
      icon: String(src.icon || src.emoji || '🍽️').trim() || '🍽️',
      subtitle: String(src.subtitle || '').trim(),
      image: String(src.image || '').trim(),
      tint: String(src.tint || '#F4EAE6').trim(),
      sort_order: Number.isFinite(Number(src.sort_order)) ? Math.round(Number(src.sort_order)) : idx + 1,
      is_active: src.is_active !== false,
      source_delivery_category_id: sourceType === 'delivery' ? (srcId || null) : (src.source_delivery_category_id || srcId || null),
      _tempSourceKeys: [srcId, srcSlug].filter(Boolean)
    };
    categoriesToInsert.push(row);
  }

  const itemsToInsert = [];
  let skippedItems = 0;

  for (let idx = 0; idx < sourceItems.length; idx++) {
    const src = sourceItems[idx];
    if (!src || !src.name) continue;
    const srcId = String(src.id || '').trim();

    if (cleanMode === 'merge' && srcId && existingItemSourceIds.has(srcId)) {
      skippedItems += 1;
      continue;
    }

    const override = srcId && overridesByDishId instanceof Map ? overridesByDishId.get(srcId) : null;
    const rawDiet = String(src.diet || (src.is_veg === false ? 'Non-Veg' : 'Veg')).trim();
    const isVeg = src.is_veg !== undefined ? Boolean(src.is_veg) : rawDiet.toLowerCase() === 'veg';
    const basePrice = round2(Math.max(0, Number(src.price ?? 0) || 0));
    const effectivePrice = (override && override.dine_in_price !== null && override.dine_in_price !== undefined)
      ? round2(Math.max(0, Number(override.dine_in_price) || 0))
      : basePrice;

    const catKey = String(src.category_id || src.category || '').trim();
    const station = normalizeKotStation(
      src.kot_station || override?.kot_station || inferKotStationFromDish(src.name, src.category_name || catKey)
    );

    const variants = Array.isArray(src.variants)
      ? src.variants
      : (Array.isArray(src.portions) ? src.portions : []);
    const addons = Array.isArray(src.addons)
      ? src.addons
      : (Array.isArray(src.spice_levels) ? src.spice_levels : []);

    const tags = Array.isArray(src.tags)
      ? src.tags
      : [src.badge, rawDiet].map(t => String(t || '').trim()).filter(Boolean);

    itemsToInsert.push({
      name: String(src.name).trim().slice(0, 120),
      description: String(src.description || '').trim(),
      short_desc: String(src.short_desc || '').trim(),
      price: effectivePrice,
      original_price: src.original_price !== null && src.original_price !== undefined && src.original_price !== ''
        ? round2(Number(src.original_price))
        : null,
      image_url: String(src.image_url || src.image || '').trim(),
      r2_key: String(src.r2_key || '').trim(),
      is_veg: isVeg,
      diet: isVeg ? 'Veg' : 'Non-Veg',
      badge: String(src.badge || '').trim(),
      time: String(src.time || '15 Min').trim(),
      calories: String(src.calories || '').trim(),
      tint: String(src.tint || '#F5EAE7').trim(),
      variants,
      portion_variants: src.portion_variants || null,
      addons,
      detail_options: src.detail_options || null,
      combo_items: src.combo_items || null,
      is_combo: Boolean(src.is_combo),
      tags,
      sort_order: Number.isFinite(Number(src.sort_order)) ? Math.round(Number(src.sort_order)) : idx + 1,
      kot_station: station,
      is_available: override ? override.is_available_dine_in !== false : (src.is_available !== undefined ? Boolean(src.is_available) : src.in_stock !== false),
      source_delivery_item_id: sourceType === 'delivery' ? (srcId || null) : (src.source_delivery_item_id || srcId || null),
      source_delivery_price: src.source_delivery_price !== undefined && src.source_delivery_price !== null
        ? round2(Number(src.source_delivery_price))
        : basePrice,
      _sourceCategoryKey: catKey
    });
  }

  return {
    mode: cleanMode,
    clearExisting: cleanMode === 'replace',
    existingCategoryBySourceKey: catLookup,
    categoriesToInsert,
    itemsToInsert,
    skippedItems
  };
}

export function getIstDateKey(dateInput = new Date()) {
  const d = dateInput instanceof Date ? dateInput : new Date(dateInput);
  const istMs = d.getTime() + (330 * 60 * 1000);
  const istDate = new Date(istMs);
  const y = istDate.getUTCFullYear();
  const m = String(istDate.getUTCMonth() + 1).padStart(2, '0');
  const day = String(istDate.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

export function getIstDayBoundsIso(dateFilter = 'today', customDateKey = '', nowInput = new Date()) {
  let targetKey = getIstDateKey(nowInput);
  if (dateFilter === 'yesterday') {
    const yesterday = new Date((nowInput instanceof Date ? nowInput.getTime() : Date.now()) - 24 * 60 * 60 * 1000);
    targetKey = getIstDateKey(yesterday);
  } else if (dateFilter === 'custom' && /^\d{4}-\d{2}-\d{2}$/.test(String(customDateKey || '').trim())) {
    targetKey = String(customDateKey).trim();
  }
  const startUtc = new Date(`${targetKey}T00:00:00+05:30`);
  const endUtc = new Date(startUtc.getTime() + 24 * 60 * 60 * 1000 - 1);
  return {
    dateKey: targetKey,
    startIso: startUtc.toISOString(),
    endIso: endUtc.toISOString()
  };
}

// =========================================================================
// Phase 2: Waiters, Targeted Alarms & Kitchen-In Unified KDS Pure Helpers
// =========================================================================
export const KOT_ITEM_STATUSES = Object.freeze(['pending', 'preparing', 'ready', 'served', 'cancelled']);
export const COLD_FOOD_ALERT_THRESHOLD_MS = 3 * 60 * 1000;

export function isValidWaiterPin(pin) {
  return typeof pin === 'string' && /^\d{4}$/.test(pin.trim());
}

export function normalizeKotItemStatus(status) {
  const clean = String(status || '').trim().toLowerCase();
  return KOT_ITEM_STATUSES.includes(clean) ? clean : 'pending';
}

export function canWaiterCancelKotItem(item) {
  if (!item || item.is_voided || item.isVoided) return false;
  const st = normalizeKotItemStatus(item.item_status);
  return st === 'pending' || st === 'preparing';
}

export function formatCancelledItemAttribution(item = {}) {
  const actorRole = String(item.cancelled_by_role || '').toLowerCase() === 'admin' ? 'admin' : 'waiter';
  const rawName = String(item.cancelled_by_name || '').trim();
  const actorLabel = actorRole === 'admin'
    ? (rawName || 'Cashier / Admin')
    : `Waiter: ${rawName || item.waiter_name || 'Staff'}`;
  const reason = String(item.cancel_reason || '').trim();
  return reason ? `${actorLabel} • ${reason}` : actorLabel;
}

export function buildMenuVersionToken(categories = [], items = []) {
  const catLen = Array.isArray(categories) ? categories.length : 0;
  const itemLen = Array.isArray(items) ? items.length : 0;
  let maxTs = '';
  for (const row of [...(categories || []), ...(items || [])]) {
    if (!row) continue;
    const ts = String(row.updated_at || row.created_at || '');
    if (ts > maxTs) maxTs = ts;
  }
  return `${catLen}:${itemLen}:${maxTs || '0'}`;
}

/**
 * Groups a Dine-In session's non-voided KOT items by round_number:
 * - Active rounds (containing at least one 'pending' or 'preparing' item) come FIRST,
 *   sorted descending so newest add-on round stays on top.
 * - Completed rounds (all items 'ready' or 'served') appear dimmed at the bottom.
 */
export function sortKdsSessionRounds(items = [], batches = [], { includeCancelled = false } = {}) {
  const batchById = new Map((Array.isArray(batches) ? batches : []).map(b => [String(b.id), b]));
  const roundMap = new Map();

  for (const it of Array.isArray(items) ? items : []) {
    if (!it) continue;
    const status = normalizeKotItemStatus(it.item_status);
    const isCancelled = status === 'cancelled';
    if (it.is_voided && (!includeCancelled || !isCancelled)) continue;
    if (!includeCancelled && isCancelled) continue;
    const batch = it.kot_batch_id ? batchById.get(String(it.kot_batch_id)) : null;
    const roundNumber = Math.max(1, Number(it.round_number ?? batch?.round_number ?? 1) || 1);
    const station = normalizeKotStation(it.kot_station || batch?.station || 'Main Kitchen');

    if (!roundMap.has(roundNumber)) {
      roundMap.set(roundNumber, {
        roundNumber,
        waiterName: it.waiter_name || batch?.waiter_name || '',
        createdAt: batch?.created_at || it.created_at || null,
        items: [],
        hasPendingOrPreparing: false,
        allReadyOrServed: true
      });
    }
    const group = roundMap.get(roundNumber);
    const normalizedItem = { ...it, item_status: status, kot_station: station, round_number: roundNumber };
    group.items.push(normalizedItem);
    if (status === 'pending' || status === 'preparing') {
      group.hasPendingOrPreparing = true;
      group.allReadyOrServed = false;
    }
  }

  return Array.from(roundMap.values()).sort((a, b) => {
    if (a.hasPendingOrPreparing !== b.hasPendingOrPreparing) {
      return a.hasPendingOrPreparing ? -1 : 1;
    }
    return b.roundNumber - a.roundNumber;
  });
}

/**
 * Splits a Dine-In session's KOT items for /kitchen-in single-box rendering:
 * - unackCancelledItems pinned at the very top with red STOP COOKING alarm
 * - ackCancelledItems moved cleanly into dimmed history at the bottom
 * - activeRounds ordered via sortKdsSessionRounds (Active pending/preparing on top, Ready dimmed below)
 */
export function partitionKdsSessionItems(items = [], batches = []) {
  const unackCancelledItems = [];
  const ackCancelledItems = [];
  const nonCancelledItems = [];

  for (const it of Array.isArray(items) ? items : []) {
    if (!it) continue;
    const status = normalizeKotItemStatus(it.item_status);
    if (status === 'cancelled') {
      if (it.cancel_acknowledged_at) ackCancelledItems.push(it);
      else unackCancelledItems.push(it);
    } else if (!it.is_voided) {
      nonCancelledItems.push(it);
    }
  }

  const byCancelledDesc = (a, b) => (
    new Date(b.cancelled_at || 0).getTime() - new Date(a.cancelled_at || 0).getTime()
  );
  unackCancelledItems.sort(byCancelledDesc);
  ackCancelledItems.sort(byCancelledDesc);

  return {
    unackCancelledItems,
    ackCancelledItems,
    rounds: sortKdsSessionRounds(nonCancelledItems, batches, { includeCancelled: false })
  };
}

/**
 * Aggregates all currently pending + preparing item quantities across Delivery, Dine-In & Parcel
 * for the Kitchen-In All-Day Batch Cooking strip (zero prices).
 */
export function computeBatchCookingSummary({
  dineInItems = [],
  deliveryOrders = [],
  parcelOrders = [],
  stationFilter = 'all'
} = {}) {
  const counts = new Map();
  const addQty = (rawName, qty, station) => {
    const cleanName = String(rawName || '').trim();
    if (!cleanName) return;
    if (stationFilter && stationFilter !== 'all') {
      const resolvedStation = normalizeKotStation(station || inferKotStationFromDish(cleanName));
      if (resolvedStation !== stationFilter) return;
    }
    const key = cleanName.toLowerCase();
    const cur = counts.get(key) || { name: cleanName, qty: 0 };
    cur.qty += Math.max(1, Math.round(Number(qty) || 1));
    counts.set(key, cur);
  };

  for (const it of Array.isArray(dineInItems) ? dineInItems : []) {
    if (!it || it.is_voided) continue;
    const st = normalizeKotItemStatus(it.item_status);
    if (st !== 'pending' && st !== 'preparing') continue;
    addQty(it.item_name, it.qty, it.kot_station);
  }

  for (const ord of Array.isArray(deliveryOrders) ? deliveryOrders : []) {
    if (!ord || !['accepted', 'cooking'].includes(String(ord.status || '').toLowerCase())) continue;
    for (const item of Array.isArray(ord.items) ? ord.items : []) {
      if (!item) continue;
      const lbl = item.portionLabel ? `${item.name} (${item.portionLabel})` : item.name;
      addQty(lbl, item.quantity ?? item.qty ?? 1, item.kot_station || inferKotStationFromDish(item.name));
    }
  }

  for (const parcel of Array.isArray(parcelOrders) ? parcelOrders : []) {
    if (!parcel || !['pending', 'accepted', 'cooking', 'preparing'].includes(String(parcel.status || '').toLowerCase())) continue;
    for (const item of Array.isArray(parcel.items) ? parcel.items : []) {
      if (!item || item.is_voided) continue;
      const st = normalizeKotItemStatus(item.item_status);
      if (item.item_status && st !== 'pending' && st !== 'preparing') continue;
      addQty(item.item_name || item.name, item.qty ?? item.quantity ?? 1, item.kot_station);
    }
  }

  return Array.from(counts.values()).sort((a, b) => (b.qty - a.qty) || a.name.localeCompare(b.name));
}

export function detectColdFoodAlerts(items = [], sessions = [], nowMs = Date.now(), thresholdMs = COLD_FOOD_ALERT_THRESHOLD_MS) {
  const sesById = new Map((Array.isArray(sessions) ? sessions : []).filter(Boolean).map(s => [String(s.id), s]));
  const alerts = [];
  for (const it of Array.isArray(items) ? items : []) {
    if (!it || it.is_voided || normalizeKotItemStatus(it.item_status) !== 'ready') continue;
    if (!it.ready_at) continue;
    const readyTs = new Date(it.ready_at).getTime();
    if (!Number.isFinite(readyTs)) continue;
    const elapsedMs = nowMs - readyTs;
    if (elapsedMs < thresholdMs) continue;
    const ses = sesById.get(String(it.session_id || ''));
    if (ses && ses.status && !['open', 'billed'].includes(ses.status)) continue;
    alerts.push({
      id: it.id,
      session_id: it.session_id,
      table_label: ses?.table_label || it.table_label || '--',
      item_name: it.item_name,
      qty: Number(it.qty) || 1,
      waiter_id: it.waiter_id || ses?.waiter_id || null,
      waiter_name: it.waiter_name || ses?.waiter_name || '',
      ready_at: it.ready_at,
      elapsedMins: Math.floor(elapsedMs / 60000)
    });
  }
  return alerts.sort((a, b) => b.elapsedMins - a.elapsedMins);
}

export function applyRealtimeRowDelta(list = [], payload = {}, idKey = 'id') {
  const arr = Array.isArray(list) ? [...list] : [];
  const evt = String(payload?.eventType || '').toUpperCase();
  const nextRow = payload?.new;
  const oldRow = payload?.old;

  if (evt === 'DELETE') {
    const targetId = oldRow?.[idKey];
    if (!targetId) return arr;
    return arr.filter(r => String(r?.[idKey]) !== String(targetId));
  }

  if (nextRow && nextRow[idKey] !== undefined) {
    const idx = arr.findIndex(r => String(r?.[idKey]) === String(nextRow[idKey]));
    if (idx >= 0) {
      arr[idx] = { ...arr[idx], ...nextRow };
    } else {
      arr.push(nextRow);
    }
  }
  return arr;
}

/**
 * Phase 3.5: Builds deduplicated cross-channel Menu Stock groups (ZERO prices)
 * linking Delivery (dishes), Dine-In (dine_in_menu_items), and Parcel (parcel_menu_items)
 * by source link IDs or case-insensitive normalized item name.
 */
export const KITCHEN_OPERATIONAL_SHIFT_OFFSET_MS = 4.5 * 60 * 60 * 1000; // 1:00 AM IST operational day boundary

export function getOperationalMenuDayKey(refTime = Date.now()) {
  const num = Number(refTime);
  const safeMs = Number.isFinite(num) ? num : Date.now();
  return new Date(safeMs + KITCHEN_OPERATIONAL_SHIFT_OFFSET_MS).toISOString().slice(0, 10);
}

export function normalizeMenuStockOutMode(val) {
  const clean = String(val || '').trim().toLowerCase();
  if (clean === 'today' || clean === 'manual') return clean;
  return null;
}

export function resolveEffectiveMenuItemAvailability(item, refTime = Date.now()) {
  if (!item) return true;
  const rawAvail = item.is_available !== undefined
    ? item.is_available !== false
    : (item.in_stock !== undefined ? item.in_stock !== false : true);
  if (rawAvail) return true;

  const mode = normalizeMenuStockOutMode(item.stock_out_mode ?? item.stockOutMode);
  if (mode === 'today') {
    const todayKey = getOperationalMenuDayKey(refTime);
    const rawDay = String(item.stock_out_date ?? item.stockOutDate ?? '').trim();
    const outDay = /^\d{4}-\d{2}-\d{2}$/.test(rawDay) ? rawDay : todayKey;
    return todayKey > outDay;
  }
  return false;
}

export function applyEffectiveMenuStockToRow(row, refTime = Date.now()) {
  if (!row || typeof row !== 'object') return row;
  const effAvail = resolveEffectiveMenuItemAvailability(row, refTime);
  if (effAvail) {
    return {
      ...row,
      is_available: true,
      stock_out_mode: null,
      stock_out_date: null
    };
  }
  const mode = normalizeMenuStockOutMode(row.stock_out_mode ?? row.stockOutMode) || 'manual';
  const rawDay = String(row.stock_out_date ?? row.stockOutDate ?? '').trim();
  const outDay = mode === 'today'
    ? (/^\d{4}-\d{2}-\d{2}$/.test(rawDay) ? rawDay : getOperationalMenuDayKey(refTime))
    : null;
  return {
    ...row,
    is_available: false,
    stock_out_mode: mode,
    stock_out_date: outDay
  };
}

export function buildKitchenStockGroups({
  deliveryItems = [],
  dineInItems = [],
  parcelItems = []
} = {}) {
  const byKey = new Map();
  const keyByDeliveryId = new Map();
  const keyByDineInId = new Map();

  const normName = (n) => String(n || '').trim().toLowerCase();

  const upsertChannelSlot = (groupKey, item, channel) => {
    let grp = byKey.get(groupKey);
    if (!grp) {
      grp = {
        key: groupKey,
        name: String(item.name || 'Item').trim(),
        categoryName: String(item.categoryName || item.category || 'Menu').trim(),
        image_url: String(item.image_url ?? item.image ?? '').trim(),
        kot_station: normalizeKotStation(item.kot_station || inferKotStationFromDish(item.name, item.categoryName)),
        channels: { delivery: null, dine_in: null, parcel: null },
        is_available: true,
        anyOutOfStock: false,
        allOutOfStock: false,
        stock_out_mode: null,
        stock_out_date: null,
        primaryChannel: channel,
        primaryItemId: String(item.id)
      };
      byKey.set(groupKey, grp);
    } else if (!grp.image_url && (item.image_url || item.image)) {
      grp.image_url = String(item.image_url ?? item.image ?? '').trim();
    }

    const avail = resolveEffectiveMenuItemAvailability(item);
    const slotMode = avail ? null : (normalizeMenuStockOutMode(item.stock_out_mode ?? item.stockOutMode) || 'manual');
    const rawDay = String(item.stock_out_date ?? item.stockOutDate ?? '').trim();
    const slotDate = !avail && slotMode === 'today' && /^\d{4}-\d{2}-\d{2}$/.test(rawDay) ? rawDay : null;

    grp.channels[channel] = {
      id: String(item.id),
      name: String(item.name || grp.name).trim(),
      categoryName: String(item.categoryName || grp.categoryName).trim(),
      kot_station: normalizeKotStation(item.kot_station || grp.kot_station),
      is_available: avail,
      stock_out_mode: slotMode,
      stock_out_date: slotDate
    };

    const present = Object.values(grp.channels).filter(Boolean);
    const oosSlots = present.filter(c => !c.is_available);
    grp.anyOutOfStock = oosSlots.length > 0;
    grp.allOutOfStock = present.length > 0 && oosSlots.length === present.length;
    grp.is_available = present.some(c => c.is_available);
    if (oosSlots.length === 0) {
      grp.stock_out_mode = null;
      grp.stock_out_date = null;
    } else if (oosSlots.some(c => c.stock_out_mode === 'manual')) {
      grp.stock_out_mode = 'manual';
      grp.stock_out_date = null;
    } else {
      grp.stock_out_mode = 'today';
      grp.stock_out_date = oosSlots.find(c => c.stock_out_date)?.stock_out_date || null;
    }

    const priority = grp.channels.delivery
      ? ['delivery', grp.channels.delivery.id]
      : (grp.channels.dine_in
          ? ['dine_in', grp.channels.dine_in.id]
          : ['parcel', grp.channels.parcel.id]);
    grp.primaryChannel = priority[0];
    grp.primaryItemId = priority[1];
  };

  for (const d of Array.isArray(deliveryItems) ? deliveryItems : []) {
    if (!d || !d.id) continue;
    const k = normName(d.name) ? `name:${normName(d.name)}` : `del:${d.id}`;
    keyByDeliveryId.set(String(d.id), k);
    upsertChannelSlot(k, d, 'delivery');
  }

  for (const di of Array.isArray(dineInItems) ? dineInItems : []) {
    if (!di || !di.id) continue;
    const linkedKey = di.source_delivery_item_id ? keyByDeliveryId.get(String(di.source_delivery_item_id)) : null;
    const k = linkedKey || (normName(di.name) ? `name:${normName(di.name)}` : `din:${di.id}`);
    keyByDineInId.set(String(di.id), k);
    upsertChannelSlot(k, di, 'dine_in');
  }

  for (const prc of Array.isArray(parcelItems) ? parcelItems : []) {
    if (!prc || !prc.id) continue;
    let linkedKey = null;
    if (prc.source_item_id) {
      linkedKey = prc.source_channel === 'dine-in'
        ? keyByDineInId.get(String(prc.source_item_id))
        : (keyByDeliveryId.get(String(prc.source_item_id)) || keyByDineInId.get(String(prc.source_item_id)));
    }
    const k = linkedKey || (normName(prc.name) ? `name:${normName(prc.name)}` : `prc:${prc.id}`);
    upsertChannelSlot(k, prc, 'parcel');
  }

  return Array.from(byKey.values()).sort((a, b) => a.name.localeCompare(b.name));
}

export function applyKitchenStockPatchToList(list = [], {
  ids = [],
  itemName = '',
  isAvailable = true,
  availField = 'is_available',
  stockOutMode = null,
  stockOutDate = null
} = {}) {
  const arr = Array.isArray(list) ? list : [];
  const idSet = new Set((Array.isArray(ids) ? ids : []).map(x => String(x || '').trim()).filter(Boolean));
  const cleanName = String(itemName || '').trim().toLowerCase();
  const avail = Boolean(isAvailable);
  const resolvedMode = avail ? null : (normalizeMenuStockOutMode(stockOutMode) || 'manual');
  const resolvedDate = avail
    ? null
    : (resolvedMode === 'today' ? (String(stockOutDate || '').trim() || getOperationalMenuDayKey()) : null);

  if (idSet.size === 0 && !cleanName) return arr;

  let changed = false;
  const next = arr.map(row => {
    if (!row) return row;
    const matchesId = row.id !== undefined && idSet.has(String(row.id));
    const matchesName = idSet.size === 0 && cleanName && String(row.name || '').trim().toLowerCase() === cleanName;
    if (!matchesId && !matchesName) return row;
    changed = true;
    if (availField === 'in_stock') {
      const nextDate = avail
        ? null
        : (resolvedMode === 'today' ? resolvedDate : (row.stock_out_date ?? row.stockOutDate ?? null));
      return {
        ...row,
        in_stock: avail,
        inStock: avail,
        rawInStock: avail,
        stockOutDate: nextDate,
        stock_out_date: nextDate,
        stockOutMode: resolvedMode,
        stock_out_mode: resolvedMode
      };
    }
    return {
      ...row,
      is_available: avail,
      stock_out_mode: resolvedMode,
      stock_out_date: resolvedDate
    };
  });
  return changed ? next : arr;
}
