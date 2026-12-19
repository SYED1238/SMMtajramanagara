/**
 * Shared Inventory Constants, Stock Formatter, Validators & WhatsApp Bazaar List Helper
 * Used identically by Frontend (adminInventory.js, KitchenInApp.jsx) and
 * Dual-API Backend (functions/api/_inventoryService.js & api/_inventoryService.js).
 */

export const INVENTORY_CATEGORIES = Object.freeze([
  'Vegs',
  'Meat',
  'Dairy',
  'Dry & Masala',
  'Packaging',
  'Beverages',
  'Other'
]);

export const DEFAULT_INVENTORY_CATEGORY_ROWS = Object.freeze([
  { name: 'Vegs', sort_order: 10, is_default: true, is_active: true },
  { name: 'Meat', sort_order: 20, is_default: true, is_active: true },
  { name: 'Dairy', sort_order: 30, is_default: true, is_active: true },
  { name: 'Dry & Masala', sort_order: 40, is_default: true, is_active: true },
  { name: 'Packaging', sort_order: 50, is_default: true, is_active: true },
  { name: 'Beverages', sort_order: 60, is_default: true, is_active: true },
  { name: 'Other', sort_order: 990, is_default: true, is_active: true }
]);

export const INVENTORY_TRACKING_MODES = Object.freeze([
  'weight',
  'quantity',
  'both'
]);

export const INVENTORY_WEIGHT_UNITS = Object.freeze([
  'kg',
  'g',
  'L',
  'ml'
]);

export const INVENTORY_QTY_UNITS = Object.freeze([
  'pcs',
  'pack',
  'box',
  'bottle',
  'tray',
  'bag',
  'cylinder'
]);

export const INVENTORY_STOCK_STATUSES = Object.freeze([
  'in_stock',
  'low',
  'out_of_stock'
]);

export const INVENTORY_PAYMENT_MODES = Object.freeze([
  'cash_drawer',
  'upi',
  'bank',
  'credit_udhar'
]);

export const INVENTORY_PAYMENT_LABELS = Object.freeze({
  cash_drawer: 'Cash Drawer',
  upi: 'UPI',
  bank: 'Bank',
  credit_udhar: 'Credit (Udhar)'
});

export const STARTER_INVENTORY_STAPLES = Object.freeze([
  {
    name: 'Onion',
    category: 'Vegs',
    tracking_mode: 'weight',
    weight_value: 25,
    weight_unit: 'kg',
    min_par_weight: 5,
    full_weight_capacity: 25,
    qty_value: 0,
    qty_unit: 'pcs',
    min_par_qty: 0,
    full_qty_capacity: 0,
    unit_weight_ratio: null,
    avg_unit_cost: 40,
    linked_dish_names: []
  },
  {
    name: 'Lauki',
    category: 'Vegs',
    tracking_mode: 'weight',
    weight_value: 6,
    weight_unit: 'kg',
    min_par_weight: 2,
    full_weight_capacity: 6,
    qty_value: 0,
    qty_unit: 'pcs',
    min_par_qty: 0,
    full_qty_capacity: 0,
    unit_weight_ratio: null,
    avg_unit_cost: 35,
    linked_dish_names: []
  },
  {
    name: 'Chicken',
    category: 'Meat',
    tracking_mode: 'both',
    weight_value: 15,
    weight_unit: 'kg',
    min_par_weight: 4,
    full_weight_capacity: 15,
    qty_value: 12,
    qty_unit: 'pcs',
    min_par_qty: 3,
    full_qty_capacity: 12,
    unit_weight_ratio: 1.25,
    avg_unit_cost: 220,
    linked_dish_names: ['Chicken Dum Biryani', 'Tandoori Chicken']
  },
  {
    name: 'Paneer',
    category: 'Dairy',
    tracking_mode: 'both',
    weight_value: 4,
    weight_unit: 'kg',
    min_par_weight: 1,
    full_weight_capacity: 4,
    qty_value: 8,
    qty_unit: 'pack',
    min_par_qty: 2,
    full_qty_capacity: 8,
    unit_weight_ratio: 0.5,
    avg_unit_cost: 380,
    linked_dish_names: ['Paneer Tikka', 'Kadai Paneer']
  },
  {
    name: 'Basmati Rice',
    category: 'Dry & Masala',
    tracking_mode: 'both',
    weight_value: 50,
    weight_unit: 'kg',
    min_par_weight: 15,
    full_weight_capacity: 50,
    qty_value: 2,
    qty_unit: 'bag',
    min_par_qty: 1,
    full_qty_capacity: 2,
    unit_weight_ratio: 25,
    avg_unit_cost: 110,
    linked_dish_names: []
  },
  {
    name: 'Parcel Box 500ml',
    category: 'Packaging',
    tracking_mode: 'quantity',
    weight_value: 0,
    weight_unit: 'kg',
    min_par_weight: 0,
    full_weight_capacity: 0,
    qty_value: 180,
    qty_unit: 'pcs',
    min_par_qty: 40,
    full_qty_capacity: 180,
    unit_weight_ratio: null,
    avg_unit_cost: 6,
    linked_dish_names: []
  },
  {
    name: 'Water Bottle 1L',
    category: 'Beverages',
    tracking_mode: 'quantity',
    weight_value: 0,
    weight_unit: 'L',
    min_par_weight: 0,
    full_weight_capacity: 0,
    qty_value: 48,
    qty_unit: 'bottle',
    min_par_qty: 12,
    full_qty_capacity: 48,
    unit_weight_ratio: null,
    avg_unit_cost: 12,
    linked_dish_names: []
  },
  {
    name: 'Cooking Gas Cylinder',
    category: 'Other',
    tracking_mode: 'quantity',
    weight_value: 0,
    weight_unit: 'kg',
    min_par_weight: 0,
    full_weight_capacity: 0,
    qty_value: 3,
    qty_unit: 'cylinder',
    min_par_qty: 1,
    full_qty_capacity: 3,
    unit_weight_ratio: null,
    avg_unit_cost: 1850,
    linked_dish_names: []
  }
]);

export function round2(val) {
  const num = Number(val);
  if (!Number.isFinite(num)) return 0;
  return Math.round((num + Number.EPSILON) * 100) / 100;
}

export function round3(val) {
  const num = Number(val);
  if (!Number.isFinite(num)) return 0;
  return Math.round((num + Number.EPSILON) * 1000) / 1000;
}

export function normalizeInventoryCategory(cat, knownCategories = []) {
  const raw = String(cat || '').replace(/\s+/g, ' ').trim().slice(0, 60);
  if (!raw || raw.toLowerCase() === 'all') return 'Other';
  const defaultMatch = INVENTORY_CATEGORIES.find(c => c.toLowerCase() === raw.toLowerCase());
  if (defaultMatch) return defaultMatch;
  if (Array.isArray(knownCategories)) {
    for (const candidate of knownCategories) {
      const cName = typeof candidate === 'string' ? candidate : candidate?.name;
      if (cName && String(cName).trim().toLowerCase() === raw.toLowerCase()) {
        return String(cName).trim().slice(0, 60);
      }
    }
  }
  return raw;
}

export function sanitizeInventoryImageUrl(rawUrl) {
  if (!rawUrl || typeof rawUrl !== 'string') return null;
  const cleaned = rawUrl.replace(/[\u0000-\u001F\u007F]/g, '').trim().slice(0, 600);
  if (!cleaned) return null;
  if (/^(javascript|vbscript|file):/i.test(cleaned)) return null;
  if (/^data:/i.test(cleaned)) return null;
  if (/\.svg(?:$|\?)/i.test(cleaned)) return null;
  if (/^(https?:\/\/|\/)/i.test(cleaned)) return cleaned;
  return null;
}

export function mergeInventoryCategoryList(dbCategories = [], items = []) {
  const byKey = new Map();
  const baseRows = (Array.isArray(dbCategories) && dbCategories.length > 0)
    ? dbCategories
    : DEFAULT_INVENTORY_CATEGORY_ROWS;

  for (const row of baseRows) {
    if (!row || row.is_active === false) continue;
    const cleanName = normalizeInventoryCategory(row.name);
    const key = cleanName.toLowerCase();
    if (!byKey.has(key)) {
      byKey.set(key, {
        id: row.id || null,
        name: cleanName,
        sort_order: Number.isFinite(Number(row.sort_order)) ? Number(row.sort_order) : 70,
        is_default: Boolean(row.is_default || INVENTORY_CATEGORIES.includes(cleanName)),
        is_active: true
      });
    }
  }

  for (const def of DEFAULT_INVENTORY_CATEGORY_ROWS) {
    const key = def.name.toLowerCase();
    if (!byKey.has(key) && (!Array.isArray(dbCategories) || dbCategories.length === 0)) {
      byKey.set(key, { ...def, id: null });
    }
  }

  const otherKey = 'other';
  if (!byKey.has(otherKey)) {
    byKey.set(otherKey, { id: null, name: 'Other', sort_order: 990, is_default: true, is_active: true });
  }

  for (const it of Array.isArray(items) ? items : []) {
    const cleanName = normalizeInventoryCategory(it?.category);
    const key = cleanName.toLowerCase();
    if (!byKey.has(key)) {
      byKey.set(key, {
        id: null,
        name: cleanName,
        sort_order: 80,
        is_default: INVENTORY_CATEGORIES.includes(cleanName),
        is_active: true
      });
    }
  }

  return Array.from(byKey.values()).sort((a, b) => (
    (a.sort_order - b.sort_order) || String(a.name).localeCompare(String(b.name))
  ));
}

export function normalizeTrackingMode(mode) {
  const clean = String(mode || '').trim().toLowerCase();
  return INVENTORY_TRACKING_MODES.includes(clean) ? clean : 'weight';
}

export function normalizeWeightUnit(unit) {
  const raw = String(unit || '').trim();
  if (raw === 'l' || raw === 'L') return 'L';
  if (raw.toLowerCase() === 'ml') return 'ml';
  if (raw.toLowerCase() === 'g') return 'g';
  return 'kg';
}

export function normalizeQtyUnit(unit) {
  const clean = String(unit || '').trim().toLowerCase();
  return INVENTORY_QTY_UNITS.includes(clean) ? clean : 'pcs';
}

export function normalizeStockStatus(status) {
  const clean = String(status || '').trim().toLowerCase();
  return INVENTORY_STOCK_STATUSES.includes(clean) ? clean : 'in_stock';
}

export function normalizePaymentMode(mode) {
  const clean = String(mode || '').trim().toLowerCase();
  return INVENTORY_PAYMENT_MODES.includes(clean) ? clean : 'cash_drawer';
}

export function formatInventoryMetricValue(val) {
  const num = round2(Math.max(0, Number(val) || 0));
  if (Number.isInteger(num)) return String(num);
  return String(num).replace(/(\.\d*?[1-9])0+$/, '$1').replace(/\.0+$/, '');
}

const QTY_PLURAL_MAP = Object.freeze({
  pcs: 'pcs',
  pack: 'packs',
  box: 'boxes',
  bottle: 'bottles',
  tray: 'trays',
  bag: 'bags',
  cylinder: 'cylinders'
});

export function formatQtyUnitLabel(val, unit = 'pcs') {
  const cleanUnit = normalizeQtyUnit(unit);
  if (cleanUnit === 'pcs') return 'pcs';
  const num = round2(Math.max(0, Number(val) || 0));
  if (num === 1) return cleanUnit;
  return QTY_PLURAL_MAP[cleanUnit] || `${cleanUnit}s`;
}

/**
 * Shared Stock Display Formatter Utility reused across Admin & /kitchen-in.
 * - weight   => "12.5 kg" | "8 L"
 * - quantity => "48 pcs"  | "120 boxes"
 * - both     => "8 packs • 4 kg" | "12 pcs • 15 kg"
 */
export function formatInventoryStock(item = {}) {
  const mode = normalizeTrackingMode(item?.tracking_mode);
  const wVal = round2(Math.max(0, Number(item?.weight_value) || 0));
  const wUnit = normalizeWeightUnit(item?.weight_unit);
  const qVal = round2(Math.max(0, Number(item?.qty_value) || 0));
  const qUnit = normalizeQtyUnit(item?.qty_unit);

  const weightLabel = `${formatInventoryMetricValue(wVal)} ${wUnit}`;
  const qtyLabel = `${formatInventoryMetricValue(qVal)} ${formatQtyUnitLabel(qVal, qUnit)}`;

  if (mode === 'weight') return weightLabel;
  if (mode === 'quantity') return qtyLabel;
  return `${qtyLabel} • ${weightLabel}`;
}

export function formatInventoryMinPar(item = {}) {
  const mode = normalizeTrackingMode(item?.tracking_mode);
  const minW = round2(Math.max(0, Number(item?.min_par_weight) || 0));
  const wUnit = normalizeWeightUnit(item?.weight_unit);
  const minQ = round2(Math.max(0, Number(item?.min_par_qty) || 0));
  const qUnit = normalizeQtyUnit(item?.qty_unit);

  if (mode === 'weight') return `${formatInventoryMetricValue(minW)} ${wUnit}`;
  if (mode === 'quantity') return `${formatInventoryMetricValue(minQ)} ${formatQtyUnitLabel(minQ, qUnit)}`;
  return `${formatInventoryMetricValue(minQ)} ${formatQtyUnitLabel(minQ, qUnit)} • ${formatInventoryMetricValue(minW)} ${wUnit}`;
}

export function computeAutoWeightFromQty(qty, unitWeightRatio) {
  const q = Number(qty);
  const r = Number(unitWeightRatio);
  if (!Number.isFinite(q) || q < 0 || !Number.isFinite(r) || r <= 0) return null;
  return round2(q * r);
}

/**
 * Returns exact +/- step increments:
 * - kg / L => 0.5
 * - g / ml => 100
 * - pcs / pack / box / bottle / tray / bag / cylinder => 1
 */
export function getWeightUnitStep(unit = 'kg') {
  const clean = normalizeWeightUnit(unit);
  return (clean === 'g' || clean === 'ml') ? 100 : 0.5;
}

export function getQtyUnitStep() {
  return 1;
}

export function getInventoryStepIncrement(item = {}) {
  const mode = normalizeTrackingMode(item?.tracking_mode);
  const wUnit = normalizeWeightUnit(item?.weight_unit);
  const qUnit = normalizeQtyUnit(item?.qty_unit);
  const wStep = getWeightUnitStep(wUnit);
  const qStep = getQtyUnitStep(qUnit);
  const ratio = Number(item?.unit_weight_ratio);
  const hasRatio = Number.isFinite(ratio) && ratio > 0;

  if (mode === 'weight') {
    return {
      mode,
      weightStep: wStep,
      qtyStep: 0,
      label: `${formatInventoryMetricValue(wStep)} ${wUnit}`
    };
  }
  if (mode === 'quantity') {
    return {
      mode,
      weightStep: 0,
      qtyStep: qStep,
      label: `${formatInventoryMetricValue(qStep)} ${qUnit}`
    };
  }
  return {
    mode,
    weightStep: hasRatio ? round2(qStep * ratio) : 0,
    fallbackWeightStep: wStep,
    qtyStep: qStep,
    label: hasRatio
      ? `${formatInventoryMetricValue(qStep)} ${qUnit} (${formatInventoryMetricValue(round2(qStep * ratio))} ${wUnit})`
      : `${formatInventoryMetricValue(qStep)} ${qUnit}`
  };
}

export function computeInventoryStepDelta(item = {}, direction = -1) {
  const sign = direction >= 0 ? 1 : -1;
  const mode = normalizeTrackingMode(item?.tracking_mode);
  const step = getInventoryStepIncrement(item);

  if (mode === 'weight') {
    return { weightDelta: round2(sign * step.weightStep), qtyDelta: 0, label: step.label };
  }
  if (mode === 'quantity') {
    return { weightDelta: 0, qtyDelta: round2(sign * step.qtyStep), label: step.label };
  }
  const curQty = Math.max(0, Number(item?.qty_value) || 0);
  const curWeight = Math.max(0, Number(item?.weight_value) || 0);
  if (sign < 0 && curQty <= 0 && curWeight > 0 && step.weightStep <= 0) {
    return {
      weightDelta: round2(-step.fallbackWeightStep),
      qtyDelta: 0,
      label: `${formatInventoryMetricValue(step.fallbackWeightStep)} ${normalizeWeightUnit(item?.weight_unit)}`
    };
  }
  return {
    weightDelta: round2(sign * step.weightStep),
    qtyDelta: round2(sign * step.qtyStep),
    label: step.label
  };
}

/**
 * Computes "10 / 50 kg left" progress bar metrics, never dividing by 0 or outputting NaN%.
 */
export function getInventoryProgressMeta(item = {}) {
  const mode = normalizeTrackingMode(item?.tracking_mode);
  const wUnit = normalizeWeightUnit(item?.weight_unit);
  const qUnit = normalizeQtyUnit(item?.qty_unit);
  const curW = round2(Math.max(0, Number(item?.weight_value) || 0));
  const curQ = round2(Math.max(0, Number(item?.qty_value) || 0));
  const rawFullW = round2(Math.max(0, Number(item?.full_weight_capacity) || 0));
  const rawFullQ = round2(Math.max(0, Number(item?.full_qty_capacity) || 0));

  const fullW = rawFullW > 0 ? Math.max(rawFullW, curW) : curW;
  const fullQ = rawFullQ > 0 ? Math.max(rawFullQ, curQ) : curQ;

  let percent = 0;
  let primaryText = '';
  let secondaryText = '';

  if (mode === 'weight') {
    percent = fullW > 0 ? Math.min(100, Math.max(0, Math.round((curW / fullW) * 100))) : 0;
    const denom = rawFullW > 0 ? fullW : Math.max(curW, 0);
    primaryText = denom > 0
      ? `${formatInventoryMetricValue(curW)} / ${formatInventoryMetricValue(denom)} ${wUnit} left`
      : `0 ${wUnit} left`;
    if (denom > curW) {
      secondaryText = `${formatInventoryMetricValue(round2(denom - curW))} ${wUnit} used`;
    }
  } else if (mode === 'quantity') {
    percent = fullQ > 0 ? Math.min(100, Math.max(0, Math.round((curQ / fullQ) * 100))) : 0;
    const denom = rawFullQ > 0 ? fullQ : Math.max(curQ, 0);
    const unitLbl = formatQtyUnitLabel(denom || curQ, qUnit);
    primaryText = denom > 0
      ? `${formatInventoryMetricValue(curQ)} / ${formatInventoryMetricValue(denom)} ${unitLbl} left`
      : `0 ${qUnit} left`;
    if (denom > curQ) {
      secondaryText = `${formatInventoryMetricValue(round2(denom - curQ))} ${formatQtyUnitLabel(denom - curQ, qUnit)} used`;
    }
  } else {
    if (fullQ > 0) {
      percent = Math.min(100, Math.max(0, Math.round((curQ / fullQ) * 100)));
    } else if (fullW > 0) {
      percent = Math.min(100, Math.max(0, Math.round((curW / fullW) * 100)));
    }
    const qDenom = rawFullQ > 0 ? fullQ : Math.max(curQ, 0);
    const wDenom = rawFullW > 0 ? fullW : Math.max(curW, 0);
    const qText = qDenom > 0
      ? `${formatInventoryMetricValue(curQ)} / ${formatInventoryMetricValue(qDenom)} ${formatQtyUnitLabel(qDenom, qUnit)}`
      : `${formatInventoryMetricValue(curQ)} ${formatQtyUnitLabel(curQ, qUnit)}`;
    const wText = wDenom > 0
      ? `${formatInventoryMetricValue(curW)} / ${formatInventoryMetricValue(wDenom)} ${wUnit}`
      : `${formatInventoryMetricValue(curW)} ${wUnit}`;
    primaryText = `${qText} • ${wText} left`;
    if (qDenom > curQ) {
      secondaryText = `${formatInventoryMetricValue(round2(qDenom - curQ))} ${formatQtyUnitLabel(qDenom - curQ, qUnit)} used`;
    } else if (wDenom > curW) {
      secondaryText = `${formatInventoryMetricValue(round2(wDenom - curW))} ${wUnit} used`;
    }
  }

  const status = normalizeStockStatus(item?.stock_status);
  const tone = status === 'out_of_stock' ? 'out' : (status === 'low' ? 'low' : 'in');
  return {
    percent: Number.isFinite(percent) ? percent : 0,
    primaryText,
    secondaryText,
    tone
  };
}

export function normalizeSupplierPhone(phone) {
  return String(phone || '').trim().slice(0, 30);
}

export function normalizeSupplierPhoneDigits(phone) {
  return String(phone || '').replace(/\D/g, '');
}

export function buildSupplierTelHref(phone) {
  const raw = normalizeSupplierPhone(phone);
  const digits = normalizeSupplierPhoneDigits(raw);
  if (digits.length < 7) return '';
  return raw.startsWith('+') ? `tel:+${digits}` : `tel:${digits}`;
}

export function buildSupplierWhatsAppUrl(itemOrMeta = {}, opts = {}) {
  const phone = opts.phone ?? itemOrMeta?.supplier_phone ?? '';
  const digits = normalizeSupplierPhoneDigits(phone);
  if (digits.length < 10) return '';
  let waDigits = digits;
  if (digits.length === 10) {
    waDigits = `91${digits}`;
  } else if (digits.length === 11 && digits.startsWith('0')) {
    waDigits = `91${digits.slice(1)}`;
  }

  const itemName = String(opts.itemName || itemOrMeta?.name || 'Inventory Item').trim() || 'Inventory Item';
  const supplierName = String(opts.supplierName ?? itemOrMeta?.supplier_name ?? '').trim();
  const remaining = opts.stockText || (itemOrMeta?.tracking_mode ? formatInventoryStock(itemOrMeta) : '');
  const greeting = supplierName ? `Hi ${supplierName},` : 'Hi,';
  const stockClause = remaining ? ` (Remaining stock: ${remaining})` : '';
  const msg = `${greeting} please arrange restock for *${itemName}*${stockClause} — SMM Taj Imperia.`;
  return `https://wa.me/${waDigits}?text=${encodeURIComponent(msg)}`;
}

export function computeInventoryStockStatus(item = {}, { isPurchase = false } = {}) {
  const mode = normalizeTrackingMode(item?.tracking_mode);
  const wVal = round2(Math.max(0, Number(item?.weight_value) || 0));
  const minW = round2(Math.max(0, Number(item?.min_par_weight) || 0));
  const qVal = round2(Math.max(0, Number(item?.qty_value) || 0));
  const minQ = round2(Math.max(0, Number(item?.min_par_qty) || 0));

  if (mode === 'weight') {
    if (wVal <= 0) return 'out_of_stock';
    if (isPurchase) return wVal > minW ? 'in_stock' : 'low';
    return wVal <= minW ? 'low' : 'in_stock';
  }
  if (mode === 'quantity') {
    if (qVal <= 0) return 'out_of_stock';
    if (isPurchase) return qVal > minQ ? 'in_stock' : 'low';
    return qVal <= minQ ? 'low' : 'in_stock';
  }
  if (wVal <= 0 && qVal <= 0) return 'out_of_stock';
  if (isPurchase) {
    return (wVal > minW && qVal > minQ) ? 'in_stock' : 'low';
  }
  if (wVal <= 0 || qVal <= 0 || wVal <= minW || qVal <= minQ) {
    return 'low';
  }
  return 'in_stock';
}

/**
 * Strictly strips owner-only financial & supplier contact fields for /kitchen-in.
 */
export function sanitizeKitchenInventoryItem(row = {}) {
  if (!row || typeof row !== 'object') return null;
  const r = Number(row.unit_weight_ratio);
  return {
    id: String(row.id || ''),
    name: String(row.name || '').trim(),
    category: normalizeInventoryCategory(row.category),
    image_url: sanitizeInventoryImageUrl(row.image_url),
    tracking_mode: normalizeTrackingMode(row.tracking_mode),
    weight_value: round2(Math.max(0, Number(row.weight_value) || 0)),
    weight_unit: normalizeWeightUnit(row.weight_unit),
    full_weight_capacity: round2(Math.max(0, Number(row.full_weight_capacity) || 0)),
    qty_value: round2(Math.max(0, Number(row.qty_value) || 0)),
    qty_unit: normalizeQtyUnit(row.qty_unit),
    full_qty_capacity: round2(Math.max(0, Number(row.full_qty_capacity) || 0)),
    unit_weight_ratio: Number.isFinite(r) && r > 0 ? round3(r) : null,
    stock_status: normalizeStockStatus(row.stock_status),
    linked_dish_names: Array.isArray(row.linked_dish_names)
      ? row.linked_dish_names.map(d => String(d || '').trim()).filter(Boolean)
      : [],
    chef_alert_active: Boolean(row.chef_alert_active),
    updated_at: row.updated_at || null
  };
}

export function sanitizeAdminInventoryItemPayload(raw = {}, knownCategories = []) {
  const name = String(raw?.name || '').trim().slice(0, 120);
  if (!name) throw new Error('Item name is required');

  const category = normalizeInventoryCategory(raw?.category, knownCategories);
  const image_url = sanitizeInventoryImageUrl(raw?.image_url ?? raw?.imageUrl);
  const tracking_mode = normalizeTrackingMode(raw?.tracking_mode ?? raw?.trackingMode);
  const weight_unit = normalizeWeightUnit(raw?.weight_unit ?? raw?.weightUnit);
  const qty_unit = normalizeQtyUnit(raw?.qty_unit ?? raw?.qtyUnit);

  const weight_value = tracking_mode === 'quantity'
    ? 0
    : round2(Math.max(0, Number(raw?.weight_value ?? raw?.weightValue ?? 0) || 0));
  const min_par_weight = tracking_mode === 'quantity'
    ? 0
    : round2(Math.max(0, Number(raw?.min_par_weight ?? raw?.minParWeight ?? 0) || 0));
  const rawFullW = Number(raw?.full_weight_capacity ?? raw?.fullWeightCapacity ?? 0) || 0;
  const full_weight_capacity = tracking_mode === 'quantity'
    ? 0
    : round2(Math.max(0, rawFullW, weight_value, min_par_weight));

  const qty_value = tracking_mode === 'weight'
    ? 0
    : round2(Math.max(0, Number(raw?.qty_value ?? raw?.qtyValue ?? 0) || 0));
  const min_par_qty = tracking_mode === 'weight'
    ? 0
    : round2(Math.max(0, Number(raw?.min_par_qty ?? raw?.minParQty ?? 0) || 0));
  const rawFullQ = Number(raw?.full_qty_capacity ?? raw?.fullQtyCapacity ?? 0) || 0;
  const full_qty_capacity = tracking_mode === 'weight'
    ? 0
    : round2(Math.max(0, rawFullQ, qty_value, min_par_qty));

  let unit_weight_ratio = null;
  if (tracking_mode === 'both') {
    const rawRatio = raw?.unit_weight_ratio ?? raw?.unitWeightRatio;
    if (rawRatio !== null && rawRatio !== undefined && String(rawRatio).trim() !== '') {
      const parsedRatio = Number(rawRatio);
      if (Number.isFinite(parsedRatio) && parsedRatio > 0) {
        unit_weight_ratio = round3(parsedRatio);
      }
    }
  }

  const avg_unit_cost = round2(Math.max(0, Number(raw?.avg_unit_cost ?? raw?.avgUnitCost ?? 0) || 0));
  const supplier_name = String(raw?.supplier_name ?? raw?.supplierName ?? '').trim().slice(0, 100) || null;
  const supplier_phone = normalizeSupplierPhone(raw?.supplier_phone ?? raw?.supplierPhone) || null;

  const rawLinked = Array.isArray(raw?.linked_dish_names ?? raw?.linkedDishNames)
    ? (raw.linked_dish_names ?? raw.linkedDishNames)
    : [];
  const linked_dish_names = Array.from(new Set(
    rawLinked.map(v => String(v || '').trim().slice(0, 120)).filter(Boolean)
  )).slice(0, 40);

  const is_active = (raw?.is_active ?? raw?.isActive) !== false;

  return {
    name,
    category,
    image_url,
    tracking_mode,
    weight_value,
    weight_unit,
    min_par_weight,
    full_weight_capacity,
    qty_value,
    qty_unit,
    min_par_qty,
    full_qty_capacity,
    unit_weight_ratio,
    avg_unit_cost,
    supplier_name,
    supplier_phone,
    linked_dish_names,
    is_active
  };
}

export function applyRealtimeRowDelta(list = [], payload = {}, idKey = 'id') {
  const arr = Array.isArray(list) ? list : [];
  const evt = String(payload?.eventType || '').toUpperCase();
  const nextRow = payload?.new;
  const oldRow = payload?.old;

  if (evt === 'DELETE') {
    const delId = oldRow?.[idKey];
    if (delId === undefined || delId === null) return arr;
    return arr.filter(item => String(item?.[idKey]) !== String(delId));
  }
  if (!nextRow || nextRow[idKey] === undefined || nextRow[idKey] === null) return arr;

  const targetId = String(nextRow[idKey]);
  const idx = arr.findIndex(item => String(item?.[idKey]) === targetId);
  if (idx >= 0) {
    const copy = [...arr];
    copy[idx] = { ...copy[idx], ...nextRow };
    return copy;
  }
  return [...arr, nextRow];
}

/**
 * Generates a categorized WhatsApp Bazaar / Restock checklist for Low + Out of Stock + Chef-Flagged items.
 */
export function buildWhatsAppBazaarList(items = [], { dateLabel = '', categories = null } = {}) {
  const alerts = (Array.isArray(items) ? items : []).filter(it => (
    it &&
    it.is_active !== false &&
    (it.stock_status === 'out_of_stock' || it.stock_status === 'low' || it.chef_alert_active === true)
  ));

  const headerDate = dateLabel ? ` (${dateLabel})` : '';
  if (alerts.length === 0) {
    return `*SMM Taj Imperia — Bazaar List${headerDate}*\nAll inventory items are well stocked.`;
  }

  const lines = [`*SMM Taj Imperia — Bazaar Restock List${headerDate}*`];
  const mergedCats = mergeInventoryCategoryList(categories || [], alerts).map(c => c.name);

  for (const cat of mergedCats) {
    const catItems = alerts
      .filter(it => normalizeInventoryCategory(it.category, mergedCats).toLowerCase() === cat.toLowerCase())
      .sort((a, b) => {
        const rank = (s) => (s === 'out_of_stock' ? 0 : (s === 'low' ? 1 : 2));
        return rank(a.stock_status) - rank(b.stock_status) || String(a.name || '').localeCompare(String(b.name || ''));
      });
    if (catItems.length === 0) continue;

    lines.push('');
    lines.push(`*${cat}*`);
    for (const it of catItems) {
      const tag = it.stock_status === 'out_of_stock' ? '[OUT]' : '[LOW]';
      const curStock = formatInventoryStock(it);
      const minPar = formatInventoryMinPar(it);
      const note = it.chef_alert_active && it.chef_alert_note ? ` — ${it.chef_alert_note}` : '';
      lines.push(`• ${tag} *${it.name}* (Now: ${curStock} | Min: ${minPar})${note}`);
    }
  }

  return lines.join('\n');
}
