import React, { useState } from 'react';
import {
  Bell,
  Search,
  X,
  ChevronDown,
  MapPin,
  Clock,
  ShoppingBag,
  Bike,
  User,
  Settings,
  LogOut,
  SunMedium,
  Leaf,
  Moon,
  Sparkles,
  Tag,
  Radio,
} from 'lucide-react';
import { BrandLogo } from './BrandLogo';

export function TopBar({
  activeTab,
  onChangeTab,
  onOpenCategories,
  onOpenCorners,
  hasCorners = false,
  cornersOpen = false,
  onOpenTrack,
  onOpenOrdersModal,
  hasActiveOrder,
  orders = [],
  storeSettings = {},
  cartCount,
  cartTotal,
  selectedBranch,
  selectedAddress,
  savedAddressesCount = 0,
  onOpenAddressModal,
  searchQuery,
  onSearchChange,
  isLoggedIn,
  authUser,
  userName,
  userPhone,
  activeAvatar,
  theme,
  onToggleTheme,
  statusMode,
  rushRemainingSeconds,
  openTime = '11:00 AM',
  closeTime = '11:30 PM',
  closedInfo = null,
  onCycleStatusMode,
  onSignOut,
  onSignIn,
}) {
  const [showNotifs, setShowNotifs] = useState(false);
  const [showBranchMenu, setShowBranchMenu] = useState(false);
  const [showUserDropdown, setShowUserDropdown] = useState(false);

  const desktopTabs = [
    { id: 'home', label: 'Home', onClick: () => onChangeTab('home') },
    { id: 'menu', label: 'Menu', onClick: () => onChangeTab('menu') },
    ...(hasCorners && typeof onOpenCorners === 'function'
      ? [{ id: 'corners', label: 'Corners', onClick: onOpenCorners }]
      : []),
    { id: 'categories', label: 'Categories', onClick: onOpenCategories },
    { id: 'track', label: 'Track', onClick: onOpenTrack, isTrack: true },
    { id: 'offers', label: 'Offers', onClick: () => onChangeTab('offers') },
  ];

  const mins = Math.floor(Math.max(0, rushRemainingSeconds) / 60);
  const secs = Math.max(0, rushRemainingSeconds) % 60;
  const isMaintenance = statusMode === 'closed' && closedInfo?.closedMode === 'maintenance';

  const statusMeta =
    statusMode === 'open'
      ? {
          dot: 'bg-[#16A34A]',
          pill: 'bg-[#ECFDF5] text-[#14532D] border-[#16A34A]/25',
          shortLabel: 'Open Now',
          fullLabel: `Open • ${openTime} – ${closeTime}`,
        }
      : statusMode === 'rush'
      ? {
          dot: 'bg-[#D97706]',
          pill: 'bg-[#FFFBEB] text-[#92400E] border-[#D97706]/30',
          shortLabel: `Rush ${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`,
          fullLabel: `Rush Pause (${mins}m ${secs}s)`,
        }
      : isMaintenance
      ? {
          dot: 'bg-[#D97706] animate-pulse',
          pill: 'bg-[#FFFBEB] text-[#92400E] border-[#D97706]/35',
          shortLabel: 'Maintenance',
          fullLabel: `Maintenance • Resumes ${closedInfo?.openTimeStr || '12:30 PM'}`,
        }
      : {
          dot: 'bg-[#64748B]',
          pill: 'bg-[#F1F5F9] text-[#334155] border-[#64748B]/25',
          shortLabel: 'Closed',
          fullLabel: `Closed • Opens ${openTime}`,
        };

  const activeOrders = orders.filter((o) => !['Delivered', 'Cancelled', 'Undelivered'].includes(o.status));
  const offerActive = storeSettings?.offerActive !== false && Boolean(storeSettings?.offerCode || storeSettings?.offerPromoCode);
  const offerCode = String(storeSettings?.offerCode || storeSettings?.offerPromoCode || '').trim().toUpperCase();
  const offerPct = Number(storeSettings?.offerDiscountPercent) || 15;
  const offerMin = Number(storeSettings?.offerMinOrder) || 299;
  const dealsEnabled = Boolean(storeSettings?.unlockedDealsEnabled);

  const userSubline = authUser?.email
    ? authUser.email
    : userPhone
    ? `+91 ${userPhone}`
    : isLoggedIn
    ? 'Signed-in Customer'
    : 'Sign in for synced orders & addresses';

  return (
    <header className="taj-topbar-chrome relative z-30 shrink-0 md:sticky md:top-0 bg-[var(--taj-bg)]/94 backdrop-blur-md border-b border-[var(--taj-border)]">
      <div className="max-w-[1280px] mx-auto px-3 md:px-4 xl:px-6 py-2.5 md:py-3 flex items-center justify-between gap-2 lg:gap-3">
        {/* Left: Brand Logo & Live Kitchen Info Pill */}
        <div className="flex items-center gap-2.5 shrink-0">
          <button
            type="button"
            onClick={() => onChangeTab('home')}
            className="text-left cursor-pointer focus:outline-none shrink-0"
          >
            <BrandLogo
              addressLabel={selectedAddress?.address || selectedBranch.label}
              mapUrl={selectedBranch.mapUrl}
              logoImage={selectedBranch.mainCornerImage}
            />
          </button>

          <div className="hidden 2xl:block relative shrink-0">
            <button
              type="button"
              onClick={() => {
                setShowBranchMenu((v) => !v);
                setShowUserDropdown(false);
                setShowNotifs(false);
              }}
              className="taj-pill rounded-full px-3 py-1.5 flex items-center gap-1.5 text-[11px] font-bold text-[var(--taj-ink)] hover:border-[var(--taj-coral)]/45 transition cursor-pointer whitespace-nowrap"
            >
              <MapPin className="w-3.5 h-3.5 text-[var(--taj-coral)] shrink-0" />
              <span>{selectedBranch.eta}</span>
              <ChevronDown className="w-3 h-3 text-[var(--taj-ink-muted)]" />
            </button>

            {showBranchMenu && (
              <div className="absolute left-0 top-[44px] w-[295px] rounded-2xl taj-surface p-3 z-50 animate-pop-in space-y-2">
                <div className="text-[10px] font-extrabold uppercase tracking-wider text-[var(--taj-ink-muted)]">
                  Live Kitchen Info
                </div>
                <div className="p-2.5 rounded-xl bg-[var(--taj-coral-soft)] space-y-1">
                  <p className="text-[12px] font-extrabold text-[var(--taj-ink)]">{selectedBranch.branch}</p>
                  <p className="text-[10.5px] text-[var(--taj-ink-muted)] leading-snug">{selectedBranch.fullAddress}</p>
                  <div className="flex items-center justify-between pt-1 text-[10.5px] font-bold text-[var(--taj-pine)]">
                    <span className="inline-flex items-center gap-1">
                      <Clock className="w-3 h-3" /> {selectedBranch.eta}
                    </span>
                    <span>Within {selectedBranch.deliveryRadiusKm} km</span>
                  </div>
                </div>
                {selectedAddress && (
                  <div className="px-2.5 py-2 rounded-xl bg-[var(--taj-surface-soft)]">
                    <p className="text-[10px] font-extrabold uppercase text-[var(--taj-ink-muted)]">Active Delivery Pin</p>
                    <p className="text-[11px] font-bold text-[var(--taj-ink)] truncate mt-0.5">{selectedAddress.address}</p>
                  </div>
                )}
                <button
                  type="button"
                  onClick={() => {
                    setShowBranchMenu(false);
                    if (onOpenAddressModal) onOpenAddressModal();
                    else onChangeTab('cart');
                  }}
                  className="w-full py-1.5 rounded-full bg-[var(--taj-pine)] text-[var(--taj-cta-text)] text-[11px] font-bold cursor-pointer"
                >
                  {selectedAddress ? 'Pin or Add New Address' : 'Pin Delivery Address'}
                </button>
              </div>
            )}
          </div>
        </div>

        {/* Center: Desktop Navigation Pill Bar */}
        <nav
          aria-label="Primary Navigation"
          className="hidden md:flex items-center gap-0.5 bg-[var(--taj-surface-soft)]/85 p-1 rounded-full border border-[var(--taj-border)] shrink-0"
        >
          {desktopTabs.map((tab) => {
            const active = cornersOpen ? tab.id === 'corners' : activeTab === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                onClick={tab.onClick}
                className={`relative px-2 lg:px-2.5 2xl:px-3.5 py-1.5 rounded-full text-[11px] lg:text-[11.5px] font-bold whitespace-nowrap transition cursor-pointer flex items-center gap-1.5 ${
                  active
                    ? 'bg-[var(--taj-pine)] text-white shadow-sm'
                    : 'text-[var(--taj-ink)] hover:bg-[var(--taj-surface)]'
                }`}
              >
                {tab.isTrack && hasActiveOrder && (
                  <span className="w-2 h-2 rounded-full bg-[#22C55E] ring-2 ring-white/80 shrink-0" />
                )}
                <span>{tab.label}</span>
              </button>
            );
          })}
        </nav>

        {/* Right: Working Status + Search + Theme + Alerts + Desktop Profile + Cart */}
        <div className="flex items-center gap-1 lg:gap-1.5 shrink-0">
          <button
            type="button"
            onClick={onCycleStatusMode}
            title={`Live Kitchen Status (${statusMeta.fullLabel}) — Tap to refresh`}
            className={`px-2 lg:px-2.5 py-1.5 rounded-full border text-[10px] lg:text-[10.5px] font-extrabold flex items-center gap-1 lg:gap-1.5 transition active:scale-95 cursor-pointer whitespace-nowrap ${statusMeta.pill}`}
          >
            <span className={`w-2 h-2 rounded-full ${statusMeta.dot} ${statusMode === 'open' ? 'animate-pulse' : ''}`} />
            <span className="hidden 2xl:inline tabular-nums">{statusMeta.fullLabel}</span>
            <span className="2xl:hidden tabular-nums">{statusMeta.shortLabel}</span>
          </button>

          <div className="hidden xl:flex items-center gap-1.5 taj-pill rounded-full px-2.5 py-1.5 w-[118px] 2xl:w-[156px]">
            <Search className="w-3.5 h-3.5 text-[var(--taj-ink-muted)] shrink-0" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => {
                onSearchChange(e.target.value);
                if (e.target.value.trim() && activeTab !== 'menu' && activeTab !== 'home') {
                  onChangeTab('menu');
                }
              }}
              placeholder="Search dishes..."
              className="w-full bg-transparent text-[11.5px] text-[var(--taj-ink)] placeholder:text-[var(--taj-ink-muted)] focus:outline-none"
            />
            {searchQuery && (
              <button
                type="button"
                onClick={() => onSearchChange('')}
                className="text-[var(--taj-ink-muted)] hover:text-[var(--taj-ink)] cursor-pointer"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            )}
          </div>

          <button
            type="button"
            onClick={onToggleTheme}
            aria-label={`Current theme: ${theme}. Switch storefront palette`}
            title="Switch Palette: Taj Cream • Fresh Sage • Midnight Plum"
            className="h-8.5 px-2.5 rounded-full taj-pill flex items-center justify-center gap-1 text-[var(--taj-ink)] hover:border-[var(--taj-coral)]/50 transition active:scale-95 cursor-pointer shrink-0"
          >
            {theme === 'sage' ? (
              <Leaf className="w-3.5 h-3.5 text-[#112A25]" />
            ) : theme === 'plum' ? (
              <Moon className="w-3.5 h-3.5 text-[#F09C8E]" />
            ) : (
              <SunMedium className="w-3.5 h-3.5 text-[#D97757]" />
            )}
            <span className="hidden 2xl:inline text-[11px] font-bold">
              {theme === 'sage' ? 'Sage' : theme === 'plum' ? 'Plum' : 'Cream'}
            </span>
          </button>

          <button
            type="button"
            onClick={() => {
              setShowNotifs((v) => !v);
              setShowUserDropdown(false);
              setShowBranchMenu(false);
            }}
            aria-label="Live Kitchen & Order Updates"
            className="relative w-8.5 h-8.5 rounded-full taj-pill flex items-center justify-center text-[var(--taj-ink)] hover:border-[var(--taj-coral)]/50 transition active:scale-95 cursor-pointer"
          >
            <Bell className="w-4 h-4 stroke-[2]" />
            {(hasActiveOrder || offerActive || dealsEnabled) && (
              <span className="absolute top-1.5 right-2 w-1.5 h-1.5 rounded-full bg-[var(--taj-coral)]" />
            )}
          </button>

          {/* Desktop User Profile Dropdown Pill */}
          <div className="hidden md:block relative">
            <button
              type="button"
              onClick={() => {
                setShowUserDropdown((v) => !v);
                setShowNotifs(false);
                setShowBranchMenu(false);
              }}
              className={`taj-pill rounded-full pl-1 pr-1 lg:pr-2.5 py-1 flex items-center gap-1.5 transition cursor-pointer whitespace-nowrap ${
                activeTab === 'profile' ? 'ring-1 ring-[var(--taj-coral)]' : ''
              }`}
            >
              <span
                className="w-6.5 h-6.5 rounded-full flex items-center justify-center text-[14px] shrink-0"
                style={{
                  backgroundColor: isLoggedIn && activeAvatar ? activeAvatar.bg : 'var(--taj-coral-soft)',
                }}
              >
                {isLoggedIn && activeAvatar ? (
                  activeAvatar.emoji
                ) : (
                  <User className="w-3.5 h-3.5 text-[var(--taj-ink)]" />
                )}
              </span>
              <span className="hidden lg:inline text-[11.5px] font-bold text-[var(--taj-ink)]">
                {isLoggedIn ? userName.split(' ')[0] : 'Log In'}
              </span>
              <ChevronDown className="hidden lg:inline w-3 h-3 text-[var(--taj-ink-muted)]" />
            </button>

            {showUserDropdown && (
              <div className="absolute right-0 top-[44px] w-[250px] rounded-2xl taj-surface p-2 z-50 animate-pop-in">
                <div className="px-3 py-2 border-b border-[var(--taj-border)] mb-1 flex items-center gap-2.5">
                  <span
                    className="w-9 h-9 rounded-full flex items-center justify-center text-[19px] shrink-0"
                    style={{
                      backgroundColor: activeAvatar ? activeAvatar.bg : 'var(--taj-coral-soft)',
                    }}
                  >
                    {activeAvatar ? activeAvatar.emoji : '👋'}
                  </span>
                  <div className="min-w-0">
                    <p className="text-[12.5px] font-extrabold text-[var(--taj-ink)] truncate">
                      {isLoggedIn ? userName : (userName && userName !== 'Guest' ? userName : 'Welcome Guest')}
                    </p>
                    <p className="text-[10.5px] text-[var(--taj-ink-muted)] truncate">
                      {userSubline}
                    </p>
                  </div>
                </div>

                <button
                  type="button"
                  onClick={() => {
                    setShowUserDropdown(false);
                    onChangeTab('profile');
                  }}
                  className="w-full text-left px-3 py-2 rounded-xl text-[12px] font-bold text-[var(--taj-ink)] hover:bg-[var(--taj-surface-soft)] flex items-center gap-2.5 cursor-pointer"
                >
                  <Settings className="w-4 h-4 text-[var(--taj-coral)]" />
                  <span>Profile &amp; All Settings</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setShowUserDropdown(false);
                    if (onOpenAddressModal) onOpenAddressModal();
                    else onChangeTab('profile');
                  }}
                  className="w-full text-left px-3 py-2 rounded-xl text-[12px] font-bold text-[var(--taj-ink)] hover:bg-[var(--taj-surface-soft)] flex items-center gap-2.5 cursor-pointer"
                >
                  <MapPin className="w-4 h-4 text-[var(--taj-coral)]" />
                  <span>Saved Addresses ({savedAddressesCount})</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setShowUserDropdown(false);
                    onOpenOrdersModal();
                  }}
                  className="w-full text-left px-3 py-2 rounded-xl text-[12px] font-bold text-[var(--taj-ink)] hover:bg-[var(--taj-surface-soft)] flex items-center gap-2.5 cursor-pointer"
                >
                  <ShoppingBag className="w-4 h-4 text-[var(--taj-coral)]" />
                  <span>My Orders ({orders.length})</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setShowUserDropdown(false);
                    onOpenTrack();
                  }}
                  className="w-full text-left px-3 py-2 rounded-xl text-[12px] font-bold text-[var(--taj-ink)] hover:bg-[var(--taj-surface-soft)] flex items-center gap-2.5 cursor-pointer"
                >
                  <Bike className="w-4 h-4 text-[var(--taj-coral)]" />
                  <span>Track Live Orders</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setShowUserDropdown(false);
                    onCycleStatusMode();
                  }}
                  className="w-full text-left px-3 py-2 rounded-xl text-[12px] font-bold text-[var(--taj-ink)] hover:bg-[var(--taj-surface-soft)] flex items-center gap-2.5 cursor-pointer"
                >
                  <Radio className="w-4 h-4 text-[#16A34A]" />
                  <span>Kitchen: {statusMode.toUpperCase()} (Sync)</span>
                </button>

                {isLoggedIn ? (
                  <button
                    type="button"
                    onClick={() => {
                      setShowUserDropdown(false);
                      onSignOut();
                    }}
                    className="w-full text-left px-3 py-2 rounded-xl text-[12px] font-bold text-[#DC2626] hover:bg-[var(--taj-coral-soft)] flex items-center gap-2.5 mt-1 border-t border-[var(--taj-border)] pt-2.5 cursor-pointer"
                  >
                    <LogOut className="w-4 h-4" />
                    <span>Sign Out</span>
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={() => {
                      setShowUserDropdown(false);
                      onSignIn();
                    }}
                    className="w-full text-left px-3 py-2 rounded-xl text-[12px] font-bold text-[var(--taj-pine)] hover:bg-[var(--taj-coral-soft)] flex items-center gap-2.5 mt-1 border-t border-[var(--taj-border)] pt-2.5 cursor-pointer"
                  >
                    <User className="w-4 h-4" />
                    <span>Sign In with Google</span>
                  </button>
                )}
              </div>
            )}
          </div>

          <button
            type="button"
            onClick={() => onChangeTab('cart')}
            className="hidden md:inline-flex items-center gap-1.5 lg:gap-2 px-3 py-1.5 rounded-full font-bold text-[12px] whitespace-nowrap transition bg-[var(--taj-pine)] hover:bg-[var(--taj-pine-hover)] text-white shadow-md cursor-pointer"
          >
            <ShoppingBag className="w-3.5 h-3.5 stroke-[2.2] shrink-0" />
            <span className="hidden lg:inline">Cart</span>
            <span className="px-1.5 py-0.5 rounded-full bg-white text-[var(--taj-pine)] text-[10.5px] font-extrabold leading-none">
              {cartCount}
            </span>
            {cartTotal > 0 && (
              <span className="hidden lg:inline text-[11px] text-white/85 border-l border-white/25 pl-2 whitespace-nowrap tabular-nums">
                ₹{cartTotal.toFixed(0)}
              </span>
            )}
          </button>
        </div>
      </div>

      {/* Live Kitchen & Order Updates Popover */}
      {showNotifs && (
        <div className="max-w-[1260px] mx-auto relative">
          <div className="absolute right-3 md:right-6 top-1 w-[290px] rounded-2xl taj-surface p-3 z-50 animate-pop-in">
            <div className="flex items-center justify-between mb-2">
              <span className="text-[11px] font-extrabold uppercase tracking-wider text-[var(--taj-ink)]">
                Live Kitchen &amp; Order Feed
              </span>
              <button
                type="button"
                onClick={() => setShowNotifs(false)}
                className="text-[11px] font-semibold text-[var(--taj-ink-muted)] hover:text-[var(--taj-ink)] cursor-pointer"
              >
                Close
              </button>
            </div>
            <div className="space-y-2">
              {activeOrders.map((ord) => (
                <button
                  key={ord.id}
                  type="button"
                  onClick={() => {
                    setShowNotifs(false);
                    onOpenTrack();
                  }}
                  className="w-full text-left flex items-start gap-2.5 p-2 rounded-xl bg-[var(--taj-coral-soft)] hover:opacity-90 transition cursor-pointer"
                >
                  <Bike className="w-4 h-4 text-[var(--taj-pine)] shrink-0 mt-0.5" />
                  <div className="min-w-0">
                    <p className="text-[11.5px] font-bold text-[var(--taj-ink)] leading-tight">
                      Order #{ord.id} • {ord.status}
                    </p>
                    <p className="text-[10.5px] text-[var(--taj-ink-muted)] mt-0.5 truncate">
                      {ord.eta} • Tap to track live
                    </p>
                  </div>
                </button>
              ))}

              {offerActive && offerCode && (
                <button
                  type="button"
                  onClick={() => {
                    setShowNotifs(false);
                    onChangeTab('offers');
                  }}
                  className="w-full text-left flex items-start gap-2.5 p-2 rounded-xl bg-[var(--taj-surface-soft)] hover:opacity-90 transition cursor-pointer"
                >
                  <Tag className="w-4 h-4 text-[var(--taj-coral)] shrink-0 mt-0.5" />
                  <div>
                    <p className="text-[11.5px] font-bold text-[var(--taj-ink)] leading-tight">
                      {offerPct}% Off With Code {offerCode}
                    </p>
                    <p className="text-[10.5px] text-[var(--taj-ink-muted)] mt-0.5">
                      Apply {offerCode} on orders ₹{offerMin}+ for instant savings.
                    </p>
                  </div>
                </button>
              )}

              {dealsEnabled && (
                <div className="flex items-start gap-2.5 p-2 rounded-xl bg-[var(--taj-surface-soft)]">
                  <Sparkles className="w-4 h-4 text-[var(--taj-coral)] shrink-0 mt-0.5" />
                  <div>
                    <p className="text-[11.5px] font-bold text-[var(--taj-ink)] leading-tight">
                      {storeSettings.unlockedDealsTitle || 'Wholesale Club Deals'}
                    </p>
                    <p className="text-[10.5px] text-[var(--taj-ink-muted)] mt-0.5">
                      Auto {storeSettings.unlockedDealsDiscountPct || 15}% off orders ₹{storeSettings.unlockedDealsMinOrder || 299}+.
                    </p>
                  </div>
                </div>
              )}

              <div className="flex items-start gap-2.5 p-2 rounded-xl bg-[var(--taj-bg)] border border-[var(--taj-border)]">
                <Clock className="w-4 h-4 text-[var(--taj-pine)] shrink-0 mt-0.5" />
                <div>
                  <p className="text-[11.5px] font-bold text-[var(--taj-ink)] leading-tight">
                    {statusMeta.fullLabel}
                  </p>
                  <p className="text-[10.5px] text-[var(--taj-ink-muted)] mt-0.5">
                    {selectedBranch.branch} • Radius {selectedBranch.deliveryRadiusKm} km
                  </p>
                </div>
              </div>
            </div>
          </div>
        </div>
      )}
    </header>
  );
}
