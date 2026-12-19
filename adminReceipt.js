/**
 * Shared 80mm Thermal Receipt + Dynamic UPI QR Code & WhatsApp Summary Engine
 * Reusable across Dine-In & Walk-In Parcel Billing Desks.
 */
import QRCode from 'qrcode';
import {
  formatConsolidatedBillItems,
  buildUpiPaymentUri
} from './api/_parcel.js';

export function formatRs(num, forceDecimals = false) {
  const val = Number(num) || 0;
  const rounded = Math.round((val + Number.EPSILON) * 100) / 100;
  if (!forceDecimals && Math.abs(rounded - Math.round(rounded)) < 0.005) {
    return `₹${Math.round(rounded).toLocaleString('en-IN')}`;
  }
  return `₹${rounded.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

export async function ensureQrDataUrl(upiUri, cacheMap = null) {
  if (!upiUri) return '';
  if (cacheMap && cacheMap.has(upiUri)) return cacheMap.get(upiUri);
  try {
    const dataUrl = await QRCode.toDataURL(upiUri, {
      width: 220,
      margin: 1,
      errorCorrectionLevel: 'M'
    });
    if (cacheMap) cacheMap.set(upiUri, dataUrl);
    return dataUrl;
  } catch {
    return '';
  }
}

export function hydrateQrPlaceholders(rootEl, escapeHtml, cacheMap = null) {
  if (!rootEl) return;
  const holders = rootEl.querySelectorAll('.di-rcpt-qr-placeholder[data-qr-upi]');
  holders.forEach(holder => {
    const upiUri = holder.getAttribute('data-qr-upi') || '';
    if (!upiUri) return;
    ensureQrDataUrl(upiUri, cacheMap).then(url => {
      if (!url || !holder.isConnected) return;
      holder.innerHTML = `<img class="di-rcpt-qr-img" src="${escapeHtml(url)}" alt="UPI Payment QR">`;
    });
  });
}

export function buildThermalReceiptHtml(items, settings, bill, meta = {}, { escapeHtml, qrCache = null } = {}) {
  const esc = typeof escapeHtml === 'function' ? escapeHtml : (v) => String(v ?? '');
  const prefix = settings.invoice_prefix || 'SMM-PRC-';
  const invNo = meta.invoiceNumber || `${prefix}0001`;
  const refLabel = meta.refLabel || 'Token';
  const refValue = meta.refValue || meta.tableLabel || 'PRC-001';
  const channelLabel = meta.channelLabel || 'Walk-In Parcel Counter';
  const dateStr = meta.dateStr || new Date().toLocaleString('en-IN', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit'
  });

  const consolidated = formatConsolidatedBillItems((items || []).filter(i => !i.is_voided && i.item_status !== 'rejected'));
  const rowsHtml = consolidated.map(it => `
    <div class="di-rcpt-row">
      <span>${Number(it.qty) || 1}x ${esc(it.item_name)}</span>
      <span>${formatRs(it.line_total, true)}</span>
    </div>
  `).join('');

  const extrasHtml = (bill.extraChargesBreakdown || []).map(chg => `
    <div class="di-rcpt-row">
      <span>${esc(chg.label)}${chg.type === 'percent' ? ` (${chg.rateOrFlat}%)` : ''}${chg.taxable && bill.gstActive ? ' *' : ''}</span>
      <span>${formatRs(chg.amount, true)}</span>
    </div>
  `).join('');

  const upiUri = settings.qr_enabled_on_bill !== false
    ? buildUpiPaymentUri({
        upiId: settings.upi_id,
        payeeName: settings.upi_payee_name,
        amount: bill.grandTotal,
        invoiceNumber: invNo,
        tableLabel: refValue
      })
    : '';
  const cachedQr = upiUri ? (meta.qrDataUrl || (qrCache ? qrCache.get(upiUri) : '') || '') : '';
  const qrHtml = settings.qr_enabled_on_bill === false
    ? ''
    : (upiUri
        ? `
          <div class="di-rcpt-divider"></div>
          <div class="di-rcpt-qr-box">
            <div class="di-rcpt-qr-placeholder" data-qr-upi="${esc(upiUri)}">
              ${cachedQr ? `<img class="di-rcpt-qr-img" src="${esc(cachedQr)}" alt="UPI Payment QR">` : `<div style="font-size:11px; color:#71717A; padding:12px 0;">Generating UPI QR...</div>`}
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

  const parcelFeeRowHtml = Number(bill.parcelFeeTotal || 0) > 0
    ? `<div class="di-rcpt-row"><span>${esc(bill.parcelFeeLabel || 'Parcel Fee')}${bill.parcelFeeTaxable && bill.gstActive ? ' *' : ''}</span><span>${formatRs(bill.parcelFeeTotal, true)}</span></div>`
    : '';

  return `
    <div class="di-rcpt-center">
      <div class="di-rcpt-brand">SMM TAJ IMPERIA</div>
      <div>Ramanagara &bull; ${esc(channelLabel)}</div>
      ${settings.gstin ? `<div>GSTIN: ${esc(settings.gstin)}</div>` : ''}
      ${settings.fssai_number ? `<div>FSSAI: ${esc(settings.fssai_number)}</div>` : ''}
      ${settings.sac_code ? `<div>SAC: ${esc(settings.sac_code)}</div>` : ''}
    </div>
    <div class="di-rcpt-divider"></div>
    <div class="di-rcpt-center di-rcpt-title">${esc(bill.documentTitle)}</div>
    <div class="di-rcpt-row" style="margin-top:4px;"><span>Inv: ${esc(invNo)}</span><span>${esc(refLabel)}: ${esc(refValue)}</span></div>
    ${meta.customerName ? `<div style="font-size:11px; color:#52525B;">Guest: ${esc(meta.customerName)}${meta.customerPhone ? ` (${esc(meta.customerPhone)})` : ''}</div>` : ''}
    <div style="font-size:11px; color:#52525B;">${esc(dateStr)}</div>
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
    ${parcelFeeRowHtml}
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
    ${meta.paymentMode ? `<div class="di-rcpt-row" style="font-size:11px; margin-top:4px;"><span>Payment</span><span>${esc(String(meta.paymentMode).toUpperCase())}</span></div>` : ''}
    ${qrHtml}
    <div class="di-rcpt-divider"></div>
    <div class="di-rcpt-center" style="font-size:11px; color:#52525B;">
      ${bill.isBillOfSupply ? 'Composition Taxable Person / Exempt Supply<br>' : ''}${esc(settings.bill_footer_note || 'Thank you! Enjoy your takeaway!')}
    </div>
  `;
}

export function buildWhatsappReceiptSummary({ items, settings, bill, meta = {} }) {
  const consolidated = formatConsolidatedBillItems((items || []).filter(i => !i.is_voided && i.item_status !== 'rejected'));
  const refLabel = meta.refLabel || 'Token';
  const refValue = meta.refValue || meta.tableLabel || 'PRC-001';
  const lines = [
    `*SMM Taj Imperia — ${bill.documentTitle}*`,
    `Invoice: ${meta.invoiceNumber} | ${refLabel}: ${refValue}`,
    `${meta.dateStr || ''}`,
    '------------------------',
    ...consolidated.map(i => `${i.qty}x ${i.item_name} — ${formatRs(i.line_total, true)}`),
    '------------------------',
    `Subtotal: ${formatRs(bill.subtotal, true)}`
  ];
  if (bill.discountAmount > 0) lines.push(`Discount: -${formatRs(bill.discountAmount, true)}`);
  if (bill.serviceChargeApplied) lines.push(`Service Charge: ${formatRs(bill.serviceCharge, true)}`);
  if (Number(bill.parcelFeeTotal || 0) > 0) lines.push(`${bill.parcelFeeLabel || 'Parcel Fee'}: ${formatRs(bill.parcelFeeTotal, true)}`);
  if (bill.extraChargesTotal > 0) lines.push(`Extra Charges: ${formatRs(bill.extraChargesTotal, true)}`);
  if (bill.gstActive) {
    lines.push(`CGST (${bill.cgstRate}%): ${formatRs(bill.cgst, true)}`);
    lines.push(`SGST (${bill.sgstRate}%): ${formatRs(bill.sgst, true)}`);
  }
  lines.push(`*GRAND TOTAL: ${formatRs(bill.grandTotal, !settings.auto_round_off)}*`);
  if (settings.bill_footer_note) lines.push(`\n${settings.bill_footer_note}`);
  return lines.join('\n');
}
