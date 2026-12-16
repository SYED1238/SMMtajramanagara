import React, { useState, useEffect } from 'react';
import { X, Clock, ArrowRight, PhoneCall, MessageCircle, ShoppingBag, RefreshCw, MapPin, Bike, Search, Zap, CheckCircle2, CreditCard, Loader2, Bell } from 'lucide-react';
import { ORDER_TRACK_STAGES } from '../data/tajData';
import {
  isOrderPaidOnline,
  isOrderPaidMidDelivery,
  isTakeawayOrderRecord,
  getOrderNumericTotal,
  canPayOrderMidDelivery
} from '../services/dataService';
import { getCustomerSession } from '../services/supabaseClient';
import {
  subscribeOrderWebPush,
  getSystemNotificationPermission,
  sendSystemNotification,
  isIphoneSafariNonStandalone
} from '../../notificationService.js';
import { useModalScrollLock } from '../utils/scrollLock';

export function TrackOrderModal({
  open,
  orders = [],
  loading = false,
  storeSettings = {},
  preferredOrderId = null,
  userPhone = '',
  onNotify = null,
  onRefresh,
  onLookupOrder,
  onClose,
  onViewMyOrders,
  onBrowseMenu,
  onCancelOrder,
  onPayMidDelivery,
  midPayLoadingOrderId = null,
}) {
  const activeOrders = orders.filter((o) => !['Delivered', 'Cancelled', 'Undelivered'].includes(o.status));
  const [selectedId, setSelectedId] = useState(null);
  const [cancelling, setCancelling] = useState(false);
  const [cancelErr, setCancelErr] = useState('');
  const [refreshing, setRefreshing] = useState(false);
  const [notifPerm, setNotifPerm] = useState(() => getSystemNotificationPermission());

  const [showLookup, setShowLookup] = useState(false);
  const [lookupId, setLookupId] = useState('');
  const [lookupToken, setLookupToken] = useState('');
  const [lookupErr, setLookupErr] = useState('');

  useEffect(() => {
    if (!open) return;
    setNotifPerm(getSystemNotificationPermission());
    if (preferredOrderId) {
      const cleanPref = String(preferredOrderId).replace(/^#+/, '').trim();
      if (cleanPref) {
        const hit = activeOrders.find(
          (o) =>
            String(o.id || '').replace(/^#+/, '') === cleanPref ||
            String(o.rawId || '').replace(/^#+/, '') === cleanPref
        );
        if (hit) {
          setSelectedId(hit.id);
        } else {
          setSelectedId(null);
        }
      }
    }
  }, [open, preferredOrderId, orders]);

  useModalScrollLock(open);

  if (!open) return null;

  const cleanPreferredOrderId = String(preferredOrderId || '').replace(/^#+/, '').trim();
  const preferredOrderMatch = cleanPreferredOrderId
    ? activeOrders.find(
        (o) =>
          String(o.id || '').replace(/^#+/, '') === cleanPreferredOrderId ||
          String(o.rawId || '').replace(/^#+/, '') === cleanPreferredOrderId
      ) || null
    : null;
  const currentOrder = cleanPreferredOrderId
    ? (preferredOrderMatch
        ? (activeOrders.find((o) => o.id === selectedId) || preferredOrderMatch)
        : null)
    : (activeOrders.find((o) => o.id === selectedId) || activeOrders[0] || null);
  const stageIdx = currentOrder ? currentOrder.stageIndex : 0;
  const hasNotifApi = typeof Notification !== 'undefined';
  const showIosHelper = isIphoneSafariNonStandalone();
  const showNotifBanner = Boolean(
    currentOrder &&
    (notifPerm === 'default' || (showIosHelper && notifPerm !== 'granted' && notifPerm !== 'denied'))
  );

  const handleEnableOrderNotifs = async () => {
    if (!currentOrder) return;
    const rawOrderId = currentOrder.rawId || currentOrder.id || '';
    const addrPhoneMatch = String(currentOrder.address || '').match(/\[Phone:\s*([+\d\s-]+)\]/i);
    const resolvedPhone = String(
      currentOrder.customerPhone ||
      currentOrder.customer_phone ||
      currentOrder.addressDetails?.phone ||
      (addrPhoneMatch ? addrPhoneMatch[1] : '') ||
      userPhone ||
      ''
    ).trim();
    let accessToken = '';
    try {
      const session = await getCustomerSession();
      accessToken = session?.access_token || '';
    } catch {}
    const subResult = await subscribeOrderWebPush({
      orderId: rawOrderId,
      customerPhone: resolvedPhone,
      trackingToken: currentOrder.trackingToken || '',
      accessToken,
      requestPermission: true
    });
    const nextPerm = getSystemNotificationPermission();
    setNotifPerm(nextPerm);
    if (nextPerm === 'granted') {
      onNotify?.(
        subResult?.subscribed
          ? '🔔 Live lock-screen order alerts enabled!'
          : '🔔 Live order alerts enabled! You will receive real-time updates.'
      );
      sendSystemNotification({
        title: '🍽️ Live Alerts Activated!',
        body: 'We will notify you on your lock screen as your food is prepared and delivered!',
        tag: 'notif-optin-success'
      });
    } else if (nextPerm === 'denied') {
      onNotify?.('⚠️ Notifications are blocked in browser settings. Please allow notifications in site settings.');
    }
  };

  const kitchenPhoneRaw = String(storeSettings?.restaurantPhone || storeSettings?.phone || storeSettings?.helpline || '+91 78297 42661').trim();
  const kitchenDigits = kitchenPhoneRaw.replace(/\D/g, '');
  const waNum = kitchenDigits.length === 10 ? `91${kitchenDigits}` : (kitchenDigits || '917829742661');
  const telHref = `tel:${kitchenPhoneRaw.replace(/\s+/g, '')}`;

  const handleManualRefresh = async () => {
    if (!onRefresh || refreshing) return;
    setRefreshing(true);
    try {
      await onRefresh();
    } finally {
      setRefreshing(false);
    }
  };

  const handleLookupSubmit = async (e) => {
    e.preventDefault();
    if (!lookupId.trim() || !lookupToken.trim() || !onLookupOrder) return;
    setLookupErr('');
    try {
      await onLookupOrder(lookupId.trim(), lookupToken.trim());
      setShowLookup(false);
      setLookupId('');
      setLookupToken('');
    } catch (err) {
      setLookupErr(err?.message || 'Could not locate order with that ID and tracking token.');
    }
  };

  return (
    <div
      data-scroll-lock-overlay="open"
      role="dialog"
      aria-modal="true"
      className="taj-modal-backdrop fixed inset-0 z-50 bg-[#180B10]/58 backdrop-blur-[3px] flex items-end md:items-center justify-center md:p-6"
      onClick={onClose}
    >
      <div
        className="w-full md:max-w-[540px] max-h-[86dvh] bg-[var(--taj-bg)] rounded-t-[28px] md:rounded-[28px] overflow-hidden flex flex-col shadow-2xl animate-sheet-up"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="px-5 py-4 border-b border-[var(--taj-border)] flex items-center justify-between bg-[var(--taj-surface)]">
          <div>
            <span className="text-[10px] font-extrabold uppercase tracking-wider text-[var(--taj-coral)]">
              Live Kitchen &amp; Rider Status
            </span>
            <h3 className="text-[18px] font-extrabold text-[var(--taj-ink)]">
              Track Your Order
            </h3>
          </div>
          <div className="flex items-center gap-2">
            {onRefresh && (
              <button
                type="button"
                onClick={handleManualRefresh}
                aria-label="Refresh order status"
                className="w-9 h-9 rounded-full taj-pill flex items-center justify-center text-[var(--taj-ink)] cursor-pointer"
              >
                <RefreshCw className={`w-4 h-4 ${refreshing ? 'animate-spin' : ''}`} />
              </button>
            )}
            <button
              type="button"
              onClick={onClose}
              aria-label="Close tracker"
              className="w-9 h-9 rounded-full taj-pill flex items-center justify-center text-[var(--taj-ink)] cursor-pointer"
            >
              <X className="w-4 h-4 stroke-[2.4]" />
            </button>
          </div>
        </div>

        <div className="flex-1 overflow-y-auto no-scrollbar p-5 space-y-4">
          {!currentOrder ? (
            loading ? (
              <div id="tracker-loading-state" className="taj-surface rounded-[22px] p-6 text-center space-y-3">
                <div className="w-10 h-10 rounded-full bg-[var(--taj-cream)] text-[var(--taj-pine)] mx-auto flex items-center justify-center">
                  <Loader2 className="w-5 h-5 animate-spin" />
                </div>
                <h4 className="text-[16px] font-extrabold text-[var(--taj-ink)]">
                  Loading your live order...
                </h4>
                <p className="text-[12px] text-[var(--taj-ink-muted)]">
                  Syncing latest kitchen &amp; delivery updates.
                </p>
              </div>
            ) : (
              <div id="tracker-empty-state" className="taj-surface rounded-[22px] p-6 text-center space-y-3">
                <div className="text-[34px]">🛵</div>
                <h4 className="text-[16px] font-extrabold text-[var(--taj-ink)]">
                  {cleanPreferredOrderId ? `Order #${cleanPreferredOrderId} Not Found` : 'No Active Orders Right Now'}
                </h4>
                <p className="text-[12px] text-[var(--taj-ink-muted)]">
                  Once you place an order, follow all 5 live SMM Taj Imperia kitchen &amp; delivery steps here.
                </p>
                <div className="flex flex-wrap items-center justify-center gap-2 pt-1">
                  <button
                    type="button"
                    onClick={() => {
                      onClose();
                      onBrowseMenu();
                    }}
                    className="inline-flex items-center gap-1.5 px-5 py-2.5 rounded-full bg-[var(--taj-pine)] text-white text-[12px] font-bold cursor-pointer"
                  >
                    <span>Order Fresh Dishes</span>
                  <ArrowRight className="w-3.5 h-3.5" />
                </button>
                  {onLookupOrder && (
                    <button
                      type="button"
                      onClick={() => setShowLookup((v) => !v)}
                      className="inline-flex items-center gap-1.5 px-4 py-2.5 rounded-full taj-pill text-[12px] font-bold text-[var(--taj-ink)] cursor-pointer"
                    >
                      <Search className="w-3.5 h-3.5" />
                      <span>Lookup Order</span>
                    </button>
                  )}
                </div>
              </div>
            )
          ) : (
            <>
              {activeOrders.length > 1 && (
                <div className="flex items-center gap-2 overflow-x-auto no-scrollbar">
                  {activeOrders.map((ord) => (
                    <button
                      key={ord.id}
                      type="button"
                      onClick={() => setSelectedId(ord.id)}
                      className={`px-3 py-1.5 rounded-full text-[11px] font-extrabold whitespace-nowrap cursor-pointer ${
                        ord.id === currentOrder.id
                          ? 'bg-[var(--taj-pine)] text-white'
                          : 'taj-pill text-[var(--taj-ink-muted)]'
                      }`}
                    >
                      #{ord.id} • {ord.status}
                    </button>
                  ))}
                </div>
              )}

              {/* SMM Taj 5-Step Progress Timeline */}
              <div className="taj-surface rounded-[22px] p-4 space-y-4">
                <div className="flex items-center justify-between gap-2">
                  <div>
                    <span className="text-[10.5px] font-extrabold text-[var(--taj-coral)] uppercase">
                      #{currentOrder.id}
                    </span>
                    <h4 className="text-[16px] font-extrabold text-[var(--taj-ink)]">
                      {currentOrder.statusLabel || ORDER_TRACK_STAGES[stageIdx]?.label || currentOrder.status}
                    </h4>
                  </div>
                  <div className="px-3 py-1.5 rounded-full bg-[var(--taj-coral-soft)] text-[var(--taj-ink)] text-[11.5px] font-extrabold inline-flex items-center gap-1.5">
                    <Clock className="w-3.5 h-3.5 text-[var(--taj-coral)]" />
                    <span>{currentOrder.eta || '20–28 mins'}</span>
                  </div>
                </div>

                <div className="relative pt-1">
                  <div className="absolute top-[19px] left-[10%] right-[10%] h-1 bg-[var(--taj-surface-soft)] rounded-full overflow-hidden">
                    <div
                      className="h-full bg-[var(--taj-pine)] transition-all duration-500"
                      style={{ width: `${(stageIdx / 4) * 100}%` }}
                    />
                  </div>
                  <div className="relative grid grid-cols-5 gap-1">
                    {ORDER_TRACK_STAGES.map((st, idx) => {
                      const done = idx <= stageIdx;
                      const current = idx === stageIdx;
                      return (
                        <div key={st.key} className="flex flex-col items-center text-center">
                          <div
                            className={`w-9 h-9 rounded-full flex items-center justify-center text-[13px] border-2 transition ${
                              current
                                ? 'bg-[var(--taj-coral)] text-[var(--taj-plum-deep)] border-white ring-4 ring-[var(--taj-coral)]/25 scale-105 font-extrabold'
                                : done
                                ? 'bg-[var(--taj-pine)] text-white border-white font-bold'
                                : 'bg-[var(--taj-bg)] text-[var(--taj-ink-muted)] border-[var(--taj-border)]'
                            }`}
                          >
                            {st.icon}
                          </div>
                          <span
                            className={`text-[9.5px] mt-1.5 leading-tight ${
                              done ? 'font-extrabold text-[var(--taj-ink)]' : 'font-medium text-[var(--taj-ink-muted)]'
                            }`}
                          >
                            {st.label}
                          </span>
                        </div>
                      );
                    })}
                  </div>
                </div>
              </div>

              {showNotifBanner && (
                <div className="order-notif-optin-banner" id="order-notif-optin-banner">
                  <div className="notif-banner-content">
                    <div className="notif-banner-info">
                      <span className="notif-banner-icon">🔔</span>
                      <span className="notif-banner-text">
                        <strong>Live Lock-Screen Order Updates:</strong> Get instant alerts when your food is cooking and arriving!
                      </span>
                    </div>
                    {showIosHelper && (
                      <p className="notif-banner-ios-helper" id="order-notif-ios-helper">
                        On iPhone, tap Share → Add to Home Screen for live lock-screen alerts.
                      </p>
                    )}
                  </div>
                  {hasNotifApi && (
                    <button
                      type="button"
                      className="btn-enable-order-notifs"
                      id="btn-enable-order-notifs"
                      onClick={handleEnableOrderNotifs}
                    >
                      <Bell className="w-3.5 h-3.5" />
                      <span>Get Live Lock-Screen Order Updates</span>
                    </button>
                  )}
                </div>
              )}

              <div className="taj-surface rounded-[18px] p-3.5 space-y-2">
                <div className="flex items-center justify-between">
                  <span className="text-[11px] font-extrabold uppercase tracking-wider text-[var(--taj-ink-muted)]">
                    Order Summary
                  </span>
                  <span className="text-[13.5px] font-black text-[var(--taj-ink)] tabular-nums">
                    ₹{Number(currentOrder.total || 0).toFixed(0)}
                  </span>
                </div>
                <p className="text-[12px] text-[var(--taj-ink)] font-semibold leading-relaxed">
                  {currentOrder.items.join(' • ')}
                </p>
                {currentOrder.address && (
                  <p className="text-[11px] text-[var(--taj-ink-muted)] flex items-start gap-1.5">
                    <MapPin className="w-3.5 h-3.5 text-[var(--taj-coral)] shrink-0 mt-0.5" />
                    <span>{currentOrder.address}</span>
                  </p>
                )}
                {currentOrder.pickupCode && (
                  <p className="text-[11px] text-[var(--taj-ink-muted)]">
                    Pickup Code: <strong className="text-[var(--taj-ink)]">#{currentOrder.pickupCode}</strong> •{' '}
                    {isOrderPaidOnline(currentOrder)
                      ? (isOrderPaidMidDelivery(currentOrder) ? '💳 Paid Online Mid-Delivery ✅ (₹0 due)' : '💳 Paid Online ✅ (₹0 due)')
                      : (currentOrder.paymentStatus || currentOrder.paymentMethod)}
                  </p>
                )}
                {currentOrder.rider && (
                  <div className="pt-1 border-t border-[var(--taj-border)] flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2 text-[11px]">
                      <Bike className="w-3.5 h-3.5 text-[var(--taj-pine)]" />
                      <span className="text-[var(--taj-ink-muted)]">
                        Rider: <strong className="text-[var(--taj-ink)]">{currentOrder.rider}</strong>
                        {currentOrder.assignedRiderVehicle ? ` (${currentOrder.assignedRiderVehicle})` : ''}
                      </span>
                    </div>
                    {currentOrder.assignedRiderPhone && (
                      <a
                        href={`tel:${String(currentOrder.assignedRiderPhone).replace(/\s+/g, '')}`}
                        className="px-2.5 py-1 rounded-full bg-[var(--taj-pine)] text-white text-[10px] font-bold inline-flex items-center gap-1"
                      >
                        <PhoneCall className="w-2.5 h-2.5" />
                        <span>Call Rider</span>
                      </a>
                    )}
                  </div>
                )}
              </div>

              {canPayOrderMidDelivery(currentOrder) && typeof onPayMidDelivery === 'function' && (() => {
                const payableAmt = getOrderNumericTotal(currentOrder);
                const takeaway = isTakeawayOrderRecord(currentOrder);
                const isOnWay = String(currentOrder.rawStatus || currentOrder.status || '').toLowerCase().includes('way');
                const headline = takeaway
                  ? 'Pay Online Now — Express Pickup'
                  : (isOnWay ? 'Pay Now for Hassle-Free Delivery' : 'Pay Online Now — Hassle-Free Handover');
                const subline = takeaway
                  ? `Skip the counter billing wait — pay ₹${payableAmt} online via UPI or Card.`
                  : (currentOrder.riderWaitingAtDoorstep
                      ? `Rider is at your door! Pay ₹${payableAmt} online right now — no cash or QR scan needed.`
                      : `No doorstep cash or QR wait — pay ₹${payableAmt} via UPI/Card and rider gets updated live.`);
                const cleanCurr = String(currentOrder.rawId || currentOrder.id || '').replace(/^#/, '');
                const isPayingThis = Boolean(midPayLoadingOrderId && String(midPayLoadingOrderId).replace(/^#/, '') === cleanCurr);
                return (
                  <div className="rounded-[20px] border border-[#34D399] bg-gradient-to-br from-[#FFFBEB] to-[#ECFDF5] p-3.5 space-y-2.5 shadow-sm">
                    <div className="flex items-start gap-2.5">
                      <div className="w-9 h-9 rounded-xl bg-[#059669] text-white flex items-center justify-center shrink-0 shadow-sm">
                        <Zap className="w-4 h-4" />
                      </div>
                      <div>
                        <p className="text-[12.5px] font-extrabold text-[#064E3B] leading-snug">{headline}</p>
                        <p className="text-[11px] font-semibold text-[#047857] leading-snug mt-0.5">{subline}</p>
                      </div>
                    </div>
                    <button
                      type="button"
                      disabled={isPayingThis}
                      onClick={() => onPayMidDelivery(currentOrder)}
                      className="w-full py-2.5 px-4 rounded-xl bg-gradient-to-r from-[#059669] to-[#047857] text-white text-[12.5px] font-extrabold inline-flex items-center justify-center gap-2 shadow-sm cursor-pointer disabled:opacity-70"
                    >
                      {isPayingThis ? (
                        <>
                          <Loader2 className="w-4 h-4 animate-spin" />
                          <span>Opening Cashfree Payment...</span>
                        </>
                      ) : (
                        <>
                          <CreditCard className="w-4 h-4" />
                          <span>Pay ₹{payableAmt} Online Now</span>
                        </>
                      )}
                    </button>
                  </div>
                );
              })()}

              {!canPayOrderMidDelivery(currentOrder) && isOrderPaidMidDelivery(currentOrder) && !['Cancelled', 'Undelivered'].includes(currentOrder.status) && (
                <div className="rounded-[20px] border border-[#10B981] bg-[#ECFDF5] p-3.5 flex items-start gap-2.5">
                  <div className="w-8 h-8 rounded-xl bg-[#059669] text-white flex items-center justify-center shrink-0">
                    <CheckCircle2 className="w-4 h-4" />
                  </div>
                  <div>
                    <p className="text-[12px] font-extrabold text-[#064E3B]">Paid Online Mid-Delivery</p>
                    <p className="text-[11px] font-semibold text-[#047857] mt-0.5">
                      ₹0 to collect at delivery — kitchen & delivery partner updated live!
                    </p>
                  </div>
                </div>
              )}

              {currentOrder.canCancel && typeof onCancelOrder === 'function' && (
                <div className="space-y-1.5">
                  <button
                    type="button"
                    disabled={cancelling}
                    onClick={async () => {
                      setCancelErr('');
                      setCancelling(true);
                      try {
                        await onCancelOrder(currentOrder);
                      } catch (err) {
                        setCancelErr(err?.message || 'Could not cancel order');
                      } finally {
                        setCancelling(false);
                      }
                    }}
                    className="w-full py-2.5 rounded-2xl border border-[#DC2626]/30 bg-[#FEF2F2] text-[#B91C1C] text-[12px] font-bold cursor-pointer disabled:opacity-60"
                  >
                    {cancelling ? 'Cancelling...' : 'Cancel Order (Within 2 mins)'}
                  </button>
                  {cancelErr && <p className="text-[11px] font-semibold text-[#DC2626] text-center">{cancelErr}</p>}
                </div>
              )}

              <div className="grid grid-cols-2 gap-2.5">
                <a
                  href={telHref}
                  className="taj-pill rounded-2xl p-2.5 flex items-center justify-center gap-2 text-[12px] font-bold text-[var(--taj-ink)]"
                >
                  <PhoneCall className="w-3.5 h-3.5 text-[var(--taj-coral)]" />
                  <span>Call Kitchen</span>
                </a>
                <a
                  href={`https://wa.me/${waNum}`}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="taj-pill rounded-2xl p-2.5 flex items-center justify-center gap-2 text-[12px] font-bold text-[#15803D]"
                >
                  <MessageCircle className="w-3.5 h-3.5" />
                  <span>WhatsApp Help</span>
                </a>
              </div>
            </>
          )}

          {showLookup && onLookupOrder && (
            <form onSubmit={handleLookupSubmit} className="taj-surface rounded-[20px] p-4 space-y-2.5 animate-pop-in">
              <p className="text-[12px] font-extrabold text-[var(--taj-ink)]">Track Order by ID &amp; Token</p>
              <input
                type="text"
                value={lookupId}
                onChange={(e) => setLookupId(e.target.value)}
                placeholder="Order ID (e.g. #TAJ-123456)"
                className="w-full px-3 py-2 rounded-xl bg-[var(--taj-bg)] border border-[var(--taj-border)] text-[12px]"
              />
              <input
                type="text"
                value={lookupToken}
                onChange={(e) => setLookupToken(e.target.value)}
                placeholder="Tracking Token UUID"
                className="w-full px-3 py-2 rounded-xl bg-[var(--taj-bg)] border border-[var(--taj-border)] text-[12px]"
              />
              {lookupErr && <p className="text-[11px] text-[#DC2626] font-semibold">{lookupErr}</p>}
              <button
                type="submit"
                className="w-full py-2 rounded-full bg-[var(--taj-pine)] text-white text-[12px] font-bold cursor-pointer"
              >
                Track Order
              </button>
            </form>
          )}
        </div>

        <div className="px-5 py-3.5 bg-[var(--taj-surface)] border-t border-[var(--taj-border)] flex items-center justify-between">
          <button
            type="button"
            onClick={() => {
              onClose();
              onViewMyOrders();
            }}
            className="inline-flex items-center gap-1.5 text-[12px] font-extrabold text-[var(--taj-pine)] cursor-pointer"
          >
            <ShoppingBag className="w-3.5 h-3.5" />
            <span>View Order History</span>
          </button>
          <button
            type="button"
            onClick={onClose}
            className="px-4 py-1.5 rounded-full bg-[var(--taj-pine)] text-white text-[11.5px] font-bold cursor-pointer"
          >
            Done
          </button>
        </div>
      </div>
    </div>
  );
}
