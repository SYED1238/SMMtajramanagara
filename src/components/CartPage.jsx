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
  Map as MapIcon,
  BookmarkCheck,
} from 'lucide-react';
import {
  RESTAURANT_ANCHOR,
  computeRoadDistanceKm,
  evaluateCornerAwareCheckout,
  verifyCheckoutCart,
  checkCodEligibility,
  placeCustomerOrder,
  getCashfreeStatus,
  createCashfreeOrder,
  launchCashfreeCheckout,
  olaAutocomplete,
  olaReverseGeocode,
  saveTrackedOrderLookup,
  normalizeOrderFromDb,
  executeTurnstileToken,
} from '../services/dataService';
import { DeliveryMapPicker } from './DeliveryMapPicker';
import { DishImage } from './DishImage';

function sanitizePhone(val) {
  return String(val || '').replace(/\D/g, '').slice(-10);
}

export function CartPage({
  cart,
  selectedBranch,
  storeSettings,
  corners = [],
  authUser = null,
  userName,
  userPhone,
  savedAddresses = [],
  selectedAddress = null,
  onSaveAddress,
  onSelectAddress,
  activeOrdersCount = 0,
  includeCutlery = true,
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
  onOrderCreated,
  onOpenTrack,
}) {
  const [promoCode, setPromoCode] = useState(() => {
    try {
      const pending = localStorage.getItem('smm-taj-pending-promo');
      return pending || '';
    } catch {
      return '';
    }
  });
  const [appliedPromo, setAppliedPromo] = useState(() => {
    try {
      const pending = localStorage.getItem('smm-taj-pending-promo');
      if (pending) {
        localStorage.removeItem('smm-taj-pending-promo');
        return pending;
      }
    } catch {}
    return null;
  });
  const [promoError, setPromoError] = useState('');
  const [orderPlaced, setOrderPlaced] = useState(false);
  const [orderNumber, setOrderNumber] = useState('');
  const [confirmedMeta, setConfirmedMeta] = useState(null);

  const [customerName, setCustomerName] = useState(() =>
    userName && userName !== 'Guest' ? userName : ''
  );
  const [phoneInput, setPhoneInput] = useState(() => userPhone || '');
  const [deliveryAddress, setDeliveryAddress] = useState(
    () => selectedAddress?.address || ''
  );
  const [deliveryCoords, setDeliveryCoords] = useState(() => {
    if (selectedAddress && Number.isFinite(Number(selectedAddress.lat)) && Number.isFinite(Number(selectedAddress.lng))) {
      return { lat: Number(selectedAddress.lat), lng: Number(selectedAddress.lng) };
    }
    return { lat: null, lng: null };
  });
  const [addressQuery, setAddressQuery] = useState('');
  const [addressSuggestions, setAddressSuggestions] = useState([]);
  const [locatingGps, setLocatingGps] = useState(false);
  const [showMapPicker, setShowMapPicker] = useState(false);
  const [addressSavedJustNow, setAddressSavedJustNow] = useState(false);

  const [paymentMethod, setPaymentMethod] = useState('cod');
  const [cashfreeStatus, setCashfreeStatus] = useState({ configured: false, env: 'TEST' });
  const [codEligibility, setCodEligibility] = useState({ blocked: false, reason: null });
  const [checkoutError, setCheckoutError] = useState('');
  const [placingOrder, setPlacingOrder] = useState(false);
  const [deliveryNote, setDeliveryNote] = useState('');

  const cleanPhone = sanitizePhone(phoneInput);

  // Sync profile name/phone if user signed in after opening tab
  useEffect(() => {
    if (!customerName && userName && userName !== 'Guest') {
      setCustomerName(userName);
    }
  }, [userName]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!phoneInput && userPhone) {
      setPhoneInput(userPhone);
    }
  }, [userPhone]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!deliveryAddress && selectedAddress?.address) {
      setDeliveryAddress(selectedAddress.address);
      if (Number.isFinite(Number(selectedAddress.lat)) && Number.isFinite(Number(selectedAddress.lng))) {
        setDeliveryCoords({ lat: Number(selectedAddress.lat), lng: Number(selectedAddress.lng) });
      }
    }
  }, [selectedAddress]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    getCashfreeStatus().then(setCashfreeStatus).catch(() => {});
  }, []);

  // Check live COD blocklist status when valid 10-digit phone is entered
  useEffect(() => {
    if (!/^[6-9]\d{9}$/.test(cleanPhone)) {
      setCodEligibility({ blocked: false, reason: null });
      return undefined;
    }
    let active = true;
    checkCodEligibility({ phone: cleanPhone, userId: authUser?.id || undefined })
      .then((res) => {
        if (!active) return;
        setCodEligibility({
          blocked: Boolean(res?.codBlocked),
          reason: res?.reason || null,
        });
      })
      .catch(() => {});
    return () => { active = false; };
  }, [cleanPhone, authUser?.id]);

  const hasDeliveryPin =
    Number.isFinite(Number(deliveryCoords.lat)) &&
    Number.isFinite(Number(deliveryCoords.lng)) &&
    (Number(deliveryCoords.lat) !== 0 || Number(deliveryCoords.lng) !== 0);

  const storeLat = Number(selectedBranch?.lat) || RESTAURANT_ANCHOR.lat;
  const storeLng = Number(selectedBranch?.lng) || RESTAURANT_ANCHOR.lng;
  const maxRadiusKm = Number(storeSettings?.deliveryRadiusKm || selectedBranch?.deliveryRadiusKm || 7);

  const roadDistanceKm = useMemo(() => {
    if (!hasDeliveryPin) return null;
    return computeRoadDistanceKm(storeLat, storeLng, deliveryCoords.lat, deliveryCoords.lng);
  }, [hasDeliveryPin, storeLat, storeLng, deliveryCoords.lat, deliveryCoords.lng]);

  const isOutOfZone = hasDeliveryPin && roadDistanceKm !== null && roadDistanceKm > maxRadiusKm;

  const cornersMap = useMemo(() => {
    const map = new Map();
    for (const c of corners) {
      if (c?.id) map.set(String(c.id).trim().toLowerCase(), c);
    }
    return map;
  }, [corners]);

  const quotePreview = useMemo(() => {
    const itemsForEval = cart.map((entry) => ({
      id: entry.dish.id,
      name: entry.dish.name,
      price: entry.unitPrice,
      quantity: entry.quantity,
      total: entry.unitPrice * entry.quantity,
      cornerId: entry.dish.cornerId || null,
      cornerType: entry.dish.cornerType || null,
      cornerPrice: entry.dish.cornerPrice ?? undefined,
      ownerMarkup: entry.dish.ownerMarkup ?? 0,
    }));
    return evaluateCornerAwareCheckout({
      verifiedItems: itemsForEval,
      cornersMap,
      storeSettings,
      activePromo: appliedPromo,
      roadDistFromAnchor: hasDeliveryPin ? roadDistanceKm : null,
      customerCoords: hasDeliveryPin ? deliveryCoords : null,
    });
  }, [cart, cornersMap, storeSettings, appliedPromo, hasDeliveryPin, roadDistanceKm, deliveryCoords]);

  const platformFee = useMemo(() => {
    const raw = Number(storeSettings?.platformFee);
    return Number.isFinite(raw) && raw > 0 ? Math.round(raw) : 0;
  }, [storeSettings?.platformFee]);

  const displaySubtotal = quotePreview.subtotal;
  const displayDeliveryFee = cart.length === 0 ? 0 : quotePreview.deliveryFee;
  const displayDiscount = quotePreview.discount;
  const displayTotal = cart.length === 0
    ? 0
    : Math.max(0, displaySubtotal - displayDiscount + displayDeliveryFee + platformFee);

  const maxActiveLimit = Number(storeSettings?.maxActiveOrdersPerCustomer) || 0;
  const isActiveOrdersLimitReached = maxActiveLimit > 0 && activeOrdersCount >= maxActiveLimit;

  const hasUnavailableCartItems = cart.some((e) => e.dish?.inStockNow === false);
  const minOrderValue = Number(storeSettings?.minOrderValue || storeSettings?.minOrder) || 0;
  const belowMinOrder = minOrderValue > 0 && displaySubtotal < minOrderValue;

  const activeOfferCode = String(storeSettings?.offerCode || storeSettings?.offerPromoCode || 'TAJ15').trim().toUpperCase();
  const freeDelivCode = String(storeSettings?.freeDeliveryPromoCode || 'FREETAJ').trim().toUpperCase();

  const isCheckoutBlocked = statusMode !== 'open' || isActiveOrdersLimitReached || hasUnavailableCartItems || belowMinOrder;
  const mins = Math.floor(Math.max(0, rushRemainingSeconds) / 60);
  const secs = Math.max(0, rushRemainingSeconds) % 60;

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

  const handlePinCoordsPicked = async ({ lat, lng }) => {
    setDeliveryCoords({ lat, lng });
    setCheckoutError('');
    try {
      const rev = await olaReverseGeocode(lat, lng);
      if (rev?.formattedAddress) {
        setDeliveryAddress(rev.formattedAddress);
      }
    } catch {}
  };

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
        setShowMapPicker(true);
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
        setShowMapPicker(true);
        setCheckoutError('Could not read GPS. Pick your address from search or tap the map.');
      },
      { enableHighAccuracy: true, timeout: 8000 }
    );
  };

  const handleSaveCurrentAddress = async () => {
    if (!deliveryAddress.trim() || !hasDeliveryPin || !onSaveAddress) return;
    await onSaveAddress({
      label: 'Saved Pin',
      address: deliveryAddress.trim(),
      lat: deliveryCoords.lat,
      lng: deliveryCoords.lng,
      phone: cleanPhone,
      name: customerName.trim(),
    });
    setAddressSavedJustNow(true);
    setTimeout(() => setAddressSavedJustNow(false), 2000);
  };

  const handleApplyPromo = (codeToTry) => {
    const clean = (codeToTry ?? promoCode).trim().toUpperCase();
    if (!clean || cart.length === 0) return;
    setPromoError('');
    setCheckoutError('');

    const evalRes = evaluateCornerAwareCheckout({
      verifiedItems: cart.map((entry) => ({
        id: entry.dish.id,
        name: entry.dish.name,
        price: entry.unitPrice,
        quantity: entry.quantity,
        total: entry.unitPrice * entry.quantity,
        cornerId: entry.dish.cornerId || null,
        cornerType: entry.dish.cornerType || null,
      })),
      cornersMap,
      storeSettings,
      activePromo: clean,
      roadDistFromAnchor: hasDeliveryPin ? roadDistanceKm : null,
      customerCoords: hasDeliveryPin ? deliveryCoords : null,
    });

    if (evalRes.appliedPromo) {
      setAppliedPromo(evalRes.appliedPromo);
      setPromoCode(evalRes.appliedPromo);
      setPromoError('');
    } else {
      setAppliedPromo(null);
      if (clean === freeDelivCode) {
        setPromoError(`${freeDelivCode} applies on orders ₹${storeSettings?.freeDeliveryPromoMinOrder || 349}+`);
      } else if (clean === activeOfferCode) {
        setPromoError(`${activeOfferCode} applies on orders ₹${storeSettings?.offerMinOrder || 299}+`);
      } else {
        setPromoError('Offer code is not active or minimum order not met.');
      }
    }
  };

  const buildCheckoutPayload = () => ({
    items: cart.map((entry) => ({
      id: entry.dish.id,
      name: entry.dish.name,
      price: entry.unitPrice,
      qty: entry.quantity,
      quantity: entry.quantity,
      portionId: entry.portion?.id || null,
      spiceLevel: entry.spiceLevel || null,
      ingredientQuantities: entry.ingredientQuantities || undefined,
      instructions: deliveryNote.trim() || (!includeCutlery ? 'No cutlery requested' : undefined),
      cornerId: entry.dish.cornerId || null,
    })),
    promoCode: appliedPromo || '',
    userPhone: cleanPhone || undefined,
    userId: authUser?.id || undefined,
    lat: deliveryCoords.lat,
    lng: deliveryCoords.lng,
  });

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
    if (!hasDeliveryPin) {
      setShowMapPicker(true);
      setCheckoutError('Please tap GPS Pin, pick an address suggestion, or drop a pin on the map.');
      return;
    }
    if (isOutOfZone) {
      setCheckoutError(`Your pin is ${roadDistanceKm} km away (max delivery radius is ${maxRadiusKm} km).`);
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

      // Save customer's delivery address cleanly to backend/local storage
      if (onSaveAddress) {
        onSaveAddress({
          id: selectedAddress?.lat === deliveryCoords.lat && selectedAddress?.lng === deliveryCoords.lng
            ? selectedAddress.id
            : undefined,
          label: selectedAddress?.label || 'Delivery Pin',
          address: addrClean,
          lat: deliveryCoords.lat,
          lng: deliveryCoords.lng,
          phone: cleanPhone,
          name: nameClean,
        }).catch(() => {});
      }

      if (paymentMethod === 'cashfree') {
        const clientOrderId = `#TAJ-${Math.floor(100000 + Math.random() * 900000)}`;
        const returnUrl = `${window.location.origin}/?cf_return=1&cf_order_id={order_id}`;
        const cfRes = await createCashfreeOrder({
          orderId: clientOrderId,
          customerPhone: cleanPhone,
          customerName: nameClean,
          customerEmail: authUser?.email || undefined,
          returnUrl,
          checkoutToken: quote.checkoutToken,
          turnstileToken: quote.challengeTurnstileToken || undefined,
          order: {
            customer_name: nameClean,
            customer_phone: cleanPhone,
            customer_email: authUser?.email || null,
            user_id: authUser?.id || null,
            delivery_address: addrClean,
            lat: deliveryCoords.lat,
            lng: deliveryCoords.lng,
            address_details: {
              branch: selectedBranch?.id || 'branch-ramanagara',
              lat: deliveryCoords.lat,
              lng: deliveryCoords.lng,
              distanceKm: roadDistanceKm,
              includeCutlery,
              deliveryNote: deliveryNote.trim() || undefined,
            },
          },
        });
        if (cfRes?.cfOrderId && cfRes?.trackingToken) {
          try {
            window.sessionStorage.setItem(`smm_cf_tok_${cfRes.cfOrderId}`, cfRes.trackingToken);
          } catch {}
        }
        if (cfRes?.orderId && cfRes?.trackingToken) {
          saveTrackedOrderLookup(cfRes.orderId, cfRes.trackingToken);
        }
        await launchCashfreeCheckout({
          paymentSessionId: cfRes?.paymentSessionId,
          env: cashfreeStatus.env,
          paymentUrl: cfRes?.paymentUrl,
        });
        return;
      }

      if (quote.codBlocked || codEligibility.blocked) {
        setCheckoutError(
          `Cash on Delivery is disabled for your number (${quote.codBlockedReason || codEligibility.reason || 'policy limit'}).`
        );
        return;
      }

      const created = await placeCustomerOrder({
        order: {
          customer_name: nameClean,
          customer_phone: cleanPhone,
          customer_email: authUser?.email || null,
          user_id: authUser?.id || null,
          delivery_address: addrClean,
          lat: deliveryCoords.lat,
          lng: deliveryCoords.lng,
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
            includeCutlery,
            deliveryNote: deliveryNote.trim() || undefined,
          },
        },
        checkoutToken: quote.checkoutToken,
        turnstileToken: quote.challengeTurnstileToken || undefined,
      });

      const rawOrd = created?.order || {};
      const finalId = created?.orderId || rawOrd.id;
      const trackingTok = created?.trackingToken || rawOrd.tracking_token || '';
      if (finalId && trackingTok) {
        saveTrackedOrderLookup(finalId, trackingTok);
      }

      const normalizedOrder = normalizeOrderFromDb({
        ...rawOrd,
        id: finalId,
        tracking_token: trackingTok,
        items: quote.items,
        total: quote.numericTotal,
        eta: quote.eta,
        customer_name: nameClean,
        customer_phone: cleanPhone,
        customer_email: authUser?.email || null,
        user_id: authUser?.id || null,
        delivery_address: addrClean,
      });

      setOrderNumber(normalizedOrder.id);
      setConfirmedMeta({
        eta: quote.eta || normalizedOrder.eta,
        pickupCode: normalizedOrder.pickupCode,
        paymentStatus: normalizedOrder.paymentStatus,
        earnedPoints: Math.round(quote.numericTotal / 5),
      });
      setOrderPlaced(true);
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
              <strong className="text-[var(--taj-ink)]">{confirmedMeta?.eta || selectedBranch?.eta}</strong>.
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
                +{confirmedMeta?.earnedPoints || 0} Taj Crown Points upon delivery
              </span>
            </div>
            <span className="text-[10.5px] font-extrabold text-[var(--taj-pine)]">Pending</span>
          </div>

          <div className="grid grid-cols-3 gap-2">
            {[
              { icon: Flame, title: 'Accepted', sub: 'Active', active: true },
              { icon: ChefHat, title: 'Plating Hot', sub: 'Next', active: false },
              { icon: Bike, title: 'Dispatch', sub: confirmedMeta?.eta || selectedBranch.eta, active: false },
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
            Explore fresh dishes, bowls, charcoal platters &amp; biryani straight from our live kitchen.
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
                  Preparing at {selectedBranch.branch}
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
            {cart.map((entry) => {
              const itemUnavailable = entry.dish?.inStockNow === false;
              return (
                <div
                  key={entry.cartKey}
                  className={`taj-surface rounded-[20px] p-3 flex items-center gap-3 ${itemUnavailable ? 'border-[#DC2626]/40 bg-[#FEF2F2]/40' : ''}`}
                >
                  <div className="w-16 h-16 md:w-20 md:h-20 rounded-[14px] overflow-hidden shrink-0">
                    <DishImage
                      src={entry.dish.image}
                      alt={entry.dish.name}
                      tint={entry.dish.tint}
                      iconClassName="w-5 h-5 text-[var(--taj-ink-muted)]/60"
                      className="w-full h-full object-cover"
                    />
                  </div>
                  <div className="flex-1 min-w-0">
                    <div className="flex items-start justify-between gap-2">
                      <div>
                        <h3 className="text-[13px] md:text-[14px] font-extrabold text-[var(--taj-ink)] leading-tight">
                          {entry.dish.name}
                        </h3>
                        {itemUnavailable && (
                          <span className="inline-block text-[10px] font-extrabold text-[#DC2626] mt-0.5">
                            {entry.dish.stockReason || 'Currently out of stock'} — remove to checkout
                          </span>
                        )}
                      </div>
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
                          disabled={itemUnavailable}
                          className="w-6 h-6 rounded-full bg-[var(--taj-pine)] text-white flex items-center justify-center shadow-xs cursor-pointer disabled:opacity-40"
                        >
                          <Plus className="w-3 h-3" />
                        </button>
                      </div>
                    </div>
                  </div>
                </div>
              );
            })}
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
                      <div className="w-11 h-11 rounded-xl overflow-hidden shrink-0">
                        <DishImage
                          src={item.image}
                          alt={item.name}
                          tint={item.tint}
                          iconClassName="w-4 h-4 text-[var(--taj-ink-muted)]/60"
                          className="w-full h-full object-cover"
                        />
                      </div>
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

        {/* Right Column: Delivery Details + Map + Promo + Payment + Bill Summary */}
        <div className="space-y-3.5 lg:col-span-5">
          <div className="taj-surface rounded-[22px] p-4 space-y-3">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <MapPin className="w-4 h-4 text-[var(--taj-coral)]" />
                <span className="text-[12.5px] font-extrabold text-[var(--taj-ink)]">
                  Delivery &amp; Contact Details
                </span>
              </div>
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => setShowMapPicker((v) => !v)}
                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full taj-pill text-[10.5px] font-bold text-[var(--taj-ink)] cursor-pointer"
                >
                  <MapIcon className="w-3 h-3 text-[var(--taj-coral)]" />
                  <span>{showMapPicker ? 'Hide Map' : 'Map Pin'}</span>
                </button>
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
                placeholder="Search street, area or landmark in Ramanagara..."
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
                          setShowMapPicker(true);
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
                  {savedAddresses.slice(0, 4).map((saved) => (
                    <button
                      key={saved.id}
                      type="button"
                      onClick={() => {
                        onSelectAddress?.(saved);
                        setDeliveryAddress(saved.address);
                        if (Number.isFinite(saved.lat) && Number.isFinite(saved.lng)) {
                          setDeliveryCoords({ lat: saved.lat, lng: saved.lng });
                        }
                      }}
                      className={`px-2.5 py-1 rounded-full text-[10px] font-bold cursor-pointer truncate max-w-[190px] border ${
                        selectedAddress?.id === saved.id
                          ? 'bg-[var(--taj-coral-soft)] border-[var(--taj-pine)] text-[var(--taj-ink)]'
                          : 'taj-pill text-[var(--taj-ink-muted)] hover:text-[var(--taj-ink)]'
                      }`}
                    >
                      📍 {saved.label ? `${saved.label}: ` : ''}{saved.address}
                    </button>
                  ))}
                </div>
              )}

              {showMapPicker && (
                <div className="pt-1">
                  <DeliveryMapPicker
                    storeLat={storeLat}
                    storeLng={storeLng}
                    radiusKm={maxRadiusKm}
                    lat={deliveryCoords.lat}
                    lng={deliveryCoords.lng}
                    onPickCoords={handlePinCoordsPicked}
                  />
                </div>
              )}

              <div className="flex items-center justify-between gap-2 pt-0.5">
                {hasDeliveryPin ? (
                  <p className={`text-[10.5px] font-bold ${isOutOfZone ? 'text-[#DC2626]' : 'text-[#15803D]'}`}>
                    {isOutOfZone
                      ? `⚠️ ${roadDistanceKm} km away — outside ${maxRadiusKm} km delivery zone`
                      : `✓ ${roadDistanceKm} km from SMM Taj Kitchen • Deliverable`}
                  </p>
                ) : (
                  <p className="text-[10.5px] font-semibold text-[var(--taj-ink-muted)]">
                    Drop a pin via GPS, Search, or Map to verify distance
                  </p>
                )}

                {hasDeliveryPin && deliveryAddress.trim().length >= 5 && onSaveAddress && (
                  <button
                    type="button"
                    onClick={handleSaveCurrentAddress}
                    className="inline-flex items-center gap-1 text-[10px] font-extrabold text-[var(--taj-pine)] hover:underline cursor-pointer shrink-0"
                  >
                    <BookmarkCheck className="w-3 h-3" />
                    <span>{addressSavedJustNow ? 'Saved!' : 'Save Pin'}</span>
                  </button>
                )}
              </div>
            </div>

            <input
              type="text"
              value={deliveryNote}
              onChange={(e) => setDeliveryNote(e.target.value)}
              placeholder="Optional cooking or doorstep delivery note..."
              className="w-full px-3.5 py-2 rounded-full bg-[var(--taj-bg)] border border-[var(--taj-border)] text-[11.5px] text-[var(--taj-ink)] focus:outline-none focus:border-[var(--taj-pine)]"
            />

            <div className="pt-1 space-y-1.5">
              <span className="text-[11px] font-extrabold uppercase tracking-wider text-[var(--taj-ink-muted)]">
                Payment Method
              </span>
              <div className="grid grid-cols-2 gap-2">
                <button
                  type="button"
                  onClick={() => setPaymentMethod('cod')}
                  disabled={codEligibility.blocked}
                  className={`px-3 py-2 rounded-2xl border text-left transition cursor-pointer ${
                    paymentMethod === 'cod' && !codEligibility.blocked
                      ? 'bg-[var(--taj-coral-soft)] border-[var(--taj-pine)]'
                      : 'bg-[var(--taj-bg)] border-[var(--taj-border)]'
                  } disabled:opacity-50`}
                >
                  <div className="flex items-center gap-1.5 text-[11.5px] font-extrabold text-[var(--taj-ink)]">
                    <Wallet className="w-3.5 h-3.5 text-[var(--taj-pine)]" />
                    <span>Cash / UPI on Delivery</span>
                  </div>
                  <p className="text-[9.5px] text-[var(--taj-ink-muted)] mt-0.5">
                    {codEligibility.blocked ? 'Blocked for number' : 'Pay at doorstep'}
                  </p>
                </button>

                <button
                  type="button"
                  onClick={() => setPaymentMethod('cashfree')}
                  disabled={!cashfreeStatus.configured}
                  className={`px-3 py-2 rounded-2xl border text-left transition ${
                    cashfreeStatus.configured ? 'cursor-pointer' : 'opacity-65 cursor-not-allowed'
                  } ${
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
                placeholder={`Enter ${activeOfferCode} or ${freeDelivCode}`}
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
              <div className="flex items-center justify-between">
                <p className="text-[11px] font-bold text-[#15803D]">
                  ✓ Code {appliedPromo} applied cleanly!
                </p>
                <button
                  type="button"
                  onClick={() => {
                    setAppliedPromo(null);
                    setPromoCode('');
                  }}
                  className="text-[10.5px] font-bold text-[var(--taj-ink-muted)] hover:text-[#DC2626] cursor-pointer"
                >
                  Remove
                </button>
              </div>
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
              {platformFee > 0 && (
                <div className="flex justify-between text-[var(--taj-ink-muted)]">
                  <span>Platform Fee</span>
                  <span className="font-bold text-[var(--taj-ink)] tabular-nums">₹{platformFee}</span>
                </div>
              )}
              {displayDiscount > 0 && (
                <div className="flex justify-between text-[#15803D]">
                  <span>
                    Discount ({[quotePreview.appliedPromo, quotePreview.appliedDeal?.label].filter(Boolean).join(' + ') || 'Offer'})
                  </span>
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

            {isActiveOrdersLimitReached && (
              <div className="rounded-2xl bg-[#FFFBEB] border border-[#F59E0B]/35 p-3 flex items-center justify-between gap-2 text-[#92400E]">
                <p className="text-[11px] font-bold">
                  You already have {activeOrdersCount} active orders in progress (limit {maxActiveLimit}).
                </p>
                <button
                  type="button"
                  onClick={onOpenTrack}
                  className="px-3 py-1 rounded-full bg-[#92400E] text-white text-[10.5px] font-bold shrink-0 cursor-pointer"
                >
                  Track
                </button>
              </div>
            )}

            {belowMinOrder && (
              <div className="rounded-2xl bg-[#FFFBEB] border border-[#F59E0B]/35 p-3 text-[11px] font-bold text-[#92400E]">
                Add ₹{Math.ceil(minOrderValue - displaySubtotal)} more to meet minimum order value of ₹{minOrderValue}.
              </div>
            )}

            {statusMode !== 'open' && (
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
              disabled={isCheckoutBlocked || isOutOfZone || placingOrder}
              className={`w-full py-3.5 rounded-full text-[13px] font-extrabold flex items-center justify-center gap-2 transition shadow-md ${
                isCheckoutBlocked || isOutOfZone || placingOrder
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
                      : isOutOfZone
                      ? `Outside ${maxRadiusKm} km Delivery Zone`
                      : hasUnavailableCartItems
                      ? 'Remove Unavailable Items'
                      : `Place Order • ₹${displayTotal.toFixed(0)}`}
                  </span>
                  {!isCheckoutBlocked && !isOutOfZone && <ArrowRight className="w-4 h-4" />}
                </>
              )}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
