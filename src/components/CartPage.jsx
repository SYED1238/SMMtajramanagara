import React, { useState } from 'react';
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

export function CartPage({
  cart,
  selectedBranch,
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

  const subtotal = cart.reduce((sum, entry) => sum + entry.unitPrice * entry.quantity, 0);
  const freeDeliveryThreshold = 349;
  const deliveryFee =
    appliedPromo === 'FREETAJ' || subtotal >= freeDeliveryThreshold || subtotal === 0 ? 0 : 35;
  const discount = appliedPromo === 'TAJ15' ? Math.round(subtotal * 0.15) : 0;
  const total = Math.max(0, subtotal + deliveryFee - discount);
  const earnedPoints = Math.round(total / 5);

  const isCheckoutBlocked = statusMode !== 'open';
  const mins = Math.floor(Math.max(0, rushRemainingSeconds) / 60);
  const secs = Math.max(0, rushRemainingSeconds) % 60;

  const handleApplyPromo = (codeToTry) => {
    const clean = (codeToTry ?? promoCode).trim().toUpperCase();
    if (!clean) return;
    if (clean === 'TAJ15' || clean === 'FREETAJ') {
      setAppliedPromo(clean);
      setPromoCode(clean);
      setPromoError('');
    } else {
      setPromoError('Try code TAJ15 (15% off) or FREETAJ (Free Delivery)');
    }
  };

  const handlePlaceOrder = () => {
    if (isCheckoutBlocked) return;
    const id = `TAJ-${Math.floor(5000 + Math.random() * 4999)}`;
    const newOrder = {
      id,
      date: 'Just now',
      items: cart.map((c) => `${c.dish.name}${c.quantity > 1 ? ` ×${c.quantity}` : ''}`),
      total,
      status: 'Accepted',
      stageIndex: 0,
      eta: selectedBranch.eta,
      rider: 'Assigned Soon',
      itemIds: cart.map((c) => c.dish.id),
    };
    setOrderNumber(id);
    setOrderPlaced(true);
    onAwardPoints(earnedPoints);
    onOrderCreated?.(newOrder);
    onClearCart();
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
              Preparing fresh at {selectedBranch.branch}. Arriving in{' '}
              <strong className="text-[var(--taj-ink)]">{selectedBranch.eta}</strong>.
            </p>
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

        {/* Right Column: Promo + Bill Summary + Savera Working Status Guard */}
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
                <span className="font-bold text-[var(--taj-ink)] tabular-nums">₹{subtotal.toFixed(0)}</span>
              </div>
              <div className="flex justify-between text-[var(--taj-ink-muted)]">
                <span>Kitchen Packaging &amp; Delivery</span>
                <span className="font-bold text-[var(--taj-ink)] tabular-nums">
                  {deliveryFee === 0 ? 'FREE' : `₹${deliveryFee}`}
                </span>
              </div>
              {discount > 0 && (
                <div className="flex justify-between text-[#15803D]">
                  <span>Promo Discount ({appliedPromo})</span>
                  <span className="font-bold tabular-nums">-₹{discount}</span>
                </div>
              )}
              <div className="flex justify-between pt-2 border-t border-[var(--taj-border)] text-[15px] font-black text-[var(--taj-ink)]">
                <span>Total Payable</span>
                <span className="tabular-nums">₹{total.toFixed(0)}</span>
              </div>
            </div>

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
              disabled={isCheckoutBlocked}
              className={`w-full py-3.5 rounded-full text-[13px] font-extrabold flex items-center justify-center gap-2 transition shadow-md ${
                isCheckoutBlocked
                  ? 'bg-[#CBD5E1] text-[#475569] cursor-not-allowed'
                  : 'bg-[var(--taj-pine)] hover:bg-[var(--taj-pine-hover)] text-white cursor-pointer active:scale-98'
              }`}
            >
              <span>
                {statusMode === 'rush'
                  ? `⏸️ Rush Paused (${mins}m ${String(secs).padStart(2, '0')}s left)`
                  : statusMode === 'closed'
                  ? `🌙 Reopens at ${openTime}`
                  : `Place Order • ₹${total.toFixed(0)}`}
              </span>
              {!isCheckoutBlocked && <ArrowRight className="w-4 h-4" />}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
