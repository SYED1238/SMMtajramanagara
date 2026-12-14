import React from 'react';
import { Home, Store, UtensilsCrossed, LayoutGrid, Bike, ShoppingBag, User, ArrowRight } from 'lucide-react';

export function BottomNav({
  activeTab,
  onChangeTab,
  onOpenCategories,
  onOpenCorners,
  hasCorners = false,
  cornersOpen = false,
  onOpenTrack,
  cartCount,
  cartTotal,
  storeSettings = {},
  hasActiveOrder,
  activeAvatar,
  isLoggedIn,
}) {
  const showCornersPill = hasCorners && typeof onOpenCorners === 'function';
  const capsuleItems = [
    { id: 'home', label: 'Home', Icon: Home, action: () => onChangeTab('home') },
    ...(showCornersPill
      ? [{ id: 'corners', label: 'Corners', Icon: Store, action: onOpenCorners }]
      : []),
    { id: 'menu', label: 'Menu', Icon: UtensilsCrossed, action: () => onChangeTab('menu') },
    { id: 'category', label: 'Category', Icon: LayoutGrid, action: onOpenCategories },
    { id: 'track', label: 'Track', Icon: Bike, action: onOpenTrack, isTrack: true },
    { id: 'cart', label: 'Cart', Icon: ShoppingBag, action: () => onChangeTab('cart'), isCart: true },
  ];

  const isProfileActive = activeTab === 'profile';

  const s = storeSettings || {};
  let unlockTarget = 0;
  let unlockLabel = '';
  if (s.unlockedDealsEnabled) {
    unlockTarget = Number(s.unlockedDealsMinOrder) || 299;
    unlockLabel = `${Number(s.unlockedDealsDiscountPct) || 15}% OFF`;
  } else if (s.offerActive !== false && (s.offerCode || s.offerPromoCode)) {
    unlockTarget = Number(s.offerMinOrder) || 299;
    const code = String(s.offerCode || s.offerPromoCode).trim().toUpperCase();
    const isFlat = ['flat', 'fixed', 'amount'].includes(String(s.offerDiscountType || 'percent').toLowerCase());
    const valText = isFlat ? `₹${Number(s.offerDiscountAmount) || 50} OFF` : `${Number(s.offerDiscountPercent) || 15}% OFF`;
    unlockLabel = `${code} (${valText})`;
  } else if (s.freeDeliveryEnabled !== false && Number(s.freeDeliveryThreshold) > 0) {
    unlockTarget = Number(s.freeDeliveryThreshold);
    unlockLabel = 'FREE DELIVERY';
  }

  const showDealStrip = (activeTab === 'home' || activeTab === 'menu') && cartCount > 0;
  const remaining = unlockTarget > 0 ? Math.max(0, unlockTarget - cartTotal) : 0;
  const progressPct = unlockTarget > 0 ? Math.min(100, Math.round((cartTotal / unlockTarget) * 100)) : 100;

  return (
    <div className="md:hidden shrink-0 z-30 flex flex-col">
      {showDealStrip && (
        <div className="px-3.5 pb-1.5">
          <button
            type="button"
            onClick={() => onChangeTab('cart')}
            className="w-full rounded-[20px] bg-[var(--taj-plum)] text-white px-3.5 py-2 shadow-lg flex items-center justify-between gap-2.5 cursor-pointer active:scale-[0.99] transition"
          >
            <div className="min-w-0 flex-1 text-left">
              <div className="flex items-center gap-1.5 text-[10.5px] font-extrabold">
                <span>
                  {cartCount} {cartCount === 1 ? 'ITEM' : 'ITEMS'}
                </span>
                <span className="opacity-50">•</span>
                <span className="text-[var(--taj-coral)] tabular-nums">₹{cartTotal.toFixed(0)}</span>
                {unlockLabel && (
                  <span className="text-[10px] font-semibold text-white/80 truncate">
                    {remaining > 0
                      ? `Add ₹${remaining.toFixed(0)} for ${unlockLabel}`
                      : `Unlocked ${unlockLabel}!`}
                  </span>
                )}
              </div>
              {unlockTarget > 0 && (
                <div className="mt-1 h-1 w-full rounded-full bg-white/15 overflow-hidden">
                  <div
                    className="h-full rounded-full bg-[var(--taj-coral)] transition-all duration-300"
                    style={{ width: `${progressPct}%` }}
                  />
                </div>
              )}
            </div>
            <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-[var(--taj-coral)] text-[var(--taj-plum-deep)] text-[10.5px] font-extrabold shrink-0">
              <span>View Cart</span>
              <ArrowRight className="w-3 h-3 stroke-[2.6]" />
            </span>
          </button>
        </div>
      )}

      <nav
        aria-label="Bottom Navigation"
        className="px-3 pb-3 pt-1 flex items-center justify-center gap-2.5"
      >
        <div className={`flex-1 ${showCornersPill ? 'max-w-[356px]' : 'max-w-[324px]'} h-[54px] rounded-[32px] taj-nav-capsule px-1.5 flex items-center justify-around`}>
          {capsuleItems.map(({ id, label, Icon, action, isCart, isTrack }) => {
            const isActive = cornersOpen ? id === 'corners' : activeTab === id;

            return (
              <button
                key={id}
                type="button"
                onClick={action}
                aria-label={label}
                className={`relative flex-1 h-[42px] rounded-[22px] flex flex-col items-center justify-center gap-[2px] transition active:scale-95 cursor-pointer min-w-0 ${
                  isActive
                    ? 'bg-[var(--taj-pine)] text-white shadow-sm'
                    : isTrack && hasActiveOrder
                    ? 'text-[#15803D] hover:bg-[var(--taj-surface-soft)]'
                    : 'text-[var(--taj-ink-muted)] hover:text-[var(--taj-ink)]'
                }`}
              >
                <div className="relative flex items-center justify-center">
                  <Icon
                    className={`w-[17px] h-[17px] transition-transform ${
                      isActive ? 'stroke-[2.3] scale-105' : 'stroke-[1.95]'
                    }`}
                  />

                  {isTrack && hasActiveOrder && (
                    <span className="absolute -top-0.5 -right-1.5 flex h-2 w-2">
                      <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-[#22C55E] opacity-75" />
                      <span className="relative inline-flex rounded-full h-2 w-2 bg-[#16A34A] ring-1 ring-white" />
                    </span>
                  )}

                  {isCart && cartCount > 0 && (
                    <span
                      className={`absolute -top-1.5 -right-2.5 min-w-[16px] h-[16px] px-1 rounded-full text-[9.5px] font-extrabold flex items-center justify-center leading-none border shadow-xs ${
                        isActive
                          ? 'bg-[var(--taj-coral)] text-[var(--taj-plum-deep)] border-[var(--taj-pine)]'
                          : 'bg-[var(--taj-pine)] text-white border-white'
                      }`}
                    >
                      {cartCount}
                    </span>
                  )}
                </div>

                <span
                  className={`text-[9.5px] leading-none tracking-[0.01em] ${
                    isActive ? 'font-extrabold' : 'font-bold'
                  }`}
                >
                  {label}
                </span>
              </button>
            );
          })}
        </div>

        <button
          type="button"
          onClick={() => onChangeTab('profile')}
          aria-label="My Profile & Settings"
          title="Profile & Settings"
          className={`w-[52px] h-[52px] rounded-full shrink-0 flex items-center justify-center shadow-[0_10px_26px_rgba(34,11,20,0.2)] transition transform active:scale-95 cursor-pointer border-2 ${
            isProfileActive
              ? 'border-[var(--taj-pine)] ring-2 ring-[var(--taj-coral)]/50 scale-105'
              : 'border-white hover:border-[var(--taj-coral)]'
          }`}
          style={{
            backgroundColor: isLoggedIn && activeAvatar ? activeAvatar.bg : 'var(--taj-surface)',
          }}
        >
          {isLoggedIn && activeAvatar ? (
            <span className="text-[24px] leading-none select-none" aria-hidden="true">
              {activeAvatar.emoji}
            </span>
          ) : (
            <User className="w-[21px] h-[21px] text-[var(--taj-ink)] stroke-[2.1]" />
          )}
        </button>
      </nav>
    </div>
  );
}
