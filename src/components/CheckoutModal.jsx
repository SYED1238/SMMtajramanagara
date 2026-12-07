import React, { useEffect } from 'react';
import { createPortal } from 'react-dom';
import {
  ArrowRight,
  Briefcase,
  CreditCard,
  Edit3,
  Home,
  Loader2,
  MapPin,
  Phone,
  Plus,
  ShieldCheck,
  ShoppingBag,
  User,
  Wallet,
  X,
} from 'lucide-react';
import { formatAddressTagLabel, formatShortAddressDisplay } from '../services/dataService';

export function CheckoutModal({
  open,
  onClose,
  savedAddresses = [],
  selectedAddress = null,
  onSelectAddress,
  onOpenAddressModal,
  onEditAddressModal,
  hasDeliveryPin = false,
  roadDistanceKm = null,
  maxRadiusKm = 7,
  distanceOriginType = 'kitchen',
  distanceOriginName = 'SMM Taj Main Kitchen',
  deliveryFee = 0,
  baseDeliveryFee = 0,
  extendedDistanceFee = 0,
  isOutOfZone = false,
  customerName = '',
  onChangeCustomerName,
  phoneInput = '',
  onChangePhoneInput,
  deliveryNote = '',
  onChangeDeliveryNote,
  paymentMethod = 'cod',
  onSelectPaymentMethod,
  cashfreeStatus = { configured: false, env: 'TEST' },
  codEligibility = { blocked: false, globalOff: false, customerBlocked: false, reason: null },
  displayTotal = 0,
  checkoutError = '',
  placingOrder = false,
  isCheckoutBlocked = false,
  onPlaceOrder,
}) {
  useEffect(() => {
    if (!open || typeof document === 'undefined') return undefined;
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';

    const onKeyDown = (e) => {
      if (e.key === 'Escape' && !placingOrder) {
        onClose?.();
      }
    };
    window.addEventListener('keydown', onKeyDown);

    return () => {
      document.body.style.overflow = prevOverflow;
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [open, placingOrder, onClose]);

  if (!open) return null;

  const cleanPhone = String(phoneInput || '').replace(/\D/g, '').slice(-10);
  const needsContactCompletion =
    customerName.trim().length < 2 || !/^[6-9]\d{9}$/.test(cleanPhone);

  const shortSelectedAddr = selectedAddress
    ? formatShortAddressDisplay(selectedAddress) || selectedAddress.address
    : 'No address selected';

  const billDeliverTo = selectedAddress
    ? `${customerName.trim() || selectedAddress.name || 'Customer'}${
        cleanPhone ? ` (${cleanPhone})` : ''
      } • ${shortSelectedAddr}`
    : 'Select a delivery address';

  const isCodDisabledGlobally = Boolean(codEligibility?.globalOff);
  const isCodDisabledByDistance = Boolean(codEligibility?.distanceBlocked);
  const isCodBlocked = Boolean(codEligibility?.blocked || isCodDisabledGlobally || codEligibility?.customerBlocked || isCodDisabledByDistance);
  const effectivePaymentMethod = isCodBlocked ? 'cashfree' : paymentMethod;
  const isCodSelected = effectivePaymentMethod !== 'cashfree' && !isCodBlocked;
  const disableOrderBtn =
    placingOrder ||
    isCheckoutBlocked ||
    isOutOfZone ||
    !hasDeliveryPin ||
    savedAddresses.length === 0;

  const modalNode = (
    <div
      className="fixed inset-0 z-[70] bg-[#180B10]/60 backdrop-blur-[4px] flex items-end md:items-center justify-center md:p-5"
      onClick={() => {
        if (!placingOrder) onClose?.();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Complete Your Order"
        className="w-full md:max-w-[540px] max-h-[92dvh] bg-[var(--taj-bg)] rounded-t-[28px] md:rounded-[30px] overflow-hidden flex flex-col shadow-2xl border-0 md:border md:border-[var(--taj-border)] animate-sheet-up"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Mobile Sheet Drag Handle */}
        <div className="md:hidden pt-2.5 flex justify-center bg-[var(--taj-surface)]">
          <span className="w-10 h-1 rounded-full bg-[var(--taj-border)]" />
        </div>

        {/* Header */}
        <div className="px-5 pt-3 pb-3.5 bg-[var(--taj-surface)] border-b border-[var(--taj-border)] flex items-start justify-between gap-3 shrink-0">
          <div>
            <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full bg-[var(--taj-coral-soft)] text-[var(--taj-ink)] text-[10px] font-extrabold uppercase tracking-wider">
              <ShieldCheck className="w-3 h-3 text-[var(--taj-coral)]" />
              <span>Fast &amp; Secure Checkout</span>
            </span>
            <h3 className="text-[19px] font-extrabold text-[var(--taj-ink)] mt-1 leading-tight">
              Complete Your Order
            </h3>
            <p className="text-[11.5px] text-[var(--taj-ink-muted)]">
              Confirm your delivery address and payment method
            </p>
          </div>
          <button
            type="button"
            onClick={() => {
              if (!placingOrder) onClose?.();
            }}
            aria-label="Close checkout"
            className="w-9 h-9 rounded-full taj-pill flex items-center justify-center text-[var(--taj-ink)] cursor-pointer shrink-0"
          >
            <X className="w-4 h-4 stroke-[2.4]" />
          </button>
        </div>

        {/* Scrollable Body */}
        <div className="flex-1 overflow-y-auto no-scrollbar p-4 space-y-3.5">
          {/* 1. Delivery Address Selection */}
          <div className="taj-surface rounded-[22px] p-4 space-y-3">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2.5 min-w-0">
                <span className="w-6.5 h-6.5 rounded-full bg-[var(--taj-pine)] text-[var(--taj-cta-text)] text-[11px] font-black flex items-center justify-center shrink-0">
                  1
                </span>
                <div className="min-w-0">
                  <h4 className="text-[13.5px] font-extrabold text-[var(--taj-ink)] flex items-center gap-1.5 truncate">
                    <MapPin className="w-3.5 h-3.5 text-[var(--taj-coral)] shrink-0" />
                    <span>Delivery Address</span>
                  </h4>
                  <p className="text-[10.5px] text-[var(--taj-ink-muted)] truncate">
                    Select your delivery destination
                  </p>
                </div>
              </div>

              <button
                type="button"
                onClick={() => onOpenAddressModal?.()}
                className="inline-flex items-center gap-1 px-3 py-1.5 rounded-full bg-[var(--taj-bg)] border border-[var(--taj-pine)] text-[var(--taj-pine)] hover:bg-[var(--taj-pine)] hover:text-[var(--taj-cta-text)] text-[11px] font-extrabold transition cursor-pointer shrink-0"
              >
                <Plus className="w-3 h-3 stroke-[2.6]" />
                <span>Add New</span>
              </button>
            </div>

            {savedAddresses.length === 0 ? (
              <div className="rounded-2xl bg-[var(--taj-bg)] border border-dashed border-[var(--taj-border)] p-4 text-center space-y-2">
                <p className="text-[12px] font-bold text-[var(--taj-ink-muted)]">
                  No delivery address saved yet.
                </p>
                <button
                  type="button"
                  onClick={() => onOpenAddressModal?.()}
                  className="inline-flex items-center gap-1.5 px-4 py-2 rounded-full bg-[var(--taj-pine)] text-[var(--taj-cta-text)] text-[11.5px] font-extrabold cursor-pointer"
                >
                  <MapPin className="w-3.5 h-3.5" />
                  <span>Pin Address on Map</span>
                </button>
              </div>
            ) : (
              <div className="space-y-2 max-h-[210px] overflow-y-auto no-scrollbar pr-0.5">
                {savedAddresses.map((saved) => {
                  const isSel = selectedAddress?.id === saved.id;
                  const rawTag = String(saved.tag || saved.label || 'Home');
                  const TagIcon =
                    rawTag === 'Work' ? Briefcase : rawTag === 'Other' ? MapPin : Home;
                  const tagDisplay = formatAddressTagLabel(rawTag);
                  const displayAddr = formatShortAddressDisplay(saved) || saved.address;

                  return (
                    <div
                      key={saved.id}
                      role="button"
                      tabIndex={0}
                      onClick={() => onSelectAddress?.(saved)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' || e.key === ' ') {
                          e.preventDefault();
                          onSelectAddress?.(saved);
                        }
                      }}
                      className={`w-full p-3 rounded-2xl border transition cursor-pointer flex items-start gap-2.5 ${
                        isSel
                          ? 'bg-[var(--taj-coral-soft)] border-[var(--taj-pine)] shadow-xs'
                          : 'bg-[var(--taj-bg)] border-[var(--taj-border)] hover:border-[var(--taj-coral)]'
                      }`}
                    >
                      <span
                        className={`mt-0.5 w-4 h-4 rounded-full border-2 flex items-center justify-center shrink-0 ${
                          isSel ? 'border-[var(--taj-pine)]' : 'border-[var(--taj-ink-muted)]/50'
                        }`}
                      >
                        {isSel && (
                          <span className="w-2 h-2 rounded-full bg-[var(--taj-pine)]" />
                        )}
                      </span>

                      <div className="flex-1 min-w-0 space-y-1">
                        <div className="flex items-center justify-between gap-1.5">
                          <div className="flex items-center gap-1.5 flex-wrap min-w-0">
                            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-[var(--taj-surface)] border border-[var(--taj-border)] text-[10px] font-extrabold text-[var(--taj-ink)]">
                              <TagIcon className="w-2.5 h-2.5 text-[var(--taj-coral)]" />
                              <span>{tagDisplay}</span>
                            </span>
                            {saved.isDefault && (
                              <span className="text-[9px] font-extrabold px-1.5 py-0.5 rounded-full bg-[var(--taj-pine)] text-[var(--taj-cta-text)]">
                                Default
                              </span>
                            )}
                            {saved.distanceKm !== null && saved.distanceKm !== undefined && (
                              <span className="text-[10px] font-bold text-[var(--taj-ink-muted)]">
                                • {saved.distanceKm} km
                              </span>
                            )}
                          </div>

                          {onEditAddressModal && (
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                onEditAddressModal(saved);
                              }}
                              aria-label={`Edit ${tagDisplay} address`}
                              className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-[var(--taj-surface)] border border-[var(--taj-border)] text-[10px] font-extrabold text-[var(--taj-ink)] hover:border-[var(--taj-coral)] cursor-pointer shrink-0"
                            >
                              <Edit3 className="w-2.5 h-2.5 text-[var(--taj-coral)]" />
                              <span>Edit</span>
                            </button>
                          )}
                        </div>

                        <p className="text-[11.5px] font-extrabold text-[var(--taj-ink)] truncate">
                          {saved.name || customerName || 'Customer'}
                          {saved.phone ? (
                            <span className="font-bold text-[var(--taj-ink-muted)]">
                              {' '}• +91 {saved.phone}
                            </span>
                          ) : (
                            <span className="text-[#DC2626] font-bold"> • Mobile required</span>
                          )}
                        </p>

                        <p
                          className="text-[11px] text-[var(--taj-ink-muted)] leading-snug line-clamp-2"
                          title={saved.address}
                        >
                          {displayAddr}
                        </p>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}

            {/* Distance & Deliverability Pill */}
            {hasDeliveryPin ? (
              <div
                className={`px-3 py-2 rounded-2xl border flex items-center justify-between gap-2 text-[11px] font-bold ${
                  isOutOfZone
                    ? 'bg-[#FEF2F2] border-[#FECACA] text-[#B91C1C]'
                    : 'bg-[#ECFDF5] border-[#A7F3D0] text-[#065F46]'
                }`}
              >
                <span className="flex items-center gap-2 min-w-0">
                  <span
                    className={`w-2 h-2 rounded-full shrink-0 ${
                      isOutOfZone ? 'bg-[#DC2626]' : 'bg-[#16A34A] animate-pulse'
                    }`}
                  />
                  <span className="truncate">
                    {isOutOfZone
                      ? `${roadDistanceKm} km away — outside ${distanceOriginType === 'corner' ? `${distanceOriginName}'s ` : ''}${maxRadiusKm} km delivery zone`
                      : `${roadDistanceKm} km from ${distanceOriginType === 'corner' ? distanceOriginName : 'kitchen'} • ${extendedDistanceFee > 0 && deliveryFee > 0 ? `+₹${extendedDistanceFee} ext. dist fee` : 'Ready for delivery'}`}
                  </span>
                </span>
                {isOutOfZone && selectedAddress && onEditAddressModal && (
                  <button
                    type="button"
                    onClick={() => onEditAddressModal(selectedAddress)}
                    className="underline font-extrabold shrink-0 cursor-pointer"
                  >
                    Pin Closer
                  </button>
                )}
              </div>
            ) : savedAddresses.length > 0 ? (
              <div className="px-3 py-2 rounded-2xl bg-[#FFFBEB] border border-[#F59E0B]/35 text-[11px] font-bold text-[#92400E] flex items-center justify-between gap-2">
                <span>⚠️ Location not pinned on map yet</span>
                {selectedAddress && onEditAddressModal && (
                  <button
                    type="button"
                    onClick={() => onEditAddressModal(selectedAddress)}
                    className="underline font-extrabold shrink-0 cursor-pointer"
                  >
                    Pin Now
                  </button>
                )}
              </div>
            ) : null}

            {/* Fallback Contact Inputs only when selected address is missing name/mobile */}
            {needsContactCompletion && (
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 pt-0.5">
                <div className="relative">
                  <User className="w-3.5 h-3.5 text-[var(--taj-ink-muted)] absolute left-3 top-1/2 -translate-y-1/2" />
                  <input
                    type="text"
                    value={customerName}
                    onChange={(e) => onChangeCustomerName?.(e.target.value)}
                    placeholder="Receiver Full Name *"
                    className="w-full pl-8 pr-3 py-2 rounded-full bg-[var(--taj-bg)] border border-[var(--taj-border)] text-[12px] font-semibold text-[var(--taj-ink)] focus:outline-none focus:border-[var(--taj-pine)]"
                  />
                </div>
                <div className="relative">
                  <Phone className="w-3.5 h-3.5 text-[var(--taj-ink-muted)] absolute left-3 top-1/2 -translate-y-1/2" />
                  <input
                    type="tel"
                    inputMode="numeric"
                    value={phoneInput}
                    onChange={(e) =>
                      onChangePhoneInput?.(e.target.value.replace(/\D/g, '').slice(0, 10))
                    }
                    placeholder="10-digit Mobile *"
                    maxLength={10}
                    className="w-full pl-8 pr-3 py-2 rounded-full bg-[var(--taj-bg)] border border-[var(--taj-border)] text-[12px] font-semibold text-[var(--taj-ink)] focus:outline-none focus:border-[var(--taj-pine)]"
                  />
                </div>
              </div>
            )}

            <input
              type="text"
              value={deliveryNote}
              onChange={(e) => onChangeDeliveryNote?.(e.target.value)}
              placeholder="Optional cooking or doorstep delivery note..."
              className="w-full px-3.5 py-2 rounded-full bg-[var(--taj-bg)] border border-[var(--taj-border)] text-[11.5px] text-[var(--taj-ink)] focus:outline-none focus:border-[var(--taj-pine)]"
            />
          </div>

          {/* 2. Payment Method Selection */}
          <div className="taj-surface rounded-[22px] p-4 space-y-3">
            <div className="flex items-center gap-2.5">
              <span className="w-6.5 h-6.5 rounded-full bg-[var(--taj-pine)] text-[var(--taj-cta-text)] text-[11px] font-black flex items-center justify-center shrink-0">
                2
              </span>
              <div>
                <h4 className="text-[13.5px] font-extrabold text-[var(--taj-ink)] flex items-center gap-1.5">
                  <Wallet className="w-3.5 h-3.5 text-[var(--taj-coral)]" />
                  <span>Payment Method</span>
                </h4>
                <p className="text-[10.5px] text-[var(--taj-ink-muted)]">
                  Choose your payment mode
                </p>
              </div>
            </div>

            {isCodBlocked && (
              <div className="rounded-2xl bg-[#FEF2F2] border border-[#FECACA] px-3 py-2 text-[11px] font-bold text-[#B91C1C]">
                {isCodDisabledGlobally ? (
                  cashfreeStatus.configured
                    ? 'Cash on Delivery is currently turned off by the kitchen. Please pay online via UPI or Cards to place your order.'
                    : 'Cash on Delivery is currently turned off by the kitchen. Online UPI / Card payment is activating soon.'
                ) : isCodDisabledByDistance ? (
                  codEligibility?.distanceReason || codEligibility?.reason || 'Cash on Delivery is unavailable at this delivery distance. Please pay online via UPI or Cards.'
                ) : (
                  <>
                    Cash on Delivery is unavailable for your account
                    {codEligibility.reason ? ` (${codEligibility.reason})` : ''}. Please pay online via UPI or Cards.
                  </>
                )}
              </div>
            )}

            <div className="space-y-2">
              {/* Option 1: Cash on Delivery */}
              <button
                type="button"
                onClick={() => onSelectPaymentMethod?.('cod')}
                disabled={isCodBlocked}
                className={`w-full p-3 rounded-2xl border text-left transition flex items-center gap-3 ${
                  isCodBlocked
                    ? 'opacity-55 cursor-not-allowed bg-[var(--taj-bg)] border-dashed border-[var(--taj-border)]'
                    : isCodSelected
                    ? 'bg-[var(--taj-coral-soft)] border-[var(--taj-pine)] shadow-xs cursor-pointer'
                    : 'bg-[var(--taj-bg)] border-[var(--taj-border)] hover:border-[var(--taj-coral)] cursor-pointer'
                }`}
              >
                <span
                  className={`w-4 h-4 rounded-full border-2 flex items-center justify-center shrink-0 ${
                    isCodSelected ? 'border-[var(--taj-pine)]' : 'border-[var(--taj-ink-muted)]/50'
                  }`}
                >
                  {isCodSelected && (
                    <span className="w-2 h-2 rounded-full bg-[var(--taj-pine)]" />
                  )}
                </span>

                <span className="w-10 h-10 rounded-xl bg-[#FEF3C7] text-[#92400E] flex items-center justify-center shrink-0">
                  <Wallet className="w-5 h-5" />
                </span>

                <div className="flex-1 min-w-0">
                  <div className="flex items-center justify-between gap-2 flex-wrap">
                    <span className="text-[12.5px] font-extrabold text-[var(--taj-ink)]">
                      Cash on Delivery (COD)
                    </span>
                    <span
                      className={`text-[9.5px] font-extrabold px-2 py-0.5 rounded-full ${
                        isCodBlocked
                          ? 'bg-[#FEE2E2] text-[#DC2626]'
                          : 'bg-[#ECFDF5] text-[#065F46] border border-[#A7F3D0]'
                      }`}
                    >
                      {isCodDisabledGlobally
                        ? 'Turned Off'
                        : isCodDisabledByDistance
                        ? (codEligibility?.maxDistanceKm ? `Online Only (>${codEligibility.maxDistanceKm} km)` : 'Online Only')
                        : (isCodBlocked ? 'Disabled' : 'Pay at Doorstep')}
                    </span>
                  </div>
                  <p className="text-[10.5px] text-[var(--taj-ink-muted)] mt-0.5">
                    Pay cash or UPI to the delivery partner upon doorstep delivery.
                  </p>
                </div>
              </button>

              {/* Option 2: Online Payment */}
              <button
                type="button"
                onClick={() => onSelectPaymentMethod?.('cashfree')}
                disabled={!cashfreeStatus.configured}
                className={`w-full p-3 rounded-2xl border text-left transition flex items-center gap-3 ${
                  !cashfreeStatus.configured
                    ? 'opacity-65 cursor-not-allowed bg-[var(--taj-bg)] border-dashed border-[var(--taj-border)]'
                    : effectivePaymentMethod === 'cashfree'
                    ? 'bg-[var(--taj-coral-soft)] border-[var(--taj-pine)] shadow-xs cursor-pointer'
                    : 'bg-[var(--taj-bg)] border-[var(--taj-border)] hover:border-[var(--taj-coral)] cursor-pointer'
                }`}
              >
                <span
                  className={`w-4 h-4 rounded-full border-2 flex items-center justify-center shrink-0 ${
                    effectivePaymentMethod === 'cashfree'
                      ? 'border-[var(--taj-pine)]'
                      : 'border-[var(--taj-ink-muted)]/50'
                  }`}
                >
                  {effectivePaymentMethod === 'cashfree' && (
                    <span className="w-2 h-2 rounded-full bg-[var(--taj-pine)]" />
                  )}
                </span>

                <span className="w-10 h-10 rounded-xl bg-[#EDE9FE] text-[#6D28D9] flex items-center justify-center shrink-0">
                  <CreditCard className="w-5 h-5" />
                </span>

                <div className="flex-1 min-w-0">
                  <div className="flex items-center justify-between gap-2 flex-wrap">
                    <span className="text-[12.5px] font-extrabold text-[var(--taj-ink)]">
                      Online Payment (UPI / Cards)
                    </span>
                    <span
                      className={`text-[9.5px] font-extrabold px-2 py-0.5 rounded-full ${
                        cashfreeStatus.configured
                          ? 'bg-[#EFF6FF] text-[#1D4ED8] border border-[#BFDBFE]'
                          : 'bg-[#FEF3C7] text-[#92400E] border border-[#FDE68A]'
                      }`}
                    >
                      {cashfreeStatus.configured ? 'Instant • Secure' : 'Activating soon'}
                    </span>
                  </div>
                  <p className="text-[10.5px] text-[var(--taj-ink-muted)] mt-0.5">
                    Pay instantly with Google Pay, PhonePe, Paytm, Cards &amp; NetBanking.
                  </p>
                </div>
              </button>
            </div>
          </div>

          {/* 3. Final Order Receipt Summary */}
          <div className="rounded-[20px] bg-[var(--taj-coral-soft)] border border-[var(--taj-coral)]/30 px-4 py-3 space-y-1.5">
            <div className="flex items-center justify-between gap-3 text-[11.5px]">
              <span className="font-semibold text-[var(--taj-ink-muted)] shrink-0">
                Deliver To:
              </span>
              <span
                className="font-extrabold text-[var(--taj-ink)] truncate text-right"
                title={billDeliverTo}
              >
                {billDeliverTo}
              </span>
            </div>
            <div className="flex items-center justify-between gap-3 text-[11.5px]">
              <span className="font-semibold text-[var(--taj-ink-muted)] shrink-0">
                Payment Method:
              </span>
              <span className="font-extrabold text-[var(--taj-coral)] text-right">
                {effectivePaymentMethod === 'cashfree'
                  ? 'Online Payment (UPI / Cards)'
                  : 'Cash on Delivery (COD)'}
              </span>
            </div>
            <div className="flex items-center justify-between gap-2 text-[11px]">
              <span className="text-[var(--taj-ink-muted)] font-medium">
                Delivery Fee{extendedDistanceFee > 0 && deliveryFee > 0 ? ` (Base ₹${baseDeliveryFee} + Ext ₹${extendedDistanceFee})` : ''}:
              </span>
              <span className="font-bold text-[var(--taj-ink)] tabular-nums">
                {deliveryFee === 0 ? 'FREE' : `₹${deliveryFee}`}
              </span>
            </div>
            <div className="pt-2 mt-1 border-t border-dashed border-[var(--taj-coral)]/40 flex items-center justify-between">
              <span className="text-[13px] font-extrabold text-[var(--taj-ink)]">
                Total Amount to Pay:
              </span>
              <span className="text-[18px] font-black text-[var(--taj-ink)] tabular-nums">
                ₹{displayTotal.toFixed(0)}
              </span>
            </div>
          </div>

          {checkoutError && (
            <div className="rounded-2xl bg-[#FEF2F2] border border-[#FECACA] p-3 text-[11.5px] font-semibold text-[#B91C1C]">
              {checkoutError}
            </div>
          )}
        </div>

        {/* Sticky Place Order Footer */}
        <div className="px-4 py-3.5 bg-[var(--taj-surface)] border-t border-[var(--taj-border)] space-y-2 shrink-0">
          <button
            type="button"
            onClick={onPlaceOrder}
            disabled={disableOrderBtn}
            className={`w-full py-3.5 px-5 rounded-full text-[13.5px] font-extrabold flex items-center justify-center gap-2 transition shadow-md ${
              disableOrderBtn
                ? 'bg-[#CBD5E1] text-[#475569] cursor-not-allowed'
                : 'bg-[var(--taj-pine)] hover:bg-[var(--taj-pine-hover)] text-[var(--taj-cta-text)] cursor-pointer active:scale-[0.99]'
            }`}
          >
            {placingOrder ? (
              <>
                <Loader2 className="w-4 h-4 animate-spin" />
                <span>Confirming Order...</span>
              </>
            ) : (
              <>
                <ShoppingBag className="w-4 h-4" />
                <span className="tabular-nums">
                  {isOutOfZone
                    ? `Outside ${maxRadiusKm} km Delivery Zone`
                    : !hasDeliveryPin
                    ? 'Pin Delivery Address First'
                    : effectivePaymentMethod === 'cashfree'
                    ? `Place Order • Pay ₹${displayTotal.toFixed(0)} Online`
                    : `Place Order • ₹${displayTotal.toFixed(0)} (COD)`}
                </span>
                {!disableOrderBtn && <ArrowRight className="w-4 h-4" />}
              </>
            )}
          </button>

          <p className="text-center text-[10.5px] font-semibold text-[var(--taj-ink-muted)] flex items-center justify-center gap-1.5">
            <ShieldCheck className="w-3.5 h-3.5 text-[#16A34A]" />
            <span>100% Hot &amp; Contactless Delivery Guaranteed</span>
          </p>
        </div>
      </div>
    </div>
  );

  if (typeof document !== 'undefined' && document.body) {
    return createPortal(modalNode, document.body);
  }
  return modalNode;
}
