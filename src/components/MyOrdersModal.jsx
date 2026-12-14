import React, { useState } from 'react';
import { X, RotateCcw, Bike, ShoppingBag, Loader2, Zap } from 'lucide-react';
import {
  isOrderPaidOnline,
  isOrderPaidMidDelivery,
  canPayOrderMidDelivery,
  getOrderNumericTotal
} from '../services/dataService';
import { useModalScrollLock } from '../utils/scrollLock';

function getStatusBadgeStyle(status, isLive) {
  if (isLive) return 'bg-[var(--taj-coral-soft)] text-[var(--taj-plum)]';
  if (status === 'Delivered') return 'bg-[#ECFDF5] text-[#15803D]';
  if (status === 'Cancelled') return 'bg-[#FEF2F2] text-[#B91C1C]';
  if (status === 'Undelivered') return 'bg-[#FFFBEB] text-[#B45309]';
  return 'bg-[var(--taj-surface-soft)] text-[var(--taj-ink-muted)]';
}

export function MyOrdersModal({
  open,
  orders = [],
  loading = false,
  onClose,
  onReorder,
  onTrackOrder,
  onExploreMenu,
  onPayMidDelivery,
  midPayLoadingOrderId = null,
}) {
  const [filter, setFilter] = useState('all');
  useModalScrollLock(open);

  if (!open) return null;

  const activeCount = orders.filter((o) => !['Delivered', 'Cancelled', 'Undelivered'].includes(o.status)).length;
  const deliveredCount = orders.filter((o) => o.status === 'Delivered').length;

  const filtered = orders.filter((o) => {
    if (filter === 'active') return !['Delivered', 'Cancelled', 'Undelivered'].includes(o.status);
    if (filter === 'delivered') return o.status === 'Delivered';
    return true;
  });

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
        <div className="px-5 py-4 bg-[var(--taj-surface)] border-b border-[var(--taj-border)] flex items-start justify-between">
          <div className="flex items-center gap-3">
            <span className="w-10 h-10 rounded-2xl bg-[var(--taj-coral-soft)] flex items-center justify-center text-[19px]">
              🛍️
            </span>
            <div>
              <h3 className="text-[18px] font-extrabold text-[var(--taj-ink)] leading-tight">
                My Orders
              </h3>
              <p className="text-[11px] text-[var(--taj-ink-muted)]">
                Active deliveries, past orders &amp; receipts
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close My Orders"
            className="w-8 h-8 rounded-full taj-pill flex items-center justify-center text-[var(--taj-ink)] cursor-pointer"
          >
            <X className="w-4 h-4 stroke-[2.4]" />
          </button>
        </div>

        <div className="px-5 pt-3 pb-2 flex items-center gap-2 overflow-x-auto no-scrollbar">
          {[
            { id: 'all', label: `All (${orders.length})` },
            { id: 'active', label: `🛵 Active (${activeCount})` },
            { id: 'delivered', label: `✅ Delivered (${deliveredCount})` },
          ].map((tab) => {
            const active = filter === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                onClick={() => setFilter(tab.id)}
                className={`px-3.5 py-1.5 rounded-full text-[11.5px] font-bold whitespace-nowrap transition cursor-pointer ${
                  active
                    ? 'bg-[var(--taj-pine)] text-white shadow-sm'
                    : 'taj-pill text-[var(--taj-ink-muted)]'
                }`}
              >
                {tab.label}
              </button>
            );
          })}
        </div>

        <div className="flex-1 overflow-y-auto no-scrollbar p-5 pt-2 space-y-3">
          {loading && orders.length === 0 ? (
            <div className="taj-surface rounded-[22px] p-8 text-center space-y-2">
              <Loader2 className="w-6 h-6 animate-spin text-[var(--taj-pine)] mx-auto" />
              <p className="text-[12px] font-semibold text-[var(--taj-ink-muted)]">Loading your orders...</p>
            </div>
          ) : filtered.length === 0 ? (
            <div className="taj-surface rounded-[22px] p-6 text-center space-y-2.5">
              <ShoppingBag className="w-9 h-9 text-[var(--taj-coral)] mx-auto" />
              <h4 className="text-[15px] font-extrabold text-[var(--taj-ink)]">
                No Orders Found
              </h4>
              <p className="text-[11.5px] text-[var(--taj-ink-muted)]">
                Orders placed from this device or signed-in Google account appear here automatically.
              </p>
              <button
                type="button"
                onClick={() => {
                  onClose();
                  onExploreMenu();
                }}
                className="px-5 py-2 rounded-full bg-[var(--taj-pine)] text-white text-[12px] font-bold cursor-pointer"
              >
                Explore Menu
              </button>
            </div>
          ) : (
            filtered.map((ord) => {
              const isLive = !['Delivered', 'Cancelled', 'Undelivered'].includes(ord.status);
              return (
                <div key={ord.id} className="taj-surface rounded-[20px] p-3.5 space-y-2">
                  <div className="flex items-center justify-between">
                    <div>
                      <span className="text-[12px] font-extrabold text-[var(--taj-ink)]">
                        #{ord.id}
                      </span>
                      <p className="text-[10.5px] text-[var(--taj-ink-muted)]">{ord.date}</p>
                    </div>
                    <span
                      className={`text-[10.5px] font-extrabold px-2.5 py-0.5 rounded-full ${getStatusBadgeStyle(ord.status, isLive)}`}
                    >
                      {ord.status}
                    </span>
                  </div>
                  <p className="text-[12px] font-semibold text-[var(--taj-ink)]">
                    {ord.items.join(' • ')}
                  </p>
                  {ord.address && (
                    <p className="text-[10.5px] text-[var(--taj-ink-muted)] truncate">
                      📍 {ord.address}
                    </p>
                  )}
                  {ord.refundMessage && (
                    <p className="text-[10.5px] font-semibold text-[#15803D]">
                      💳 {ord.refundMessage}
                    </p>
                  )}
                  <div className="pt-2 border-t border-[var(--taj-border)] flex items-center justify-between gap-2">
                    <div>
                      <span className="text-[13px] font-black text-[var(--taj-ink)] tabular-nums">
                        ₹{Number(ord.total || 0).toFixed(0)}
                      </span>
                      <span className="ml-2 text-[10px] font-semibold text-[var(--taj-ink-muted)]">
                        {isOrderPaidOnline(ord)
                          ? (isOrderPaidMidDelivery(ord) ? 'Paid Online Mid-Delivery ✅' : 'Paid Online ✅')
                          : (ord.paymentStatus || ord.paymentMethod)}
                      </span>
                    </div>
                    <div className="flex items-center gap-2 flex-wrap justify-end">
                      {isLive && canPayOrderMidDelivery(ord) && typeof onPayMidDelivery === 'function' && (() => {
                        const payableAmt = getOrderNumericTotal(ord);
                        const cleanOrd = String(ord.rawId || ord.id || '').replace(/^#/, '');
                        const isPayingThis = Boolean(midPayLoadingOrderId && String(midPayLoadingOrderId).replace(/^#/, '') === cleanOrd);
                        return (
                          <button
                            type="button"
                            disabled={isPayingThis}
                            onClick={() => onPayMidDelivery(ord)}
                            className="inline-flex items-center gap-1 px-3 py-1.5 rounded-full bg-gradient-to-r from-[#059669] to-[#047857] text-white text-[11px] font-extrabold cursor-pointer disabled:opacity-70 shadow-sm"
                            title="Pay Online Now for hassle-free delivery"
                          >
                            {isPayingThis ? <Loader2 className="w-3 h-3 animate-spin" /> : <Zap className="w-3 h-3" />}
                            <span>{payableAmt > 0 ? `Pay ₹${payableAmt} Now` : 'Pay Now'}</span>
                          </button>
                        );
                      })()}
                      {isLive && (
                        <button
                          type="button"
                          onClick={() => {
                            onClose();
                            onTrackOrder();
                          }}
                          className="inline-flex items-center gap-1 px-3 py-1.5 rounded-full bg-[var(--taj-plum)] text-white text-[11px] font-bold cursor-pointer"
                        >
                          <Bike className="w-3 h-3" />
                          <span>Track Live</span>
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => {
                          onReorder(ord);
                          onClose();
                        }}
                        className="inline-flex items-center gap-1 px-3 py-1.5 rounded-full bg-[var(--taj-pine)] text-white text-[11px] font-bold cursor-pointer"
                      >
                        <RotateCcw className="w-3 h-3" />
                        <span>Reorder</span>
                      </button>
                    </div>
                  </div>
                </div>
              );
            })
          )}
        </div>
      </div>
    </div>
  );
}
