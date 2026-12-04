import React, { useState, useEffect, useMemo } from 'react';
import {
  Minus,
  Plus,
  Trash2,
  MapPin,
  Tag,
  CheckCircle2,
  Flame,
  ChefHat,
  Bike,
  ArrowRight,
  Sparkles,
  AlertTriangle,
  Navigation,
  Phone,
  User,
  Wallet,
  CreditCard,
  Loader2,
} from 'lucide-react';
import {
  RESTAURANT_ANCHOR,
  computeRoadDistanceKm,
  verifyCheckoutCart,
  placeCustomerOrder,
  getCashfreeStatus,
  createCashfreeOrder,
  verifyCashfreePayment,
  olaAutocomplete,
  olaReverseGeocode,
  saveTrackedOrderLookup,
  saveCustomerAddress,
  loadSavedAddresses,
  normalizeOrderFromDb,
  executeTurnstileToken,
} from '../services/dataService';

function sanitizePhone(val) {
  return String(val || '').replace(/\D/g, '').slice(-10);
}

export function CartPage({
  cart,
  selectedBranch,
  storeSettings,
  userName,
  userPhone,
  onUpdatePhone,
  onUpdateCustomerName,
  upsellItems,
  statusMode,
  rushRemainingSeconds,
  openTime,
  onUpdateQty,
  onRemoveItem,
  onQuickAdd,
  onClearCart,
  onBrowseMenu,
  onAwardPoints,
  onOrderCreated,
  onOpenTrack,
}) {
  const [promoCode, setPromoCode] = useState('');
  const [appliedPromo, setAppliedPromo] = useState(null);
  const [promoError, setPromoError] = useState('');
  const [orderPlaced, setOrderPlaced] = useState(false);
  const [orderNumber, setOrderNumber] = useState('');
  const [confirmedMeta, setConfirmedMeta] = useState(null);

  const [customerName, setCustomerName] = useState(() => userName || '');
  const [phoneInput, setPhoneInput] = useState(() => userPhone || '');
  const [deliveryAddress, setDeliveryAddress] = useState(
    () => selectedBranch?.fullAddress || selectedBranch?.label || ''
  );
  const [deliveryCoords, setDeliveryCoords] = useState(() => ({
    lat: Number(selectedBranch?.lat) || RESTAURANT_ANCHOR.lat,
    lng: Number(selectedBranch?.lng) || RESTAURANT_ANCHOR.lng,
  }));
  const [addressQuery, setAddressQuery] = useState('');
  const [addressSuggestions, setAddressSuggestions] = useState([]);
  const [locatingGps, setLocatingGps] = useState(false);

  const [paymentMethod, setPaymentMethod] = useState('cod');
  const [cashfreeStatus, setCashfreeStatus] = useState({ configured: false, env: 'TEST' });
  const [serverQuote, setServerQuote] = useState(null);
  const [checkoutError, setCheckoutError] = useState('');
  const [placingOrder, setPlacingOrder] = useState(false);

  const cleanPhone = sanitizePhone(phoneInput);
  const savedAddresses = useMemo(() => loadSavedAddresses(cleanPhone || 'guest'), [cleanPhone]);

  useEffect(() => {
    getCashfreeStatus().then(setCashfreeStatus).catch(() => {});
  }, []);

  // Verify Cashfree redirect return if present in query params
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const params = new URLSearchParams(window.location.search);
    const cfOrderId = params.get('cf_order_id') || params.get('order_id');
    const isReturn = params.get('cf_return') === '1';
    if (!isReturn || !cfOrderId) return;

    let cancelled = false;
    (async () => {
      try {
        const storedTok = window.sessionStorage.getItem(`smm_cf_tok_${cfOrderId}`) || '';
        const res = await verifyCashfreePayment({ cfOrderId, trackingToken: storedTok });
        if (!cancelled && res?.paid && res?.order) {
          const norm = normalizeOrderFromDb(res.order);
          if (res.trackingToken) {
            saveTrackedOrderLookup(norm.rawId || norm.id, res.trackingToken);
          }
          onOrderCreated?.(norm);
          onClearCart?.();
          setOrderNumber(norm.id);
          setConfirmedMeta({ eta: norm.eta, pickupCode: norm.pickupCode, paymentStatus: norm.paymentStatus });
          setOrderPlaced(true);
          window.history.replaceState({}, '', window.location.pathname);
        }
      } catch {}
    })();
    return () => { cancelled = true; };
  }, []);

  const roadDistanceKm = useMemo(
    () => computeRoadDistanceKm(RESTAURANT_ANCHOR.lat, RESTAURANT_ANCHOR.lng, deliveryCoords.lat, deliveryCoords.lng),
    [deliveryCoords.lat, deliveryCoords.lng]
  );

  const subtotal = useMemo(
    () => cart.reduce((sum, entry) => sum + entry.unitPrice * entry.quantity, 0),
    [cart]
  );
  const freeDeliveryThreshold = Number(storeSettings?.freeDeliveryThreshold) || 349;
  const standardFee = Number(storeSettings?.deliveryFeeStandard) || 35;

  const fallbackDeliveryFee =
    appliedPromo === 'FREETAJ' || subtotal >= freeDeliveryThreshold || subtotal === 0 ? 0 : standardFee;
  const fallbackDiscount = appliedPromo === 'TAJ15' && subtotal >= 299 ? Math.round(subtotal * 0.15) : 0;

  const displaySubtotal = serverQuote ? serverQuote.subtotal : subtotal;
  const displayDeliveryFee = serverQuote ? serverQuote.deliveryFee : fallbackDeliveryFee;
  const displayDiscount = serverQuote ? serverQuote.discount : fallbackDiscount;
  const displayTotal = serverQuote
    ? serverQuote.numericTotal
    : Math.max(0, subtotal + fallbackDeliveryFee - fallbackDiscount);
  const earnedPoints = Math.round(displayTotal / 5);

  const isCheckoutBlocked = statusMode !== 'open';
  const mins = Math.floor(Math.max(0, rushRemainingSeconds) / 60);
  const secs = Math.max(0, rushRemainingSeconds) % 60;

  const buildCheckoutPayload = (codeOverride = undefined) => ({
    items: cart.map((entry) => ({
      id: entry.dish.id,
      name: entry.dish.name,
      price: entry.unitPrice,
      qty: entry.quantity,
      quantity: entry.quantity,
      portionId: entry.portion?.id || null,
      spiceLevel: entry.spiceLevel || null,
      ingredientQuantities: entry.ingredientQuantities || undefined,
      cornerId: entry.dish.cornerId || null,
    })),
    promoCode: (codeOverride !== undefined ? codeOverride : appliedPromo) || '',
    userPhone: cleanPhone || undefined,
    lat: deliveryCoords.lat,
    lng: deliveryCoords.lng,
  });

  // Fetch Ola Maps autocomplete suggestions
  useEffect(() => {
    const q = addressQuery.trim();
    if (q.length < 3) {
      setAddressSuggestions([]);
      return undefined;
    }
    let active = true;
    const t = setTimeout(async () => {
      try {
        const list = await olaAutocomplete(q);
        if (active) setAddressSuggestions(list.slice(0, 5));
      } catch {
        if (active) setAddressSuggestions([]);
      }
    }, 300);
    return () => {
      active = false;
      clearTimeout(t);
    };
  }, [addressQuery]);

  // Clear stale server quote whenever cart or coords change
  useEffect(() => {
    setServerQuote(null);
  }, [cart, deliveryCoords.lat, deliveryCoords.lng]);

  const handleUseCurrentGps = () => {
    if (typeof navigator === 'undefined' || !navigator.geolocation) {
      setCheckoutError('Location access is not supported in this browser.');
      return;
    }
    setLocatingGps(true);
    setCheckoutError('');
    navigator.geolocation.getCurrentPosition(
      async (pos) => {
        const lat = Number(pos.coords.latitude.toFixed(6));
        const lng = Number(pos.coords.longitude.toFixed(6));
        setDeliveryCoords({ lat, lng });
        try {
          const rev = await olaReverseGeocode(lat, lng);
          if (rev?.formattedAddress) {
            setDeliveryAddress(rev.formattedAddress);
          }
        } catch {}
        setLocatingGps(false);
      },
      () => {
        setLocatingGps(false);
        setCheckoutError('Could not read GPS location. Enter address or select a locality below.');
      },
      { enableHighAccuracy: true, timeout: 8000 }
    );
  };

  const handleApplyPromo = async (codeToTry) => {
    const clean = (codeToTry ?? promoCode).trim().toUpperCase();
    if (!clean || cart.length === 0) return;
    setPromoError('');
    setCheckoutError('');
    try {
      const quote = await verifyCheckoutCart(buildCheckoutPayload(clean));
      setServerQuote(quote);
      if (quote.appliedPromo) {
        setAppliedPromo(quote.appliedPromo);
        setPromoCode(quote.appliedPromo);
        setPromoError('');
      } else {
        setAppliedPromo(null);
        setPromoError(
          clean === 'FREETAJ'
            ? 'FREETAJ applies on orders ₹349 or above.'
            : clean === 'TAJ15'
            ? 'TAJ15 applies on orders ₹299 or above.'
            : 'Code not eligible for current basket.'
        );
      }
    } catch (err) {
      setPromoError(err?.message || 'Try code TAJ15 (15% off) or FREETAJ (Free Delivery)');
    }
  };

  const runVerifiedCheckout = async () => {
    const payload = buildCheckoutPayload();
    try {
      return await verifyCheckoutCart(payload);
    } catch (err) {
      if (err?.payload?.challengeRequired) {
        const turnstileToken = await executeTurnstileToken();
        if (!turnstileToken) {
          throw new Error('Security check required for rapid orders. Please try again.', { cause: err });
        }
        const retried = await verifyCheckoutCart({ ...payload, turnstileToken });
        return { ...retried, challengeTurnstileToken: turnstileToken };
      }
      throw err;
    }
  };

  const handlePlaceOrder = async () => {
    if (isCheckoutBlocked || placingOrder) return;
    setCheckoutError('');

    const nameClean = customerName.trim();
    if (nameClean.length < 2) {
      setCheckoutError('Please enter your name for delivery.');
      return;
    }
    if (!/^[6-9]\d{9}$/.test(cleanPhone)) {
      setCheckoutError('Please enter a valid 10-digit Indian mobile number.');
      return;
    }
    const addrClean = deliveryAddress.trim();
    if (addrClean.length < 5) {
      setCheckoutError('Please enter or select your delivery address.');
      return;
    }

    onUpdateCustomerName?.(nameClean);
    onUpdatePhone?.(cleanPhone);

    if (paymentMethod === 'cashfree' && !cashfreeStatus.configured) {
      setCheckoutError('Online UPI / Card payment is activating soon. Please use Cash on Delivery (COD).');
      return;
    }

    setPlacingOrder(true);
    try {
      const quote = await runVerifiedCheckout();
      setServerQuote(quote);

      if (paymentMethod === 'cashfree') {
        const returnUrl = `${window.location.origin}/?cf_return=1&cf_order_id={order_id}`;
        const cfRes = await createCashfreeOrder({
          customerPhone: cleanPhone,
          customerName: nameClean,
          returnUrl,
          checkoutToken: quote.checkoutToken,
          turnstileToken: quote.challengeTurnstileToken || undefined,
          order: {
            customer_name: nameClean,
            customer_phone: cleanPhone,
            address: addrClean,
            address_details: {
              branch: selectedBranch?.id || 'branch-ramanagara',
              lat: deliveryCoords.lat,
              lng: deliveryCoords.lng,
              distanceKm: roadDistanceKm,
            },
          },
        });
        if (cfRes?.cfOrderId && cfRes?.trackingToken) {
          try {
            window.sessionStorage.setItem(`smm_cf_tok_${cfRes.cfOrderId}`, cfRes.trackingToken);
          } catch {}
        }
        if (cfRes?.paymentSessionId) {
          const cfBase = cashfreeStatus.env === 'PRODUCTION'
            ? 'https://payments.cashfree.com/forms'
            : 'https://payments-test.cashfree.com/forms';
          if (cfRes?.paymentUrl) {
            window.location.href = cfRes.paymentUrl;
            return;
          }
          window.location.href = `${cfBase}?session_id=${encodeURIComponent(cfRes.paymentSessionId)}`;
          return;
        }
        throw new Error(cfRes?.message || 'Unable to launch Cashfree payment gateway.');
      }

      if (quote.codBlocked) {
        setCheckoutError(
          `Cash on Delivery is disabled for your number (${quote.codBlockedReason || 'policy limit'}).`
        );
        return;
      }

      const created = await placeCustomerOrder({
        order: {
          customer_name: nameClean,
          customer_phone: cleanPhone,
          address: addrClean,
          items: quote.items,
          total: quote.numericTotal,
          discount: quote.discount,
          deliveryFee: quote.deliveryFee,
          platformFee: quote.platformFee,
          eta: quote.eta,
          address_details: {
            branch: selectedBranch?.id || 'branch-ramanagara',
            lat: deliveryCoords.lat,
            lng: deliveryCoords.lng,
            distanceKm: roadDistanceKm,
          },
        },
        checkoutToken: quote.checkoutToken,
        turnstileToken: quote.challengeTurnstileToken || undefined,
      });

      const rawOrd = created?.order || {};
      const finalId = created?.orderId || rawOrd.id || `TAJ-${Math.floor(5000 + Math.random() * 4999)}`;
      const trackingTok = created?.trackingToken || rawOrd.tracking_token || '';
      if (finalId && trackingTok) {
        saveTrackedOrderLookup(finalId, trackingTok);
      }
      saveCustomerAddress(cleanPhone, {
        label: 'Last Delivery',
        address: addrClean,
        lat: deliveryCoords.lat,
        lng: deliveryCoords.lng,
      });

      const normalizedOrder = normalizeOrderFromDb({
        ...rawOrd,
        id: finalId,
        tracking_token: trackingTok,
        items: quote.items,
        total: quote.numericTotal,
        eta: quote.eta,
        customer_name: nameClean,
        customer_phone: cleanPhone,
        address: addrClean,
      });

      setOrderNumber(normalizedOrder.id);
      setConfirmedMeta({
        eta: quote.eta || normalizedOrder.eta,
        pickupCode: normalizedOrder.pickupCode,
        paymentStatus: normalizedOrder.paymentStatus,
      });
      setOrderPlaced(true);
      onAwardPoints(Math.round(quote.numericTotal / 5));
      onOrderCreated?.(normalizedOrder);
      onClearCart();
    } catch (err) {
      setCheckoutError(err?.message || 'Could not place order. Please review your details and retry.');
    } finally {
      setPlacingOrder(false);
    }
  };

  if (orderPlaced) {
    return (
      <div className="max-w-[560px] mx-auto w-full px-4 md:px-8 py-6 md:py-10 space-y-4 animate-pop-in">
        <div className="taj-surface rounded-[26px] p-6 text-center space-y-4">
          <div className="w-14 h-14 rounded-full bg-[#ECFDF5] text-[#15803D] mx-auto flex items-center justify-center">
            <CheckCircle2 className="w-8 h-8" />
          </div>
          <div>
            <span className="text-[10.5px] font-extrabold uppercase tracking-wider text-[var(--taj-coral)]">
              Order Confirmed • #{orderNumber}
            </span>
            <h2 className="text-[20px] font-extrabold text-[var(--taj-ink)] mt-1">
              SMM Taj Imperia Kitchen Has Your Order!
            </h2>
            <p className="text-[12px] text-[var(--taj-ink-muted)] mt-1">
              Preparing fresh at {selectedBranch?.branch || 'Ramanagara Main Kitchen'}. Arriving in{' '}
              <strong className="text-[var(--taj-ink)]">{confirmedMeta?.eta || selectedBranch?.eta || '20–28 mins'}</strong>.
            </p>
            {confirmedMeta?.pickupCode && (
              <p className="text-[11px] font-bold text-[var(--taj-pine)] mt-1">
                Pickup Code: #{confirmedMeta.pickupCode} • {confirmedMeta.paymentStatus || 'Cash on Delivery'}
              </p>
            )}
          </div>

          <div className="rounded-2xl bg-[var(--taj-coral-soft)] p-3 flex items-center justify-between text-left">
            <div className="flex items-center gap-2">
              <Sparkles className="w-4 h-4 text-[var(--taj-coral)]" />
              <span className="text-[12px] font-bold text-[var(--taj-ink)]">
                Earned +{earnedPoints} Taj Crown Points!
              </span>
            </div>
            <span className="text-[10.5px] font-extrabold text-[var(--taj-pine)]">Credited</span>
          </div>

          <div className="grid grid-cols-3 gap-2">
            {[
              { icon: Flame, title: 'Accepted', sub: 'Active', active: true },
              { icon: ChefHat, title: 'Plating Hot', sub: 'Next', active: false },
              { icon: Bike, title: 'Dispatch', sub: selectedBranch.eta, active: false },
            ].map((step) => (
              <div
                key={step.title}
                className={`rounded-2xl p-2.5 flex flex-col items-center border ${
                  step.active
                    ? 'bg-[var(--taj-coral-soft)] border-[var(--taj-coral)]'
                    : 'bg-[var(--taj-bg)] border-[var(--taj-border)] opacity-75'
                }`}
              >
                <step.icon className="w-4 h-4 text-[var(--taj-pine)]" />
                <span className="text-[10px] font-extrabold text-[var(--taj-ink)] mt-1">
                  {step.title}
                </span>
                <span className="text-[9px] text-[var(--taj-ink-muted)]">{step.sub}</span>
              </div>
            ))}
          </div>

          <div className="grid grid-cols-2 gap-2.5 pt-1">
            <button
              type="button"
              onClick={() => {
                setOrderPlaced(false);
                onOpenTrack();
              }}
              className="py-3 rounded-full bg-[var(--taj-pine)] text-white text-[12px] font-bold cursor-pointer"
            >
              Track Live
            </button>
            <button
              type="button"
              onClick={() => {
                setOrderPlaced(false);
                onBrowseMenu();
              }}
              className="py-3 rounded-full taj-pill text-[var(--taj-ink)] text-[12px] font-bold cursor-pointer"
            >
              Back to Menu
            </button>
          </div>
        </div>
      </div>
    );
  }

  if (cart.length === 0) {
    return (
      <div className="max-w-[520px] mx-auto w-full px-4 md:px-8 py-10 md:py-14 text-center space-y-3 animate-pop-in">
        <div className="taj-surface rounded-[26px] p-7 space-y-3.5">
          <div className="w-14 h-14 rounded-full bg-[var(--taj-coral-soft)] text-[var(--taj-coral)] mx-auto flex items-center justify-center">
            <Flame className="w-7 h-7" />
          </div>
          <h2 className="text-[18px] font-extrabold text-[var(--taj-ink)]">
            Your SMM Taj Imperia Basket Is Empty
          </h2>
          <p className="text-[12px] text-[var(--taj-ink-muted)] leading-relaxed">
            Explore our Royal Shahi Bowls, Harvest Paneer Quinoa, Charcoal Platters &amp; Saffron Tres Leches.
          </p>
          <button
            type="button"
            onClick={onBrowseMenu}
            className="inline-flex items-center gap-1.5 px-5 py-2.5 rounded-full bg-[var(--taj-pine)] text-white text-[12.5px] font-bold shadow-md cursor-pointer"
          >
            <span>Explore Full Menu</span>
            <ArrowRight className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="max-w-[1260px] mx-auto w-full px-3.5 md:px-6 pb-6 md:py-5 animate-pop-in">
      <h2 className="text-[20px] md:text-[24px] font-extrabold text-[var(--taj-ink)] mb-4">
        Your Order Tray
      </h2>

      <div className="space-y-4 lg:space-y-0 lg:grid lg:grid-cols-12 lg:gap-6 lg:items-start">
        {/* Left Column */}
        <div className="space-y-3.5 lg:col-span-7">
          <div className="taj-surface rounded-[20px] p-3.5 flex items-center justify-between gap-2">
            <div className="flex items-center gap-2.5 min-w-0">
              <div className="w-9 h-9 rounded-full bg-[var(--taj-coral-soft)] text-[var(--taj-coral)] flex items-center justify-center shrink-0">
                <MapPin className="w-4 h-4" />
              </div>
              <div className="min-w-0">
                <p className="text-[10.5px] font-semibold text-[var(--taj-ink-muted)]">
                  Delivering from {selectedBranch.branch}
                </p>
                <p className="text-[12.5px] font-extrabold text-[var(--taj-ink)] truncate">
                  {selectedBranch.label}
                </p>
              </div>
            </div>
            <span className="text-[11px] font-extrabold text-[var(--taj-pine)] bg-[var(--taj-coral-soft)] px-2.5 py-1 rounded-full shrink-0">
              {selectedBranch.eta}
            </span>
          </div>

          <div className="space-y-2.5">
            {cart.map((entry) => (
              <div
                key={entry.cartKey}
                className="taj-surface rounded-[20px] p-3 flex items-center gap-3"
              >
                <img
                  src={entry.dish.image}
                  alt={entry.dish.name}
                  className="w-16 h-16 md:w-20 md:h-20 rounded-[14px] object-cover shrink-0"
                />
                <div className="flex-1 min-w-0">
                  <div className="flex items-start justify-between gap-2">
                    <h3 className="text-[13px] md:text-[14px] font-extrabold text-[var(--taj-ink)] leading-tight">
                      {entry.dish.name}
                    </h3>
                    <button
                      type="button"
                      aria-label={`Remove ${entry.dish.name}`}
                      onClick={() => onRemoveItem(entry.cartKey)}
                      className="text-[var(--taj-ink-muted)] hover:text-[#DC2626] p-0.5 cursor-pointer"
                    >
                      <Trash2 className="w-4 h-4" />
                    </button>
                  </div>

                  <p className="text-[10.5px] md:text-[11.5px] text-[var(--taj-ink-muted)] mt-0.5 truncate">
                    {[
                      entry.portion?.label,
                      entry.spiceLevel,
                      entry.addOns?.length ? `+${entry.addOns.length} extra` : null,
                    ]
                      .filter(Boolean)
                      .join(' • ')}
                  </p>

                  <div className="mt-2 flex items-center justify-between">
                    <span className="text-[13.5px] font-black text-[var(--taj-ink)] tabular-nums">
                      ₹{(entry.unitPrice * entry.quantity).toFixed(0)}
                    </span>

                    <div className="flex items-center gap-1.5 bg-[var(--taj-bg)] border border-[var(--taj-border)] rounded-full px-1.5 py-0.5">
                      <button
                        type="button"
                        onClick={() => onUpdateQty(entry.cartKey, -1)}
                        className="w-6 h-6 rounded-full bg-[var(--taj-surface)] text-[var(--taj-ink)] flex items-center justify-center shadow-xs cursor-pointer"
                      >
                        <Minus className="w-3 h-3" />
                      </button>
                      <span className="w-4 text-center text-[11.5px] font-extrabold tabular-nums">
                        {entry.quantity}
                      </span>
                      <button
                        type="button"
                        onClick={() => onUpdateQty(entry.cartKey, 1)}
                        className="w-6 h-6 rounded-full bg-[var(--taj-pine)] text-white flex items-center justify-center shadow-xs cursor-pointer"
                      >
                        <Plus className="w-3 h-3" />
                      </button>
                    </div>
                  </div>
                </div>
              </div>
            ))}
          </div>

          {upsellItems?.length > 0 && (
            <div className="space-y-2 pt-1">
              <p className="text-[11px] font-extrabold uppercase tracking-wider text-[var(--taj-ink-muted)]">
                Complete Your Meal
              </p>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                {upsellItems.map((item) => (
                  <div
                    key={item.id}
                    className="taj-surface rounded-[18px] p-2.5 flex items-center justify-between gap-2.5"
                  >
                    <div className="flex items-center gap-2.5 min-w-0">
                      <img
                        src={item.image}
                        alt={item.name}
                        className="w-11 h-11 rounded-xl object-cover shrink-0"
                      />
                      <div className="min-w-0">
                        <p className="text-[11.5px] font-bold text-[var(--taj-ink)] truncate">
                          {item.name}
                        </p>
                        <p className="text-[11px] font-extrabold text-[var(--taj-coral)] tabular-nums">
                          ₹{item.price}
                        </p>
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => onQuickAdd(item)}
                      className="px-3 py-1.5 rounded-full bg-[var(--taj-pine)] text-white text-[11px] font-bold shrink-0 cursor-pointer"
                    >
                      + Add
                    </button>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>

        {/* Right Column: Delivery Details + Promo + Payment + Bill Summary */}
        <div className="space-y-3.5 lg:col-span-5">
          <div className="taj-surface rounded-[22px] p-4 space-y-3">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <MapPin className="w-4 h-4 text-[var(--taj-coral)]" />
                <span className="text-[12.5px] font-extrabold text-[var(--taj-ink)]">
                  Delivery &amp; Contact Details
                </span>
              </div>
              <button
                type="button"
                onClick={handleUseCurrentGps}
                disabled={locatingGps}
                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full taj-pill text-[10.5px] font-bold text-[var(--taj-pine)] cursor-pointer disabled:opacity-60"
              >
                <Navigation className="w-3 h-3" />
                <span>{locatingGps ? 'Locating...' : 'GPS Pin'}</span>
              </button>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
              <div className="relative">
                <User className="w-3.5 h-3.5 text-[var(--taj-ink-muted)] absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  value={customerName}
                  onChange={(e) => setCustomerName(e.target.value)}
                  placeholder="Your Full Name"
                  className="w-full pl-8 pr-3 py-2 rounded-full bg-[var(--taj-bg)] border border-[var(--taj-border)] text-[12px] font-semibold text-[var(--taj-ink)] focus:outline-none focus:border-[var(--taj-pine)]"
                />
              </div>
              <div className="relative">
                <Phone className="w-3.5 h-3.5 text-[var(--taj-ink-muted)] absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  type="tel"
                  inputMode="numeric"
                  value={phoneInput}
                  onChange={(e) => setPhoneInput(e.target.value)}
                  placeholder="10-digit Mobile"
                  className="w-full pl-8 pr-3 py-2 rounded-full bg-[var(--taj-bg)] border border-[var(--taj-border)] text-[12px] font-semibold text-[var(--taj-ink)] focus:outline-none focus:border-[var(--taj-pine)]"
                />
              </div>
            </div>

            <div className="space-y-1.5 relative">
              <input
                type="text"
                value={deliveryAddress}
                onChange={(e) => {
                  setDeliveryAddress(e.target.value);
                  setAddressQuery(e.target.value);
                }}
                placeholder="House / Street / Landmark in Ramanagara"
                className="w-full px-3.5 py-2 rounded-full bg-[var(--taj-bg)] border border-[var(--taj-border)] text-[12px] font-semibold text-[var(--taj-ink)] focus:outline-none focus:border-[var(--taj-pine)]"
              />
              {addressSuggestions.length > 0 && (
                <div className="rounded-2xl bg-[var(--taj-surface)] border border-[var(--taj-border)] shadow-lg overflow-hidden divide-y divide-[var(--taj-border)]">
                  {addressSuggestions.map((sug, idx) => (
                    <button
                      key={sug.place_id || idx}
                      type="button"
                      onClick={() => {
                        setDeliveryAddress(sug.description || deliveryAddress);
                        setAddressQuery('');
                        setAddressSuggestions([]);
                        const lat = Number(sug.geometry?.location?.lat);
                        const lng = Number(sug.geometry?.location?.lng);
                        if (Number.isFinite(lat) && Number.isFinite(lng)) {
                          setDeliveryCoords({ lat, lng });
                        }
                      }}
                      className="w-full px-3 py-2 text-left text-[11px] font-semibold text-[var(--taj-ink)] hover:bg-[var(--taj-surface-soft)] cursor-pointer"
                    >
                      {sug.description}
                    </button>
                  ))}
                </div>
              )}
              {savedAddresses.length > 0 && (
                <div className="flex flex-wrap gap-1.5 pt-0.5">
                  {savedAddresses.slice(0, 3).map((saved) => (
                    <button
                      key={saved.id}
                      type="button"
                      onClick={() => {
                        setDeliveryAddress(saved.address);
                        if (Number.isFinite(saved.lat) && Number.isFinite(saved.lng)) {
                          setDeliveryCoords({ lat: saved.lat, lng: saved.lng });
                        }
                      }}
                      className="px-2.5 py-1 rounded-full taj-pill text-[10px] font-bold text-[var(--taj-ink-muted)] hover:text-[var(--taj-ink)] cursor-pointer truncate max-w-[180px]"
                    >
                      📍 {saved.address}
                    </button>
                  ))}
                </div>
              )}
              <p className="text-[10.5px] font-semibold text-[var(--taj-ink-muted)]">
                Est. distance from SMM Taj Kitchen: <strong className="text-[var(--taj-ink)]">{roadDistanceKm} km</strong>
              </p>
            </div>

            <div className="pt-1 space-y-1.5">
              <span className="text-[11px] font-extrabold uppercase tracking-wider text-[var(--taj-ink-muted)]">
                Payment Method
              </span>
              <div className="grid grid-cols-2 gap-2">
                <button
                  type="button"
                  onClick={() => setPaymentMethod('cod')}
                  disabled={Boolean(serverQuote?.codBlocked)}
                  className={`px-3 py-2 rounded-2xl border text-left transition cursor-pointer ${
                    paymentMethod === 'cod'
                      ? 'bg-[var(--taj-coral-soft)] border-[var(--taj-pine)]'
                      : 'bg-[var(--taj-bg)] border-[var(--taj-border)]'
                  } disabled:opacity-50`}
                >
                  <div className="flex items-center gap-1.5 text-[11.5px] font-extrabold text-[var(--taj-ink)]">
                    <Wallet className="w-3.5 h-3.5 text-[var(--taj-pine)]" />
                    <span>Cash / UPI on Delivery</span>
                  </div>
                  <p className="text-[9.5px] text-[var(--taj-ink-muted)] mt-0.5">
                    {serverQuote?.codBlocked ? 'Blocked for account' : 'Pay at doorstep'}
                  </p>
                </button>

                <button
                  type="button"
                  onClick={() => setPaymentMethod('cashfree')}
                  className={`px-3 py-2 rounded-2xl border text-left transition cursor-pointer ${
                    paymentMethod === 'cashfree'
                      ? 'bg-[var(--taj-coral-soft)] border-[var(--taj-pine)]'
                      : 'bg-[var(--taj-bg)] border-[var(--taj-border)]'
                  }`}
                >
                  <div className="flex items-center gap-1.5 text-[11.5px] font-extrabold text-[var(--taj-ink)]">
                    <CreditCard className="w-3.5 h-3.5 text-[var(--taj-coral)]" />
                    <span>Online UPI / Card</span>
                  </div>
                  <p className="text-[9.5px] text-[var(--taj-ink-muted)] mt-0.5">
                    {cashfreeStatus.configured ? 'Cashfree Instant' : 'Activating soon'}
                  </p>
                </button>
              </div>
            </div>
          </div>

          <div className="taj-surface rounded-[22px] p-4 space-y-3">
            <div className="flex items-center gap-2">
              <Tag className="w-4 h-4 text-[var(--taj-coral)]" />
              <span className="text-[12.5px] font-extrabold text-[var(--taj-ink)]">
                Apply Offer Code
              </span>
            </div>

            <div className="flex gap-2">
              <input
                type="text"
                value={promoCode}
                onChange={(e) => setPromoCode(e.target.value)}
                placeholder="Enter TAJ15 or FREETAJ"
                className="flex-1 px-3.5 py-2 rounded-full bg-[var(--taj-bg)] border border-[var(--taj-border)] text-[12px] font-bold uppercase focus:outline-none"
              />
              <button
                type="button"
                onClick={() => handleApplyPromo()}
                className="px-4 py-2 rounded-full bg-[var(--taj-pine)] text-white text-[11.5px] font-bold cursor-pointer"
              >
                Apply
              </button>
            </div>

            {appliedPromo && (
              <p className="text-[11px] font-bold text-[#15803D]">
                ✓ Code {appliedPromo} applied cleanly!
              </p>
            )}
            {promoError && <p className="text-[11px] font-semibold text-[#DC2626]">{promoError}</p>}

            <div className="border-t border-[var(--taj-border)] pt-3 space-y-1.5 text-[12px]">
              <div className="flex justify-between text-[var(--taj-ink-muted)]">
                <span>Item Subtotal</span>
                <span className="font-bold text-[var(--taj-ink)] tabular-nums">₹{displaySubtotal.toFixed(0)}</span>
              </div>
              <div className="flex justify-between text-[var(--taj-ink-muted)]">
                <span>Kitchen Packaging &amp; Delivery</span>
                <span className="font-bold text-[var(--taj-ink)] tabular-nums">
                  {displayDeliveryFee === 0 ? 'FREE' : `₹${displayDeliveryFee}`}
                </span>
              </div>
              {displayDiscount > 0 && (
                <div className="flex justify-between text-[#15803D]">
                  <span>Promo Discount ({appliedPromo || serverQuote?.appliedDeal?.code || 'Offer'})</span>
                  <span className="font-bold tabular-nums">-₹{displayDiscount}</span>
                </div>
              )}
              <div className="flex justify-between pt-2 border-t border-[var(--taj-border)] text-[15px] font-black text-[var(--taj-ink)]">
                <span>Total Payable</span>
                <span className="tabular-nums">₹{displayTotal.toFixed(0)}</span>
              </div>
            </div>

            {checkoutError && (
              <div className="rounded-2xl bg-[#FEF2F2] border border-[#FECACA] p-3 text-[11.5px] font-semibold text-[#B91C1C]">
                {checkoutError}
              </div>
            )}

            {isCheckoutBlocked && (
              <div className="rounded-2xl bg-[#FFFBEB] border border-[#F59E0B]/35 p-3 flex items-start gap-2.5 text-[#92400E]">
                <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
                <div className="text-[11px] leading-snug">
                  <p className="font-extrabold">
                    {statusMode === 'rush'
                      ? `High Kitchen Rush — Resumes in ${mins}m ${secs}s`
                      : `Kitchen Currently Closed (Opens ${openTime})`}
                  </p>
                  <p className="opacity-90 mt-0.5">
                    Your basket stays saved. Checkout unlocks automatically once kitchen resumes.
                  </p>
                </div>
              </div>
            )}

            <button
              type="button"
              onClick={handlePlaceOrder}
              disabled={isCheckoutBlocked || placingOrder}
              className={`w-full py-3.5 rounded-full text-[13px] font-extrabold flex items-center justify-center gap-2 transition shadow-md ${
                isCheckoutBlocked || placingOrder
                  ? 'bg-[#CBD5E1] text-[#475569] cursor-not-allowed'
                  : 'bg-[var(--taj-pine)] hover:bg-[var(--taj-pine-hover)] text-white cursor-pointer active:scale-98'
              }`}
            >
              {placingOrder ? (
                <>
                  <Loader2 className="w-4 h-4 animate-spin" />
                  <span>Confirming Order...</span>
                </>
              ) : (
                <>
                  <span>
                    {statusMode === 'rush'
                      ? `⏸️ Rush Paused (${mins}m ${String(secs).padStart(2, '0')}s left)`
                      : statusMode === 'closed'
                      ? `🌙 Reopens at ${openTime}`
                      : `Place Order • ₹${displayTotal.toFixed(0)}`}
                  </span>
                  {!isCheckoutBlocked && <ArrowRight className="w-4 h-4" />}
                </>
              )}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
