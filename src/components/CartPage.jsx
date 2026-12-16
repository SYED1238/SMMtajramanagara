import React, { useState, useEffect, useMemo, useRef } from 'react';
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
} from 'lucide-react';
import {
  RESTAURANT_ANCHOR,
  computeRoadDistanceKm,
  evaluateCornerAwareCheckout,
  resolveOrderDistanceAndRules,
  resolveOrderDistanceAndRulesAsync,
  verifyCheckoutCart,
  checkCodEligibility,
  isCodEnabled,
  placeCustomerOrder,
  getCashfreeStatus,
  createCashfreeOrder,
  verifyCashfreePayment,
  launchCashfreeCheckout,
  loadPendingOnlineOrderDraft,
  savePendingOnlineOrderDraft,
  clearPendingOnlineOrderDraft,
  resetTurnstileChallenge,
  saveTrackedOrderLookup,
  normalizeOrderFromDb,
  executeTurnstileToken,
} from '../services/dataService';
import { DishImage } from './DishImage';
import { CheckoutModal } from './CheckoutModal';
import { getCustomerSession } from '../services/supabaseClient';
import { syncActivePushSubscriptionForOrder } from '../../notificationService.js';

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
  onOpenAddressModal,
  onEditAddressModal,
  resumeCheckoutNonce = 0,
  onNotify,
  onRefreshSettings,
  activeOrdersCount = 0,
  includeCutlery = true,
  onUpdatePhone,
  onUpdateCustomerName,
  upsellItems,
  statusMode,
  rushRemainingSeconds,
  openTime,
  closedInfo = null,
  onUpdateQty,
  onRemoveItem,
  onQuickAdd,
  onClearCart,
  onBrowseMenu,
  onOrderCreated,
  onOpenTrack,
  onFinalizeVerifiedOnlineOrder,
  onStartOnlinePaymentPoller,
  isOnlinePaymentRecoveringRef,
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

  const settingsCodOff = !isCodEnabled(storeSettings);
  const [paymentMethod, setPaymentMethod] = useState(() => (settingsCodOff ? 'cashfree' : 'cod'));
  const [cashfreeStatus, setCashfreeStatus] = useState({ configured: false, env: 'TEST' });
  const [codEligibility, setCodEligibility] = useState(() => ({
    blocked: settingsCodOff,
    globalOff: settingsCodOff,
    customerBlocked: false,
    distanceBlocked: false,
    distanceAuthoritativeKey: null,
    maxDistanceKm: null,
    distanceReason: null,
    reason: null,
  }));
  const forcedOnlineByCodRef = useRef(settingsCodOff);
  const prevSettingsCodOffRef = useRef(settingsCodOff);
  const [checkoutError, setCheckoutError] = useState('');
  const [placingOrder, setPlacingOrder] = useState(false);
  const placingOrderRef = useRef(false);
  const redirectingToPaymentRef = useRef(false);
  const [deliveryNote, setDeliveryNote] = useState(() => selectedAddress?.instructions || '');
  const [checkoutOpen, setCheckoutOpen] = useState(false);

  useEffect(() => {
    if (typeof window === 'undefined') return undefined;
    const handlePageShow = (evt) => {
      const pendingMeta = loadPendingOnlineOrderDraft();
      if (evt?.persisted || placingOrderRef.current || redirectingToPaymentRef.current) {
        placingOrderRef.current = false;
        redirectingToPaymentRef.current = false;
        setPlacingOrder(false);
        if (evt?.persisted) {
          resetTurnstileChallenge();
        }
      }
      if (evt?.persisted || pendingMeta?.draft) {
        setCheckoutError('');
      }
    };
    window.addEventListener('pageshow', handlePageShow);
    return () => window.removeEventListener('pageshow', handlePageShow);
  }, []);

  const hasDeliveryPin =
    Number.isFinite(Number(deliveryCoords.lat)) &&
    Number.isFinite(Number(deliveryCoords.lng)) &&
    (Number(deliveryCoords.lat) !== 0 || Number(deliveryCoords.lng) !== 0);

  const storeLat = Number(selectedBranch?.lat) || RESTAURANT_ANCHOR.lat;
  const storeLng = Number(selectedBranch?.lng) || RESTAURANT_ANCHOR.lng;
  const maxRadiusKm = Number(storeSettings?.deliveryRadiusKm || selectedBranch?.deliveryRadiusKm || 7);

  const [liveRouteVersion, setLiveRouteVersion] = useState(0);

  const roadDistanceKm = useMemo(() => {
    if (!hasDeliveryPin) return null;
    void liveRouteVersion;
    return computeRoadDistanceKm(storeLat, storeLng, deliveryCoords.lat, deliveryCoords.lng);
  }, [hasDeliveryPin, storeLat, storeLng, deliveryCoords.lat, deliveryCoords.lng, liveRouteVersion]);

  const cornersMap = useMemo(() => {
    const map = new Map();
    for (const c of corners) {
      if (c?.id) map.set(String(c.id).trim().toLowerCase(), c);
    }
    return map;
  }, [corners]);

  const itemsForEval = useMemo(() => cart.map((entry) => ({
    id: entry.dish.id,
    name: entry.dish.name,
    price: entry.unitPrice,
    quantity: entry.quantity,
    total: entry.unitPrice * entry.quantity,
    cornerId: entry.dish.cornerId || null,
    cornerType: entry.dish.cornerType || null,
    cornerPrice: entry.dish.cornerPrice ?? undefined,
    ownerMarkup: entry.dish.ownerMarkup ?? 0,
  })), [cart]);

  const routeOriginsSig = useMemo(
    () => itemsForEval.map((i) => String(i.cornerId || 'main')).toSorted().join(','),
    [itemsForEval]
  );

  useEffect(() => {
    if (!hasDeliveryPin) return undefined;
    let active = true;
    resolveOrderDistanceAndRulesAsync({
      items: itemsForEval,
      cornersMap,
      storeSettings,
      customerCoords: { lat: deliveryCoords.lat, lng: deliveryCoords.lng },
      anchorCoords: { lat: storeLat, lng: storeLng },
    })
      .then((res) => {
        if (active && res && res.distanceKm !== null) {
          setLiveRouteVersion((v) => v + 1);
        }
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [hasDeliveryPin, deliveryCoords.lat, deliveryCoords.lng, storeLat, storeLng, routeOriginsSig]); // eslint-disable-line react-hooks/exhaustive-deps

  const quotePreview = useMemo(() => {
    void liveRouteVersion;
    return evaluateCornerAwareCheckout({
      verifiedItems: itemsForEval,
      cornersMap,
      storeSettings,
      activePromo: appliedPromo,
      roadDistFromAnchor: hasDeliveryPin ? roadDistanceKm : null,
      customerCoords: hasDeliveryPin ? deliveryCoords : null,
      anchorCoords: { lat: storeLat, lng: storeLng },
    });
  }, [itemsForEval, cornersMap, storeSettings, appliedPromo, hasDeliveryPin, roadDistanceKm, deliveryCoords, storeLat, storeLng, liveRouteVersion]);

  const distEval = useMemo(() => {
    void liveRouteVersion;
    return quotePreview.distanceEval || resolveOrderDistanceAndRules({
      items: itemsForEval,
      cornersMap,
      storeSettings,
      customerCoords: hasDeliveryPin ? deliveryCoords : null,
      anchorCoords: { lat: storeLat, lng: storeLng },
      roadDistOverride: hasDeliveryPin ? roadDistanceKm : null,
    });
  }, [quotePreview.distanceEval, itemsForEval, cornersMap, storeSettings, hasDeliveryPin, deliveryCoords, storeLat, storeLng, roadDistanceKm, liveRouteVersion]);

  const effectiveDistanceKm = distEval.distanceKm ?? roadDistanceKm;
  const effectiveMaxRadiusKm = distEval.maxRadiusKm || maxRadiusKm;
  const effectiveBaseRadiusKm = distEval.baseRadiusKm || effectiveMaxRadiusKm;
  const distanceOriginType = distEval.distanceOriginType || 'kitchen';
  const distanceOriginName = distEval.distanceOriginName || 'SMM Taj Main Kitchen';
  const isOutOfZone = hasDeliveryPin && effectiveDistanceKm !== null && !distEval.deliverable;
  const localCodDisabledByDistance = Boolean(hasDeliveryPin && distEval.codDisabledByDistance);
  const localCodMaxDistanceKm = distEval.codDistanceLimitEnabled ? distEval.codMaxDistanceKm : null;
  const localCodDistanceReason = localCodDisabledByDistance
    ? `Cash on Delivery is available only within ${localCodMaxDistanceKm} km${distanceOriginType === 'corner' ? ` of ${distanceOriginName}` : ''}. Your location is ${effectiveDistanceKm} km away.`
    : null;

  const distCheckKey = useMemo(
    () =>
      JSON.stringify([
        hasDeliveryPin ? `${deliveryCoords.lat},${deliveryCoords.lng}` : '',
        itemsForEval.map((i) => `${i.id}:${i.quantity}:${i.cornerId || ''}`).join('|'),
        Boolean(storeSettings?.codDistanceLimitEnabled),
        storeSettings?.codMaxDistanceKm ?? null,
        localCodDisabledByDistance,
      ]),
    [
      hasDeliveryPin,
      deliveryCoords.lat,
      deliveryCoords.lng,
      itemsForEval,
      storeSettings?.codDistanceLimitEnabled,
      storeSettings?.codMaxDistanceKm,
      localCodDisabledByDistance,
    ]
  );

  const hasFreshServerDistance = Boolean(
    codEligibility.distanceAuthoritativeKey && codEligibility.distanceAuthoritativeKey === distCheckKey
  );
  const effectiveCodGlobalOff = Boolean(settingsCodOff || codEligibility.globalOff);
  const effectiveCodCustomerBlocked = Boolean(codEligibility.customerBlocked);
  const effectiveCodDistanceBlocked = hasFreshServerDistance
    ? Boolean(codEligibility.distanceBlocked)
    : Boolean(localCodDisabledByDistance);
  const isCodBlockedForCheckout = Boolean(effectiveCodGlobalOff || effectiveCodCustomerBlocked || effectiveCodDistanceBlocked);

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
    if (!selectedAddress) {
      if (savedAddresses.length === 0) {
        setDeliveryAddress('');
        setDeliveryCoords({ lat: null, lng: null });
      }
      return;
    }
    setDeliveryAddress(selectedAddress.address || '');
    if (
      Number.isFinite(Number(selectedAddress.lat)) &&
      Number.isFinite(Number(selectedAddress.lng)) &&
      (Number(selectedAddress.lat) !== 0 || Number(selectedAddress.lng) !== 0)
    ) {
      setDeliveryCoords({ lat: Number(selectedAddress.lat), lng: Number(selectedAddress.lng) });
    } else {
      setDeliveryCoords({ lat: null, lng: null });
    }
    if (selectedAddress.name) {
      setCustomerName(selectedAddress.name);
    }
    if (selectedAddress.phone) {
      setPhoneInput(selectedAddress.phone);
    }
    if (selectedAddress.instructions) {
      setDeliveryNote((prev) => prev || selectedAddress.instructions);
    }
  }, [
    selectedAddress,
    savedAddresses.length,
  ]);

  useEffect(() => {
    if (resumeCheckoutNonce > 0 && cart.length > 0 && savedAddresses.length > 0) {
      setCheckoutError('');
      if (isCodBlockedForCheckout) {
        forcedOnlineByCodRef.current = true;
        setPaymentMethod('cashfree');
      } else {
        forcedOnlineByCodRef.current = false;
        setPaymentMethod('cod');
      }
      setCheckoutOpen(true);
    }
  }, [resumeCheckoutNonce]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    getCashfreeStatus().then(setCashfreeStatus).catch(() => {});
  }, []);

  const prevLocalCodDistRef = useRef(localCodDisabledByDistance);

  // Keep checkout payment mode synced immediately when Kitchen toggles global COD OR distance cutoff changes
  useEffect(() => {
    const wasGlobalOff = prevSettingsCodOffRef.current;
    const wasDistOff = prevLocalCodDistRef.current;
    prevSettingsCodOffRef.current = settingsCodOff;
    prevLocalCodDistRef.current = localCodDisabledByDistance;

    const distNow = hasFreshServerDistance
      ? Boolean(codEligibility.distanceBlocked)
      : Boolean(localCodDisabledByDistance);

    setCodEligibility((prev) => {
      const globalOffNow = settingsCodOff
        ? true
        : (wasGlobalOff ? false : Boolean(prev.globalOff));
      return {
        ...prev,
        globalOff: globalOffNow,
        distanceBlocked: distNow,
        maxDistanceKm: hasFreshServerDistance ? prev.maxDistanceKm : localCodMaxDistanceKm,
        distanceReason: hasFreshServerDistance ? prev.distanceReason : localCodDistanceReason,
        blocked: globalOffNow || prev.customerBlocked || distNow,
      };
    });

    if (settingsCodOff || distNow) {
      forcedOnlineByCodRef.current = true;
      setPaymentMethod('cashfree');
      if (!wasGlobalOff && settingsCodOff && checkoutOpen) {
        onNotify?.('🚫 Cash on Delivery was turned off by the kitchen. Switched to Online Payment.');
      } else if (!wasDistOff && localCodDisabledByDistance && checkoutOpen) {
        onNotify?.(
          localCodDistanceReason ||
            '🚫 Cash on Delivery is unavailable at this distance. Switched to Online Payment.'
        );
      }
    } else if (
      (wasGlobalOff || wasDistOff) &&
      !codEligibility.customerBlocked &&
      forcedOnlineByCodRef.current
    ) {
      forcedOnlineByCodRef.current = false;
      setPaymentMethod('cod');
    }
  }, [
    settingsCodOff,
    localCodDisabledByDistance,
    localCodMaxDistanceKm,
    localCodDistanceReason,
    hasFreshServerDistance,
    codEligibility.distanceBlocked,
    codEligibility.customerBlocked,
    checkoutOpen,
    onNotify,
  ]);

  // Refresh live settings whenever checkout opens so COD toggle reflects immediately
  useEffect(() => {
    if (checkoutOpen) {
      onRefreshSettings?.();
    }
  }, [checkoutOpen, onRefreshSettings]);

  // Check live global COD status, distance cutoff, & per-customer COD blocklist
  useEffect(() => {
    const validPhone = /^[6-9]\d{9}$/.test(cleanPhone) ? cleanPhone : '';
    if (!validPhone && !authUser?.id && !checkoutOpen) {
      setCodEligibility((prev) => ({
        ...prev,
        globalOff: settingsCodOff,
        customerBlocked: false,
        distanceBlocked: localCodDisabledByDistance,
        distanceAuthoritativeKey: null,
        maxDistanceKm: localCodMaxDistanceKm,
        distanceReason: localCodDistanceReason,
        blocked: settingsCodOff || localCodDisabledByDistance,
        reason: localCodDistanceReason || null,
      }));
      return undefined;
    }
    let active = true;
    checkCodEligibility({
      phone: validPhone || undefined,
      userId: authUser?.id || undefined,
      lat: hasDeliveryPin ? deliveryCoords.lat : undefined,
      lng: hasDeliveryPin ? deliveryCoords.lng : undefined,
      items: itemsForEval,
    })
      .then((res) => {
        if (!active) return;
        const serverGlobalOff = Boolean(res?.codDisabledGlobal || res?.codEnabled === false);
        const serverCustomerBlocked = Boolean(validPhone || authUser?.id) && Boolean(res?.codBlocked);
        const hasServerDistance = typeof res?.codDisabledByDistance === 'boolean';
        const serverDistanceBlocked = hasServerDistance
          ? Boolean(res.codDisabledByDistance)
          : localCodDisabledByDistance;
        const nextBlocked = Boolean(serverGlobalOff || serverCustomerBlocked || serverDistanceBlocked);
        setCodEligibility({
          blocked: nextBlocked,
          globalOff: serverGlobalOff,
          customerBlocked: serverCustomerBlocked,
          distanceBlocked: serverDistanceBlocked,
          distanceAuthoritativeKey: hasServerDistance ? distCheckKey : null,
          maxDistanceKm: res?.codMaxDistanceKm ?? localCodMaxDistanceKm,
          distanceReason: res?.codDistanceReason || (serverDistanceBlocked ? localCodDistanceReason : null),
          reason: res?.reason || (serverDistanceBlocked ? (res?.codDistanceReason || localCodDistanceReason) : null),
        });
        if (
          serverGlobalOff !== settingsCodOff ||
          (hasServerDistance && serverDistanceBlocked !== localCodDisabledByDistance)
        ) {
          onRefreshSettings?.();
        }
        if (nextBlocked) {
          forcedOnlineByCodRef.current = true;
          setPaymentMethod('cashfree');
        } else if (forcedOnlineByCodRef.current) {
          forcedOnlineByCodRef.current = false;
          setPaymentMethod('cod');
        }
      })
      .catch(() => {
        if (!active) return;
        setCodEligibility((prev) => {
          const nextBlocked = Boolean(settingsCodOff || prev.customerBlocked || localCodDisabledByDistance);
          return {
            ...prev,
            globalOff: settingsCodOff,
            distanceBlocked: localCodDisabledByDistance,
            distanceAuthoritativeKey: null,
            maxDistanceKm: localCodMaxDistanceKm,
            distanceReason: localCodDistanceReason,
            blocked: nextBlocked,
            reason: localCodDistanceReason || prev.reason || null,
          };
        });
        if (settingsCodOff || localCodDisabledByDistance) {
          forcedOnlineByCodRef.current = true;
          setPaymentMethod('cashfree');
        }
      });
    return () => { active = false; };
  }, [
    cleanPhone,
    authUser?.id,
    checkoutOpen,
    settingsCodOff,
    onRefreshSettings,
    hasDeliveryPin,
    deliveryCoords.lat,
    deliveryCoords.lng,
    itemsForEval,
    localCodDisabledByDistance,
    localCodMaxDistanceKm,
    localCodDistanceReason,
    distCheckKey,
  ]);

  const platformFee = useMemo(() => {
    const raw = Number(storeSettings?.platformFee);
    return Number.isFinite(raw) && raw > 0 ? Math.round(raw) : 0;
  }, [storeSettings?.platformFee]);

  const displaySubtotal = quotePreview.subtotal;
  const displayDeliveryFee = cart.length === 0 ? 0 : quotePreview.deliveryFee;
  const baseDeliveryFee = cart.length === 0 ? 0 : (quotePreview.baseDeliveryFee ?? quotePreview.deliveryFee);
  const extendedDistanceFee = cart.length === 0 ? 0 : (quotePreview.extendedDistanceFee ?? 0);
  const displayDiscount = quotePreview.discount;
  const displayTotal = cart.length === 0
    ? 0
    : Math.max(0, displaySubtotal - displayDiscount + displayDeliveryFee + platformFee);

  const maxActiveLimit = Number(storeSettings?.maxActiveOrdersPerCustomer) || 0;
  const isActiveOrdersLimitReached = maxActiveLimit > 0 && activeOrdersCount >= maxActiveLimit;

  const hasUnavailableCartItems = cart.some(
    (e) => e.dish?.inStockNow === false || (e.portion?.isUnifiedPortion && e.portion?.inStock === false)
  );
  const minOrderValue = Number(storeSettings?.minOrderValue || storeSettings?.minOrder) || 0;
  const belowMinOrder = minOrderValue > 0 && displaySubtotal < minOrderValue;

  const activeOfferCode = String(storeSettings?.offerCode || storeSettings?.offerPromoCode || 'TAJ15').trim().toUpperCase();
  const freeDelivCode = String(storeSettings?.freeDeliveryPromoCode || 'FREETAJ').trim().toUpperCase();

  const isCheckoutBlocked = statusMode !== 'open' || isActiveOrdersLimitReached || hasUnavailableCartItems || belowMinOrder;
  const mins = Math.floor(Math.max(0, rushRemainingSeconds) / 60);
  const secs = Math.max(0, rushRemainingSeconds) % 60;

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
      anchorCoords: { lat: storeLat, lng: storeLng },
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
      portion: entry.portion?.isUnifiedPortion ? entry.portion.key : (entry.portion?.key || null),
      portionId: entry.portion?.isUnifiedPortion ? null : (entry.portion?.id || null),
      ...(entry.spiceLevel ? { spiceLevel: entry.spiceLevel } : {}),
      ...(entry.sauce ? { sauce: entry.sauce } : {}),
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

  const handleSelectPaymentMethod = (mode) => {
    if (mode !== 'cashfree' && isCodBlockedForCheckout) {
      forcedOnlineByCodRef.current = true;
      setPaymentMethod('cashfree');
      onNotify?.(
        effectiveCodGlobalOff
          ? '🚫 Cash on Delivery is currently turned off by the kitchen. Please pay online via UPI or Cards.'
          : (effectiveCodDistanceBlocked
              ? (codEligibility.distanceReason || localCodDistanceReason || '🚫 Cash on Delivery is unavailable at this distance. Please pay online via UPI or Cards.')
              : '🚫 Cash on Delivery is disabled for your number. Please pay online via UPI or Cards.')
      );
      return;
    }
    forcedOnlineByCodRef.current = false;
    setPaymentMethod(mode === 'cashfree' ? 'cashfree' : 'cod');
    setCheckoutError('');
  };

  const handleProceedToCheckout = () => {
    if (isCheckoutBlocked || placingOrder) return;
    setCheckoutError('');
    if (savedAddresses.length === 0) {
      onNotify?.('Pin your delivery location on the map to continue checkout');
      onOpenAddressModal?.({ returnToCheckout: true, reopenOnCancel: false });
      return;
    }
    if (isCodBlockedForCheckout) {
      forcedOnlineByCodRef.current = true;
      setPaymentMethod('cashfree');
    } else {
      forcedOnlineByCodRef.current = false;
      setPaymentMethod('cod');
    }
    setCheckoutOpen(true);
  };

  const handlePlaceOrder = async () => {
    if (isCheckoutBlocked || placingOrder || placingOrderRef.current) return;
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
    if (addrClean.length < 5 || !hasDeliveryPin) {
      setCheckoutError('Please pin your delivery address on the map before placing your order.');
      setCheckoutOpen(false);
      onOpenAddressModal?.({ returnToCheckout: true, reopenOnCancel: true });
      return;
    }
    if (isOutOfZone) {
      setCheckoutError(`Your pin is ${effectiveDistanceKm} km away (max delivery radius from ${distanceOriginName} is ${effectiveMaxRadiusKm} km).`);
      return;
    }

    onUpdateCustomerName?.(nameClean);
    onUpdatePhone?.(cleanPhone);

    const activePaymentMethod = isCodBlockedForCheckout ? 'cashfree' : paymentMethod;
    if (activePaymentMethod === 'cashfree' && paymentMethod !== 'cashfree') {
      forcedOnlineByCodRef.current = true;
      setPaymentMethod('cashfree');
      setCheckoutError(
        effectiveCodGlobalOff
          ? 'Cash on Delivery is currently turned off by the kitchen. Switched to Online Payment — tap Place Order to pay online.'
          : (effectiveCodDistanceBlocked
              ? `${codEligibility.distanceReason || localCodDistanceReason || 'Cash on Delivery is unavailable at this distance.'} Switched to Online Payment — tap Place Order to pay online.`
              : 'Cash on Delivery is disabled for your number. Switched to Online Payment — tap Place Order to pay online.')
      );
      return;
    }

    if (activePaymentMethod === 'cashfree' && !cashfreeStatus.configured) {
      setCheckoutError(
        isCodBlockedForCheckout
          ? 'Cash on Delivery is currently unavailable and Online UPI / Card payment is activating soon.'
          : 'Online UPI / Card payment is activating soon. Please use Cash on Delivery (COD).'
      );
      return;
    }

    redirectingToPaymentRef.current = false;
    placingOrderRef.current = true;
    setPlacingOrder(true);
    try {
      const quote = await runVerifiedCheckout();

      // Save customer's delivery address cleanly to backend/local storage
      if (onSaveAddress && (!selectedAddress || selectedAddress.name !== nameClean || selectedAddress.phone !== cleanPhone)) {
        onSaveAddress({
          ...selectedAddress,
          id: selectedAddress?.lat === deliveryCoords.lat && selectedAddress?.lng === deliveryCoords.lng
            ? selectedAddress.id
            : undefined,
          label: selectedAddress?.label || 'Home',
          tag: selectedAddress?.tag || selectedAddress?.label || 'Home',
          address: addrClean,
          lat: deliveryCoords.lat,
          lng: deliveryCoords.lng,
          phone: cleanPhone,
          name: nameClean,
        }).catch(() => {});
      }

      const quoteGlobalOff = Boolean(quote.codDisabledGlobal || quote.codEnabled === false);
      const quoteCustomerBlocked = Boolean(quote.codBlocked);
      const quoteDistanceBlocked = Boolean(quote.codDisabledByDistance);
      if (quoteGlobalOff || quoteCustomerBlocked || quoteDistanceBlocked) {
        setCodEligibility({
          blocked: true,
          globalOff: quoteGlobalOff,
          customerBlocked: quoteCustomerBlocked,
          distanceBlocked: quoteDistanceBlocked,
          maxDistanceKm: quote.codMaxDistanceKm ?? localCodMaxDistanceKm,
          distanceReason: quote.codDistanceReason || localCodDistanceReason,
          reason: quote.codBlockedReason || quote.codDistanceReason || null,
        });
        if (
          quoteGlobalOff !== settingsCodOff ||
          (typeof quote.codDisabledByDistance === 'boolean' && quoteDistanceBlocked !== localCodDisabledByDistance)
        ) {
          onRefreshSettings?.();
        }
        if (activePaymentMethod !== 'cashfree') {
          forcedOnlineByCodRef.current = true;
          setPaymentMethod('cashfree');
          setCheckoutError(
            quoteGlobalOff
              ? 'Cash on Delivery is currently turned off by the kitchen. Switched to Online Payment — tap Place Order to pay online.'
              : (quoteDistanceBlocked
                  ? `${quote.codDistanceReason || 'Cash on Delivery is unavailable at this distance.'} Switched to Online Payment — tap Place Order to pay online.`
                  : `Cash on Delivery is disabled for your number (${quote.codBlockedReason || codEligibility.reason || 'policy limit'}). Switched to Online Payment — tap Place Order to pay online.`)
          );
          return;
        }
      }

      // Prevent creating a second #TAJ- order while a non-terminal Cashfree payment is still verifying/recovering
      const existingPendingMeta = loadPendingOnlineOrderDraft();
      const isRecoveryTimerActive = Boolean(isOnlinePaymentRecoveringRef?.current);
      if (isRecoveryTimerActive || (existingPendingMeta?.draft && existingPendingMeta.ageMs < 90000)) {
        const pendingDraft = existingPendingMeta?.draft;
        if (pendingDraft?.cfOrderId) {
          try {
            const preVerifyData = await verifyCashfreePayment({
              cfOrderId: pendingDraft.cfOrderId,
              orderId: pendingDraft.id,
              trackingToken: pendingDraft.trackingToken || '',
            });
            if (preVerifyData?.paid) {
              setCheckoutOpen(false);
              await onFinalizeVerifiedOnlineOrder?.(preVerifyData.order, pendingDraft, pendingDraft.id);
              return;
            }
            const preStatus = String(preVerifyData?.paymentStatus || '').toUpperCase();
            const isPreTerminal = Boolean(
              preVerifyData &&
              preVerifyData.paid === false &&
              ['USER_DROPPED', 'FAILED', 'CANCELLED', 'TERMINATED', 'EXPIRED'].includes(preStatus)
            );
            if (isPreTerminal || preVerifyData?.conflictRefundInitiated) {
              clearPendingOnlineOrderDraft();
            } else {
              onStartOnlinePaymentPoller?.(pendingDraft, pendingDraft.id, pendingDraft.cfOrderId, pendingDraft.trackingToken || '');
              const waitMsg = `⏳ Still verifying your previous online payment for ${pendingDraft.id}. Please wait a moment.`;
              onNotify?.(waitMsg);
              setCheckoutError(waitMsg);
              return;
            }
          } catch {
            onStartOnlinePaymentPoller?.(pendingDraft, pendingDraft.id, pendingDraft.cfOrderId, pendingDraft.trackingToken || '');
            const waitMsg = isRecoveryTimerActive
              ? '⏳ Verifying your previous online payment. Please wait a few seconds before trying again.'
              : `⏳ Could not finish checking your previous payment for ${pendingDraft.id}. Reconciling — please wait a moment before retrying.`;
            onNotify?.(waitMsg);
            setCheckoutError(waitMsg);
            return;
          }
        } else if (isRecoveryTimerActive) {
          const waitMsg = '⏳ Verifying your previous online payment. Please wait a few seconds before trying again.';
          onNotify?.(waitMsg);
          setCheckoutError(waitMsg);
          return;
        }
      }

      if (activePaymentMethod === 'cashfree') {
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
              distanceKm: quote.distanceKm ?? effectiveDistanceKm,
              distanceOriginType: quote.distanceOriginType || distanceOriginType,
              distanceOriginName: quote.distanceOriginName || distanceOriginName,
              baseDeliveryFee: quote.baseDeliveryFee ?? baseDeliveryFee,
              ...(Number(quote.extendedDistanceFee ?? extendedDistanceFee) > 0
                ? { extendedDistanceFee: quote.extendedDistanceFee ?? extendedDistanceFee }
                : {}),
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
          try {
            getCustomerSession()
              .then((sess) =>
                syncActivePushSubscriptionForOrder({
                  orderId: cfRes.orderId,
                  customerPhone: cleanPhone,
                  trackingToken: cfRes.trackingToken,
                  accessToken: sess?.access_token || ''
                })
              )
              .catch(() => {});
          } catch {}
        }
        let pendingDraft = null;
        if (cfRes?.cfOrderId && cfRes?.orderId) {
          pendingDraft = {
            id: cfRes.orderId,
            cfOrderId: cfRes.cfOrderId,
            trackingToken: cfRes.trackingToken || '',
            customerName: nameClean,
            customerPhone: cleanPhone,
            amount: quote.numericTotal,
            createdAt: Date.now(),
          };
          savePendingOnlineOrderDraft(pendingDraft);
        }
        const cfResult = await launchCashfreeCheckout({
          paymentSessionId: cfRes?.paymentSessionId,
          env: cashfreeStatus.env,
          paymentUrl: cfRes?.paymentUrl,
        });
        if (cfResult && cfResult.redirect) {
          redirectingToPaymentRef.current = true;
          return;
        }
        if (cfResult && cfResult.error) {
          let isTerminalErr = false;
          try {
            const vErrData = await verifyCashfreePayment({
              cfOrderId: cfRes.cfOrderId,
              orderId: cfRes.orderId,
              trackingToken: cfRes.trackingToken || '',
            });
            if (vErrData?.paid) {
              setCheckoutOpen(false);
              await onFinalizeVerifiedOnlineOrder?.(vErrData.order, pendingDraft, cfRes.orderId);
              return;
            }
            const errTx = String(vErrData?.paymentStatus || '').toUpperCase();
            isTerminalErr = Boolean(
              vErrData &&
              vErrData.paid === false &&
              ['USER_DROPPED', 'FAILED', 'CANCELLED', 'TERMINATED', 'EXPIRED'].includes(errTx)
            );
          } catch {}
          if (isTerminalErr) {
            clearPendingOnlineOrderDraft();
            setCheckoutError(cfResult.error.message || 'Payment was cancelled or could not be completed. Your basket is still saved.');
          } else {
            const pendMsg = cfResult.error.message || 'Payment window closed. If money was debited, your order will auto-confirm shortly once verified.';
            setCheckoutError(pendMsg);
            onNotify?.(`⏳ ${pendMsg}`);
            if (pendingDraft) {
              onStartOnlinePaymentPoller?.(pendingDraft, cfRes.orderId, cfRes.cfOrderId, cfRes.trackingToken || '');
            }
          }
          return;
        }
        try {
          const vData = await verifyCashfreePayment({
            cfOrderId: cfRes.cfOrderId,
            orderId: cfRes.orderId,
            trackingToken: cfRes.trackingToken || '',
          });
          if (vData?.paid) {
            setCheckoutOpen(false);
            await onFinalizeVerifiedOnlineOrder?.(vData.order, pendingDraft, cfRes.orderId);
            return;
          }
          const txStatus = String(vData?.paymentStatus || '').toUpperCase();
          if (vData && vData.paid === false && ['USER_DROPPED', 'FAILED', 'CANCELLED', 'TERMINATED', 'EXPIRED'].includes(txStatus)) {
            clearPendingOnlineOrderDraft();
            setCheckoutError('Payment was not completed. Your basket is still saved.');
            return;
          }
        } catch {}
        if (pendingDraft) {
          onStartOnlinePaymentPoller?.(pendingDraft, cfRes.orderId, cfRes.cfOrderId, cfRes.trackingToken || '');
          const verifyMsg = 'Payment verification is in progress. If money was debited, your order will confirm automatically.';
          setCheckoutError(`⏳ ${verifyMsg}`);
          onNotify?.(`⏳ ${verifyMsg}`);
        }
        return;
      }

      const quoteGlobalOffFinal = quote.codDisabledGlobal !== undefined || quote.codEnabled !== undefined
        ? Boolean(quote.codDisabledGlobal || quote.codEnabled === false)
        : effectiveCodGlobalOff;
      const quoteCustomerBlockedFinal = quote.codBlocked !== undefined
        ? Boolean(quote.codBlocked)
        : effectiveCodCustomerBlocked;
      const quoteDistanceBlockedFinal = typeof quote.codDisabledByDistance === 'boolean'
        ? Boolean(quote.codDisabledByDistance)
        : effectiveCodDistanceBlocked;
      if (quoteGlobalOffFinal || quoteCustomerBlockedFinal || quoteDistanceBlockedFinal) {
        const gOff = quoteGlobalOffFinal;
        const dOff = quoteDistanceBlockedFinal;
        setCheckoutError(
          gOff
            ? 'Cash on Delivery is currently turned off by the kitchen. Please pay online via UPI or Cards to place your order.'
            : (dOff
                ? (quote.codDistanceReason || codEligibility.distanceReason || localCodDistanceReason || 'Cash on Delivery is unavailable at this distance. Please pay online via UPI or Cards.')
                : `Cash on Delivery is disabled for your number (${quote.codBlockedReason || codEligibility.reason || 'policy limit'}).`)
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
            distanceKm: quote.distanceKm ?? effectiveDistanceKm,
            distanceOriginType: quote.distanceOriginType || distanceOriginType,
            distanceOriginName: quote.distanceOriginName || distanceOriginName,
            baseDeliveryFee: quote.baseDeliveryFee ?? baseDeliveryFee,
            ...(Number(quote.extendedDistanceFee ?? extendedDistanceFee) > 0
              ? { extendedDistanceFee: quote.extendedDistanceFee ?? extendedDistanceFee }
              : {}),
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
      setCheckoutOpen(false);
      setOrderPlaced(true);
      onOrderCreated?.(normalizedOrder);
      onClearCart();
    } catch (err) {
      const errCode = err?.code || err?.payload?.code;
      const errGlobalOff = errCode === 'COD_DISABLED_GLOBAL' || Boolean(err?.payload?.codDisabledGlobal);
      const errDistBlocked = errCode === 'COD_DISABLED_DISTANCE' || Boolean(err?.payload?.codDisabledByDistance);
      const errCustBlocked = !errGlobalOff && !errDistBlocked && (errCode === 'COD_BLOCKED' || Boolean(err?.payload?.codBlocked));
      if (errGlobalOff || errCustBlocked || errDistBlocked) {
        setCodEligibility((prev) => ({
          blocked: true,
          globalOff: errGlobalOff || prev.globalOff,
          customerBlocked: errCustBlocked || prev.customerBlocked,
          distanceBlocked: errDistBlocked || prev.distanceBlocked,
          maxDistanceKm: err?.payload?.codMaxDistanceKm ?? prev.maxDistanceKm,
          distanceReason: errDistBlocked ? (err?.message || prev.distanceReason) : prev.distanceReason,
          reason: err?.message || prev.reason,
        }));
        forcedOnlineByCodRef.current = true;
        setPaymentMethod('cashfree');
        if (errGlobalOff) {
          onRefreshSettings?.();
        }
      }
      setCheckoutError(err?.message || 'Could not place order. Please review your details and retry.');
    } finally {
      if (!redirectingToPaymentRef.current) {
        placingOrderRef.current = false;
        setPlacingOrder(false);
      }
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
              const portionUnavailable = Boolean(entry.portion?.isUnifiedPortion && entry.portion?.inStock === false);
              const itemUnavailable = entry.dish?.inStockNow === false || portionUnavailable;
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
                            {portionUnavailable ? `${entry.portion?.label || 'Portion'} Sold Out` : (entry.dish.stockReason || 'Currently out of stock')} — remove to checkout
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
                        entry.sauce,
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

        {/* Right Column: Offer Code + Bill Summary + Proceed to Checkout */}
        <div className="space-y-3.5 lg:col-span-5">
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
                className="px-4 py-2 rounded-full bg-[var(--taj-pine)] text-[var(--taj-cta-text)] text-[11.5px] font-bold cursor-pointer"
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
                <span>
                  Kitchen Packaging &amp; Delivery
                  {extendedDistanceFee > 0 && displayDeliveryFee > 0 && (
                    <span className="block text-[10px] font-semibold text-[#C2410C]">
                      Base ₹{baseDeliveryFee} + ₹{extendedDistanceFee} ext. dist ({effectiveBaseRadiusKm}–{effectiveMaxRadiusKm} km)
                    </span>
                  )}
                </span>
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
                      : closedInfo?.closedMode === 'maintenance'
                      ? `Scheduled Maintenance — Do Not Order Till ${closedInfo.openTimeStr || '12:30 PM'}`
                      : `Kitchen Currently Closed (Opens ${openTime})`}
                  </p>
                  <p className="opacity-90 mt-0.5">
                    {closedInfo?.closedMode === 'maintenance'
                      ? `${closedInfo.heroHintText || 'We are upgrading our kitchen ordering system.'} Your basket stays saved.`
                      : 'Your basket stays saved. Checkout unlocks automatically once kitchen resumes.'}
                  </p>
                </div>
              </div>
            )}

            <button
              type="button"
              onClick={handleProceedToCheckout}
              disabled={isCheckoutBlocked || placingOrder}
              className={`w-full py-3.5 rounded-full text-[13.5px] font-extrabold flex items-center justify-center gap-2 transition shadow-md ${
                isCheckoutBlocked || placingOrder
                  ? 'bg-[#CBD5E1] text-[#475569] cursor-not-allowed'
                  : 'bg-[var(--taj-pine)] hover:bg-[var(--taj-pine-hover)] text-[var(--taj-cta-text)] cursor-pointer active:scale-98'
              }`}
            >
              <span>
                {statusMode === 'rush'
                  ? `⏸️ Rush Paused (${mins}m ${String(secs).padStart(2, '0')}s left)`
                  : statusMode === 'closed'
                  ? (closedInfo?.closedMode === 'maintenance'
                      ? (closedInfo.buttonText || `🛠️ Maintenance — Do Not Order Till ${closedInfo.openTimeStr || '12:30 PM'}`)
                      : `🌙 Reopens at ${openTime}`)
                  : hasUnavailableCartItems
                  ? 'Remove Unavailable Items'
                  : `Proceed to Checkout • ₹${displayTotal.toFixed(0)}`}
              </span>
              {!isCheckoutBlocked && <ArrowRight className="w-4 h-4" />}
            </button>
          </div>
        </div>
      </div>

      <CheckoutModal
        open={checkoutOpen}
        onClose={() => setCheckoutOpen(false)}
        savedAddresses={savedAddresses}
        selectedAddress={selectedAddress}
        onSelectAddress={(addr) => {
          onSelectAddress?.(addr);
          setCheckoutError('');
        }}
        onOpenAddressModal={() => {
          setCheckoutOpen(false);
          onOpenAddressModal?.({ returnToCheckout: true, reopenOnCancel: true });
        }}
        onEditAddressModal={(addr) => {
          setCheckoutOpen(false);
          onEditAddressModal?.(addr, { returnToCheckout: true, reopenOnCancel: true });
        }}
        hasDeliveryPin={hasDeliveryPin}
        roadDistanceKm={effectiveDistanceKm}
        maxRadiusKm={effectiveMaxRadiusKm}
        distanceOriginType={distanceOriginType}
        distanceOriginName={distanceOriginName}
        deliveryFee={displayDeliveryFee}
        baseDeliveryFee={baseDeliveryFee}
        extendedDistanceFee={extendedDistanceFee}
        isOutOfZone={isOutOfZone}
        customerName={customerName}
        onChangeCustomerName={setCustomerName}
        phoneInput={phoneInput}
        onChangePhoneInput={setPhoneInput}
        deliveryNote={deliveryNote}
        onChangeDeliveryNote={setDeliveryNote}
        paymentMethod={paymentMethod}
        onSelectPaymentMethod={handleSelectPaymentMethod}
        cashfreeStatus={cashfreeStatus}
        codEligibility={{
          blocked: isCodBlockedForCheckout,
          globalOff: effectiveCodGlobalOff,
          customerBlocked: effectiveCodCustomerBlocked,
          distanceBlocked: effectiveCodDistanceBlocked,
          maxDistanceKm: codEligibility.maxDistanceKm ?? localCodMaxDistanceKm,
          distanceReason: codEligibility.distanceReason || localCodDistanceReason,
          reason: codEligibility.reason || localCodDistanceReason,
        }}
        displayTotal={displayTotal}
        checkoutError={checkoutError}
        placingOrder={placingOrder}
        isCheckoutBlocked={isCheckoutBlocked}
        onPlaceOrder={handlePlaceOrder}
      />
    </div>
  );
}
