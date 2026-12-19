/**
 * SMM Taj Imperia — Shared Read-Only Cross-Channel Financial Report Calculations
 * Used by Owner Portal (owner.js) and verified by Node tests.
 * Supports 4 tabs: 'all' | 'delivery' | 'dine_in' | 'parcel'
 */

export const REPORT_CHANNELS = Object.freeze(['all', 'delivery', 'dine_in', 'parcel']);

export function normalizeReportChannel(channel) {
  const clean = String(channel || 'all').trim().toLowerCase().replace(/-/g, '_');
  if (clean === 'dinein' || clean === 'dine_in') return 'dine_in';
  if (clean === 'delivery') return 'delivery';
  if (clean === 'parcel') return 'parcel';
  return 'all';
}

export function round2(val) {
  const n = Number(val);
  if (!Number.isFinite(n)) return 0;
  return Math.round((n + Number.EPSILON) * 100) / 100;
}

export function parseAuditTsMs(val) {
  if (!val && val !== 0) return 0;
  if (typeof val === 'number') return Number.isFinite(val) ? val : 0;
  const str = String(val).trim();
  if (!str) return 0;
  if (/^-?\d+(\.\d+)?$/.test(str)) {
    const n = Number(str);
    return Number.isFinite(n) ? n : 0;
  }
  const parsed = Date.parse(str);
  return Number.isFinite(parsed) ? parsed : 0;
}

function isWithinBounds(tsMs, bounds) {
  if (!bounds || bounds.allTime) return true;
  if (!tsMs || !Number.isFinite(tsMs)) return false;
  const startMs = bounds.start instanceof Date ? bounds.start.getTime() : Number(bounds.start);
  const endMs = bounds.end instanceof Date ? bounds.end.getTime() : Number(bounds.end);
  if (Number.isFinite(startMs) && tsMs < startMs) return false;
  if (Number.isFinite(endMs) && tsMs > endMs) return false;
  return true;
}

/**
 * Splits a settled Dine-In session or Parcel order's grand_total into Cash, UPI, Card & Digital (UPI + Card)
 * with exact ₹0.01 reconciliation even for 'split' payments.
 */
export function extractCashAndDigitalSplit(record) {
  const grandTotal = round2(Math.max(0, Number(record?.grand_total ?? record?.grandTotal ?? 0) || 0));
  const rawMode = String(record?.payment_mode ?? record?.paymentMode ?? 'cash').trim().toLowerCase();

  if (rawMode === 'upi') {
    return { mode: 'upi', cash: 0, upi: grandTotal, card: 0, digital: grandTotal, hasCash: false, hasDigital: grandTotal > 0 };
  }
  if (rawMode === 'card') {
    return { mode: 'card', cash: 0, upi: 0, card: grandTotal, digital: grandTotal, hasCash: false, hasDigital: grandTotal > 0 };
  }
  if (rawMode === 'split') {
    const split = (record?.payment_split && typeof record.payment_split === 'object')
      ? record.payment_split
      : (record?.paymentSplit && typeof record.paymentSplit === 'object')
        ? record.paymentSplit
        : (record?.payment_details && typeof record.payment_details === 'object')
          ? record.payment_details
          : (record?.paymentDetails && typeof record.paymentDetails === 'object')
            ? record.paymentDetails
            : {};

    const rawCash = round2(Math.max(0, Number(split.cash ?? split.cashAmount ?? 0) || 0));
    const hasExplicitUpi = split.upi !== undefined || split.upiAmount !== undefined;
    const rawCard = round2(Math.max(0, Number(split.card ?? split.cardAmount ?? 0) || 0));
    const rawUpi = hasExplicitUpi
      ? round2(Math.max(0, Number(split.upi ?? split.upiAmount ?? 0) || 0))
      : round2(Math.max(0, grandTotal - rawCash - rawCard));

    // Reconcile edge cases if split object omitted or slightly rounded
    if (rawCash === 0 && rawUpi === 0 && rawCard === 0 && grandTotal > 0) {
      return { mode: 'split', cash: grandTotal, upi: 0, card: 0, digital: 0, hasCash: true, hasDigital: false };
    }
    const cash = Math.min(grandTotal, rawCash);
    const remainder = round2(Math.max(0, grandTotal - cash));
    const card = Math.min(remainder, rawCard);
    const upi = round2(Math.max(0, remainder - card));
    const digital = round2(upi + card);
    return {
      mode: 'split',
      cash,
      upi,
      card,
      digital,
      hasCash: cash > 0,
      hasDigital: digital > 0
    };
  }
  return { mode: 'cash', cash: grandTotal, upi: 0, card: 0, digital: 0, hasCash: grandTotal > 0, hasDigital: false };
}

function defaultSplitMainVsCorner(order) {
  const rawTotal = Number(String(order?.total ?? order?.grand_total ?? '0').replace(/[^0-9.]/g, '')) || 0;
  return { rawTotal, mainShare: rawTotal, outsidePassThrough: 0, ownerMarkup: 0 };
}

function defaultIsOnline(order) {
  if (!order) return false;
  if (order.doorstepUpi === true || order.doorstep_upi === true) return true;
  if (order.isPaidOnline === true || order.is_paid_online === true) return true;
  if (String(order.cfPaymentStatus || order.cf_payment_status || '').trim().toUpperCase() === 'SUCCESS') return true;
  if (order.addressDetails?.paidMidDelivery === true || order.address_details?.paidMidDelivery === true) return true;
  const pm = String(order.paymentMethod || order.payment_method || '').toLowerCase();
  return pm.includes('online') || pm.includes('upi') || pm.includes('card') || pm.includes('prepaid');
}

function defaultDeliveryOrderTsMs(o) {
  if (!o) return 0;
  const createdMs = parseAuditTsMs(o.createdAt || o.created_at);
  const deliveredMs = parseAuditTsMs(o.deliveredAt || o.delivered_at);
  const updatedMs = parseAuditTsMs(o.updatedAt || o.updated_at);
  const isDelivered = String(o.status || '').toLowerCase() === 'delivered';
  return (isDelivered && deliveredMs > 0) ? deliveredMs : (createdMs || updatedMs || 0);
}

function accumulateDishEntry(dishMap, itemName, qty, revenue, channelTag) {
  const name = String(itemName || 'Unknown Dish').trim() || 'Unknown Dish';
  const cleanQty = Math.max(0, Number(qty) || 0);
  const cleanRev = round2(Math.max(0, Number(revenue) || 0));
  if (cleanQty <= 0 && cleanRev <= 0) return;

  if (!dishMap.has(name)) {
    dishMap.set(name, { name, qty: 0, revenue: 0, channels: new Set() });
  }
  const entry = dishMap.get(name);
  entry.qty += cleanQty;
  entry.revenue = round2(entry.revenue + cleanRev);
  if (channelTag) entry.channels.add(channelTag);
}

function finalizeDishList(dishMap) {
  return Array.from(dishMap.values())
    .map(d => ({
      name: d.name,
      qty: d.qty,
      revenue: round2(d.revenue),
      channels: Array.from(d.channels)
    }))
    .sort((a, b) => (b.qty - a.qty) || (b.revenue - a.revenue));
}

export function computeDeliveryChannelReport({
  orders = [],
  riders = [],
  payoutConfig = {},
  bounds = null,
  splitOrderMainVsCornerAmount = defaultSplitMainVsCorner,
  isOnlineOrderPayment = defaultIsOnline,
  computePeriodPayoutDrawerSplit = null,
  getOrderAuditTimestampMs = defaultDeliveryOrderTsMs
} = {}) {
  const scopedOrders = (Array.isArray(orders) ? orders : []).filter(o => {
    if (!o) return false;
    return isWithinBounds(getOrderAuditTimestampMs(o), bounds);
  });

  const deliveredOrders = [];
  const payoutOrders = [];
  const cancelledOrders = [];
  const pendingOrders = [];
  const dishMap = new Map();

  let revenue = 0;
  let cashRevenue = 0;
  let cashCount = 0;
  let digitalRevenue = 0;
  let digitalCount = 0;
  let doorstepUpiRevenue = 0;
  let doorstepUpiCount = 0;
  let storefrontPrepaidRevenue = 0;
  let storefrontPrepaidCount = 0;
  let subtotal = 0;
  let deliveryFee = 0;
  let discount = 0;
  let fleetKms = 0;

  const auditRows = [];

  for (const o of scopedOrders) {
    const status = String(o.status || '').toLowerCase();
    const { mainShare: rawTotal } = splitOrderMainVsCornerAmount(o);
    const isOnline = isOnlineOrderPayment(o);
    const isDoorstep = Boolean(
      o.doorstepUpi || o.doorstep_upi ||
      String(o.paymentMethod || o.payment_method || '').toLowerCase().includes('doorstep')
    );
    const tsMs = getOrderAuditTimestampMs(o);
    const items = Array.isArray(o.items) ? o.items : [];
    const orderSubtotal = Number(o.subtotal || o.subTotal || 0) ||
      items.reduce((s, it) => s + (Number(it.price || 0) * (Number(it.quantity ?? it.qty) || 1)), 0);
    const orderDelFee = Number(o.deliveryFee ?? o.delivery_fee ?? 0) || 0;
    const orderDisc = Number(o.discount ?? o.discountAmount ?? o.discount_amount ?? 0) || 0;

    if (status === 'delivered') {
      deliveredOrders.push(o);
      revenue = round2(revenue + rawTotal);
      subtotal = round2(subtotal + orderSubtotal);
      deliveryFee = round2(deliveryFee + orderDelFee);
      discount = round2(discount + orderDisc);

      if (isOnline) {
        digitalRevenue = round2(digitalRevenue + rawTotal);
        digitalCount++;
        if (isDoorstep) {
          doorstepUpiRevenue = round2(doorstepUpiRevenue + rawTotal);
          doorstepUpiCount++;
        } else {
          storefrontPrepaidRevenue = round2(storefrontPrepaidRevenue + rawTotal);
          storefrontPrepaidCount++;
        }
      } else {
        cashRevenue = round2(cashRevenue + rawTotal);
        cashCount++;
      }

      const dist = Number(o.addressDetails?.distanceKm || o.distance_km || o.distanceKm || 0) || 0;
      fleetKms = round2(fleetKms + dist);

      if (o.assignedRiderPin || o.assignedRiderName) {
        payoutOrders.push(o);
      }

      for (const it of items) {
        const qty = Number(it.quantity ?? it.qty ?? 1) || 1;
        const unitPrice = Number(it.price ?? it.unit_price ?? 0) || 0;
        const label = String(it.name || it.item_name || 'Unknown Dish').trim();
        accumulateDishEntry(dishMap, label, qty, unitPrice * qty, 'Delivery');
      }
    } else if (status === 'cancelled' || status === 'rejected') {
      cancelledOrders.push(o);
    } else {
      pendingOrders.push(o);
    }

    auditRows.push({
      channel: 'delivery',
      channelLabel: 'Delivery',
      id: String(o.id || o.cleanId || ''),
      displayId: String(o.cleanId || o.pickupCode || o.id || ''),
      customerOrTable: String(o.customerName || o.customer_name || 'Customer'),
      secondaryMeta: String(o.assignedRiderName ? `Rider: ${o.assignedRiderName}` : (o.customerPhone || o.phone || '')),
      timestampMs: tsMs,
      items,
      itemsCount: items.reduce((s, it) => s + (Number(it.quantity ?? it.qty) || 1), 0) || items.length,
      paymentMode: isOnline ? (isDoorstep ? 'upi' : 'online') : 'cash',
      paymentSplit: isOnline
        ? { mode: isDoorstep ? 'upi' : 'online', cash: 0, upi: rawTotal, card: 0, digital: rawTotal }
        : { mode: 'cash', cash: rawTotal, upi: 0, card: 0, digital: 0 },
      amount: rawTotal,
      rawAmount: Number(String(o?.total || '0').replace(/[^0-9.]/g, '')) || 0,
      subtotal: round2(orderSubtotal),
      cgst: 0,
      sgst: 0,
      serviceCharge: 0,
      parcelFee: 0,
      deliveryFee: round2(orderDelFee),
      extraCharges: 0,
      discount: round2(orderDisc),
      roundOff: 0,
      status: status || 'pending',
      isSettledRevenue: status === 'delivered',
      rawRecord: o
    });
  }

  let totalPayouts = 0;
  let upiPayouts = 0;
  let cashDrawerPayouts = 0;
  if (typeof computePeriodPayoutDrawerSplit === 'function') {
    const split = computePeriodPayoutDrawerSplit(payoutOrders, riders, payoutConfig, bounds);
    totalPayouts = round2(split?.totalPayouts || 0);
    upiPayouts = round2(split?.upiPayouts || 0);
    cashDrawerPayouts = round2(split?.cashDrawerPayouts || 0);
  }

  const count = deliveredOrders.length;
  const aov = count > 0 ? Math.round(revenue / count) : 0;
  const cashPercent = revenue > 0 ? Math.round((cashRevenue / revenue) * 100) : 0;
  const digitalPercent = revenue > 0 ? Math.max(0, 100 - cashPercent) : 0;
  const netCashInDrawer = round2(cashRevenue - cashDrawerPayouts);
  const netRetention = round2(revenue - totalPayouts);

  return {
    channel: 'delivery',
    channelLabel: 'Delivery',
    revenue,
    count,
    totalRecordsCount: scopedOrders.length,
    cancelledCount: cancelledOrders.length,
    pendingCount: pendingOrders.length,
    aov,
    cashRevenue,
    cashCount,
    cashPercent,
    digitalRevenue,
    digitalCount,
    digitalPercent,
    upiRevenue: digitalRevenue,
    cardRevenue: 0,
    splitCount: 0,
    doorstepUpiRevenue,
    doorstepUpiCount,
    storefrontPrepaidRevenue,
    storefrontPrepaidCount,
    subtotal,
    deliveryFee,
    cgst: 0,
    sgst: 0,
    gstTotal: 0,
    serviceCharge: 0,
    parcelFee: 0,
    extraCharges: 0,
    discount,
    roundOff: 0,
    riderPayouts: totalPayouts,
    upiPayouts,
    cashDrawerPayouts,
    payoutDeliveriesCount: payoutOrders.length,
    fleetKms,
    netCashInDrawer,
    netRetention,
    scopedOrders,
    deliveredOrders,
    payoutOrders,
    dishes: finalizeDishList(dishMap),
    auditRows
  };
}

export function computeDineInChannelReport({
  sessions = [],
  itemsBySession = {},
  bounds = null
} = {}) {
  const settledSessions = (Array.isArray(sessions) ? sessions : []).filter(ses => {
    if (!ses || String(ses.status || '').toLowerCase() !== 'settled') return false;
    const tsMs = parseAuditTsMs(ses.settled_at || ses.created_at);
    return isWithinBounds(tsMs, bounds);
  });

  const dishMap = new Map();
  const auditRows = [];

  let revenue = 0;
  let cashRevenue = 0;
  let digitalRevenue = 0;
  let upiRevenue = 0;
  let cardRevenue = 0;
  let cashCount = 0;
  let digitalCount = 0;
  let splitCount = 0;
  let subtotal = 0;
  let cgst = 0;
  let sgst = 0;
  let serviceCharge = 0;
  let extraCharges = 0;
  let discount = 0;
  let roundOff = 0;

  for (const ses of settledSessions) {
    const grandTotal = round2(Math.max(0, Number(ses.grand_total || 0) || 0));
    const sesSubtotal = round2(Number(ses.subtotal || 0) || 0);
    const sesCgst = round2(Number(ses.cgst || 0) || 0);
    const sesSgst = round2(Number(ses.sgst || 0) || 0);
    const sesSc = round2(Number(ses.service_charge || 0) || 0);
    const sesExtra = round2(Number(ses.extra_charges_total || 0) || 0);
    const sesDisc = round2(Number(ses.discount_amount || 0) || 0);
    const sesRound = round2(Number(ses.round_off || 0) || 0);

    const split = extractCashAndDigitalSplit(ses);
    revenue = round2(revenue + grandTotal);
    cashRevenue = round2(cashRevenue + split.cash);
    digitalRevenue = round2(digitalRevenue + split.digital);
    upiRevenue = round2(upiRevenue + split.upi);
    cardRevenue = round2(cardRevenue + split.card);

    if (split.mode === 'split') {
      splitCount++;
      if (split.cash > 0) cashCount++;
      if (split.digital > 0) digitalCount++;
    } else if (split.mode === 'cash') {
      cashCount++;
    } else {
      digitalCount++;
    }

    subtotal = round2(subtotal + sesSubtotal);
    cgst = round2(cgst + sesCgst);
    sgst = round2(sgst + sesSgst);
    serviceCharge = round2(serviceCharge + sesSc);
    extraCharges = round2(extraCharges + sesExtra);
    discount = round2(discount + sesDisc);
    roundOff = round2(roundOff + sesRound);

    const rawItems = Array.isArray(itemsBySession?.[ses.id]) ? itemsBySession[ses.id] : [];
    const activeItems = rawItems.filter(it => {
      if (!it || it.is_voided) return false;
      return String(it.item_status || '').trim().toLowerCase() !== 'cancelled';
    });

    for (const it of activeItems) {
      const qty = Math.max(0, Number(it.qty ?? it.quantity ?? 1) || 1);
      const unitPrice = Math.max(0, Number(it.unit_price ?? it.price ?? 0) || 0);
      accumulateDishEntry(dishMap, it.item_name || it.name || 'Dine-In Dish', qty, unitPrice * qty, 'Dine-In');
    }

    const tableLabel = String(ses.table_label || 'Table').trim();
    const waiterLabel = String(ses.waiter_name || '').trim();
    auditRows.push({
      channel: 'dine_in',
      channelLabel: 'Dine-In',
      id: String(ses.id || ''),
      displayId: String(ses.invoice_number || `Table ${tableLabel}`),
      customerOrTable: `Table ${tableLabel}`,
      secondaryMeta: waiterLabel ? `Waiter: ${waiterLabel}` : 'Table Bill',
      timestampMs: parseAuditTsMs(ses.settled_at || ses.created_at),
      items: activeItems.map(it => ({
        name: it.item_name || it.name || 'Dish',
        quantity: Number(it.qty ?? it.quantity ?? 1) || 1,
        price: Number(it.unit_price ?? it.price ?? 0) || 0,
        notes: it.notes || ''
      })),
      itemsCount: activeItems.reduce((s, it) => s + (Number(it.qty ?? it.quantity) || 1), 0),
      paymentMode: split.mode,
      paymentSplit: split,
      amount: grandTotal,
      rawAmount: grandTotal,
      subtotal: sesSubtotal,
      cgst: sesCgst,
      sgst: sesSgst,
      serviceCharge: sesSc,
      parcelFee: 0,
      deliveryFee: 0,
      extraCharges: sesExtra,
      discount: sesDisc,
      roundOff: sesRound,
      status: 'settled',
      isSettledRevenue: true,
      rawRecord: ses
    });
  }

  auditRows.sort((a, b) => b.timestampMs - a.timestampMs);

  const count = settledSessions.length;
  const aov = count > 0 ? Math.round(revenue / count) : 0;
  const cashPercent = revenue > 0 ? Math.round((cashRevenue / revenue) * 100) : 0;
  const digitalPercent = revenue > 0 ? Math.max(0, 100 - cashPercent) : 0;
  const gstTotal = round2(cgst + sgst);

  return {
    channel: 'dine_in',
    channelLabel: 'Dine-In',
    revenue,
    count,
    totalRecordsCount: count,
    cancelledCount: 0,
    pendingCount: 0,
    aov,
    cashRevenue,
    cashCount,
    cashPercent,
    digitalRevenue,
    digitalCount,
    digitalPercent,
    upiRevenue,
    cardRevenue,
    splitCount,
    doorstepUpiRevenue: 0,
    doorstepUpiCount: 0,
    storefrontPrepaidRevenue: 0,
    storefrontPrepaidCount: 0,
    subtotal,
    deliveryFee: 0,
    cgst,
    sgst,
    gstTotal,
    serviceCharge,
    parcelFee: 0,
    extraCharges,
    discount,
    roundOff,
    riderPayouts: 0,
    upiPayouts: 0,
    cashDrawerPayouts: 0,
    payoutDeliveriesCount: 0,
    fleetKms: 0,
    netCashInDrawer: cashRevenue,
    netRetention: revenue,
    settledSessions,
    dishes: finalizeDishList(dishMap),
    auditRows
  };
}

export function computeParcelChannelReport({
  orders = [],
  itemsByOrder = {},
  bounds = null
} = {}) {
  const settledParcels = (Array.isArray(orders) ? orders : []).filter(ord => {
    if (!ord) return false;
    if (String(ord.payment_status || '').toLowerCase() !== 'paid') return false;
    if (['rejected', 'cancelled'].includes(String(ord.status || '').toLowerCase())) return false;
    const tsMs = parseAuditTsMs(ord.settled_at || ord.billed_at || ord.created_at);
    return isWithinBounds(tsMs, bounds);
  });

  const dishMap = new Map();
  const auditRows = [];

  let revenue = 0;
  let cashRevenue = 0;
  let digitalRevenue = 0;
  let upiRevenue = 0;
  let cardRevenue = 0;
  let cashCount = 0;
  let digitalCount = 0;
  let splitCount = 0;
  let subtotal = 0;
  let parcelFee = 0;
  let cgst = 0;
  let sgst = 0;
  let extraCharges = 0;
  let discount = 0;
  let roundOff = 0;

  for (const ord of settledParcels) {
    const grandTotal = round2(Math.max(0, Number(ord.grand_total || 0) || 0));
    const ordSubtotal = round2(Number(ord.subtotal || 0) || 0);
    const ordParcelFee = round2(Number(ord.parcel_fee_total || 0) || 0);
    const ordCgst = round2(Number(ord.cgst || 0) || 0);
    const ordSgst = round2(Number(ord.sgst || 0) || 0);
    const ordExtra = round2(Number(ord.extra_charges_total || 0) || 0);
    const ordDisc = round2(Number(ord.discount_amount || 0) || 0);
    const ordRound = round2(Number(ord.round_off || 0) || 0);

    const split = extractCashAndDigitalSplit(ord);
    revenue = round2(revenue + grandTotal);
    cashRevenue = round2(cashRevenue + split.cash);
    digitalRevenue = round2(digitalRevenue + split.digital);
    upiRevenue = round2(upiRevenue + split.upi);
    cardRevenue = round2(cardRevenue + split.card);

    if (split.mode === 'split') {
      splitCount++;
      if (split.cash > 0) cashCount++;
      if (split.digital > 0) digitalCount++;
    } else if (split.mode === 'cash') {
      cashCount++;
    } else {
      digitalCount++;
    }

    subtotal = round2(subtotal + ordSubtotal);
    parcelFee = round2(parcelFee + ordParcelFee);
    cgst = round2(cgst + ordCgst);
    sgst = round2(sgst + ordSgst);
    extraCharges = round2(extraCharges + ordExtra);
    discount = round2(discount + ordDisc);
    roundOff = round2(roundOff + ordRound);

    const rawItems = Array.isArray(itemsByOrder?.[ord.id]) ? itemsByOrder[ord.id] : [];
    const activeItems = rawItems.filter(it => {
      if (!it) return false;
      return String(it.item_status || '').trim().toLowerCase() !== 'rejected';
    });

    for (const it of activeItems) {
      const qty = Math.max(0, Number(it.qty ?? it.quantity ?? 1) || 1);
      const unitPrice = Math.max(0, Number(it.unit_price ?? it.price ?? 0) || 0);
      accumulateDishEntry(dishMap, it.item_name || it.name || 'Parcel Dish', qty, unitPrice * qty, 'Parcel');
    }

    const tokenLabel = ord.token_number ? `Token #${ord.token_number}` : '';
    const displayId = String(ord.invoice_number || ord.order_code || tokenLabel || ord.id);
    const custName = String(ord.customer_name || '').trim() || tokenLabel || 'Walk-in Counter';
    auditRows.push({
      channel: 'parcel',
      channelLabel: 'Parcel',
      id: String(ord.id || ''),
      displayId,
      customerOrTable: custName,
      secondaryMeta: [ord.order_code || tokenLabel, ord.customer_phone || ''].filter(Boolean).join(' • '),
      timestampMs: parseAuditTsMs(ord.settled_at || ord.billed_at || ord.created_at),
      items: activeItems.map(it => ({
        name: it.item_name || it.name || 'Dish',
        quantity: Number(it.qty ?? it.quantity ?? 1) || 1,
        price: Number(it.unit_price ?? it.price ?? 0) || 0,
        notes: it.notes || ''
      })),
      itemsCount: activeItems.reduce((s, it) => s + (Number(it.qty ?? it.quantity) || 1), 0),
      paymentMode: split.mode,
      paymentSplit: split,
      amount: grandTotal,
      rawAmount: grandTotal,
      subtotal: ordSubtotal,
      cgst: ordCgst,
      sgst: ordSgst,
      serviceCharge: 0,
      parcelFee: ordParcelFee,
      deliveryFee: 0,
      extraCharges: ordExtra,
      discount: ordDisc,
      roundOff: ordRound,
      status: String(ord.status || 'collected').toLowerCase(),
      isSettledRevenue: true,
      rawRecord: ord
    });
  }

  auditRows.sort((a, b) => b.timestampMs - a.timestampMs);

  const count = settledParcels.length;
  const aov = count > 0 ? Math.round(revenue / count) : 0;
  const cashPercent = revenue > 0 ? Math.round((cashRevenue / revenue) * 100) : 0;
  const digitalPercent = revenue > 0 ? Math.max(0, 100 - cashPercent) : 0;
  const gstTotal = round2(cgst + sgst);

  return {
    channel: 'parcel',
    channelLabel: 'Parcel',
    revenue,
    count,
    totalRecordsCount: count,
    cancelledCount: 0,
    pendingCount: 0,
    aov,
    cashRevenue,
    cashCount,
    cashPercent,
    digitalRevenue,
    digitalCount,
    digitalPercent,
    upiRevenue,
    cardRevenue,
    splitCount,
    doorstepUpiRevenue: 0,
    doorstepUpiCount: 0,
    storefrontPrepaidRevenue: 0,
    storefrontPrepaidCount: 0,
    subtotal,
    deliveryFee: 0,
    cgst,
    sgst,
    gstTotal,
    serviceCharge: 0,
    parcelFee,
    extraCharges,
    discount,
    roundOff,
    riderPayouts: 0,
    upiPayouts: 0,
    cashDrawerPayouts: 0,
    payoutDeliveriesCount: 0,
    fleetKms: 0,
    netCashInDrawer: cashRevenue,
    netRetention: revenue,
    settledParcels,
    dishes: finalizeDishList(dishMap),
    auditRows
  };
}

export function computeAllChannelsCombinedReport({ delivery, dineIn, parcel }) {
  const d = delivery || computeDeliveryChannelReport();
  const di = dineIn || computeDineInChannelReport();
  const p = parcel || computeParcelChannelReport();

  const revenue = round2(d.revenue + di.revenue + p.revenue);
  const count = d.count + di.count + p.count;
  const aov = count > 0 ? Math.round(revenue / count) : 0;
  const cashRevenue = round2(d.cashRevenue + di.cashRevenue + p.cashRevenue);
  const digitalRevenue = round2(d.digitalRevenue + di.digitalRevenue + p.digitalRevenue);
  const upiRevenue = round2((d.upiRevenue || 0) + (di.upiRevenue || 0) + (p.upiRevenue || 0));
  const cardRevenue = round2((d.cardRevenue || 0) + (di.cardRevenue || 0) + (p.cardRevenue || 0));
  const cashCount = d.cashCount + di.cashCount + p.cashCount;
  const digitalCount = d.digitalCount + di.digitalCount + p.digitalCount;
  const splitCount = (d.splitCount || 0) + (di.splitCount || 0) + (p.splitCount || 0);

  const cashPercent = revenue > 0 ? Math.round((cashRevenue / revenue) * 100) : 0;
  const digitalPercent = revenue > 0 ? Math.max(0, 100 - cashPercent) : 0;

  const riderPayouts = round2(d.riderPayouts || 0);
  const upiPayouts = round2(d.upiPayouts || 0);
  const cashDrawerPayouts = round2(d.cashDrawerPayouts || 0);
  const fleetKms = round2(d.fleetKms || 0);

  const netCashInDrawer = round2(cashRevenue - cashDrawerPayouts);
  const netRetention = round2(revenue - riderPayouts);

  const subtotal = round2(d.subtotal + di.subtotal + p.subtotal);
  const cgst = round2(di.cgst + p.cgst);
  const sgst = round2(di.sgst + p.sgst);
  const gstTotal = round2(cgst + sgst);
  const serviceCharge = round2(di.serviceCharge || 0);
  const parcelFee = round2(p.parcelFee || 0);
  const deliveryFee = round2(d.deliveryFee || 0);
  const extraCharges = round2(di.extraCharges + p.extraCharges);
  const discount = round2(d.discount + di.discount + p.discount);
  const roundOff = round2(di.roundOff + p.roundOff);

  const dishMap = new Map();
  for (const ch of [d, di, p]) {
    for (const dish of ch.dishes || []) {
      accumulateDishEntry(dishMap, dish.name, dish.qty, dish.revenue, ch.channelLabel);
    }
  }

  const combinedAuditRows = [
    ...(d.auditRows || []),
    ...(di.auditRows || []),
    ...(p.auditRows || [])
  ].sort((a, b) => b.timestampMs - a.timestampMs);

  const pct = (val) => (revenue > 0 ? Math.round((val / revenue) * 100) : 0);

  return {
    channel: 'all',
    channelLabel: 'All Channels',
    revenue,
    count,
    totalRecordsCount: (d.totalRecordsCount || 0) + di.count + p.count,
    cancelledCount: d.cancelledCount || 0,
    pendingCount: d.pendingCount || 0,
    aov,
    cashRevenue,
    cashCount,
    cashPercent,
    digitalRevenue,
    digitalCount,
    digitalPercent,
    upiRevenue,
    cardRevenue,
    splitCount,
    subtotal,
    deliveryFee,
    cgst,
    sgst,
    gstTotal,
    serviceCharge,
    parcelFee,
    extraCharges,
    discount,
    roundOff,
    riderPayouts,
    upiPayouts,
    cashDrawerPayouts,
    payoutDeliveriesCount: d.payoutDeliveriesCount || 0,
    fleetKms,
    netCashInDrawer,
    netRetention,
    channelShares: {
      delivery: { revenue: d.revenue, count: d.count, percent: pct(d.revenue) },
      dine_in: { revenue: di.revenue, count: di.count, percent: pct(di.revenue) },
      parcel: { revenue: p.revenue, count: p.count, percent: pct(p.revenue) }
    },
    deliveredOrders: d.deliveredOrders || [],
    payoutOrders: d.payoutOrders || [],
    dishes: finalizeDishList(dishMap),
    auditRows: combinedAuditRows
  };
}
